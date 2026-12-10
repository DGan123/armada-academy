import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHmac} from 'node:crypto';
import worker from '../server/worker.mjs';
import {roleFor,permissions,exportBackup,saveAccess,getRecord,overview} from '../server/management.mjs';
import {createEventDraft,editEvent,readEventEditor,listManagedEvents} from '../server/admin-events.mjs';
import {emptyEvent} from '../public/event-model.js';
import {eventById,listEvents,runEventReminders} from '../server/events.mjs';
import {editContent,publishedContent} from '../server/content.mjs';
import {defaultContent} from '../public/content-model.js';
import {defaultGuide,sendManagedGuide} from '../server/guide-content.mjs';
import {restoreBackup} from '../server/management-api.mjs';
import {draftSession} from '../public/draft-session.js';

const owner={id:101,first_name:'Owner',username:'owner'},editor={id:102,first_name:'Editor'},admin={id:103,first_name:'Admin',username:'admin'};
function fixture(){
 const sql=new DatabaseSync(':memory:');for(const name of ['0001_init.sql','0002_events.sql','0003_event_notifications.sql'])sql.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
 let queries=0;
 const DB={prepare(query){let params=[];return {bind(...values){params=values;return this},async first(){queries++;return sql.prepare(query).get(...params)||null},async all(){queries++;return {results:sql.prepare(query).all(...params)}},async run(){queries++;return sql.prepare(query).run(...params)}}},async batch(statements){sql.exec('BEGIN');try{const results=[];for(const s of statements)results.push(await s.run());sql.exec('COMMIT');return results}catch(e){sql.exec('ROLLBACK');throw e}},close(){sql.close()}};
 const set=(key,value)=>sql.prepare('INSERT OR REPLACE INTO settings (key,value) VALUES (?,?)').run(key,typeof value==='string'?value:JSON.stringify(value));
 set('admin_id:owner','101');set('admin_id:admin','103');set('manage:access:102','editor');set('events:target',{id:'-100111',title:'Fixture group'});
 for(const p of [owner,editor,admin])sql.prepare('INSERT INTO users (id,first_name,username,last_seen) VALUES (?,?,?,?)').run(p.id,p.first_name,p.username||'',Date.now());
 return {DB,sql,set,queries:()=>queries,resetQueries:()=>{queries=0},BOT_TOKEN:'fixture-token',APP_URL:'https://example.com',ADMIN_USERNAME:'owner',ADDITIONAL_ADMIN_USERNAMES:'admin'};
}
const sample=(extra={})=>({...emptyEvent(),title:'Плановая встреча',description:'Полный текст\n\nВторой абзац',startsAt:new Date(Date.now()+5*3600000).toISOString(),publishAt:new Date(Date.now()+3600000).toISOString(),joinUrl:'https://example.com/live',...extra});
const noSend=()=>{throw Error('Unexpected Telegram send')};
const contentRequest=(key,version,action,data,extra={})=>new Request('https://example.com/api/admin/content',{method:'PUT',body:JSON.stringify({key,version,action,data,...extra})});
function signed(user){const params=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify(user)}),check=[...params].sort().map(([k,v])=>k+'='+v).join('\n'),secret=createHmac('sha256','WebAppData').update('fixture-token').digest();params.set('hash',createHmac('sha256',secret).update(check).digest('hex'));return params.toString()}
const call=(env,user,path,method='GET',body)=>worker.fetch(new Request('https://example.com'+path,{method,headers:{Authorization:'tma '+signed(user),'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})}),env);

test('management roles use pinned IDs; editor cannot publish, see learners, change settings or grant access through any route',async()=>{
 const env=fixture();try{
  assert.equal(await roleFor(env,owner),'owner');assert.equal(await roleFor(env,editor),'editor');assert.equal(await roleFor(env,admin),'admin');assert.equal(await roleFor(env,{id:999,username:'owner'}),null);
  const me=await (await call(env,editor,'/api/me')).json();assert.equal(me.isAdmin,true);assert.equal(me.permissions.publish,false);
  for(const path of ['/api/admin/management/learners','/api/admin/management/access','/api/admin/management/backup','/api/admin/management/settings','/api/admin/stats','/api/admin/learners','/api/admin/events'])assert.equal((await call(env,editor,path)).status,403,path);
  for(const action of ['publish','restore'])assert.equal((await call(env,editor,'/api/admin/content','PUT',{key:'page:home',action,version:null,data:defaultContent('page:home')})).status,403);
  assert.equal((await call(env,admin,'/api/admin/settings','PUT',{registrationUrl:'https://example.com'})).status,403);
  await assert.rejects(saveAccess(env,editor,'editor',{userId:103,role:'admin'}),{status:403});await assert.rejects(saveAccess(env,owner,'owner',{userId:101,role:'none'}));
  await saveAccess(env,owner,'owner',{userId:103,role:'none'});assert.equal(await roleFor(env,admin),null);
 }finally{env.DB.close()}
});
test('incomplete event autosaves remain private; published and planned events are isolated from later drafts',async()=>{
 const env=fixture();try{
  let r=await createEventDraft(env,editor);assert.equal(r.draft.title,'');assert.equal((await listEvents(env,new URL('https://example.com'))).total,0);
  r=await editEvent(env,editor,'editor',r.id,{action:'save',version:r.version,data:sample({audience:'academy'})},noSend);
  r=await editEvent(env,owner,'owner',r.id,{action:'publish',version:r.version,data:r.draft},noSend);assert.equal((await eventById(env,r.id)).published,1);
  const version=r.version;r=await editEvent(env,editor,'editor',r.id,{action:'save',version,data:{...r.draft,title:'Новая неопубликованная версия'}},noSend);
  assert.equal((await eventById(env,r.id)).title,'Плановая встреча');assert.equal(r.draft.title,'Новая неопубликованная версия');
  await assert.rejects(editEvent(env,editor,'editor',r.id,{action:'save',version,data:r.draft},noSend),{status:409});
  await assert.rejects(editEvent(env,editor,'editor',r.id,{action:'publish',version:r.version,data:r.draft},noSend),{status:403});
  let planned=await createEventDraft(env,owner,sample());planned=await editEvent(env,owner,'owner',planned.id,{action:'schedule',version:planned.version,data:planned.draft},noSend);
  const live=await eventById(env,planned.id);await editEvent(env,editor,'editor',planned.id,{action:'save',version:planned.version,data:{...planned.draft,title:'Не выпускать этот текст'}},noSend);assert.deepEqual(await eventById(env,planned.id),live);
 }finally{env.DB.close()}
});
test('three publication audiences respect visibility and sends; scheduling rejects invalid dates without changing the existing plan',async()=>{
 for(const audience of ['academy','group','both']){
  const env=fixture(),sent=[];try{let r=await createEventDraft(env,owner,sample({audience}));if(audience==='academy')env.sql.prepare('DELETE FROM settings WHERE key=?').run('events:target');
   env.resetQueries();r=await editEvent(env,owner,'owner',r.id,{action:'schedule',version:r.version,data:r.draft},noSend);assert.ok(env.queries()<=45,'Query budget: '+env.queries());
   const before=await eventById(env,r.id);await assert.rejects(editEvent(env,owner,'owner',r.id,{action:'schedule',version:r.version,data:{...r.draft,publishAt:r.draft.startsAt}},noSend),{status:400});assert.deepEqual(await eventById(env,r.id),before);
   await runEventReminders(env,async(_env,method,body)=>{sent.push({method,body});return {message_id:sent.length}},Date.parse(r.live.publishAt));
   assert.equal(sent.length,audience==='academy'?0:1);assert.equal((await listEvents(env,new URL('https://example.com'))).total,audience==='group'?0:1);
   if(audience==='group'){await runEventReminders(env,async(_env,method)=>method==='deleteMessages'?true:(sent.push(method),{message_id:sent.length}),Date.parse(r.draft.startsAt)-60*60000);assert.equal(sent.length,2)}
  }finally{env.DB.close()}
 }
});
test('archive cancels pending publication, unarchive and duplicate create no sends; restore only changes draft',async()=>{
 const env=fixture();try{let r=await createEventDraft(env,owner,sample());r=await editEvent(env,owner,'owner',r.id,{action:'schedule',version:r.version,data:r.draft},noSend);
  r=await editEvent(env,owner,'owner',r.id,{action:'archive',version:r.version},noSend);assert.equal(r.archived,true);assert.equal(r.live.publishAt,'');assert.ok(r.notifications.deliveries.every(d=>d.status==='cancelled'));
  assert.equal((await listManagedEvents(env,new URL('https://example.com?filter=archived'))).total,1);
  r=await editEvent(env,owner,'owner',r.id,{action:'unarchive',version:r.version},noSend);assert.equal(r.live.published,0);assert.equal(r.live.publishAt,'');
  const copy=await editEvent(env,editor,'editor',r.id,{action:'duplicate'},noSend);assert.notEqual(copy.id,r.id);assert.equal(copy.notifications.deliveries.length,0);assert.equal(copy.live.publishAt,'');
  const previous=r.version;r=await editEvent(env,editor,'editor',r.id,{action:'save',version:r.version,data:{...r.draft,title:'Changed'}},noSend);r=await editEvent(env,editor,'editor',r.id,{action:'restore',version:r.version,restoreVersion:previous},noSend);assert.equal(r.draft.title,'Плановая встреча');
 }finally{env.DB.close()}
});
test('content autosaves incomplete drafts, retains history and restores without changing the published version',async()=>{
 const env=fixture();try{const key='page:home';let r=await editContent(contentRequest(key,null,'publish',defaultContent(key)),env,owner,'owner');const previous=r.version;
  r=await editContent(contentRequest(key,r.version,'save',{...r.draft,title:''},{autosave:true}),env,editor,'editor');assert.equal(r.draft.title,'');assert.ok((await publishedContent(env)).documents[key].title);
  r=await editContent(contentRequest(key,r.version,'restore_draft',null,{restoreVersion:previous}),env,editor,'editor');assert.equal(r.draft.title,defaultContent(key).title);assert.equal(r.published.title,defaultContent(key).title);
  for(let i=0;i<24;i++)r=await editContent(contentRequest(key,r.version,'save',{...r.draft,title:'Draft '+i},{autosave:true}),env,editor,'editor');assert.equal(r.history.length,20);
 }finally{env.DB.close()}
});
test('editable bot guides preserve defaults, ignore drafts, escape markup and keep original photo/PDF delivery',async()=>{
 const env=fixture();try{
  for(const key of ['guide:vpn','guide:exchanges','guide:crypto','guide:banks','guide:communication','guide:navigation'])assert.ok(defaultGuide(key).body);
  assert.ok(!JSON.stringify(defaultGuide('guide:vpn')).includes('configuration.invalid'));env.VPN_CONFIG_URL='https://example.com/private-config';
  let r=await editContent(contentRequest('guide:communication',null,'save',{...defaultGuide('guide:communication'),title:'Новый заголовок <b>'}),env,editor,'editor');assert.equal(await sendManagedGuide(env,101,'guide:communication',noSend),false);
  r=await editContent(contentRequest('guide:communication',r.version,'publish',r.draft),env,owner,'owner');const sent=[];await sendManagedGuide(env,101,'guide:communication',async(_env,method,body)=>sent.push({method,body}));assert.equal(sent[0].method,'sendPhoto');assert.ok(sent[0].body.get('caption').includes('&lt;b&gt;'));assert.ok(sent[0].body.get('asset') instanceof Blob);
  await editContent(contentRequest('guide:banks',null,'publish',defaultGuide('guide:banks')),env,owner,'owner');await sendManagedGuide(env,101,'guide:banks',async(_env,method,body)=>sent.push({method,body}));assert.equal(sent[1].method,'sendDocument');assert.equal(sent[1].body.get('asset').type,'application/pdf');
 }finally{env.DB.close()}
});
test('content backup excludes people, access and secrets; restore is atomic and never publishes or schedules events',async()=>{
 const env=fixture();try{env.set('secret','not-exported');await editContent(contentRequest('page:home',null,'publish',defaultContent('page:home')),env,owner,'owner');const original=await createEventDraft(env,owner,sample());
  const backup=await exportBackup(env,'owner');assert.ok(!JSON.stringify(backup).includes('not-exported'));assert.ok(!('users' in backup));assert.ok(!('settings' in backup));
  const before=env.sql.prepare('SELECT COUNT(*) AS n FROM events').get().n;await assert.rejects(restoreBackup(env,owner,{...backup,events:[{id:'bad',data:{...sample(),minutes:[-1]}}]}));assert.equal(env.sql.prepare('SELECT COUNT(*) AS n FROM events').get().n,before);
  backup.documents[0].data.title='Восстановленный черновик';const result=await restoreBackup(env,owner,backup);assert.equal(result.events,1);assert.equal((await publishedContent(env)).documents['page:home'].title,defaultContent('page:home').title);assert.equal((await getRecord(env,'cms:doc:page:home')).draft.title,'Восстановленный черновик');assert.equal(env.sql.prepare('SELECT COUNT(*) AS n FROM event_deliveries').get().n,0);
 }finally{env.DB.close()}
});
test('autosave serializes requests and does not lose edits typed during an in-flight save',async()=>{
 let text='first',version=0,resolve,first=true;const writes=[],session=draftSession({delay:100000,capture:()=>text,save:async value=>{writes.push({value,version});if(first){first=false;await new Promise(r=>resolve=r)}return ++version},onSaved:()=>{},onStatus:()=>{}});
 session.change();const saving=session.flush();text='second';session.change();resolve();await saving;assert.deepEqual(writes,[{value:'first',version:0},{value:'second',version:1}]);assert.equal(session.dirty(),false);session.dispose();
});
test('Russian names and event titles can be found regardless of letter case',async()=>{
 const env=fixture();try{
  env.sql.prepare('INSERT INTO users (id,first_name,username,last_seen) VALUES (?,?,?,?)').run(104,'МАРИЯ','test',Date.now());
  const response=await call(env,owner,'/api/admin/management/learners?q='+encodeURIComponent('мария'));assert.equal(response.status,200);assert.equal((await response.json()).total,1);
  await createEventDraft(env,owner,sample({title:'ПЛАНОВАЯ ВСТРЕЧА'}));assert.equal((await listManagedEvents(env,new URL('https://example.com?q='+encodeURIComponent('плановая')))).total,1);
 }finally{env.DB.close()}
});
test('a concurrent cron claim rejects event changes without corrupting the editor or queued publication',async()=>{
 const env=fixture();try{let r=await createEventDraft(env,owner,sample());r=await editEvent(env,owner,'owner',r.id,{action:'schedule',version:r.version,data:r.draft},noSend);
  const saved=await getRecord(env,'manage:event:'+r.id),live=await eventById(env,r.id),originalBatch=env.DB.batch;let claimed=false;
  env.DB.batch=async statements=>{if(!claimed){claimed=true;env.sql.prepare("UPDATE event_deliveries SET status='sending' WHERE event_id=? AND kind='announcement'").run(r.id)}return originalBatch(statements)};
  await assert.rejects(editEvent(env,owner,'owner',r.id,{action:'archive',version:r.version},noSend),{status:409});assert.deepEqual(await getRecord(env,'manage:event:'+r.id),saved);assert.deepEqual(await eventById(env,r.id),live);
 }finally{env.DB.close()}
});
test('failed group-only publication remains a draft and cancels reminders; successful group posts are not counted as drafts',async()=>{
 const env=fixture();try{let r=await createEventDraft(env,owner,sample({audience:'group'}));r=await editEvent(env,owner,'owner',r.id,{action:'publish',version:r.version,data:r.draft},async()=>{throw Object.assign(Error('Rejected'),{telegramRejected:true})});assert.equal(r.live.released,'');assert.equal(r.notifications.deliveries.find(d=>d.kind==='announcement').status,'failed');assert.ok(r.notifications.deliveries.filter(d=>d.kind==='reminder').every(d=>d.status==='cancelled'));
  r=await editEvent(env,owner,'owner',r.id,{action:'publish',version:r.version,data:r.draft},async()=>({message_id:7}));assert.equal((await overview(env,'owner')).counts.eventDrafts,0);assert.equal(r.live.published,0);assert.equal(r.live.released,'1');
 }finally{env.DB.close()}
});
