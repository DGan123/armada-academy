import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHmac} from 'node:crypto';
import worker from '../server/worker.mjs';
import {saveEvent,listEvents,configureNotifications,notificationStatus,runEventReminders} from '../server/events.mjs';
import {eventLocalTime} from '../public/community-data.js';

const clock=Date.parse('2030-01-20T08:00:00.000Z'),start=clock+5*3600000,publication=start-90*60000;
const iso=time=>new Date(time).toISOString();
function fixture(){
  const sql=new DatabaseSync(':memory:');
  for(const name of ['0001_init.sql','0002_events.sql','0003_event_notifications.sql'])sql.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
  const DB={prepare(query){let params=[];return {bind(...values){params=values;return this},async first(){return sql.prepare(query).get(...params)||null},async all(){return {results:sql.prepare(query).all(...params)}},async run(){return sql.prepare(query).run(...params)}}},async batch(statements){sql.exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.run());sql.exec('COMMIT');return results}catch(error){sql.exec('ROLLBACK');throw error}},close(){sql.close()}};
  sql.prepare('INSERT INTO settings (key,value) VALUES (?,?)').run('events:target',JSON.stringify({id:'-100111',title:'Test only'}));
  return {DB,BOT_TOKEN:'test-only-not-a-real-token',APP_URL:'https://example.com',ADMIN_USERNAME:'testadmin'};
}
const sample=(overrides={})=>({title:'Встреча сообщества',description:'Подготовленный текст',format:'online',startsAt:iso(start),location:'',joinUrl:'https://example.com/meeting',published:false,photoUrl:'https://example.com/photo.jpg',...overrides});
const plan=(overrides={})=>({action:'publish_later',publishAt:iso(publication),minutes:[1440,120,60,15,0],texts:{'15':'До встречи 15 минут.'},...overrides});
const noSend=()=>{throw Error('Scheduling must not send Telegram messages')};
const visible=env=>listEvents(env,new URL('https://example.com/api/events'));

test('scheduled post stays private, publishes once with its photo, then sends only later reminders',async()=>{
  const env=fixture(),sent=[];const telegram=async(_env,method,body)=>{if(method==='deleteMessages')return true;sent.push({method,body});return {message_id:sent.length}};
  try{
    let event=await saveEvent(env,sample());
    let status=await configureNotifications(env,event.id,plan(),noSend,clock);
    assert.equal(status.publishAt,iso(publication));assert.equal(status.published,false);
    assert.deepEqual(status.deliveries.filter(d=>d.kind==='reminder').map(d=>d.minutes).sort((a,b)=>a-b),[0,15,60]);
    assert.equal((await visible(env)).total,0);
    const admin=await listEvents(env,new URL('https://example.com/api/admin/events'),true);
    assert.equal(admin.events[0].publishAt,iso(publication));
    event=await saveEvent(env,{...event,title:'Последний текст',photoUrl:'https://example.com/new.jpg'},event.id);
    assert.equal(event.publishAt,iso(publication));
    await runEventReminders(env,telegram,publication-1);assert.equal(sent.length,0);
    await Promise.all([runEventReminders(env,telegram,publication),runEventReminders(env,telegram,publication)]);
    assert.equal(sent.length,1);assert.equal(sent[0].method,'sendPhoto');assert.equal(sent[0].body.photo,event.photoUrl);assert.ok(sent[0].body.caption.includes('Последний текст'));
    assert.equal((await visible(env)).total,1);
    status=await notificationStatus(env,event.id);assert.equal(status.publishAt,'');assert.equal(status.published,true);
    for(const n of [60,15,0])await runEventReminders(env,telegram,start-n*60000);
    assert.equal(sent.length,4);assert.ok(sent[2].body.caption.includes('До встречи 15 минут.'));
    await runEventReminders(env,telegram,start+60000);assert.equal(sent.length,4);
    await assert.rejects(configureNotifications(env,event.id,plan({publishAt:iso(start-60000)}),noSend,clock),/Повторную публикацию/);
  }finally{env.DB.close()}
});

test('publication can be moved or cancelled without sending at the old time',async()=>{
  const env=fixture(),sent=[];const telegram=async(_env,method,body)=>{sent.push({method,body});return {message_id:1}};
  try{
    const event=await saveEvent(env,sample({published:true}));
    await configureNotifications(env,event.id,plan(),noSend,clock);assert.equal((await visible(env)).total,0);
    const later=start-30*60000;
    await configureNotifications(env,event.id,plan({publishAt:iso(later)}),noSend,clock);
    await runEventReminders(env,telegram,publication);assert.equal(sent.length,0);
    let status=await notificationStatus(env,event.id);
    assert.deepEqual(status.deliveries.filter(d=>d.kind==='reminder'&&d.status==='pending').map(d=>d.minutes).sort((a,b)=>a-b),[0,15]);
    await configureNotifications(env,event.id,{action:'cancel_publication'},noSend,clock);
    await runEventReminders(env,telegram,start);assert.equal(sent.length,0);assert.equal((await visible(env)).total,0);
    status=await notificationStatus(env,event.id);assert.equal(status.publishAt,'');assert.ok(status.deliveries.every(d=>d.status==='cancelled'));
    await configureNotifications(env,event.id,plan(),noSend,clock);
    await runEventReminders(env,telegram,publication);assert.equal(sent.length,1);
  }finally{env.DB.close()}
});

test('changing event start, format or publishing manually cancels its scheduled release',async()=>{
  for(const change of [{startsAt:iso(start+3600000)},{format:'offline',location:'Москва, адрес'},{published:true}]){
    const env=fixture();
    try{
      const event=await saveEvent(env,sample());await configureNotifications(env,event.id,plan(),noSend,clock);
      const saved=await saveEvent(env,{...event,...change},event.id);assert.equal(saved.publishAt,'');
      await runEventReminders(env,noSend,start+3600000);
      assert.ok((await notificationStatus(env,event.id)).deliveries.every(d=>d.status==='cancelled'));
    }finally{env.DB.close()}
  }
});

test('invalid schedule inputs preserve the current plan; reminder edits respect the publication cutoff',async()=>{
  const env=fixture();
  try{
    const event=await saveEvent(env,sample());await configureNotifications(env,event.id,plan(),noSend,clock);
    for(const publishAt of [null,'bad',iso(clock),iso(clock-1),iso(start),iso(start+1),'2030-02-30T00:00:00.000Z'])await assert.rejects(configureNotifications(env,event.id,plan({publishAt}),noSend,clock));
    await assert.rejects(configureNotifications(env,event.id,plan({minutes:[-1]}),noSend,clock));
    await assert.rejects(configureNotifications(env,event.id,plan({texts:{'15':'a'.repeat(2001)}}),noSend,clock));
    assert.equal((await notificationStatus(env,event.id)).publishAt,iso(publication));
    await configureNotifications(env,event.id,{action:'texts',texts:{'15':'Новый текст'}},noSend,clock);
    await configureNotifications(env,event.id,{action:'schedule',minutes:[120,90,30,0]},noSend,clock);
    const status=await notificationStatus(env,event.id);
    assert.deepEqual(status.deliveries.filter(d=>d.kind==='reminder'&&d.status==='pending').map(d=>d.minutes).sort((a,b)=>a-b),[0,30]);
    assert.equal(status.texts['15'],'Новый текст');assert.equal(status.publishAt,iso(publication));
    await assert.rejects(configureNotifications(env,event.id,{action:'announce',minutes:[]},noSend,clock),/отмените отложенную/);
    await env.DB.prepare('DELETE FROM settings WHERE key=?').bind('events:target').run();
    await assert.rejects(configureNotifications(env,event.id,plan(),noSend,clock),/подключите группу/);
  }finally{env.DB.close()}
});

test('missed publication after event start expires; ambiguous delivery is never resent',async()=>{
  const expired=fixture();
  try{const event=await saveEvent(expired,sample());await configureNotifications(expired,event.id,plan(),noSend,clock);await runEventReminders(expired,noSend,start+1);const status=await notificationStatus(expired,event.id);assert.equal(status.publishAt,'');assert.equal(status.deliveries.find(d=>d.kind==='announcement').status,'expired');assert.equal((await visible(expired)).total,0)}finally{expired.DB.close()}
  for(const definite of [false,true]){
    const env=fixture();let calls=0;
    try{
      const event=await saveEvent(env,sample());await configureNotifications(env,event.id,plan(),noSend,clock);
      await runEventReminders(env,async()=>{calls++;throw Object.assign(new Error('Delivery unavailable'),{telegramRejected:definite})},publication);
      await runEventReminders(env,noSend,start);assert.equal(calls,1);
      const status=await notificationStatus(env,event.id);assert.equal(status.deliveries.find(d=>d.kind==='announcement').status,definite?'failed':'unknown');assert.ok(status.deliveries.filter(d=>d.kind==='reminder').every(d=>d.status==='cancelled'));
    }finally{env.DB.close()}
  }
});

test('a concurrent cron claim prevents rescheduling or cancellation from changing the claimed post',async()=>{
  for(const action of ['publish_later','cancel_publication']){
    const env=fixture();
    try{
      const event=await saveEvent(env,sample());await configureNotifications(env,event.id,plan(),noSend,clock);
      const batch=env.DB.batch.bind(env.DB);let race=true;
      env.DB.batch=async statements=>{if(race){race=false;await env.DB.prepare("UPDATE event_deliveries SET status='sending' WHERE id=?").bind(event.id+':announcement').run()}return batch(statements)};
      await assert.rejects(configureNotifications(env,event.id,action==='publish_later'?plan({publishAt:iso(publication+60000)}):{action},noSend,clock),/Публикация уже началась/);
      const status=await notificationStatus(env,event.id);assert.equal(status.publishAt,iso(publication));assert.equal(status.deliveries.find(d=>d.kind==='announcement').status,'sending');assert.equal(status.deliveries.filter(d=>d.kind==='reminder'&&d.status==='pending').length,3);
    }finally{env.DB.close()}
  }
});

test('offline scheduled posts include the place and work without a registration link',async()=>{
  const env=fixture(),sent=[];
  try{
    const event=await saveEvent(env,sample({format:'offline',location:'Москва, ул. Примерная, 1',joinUrl:'',photoUrl:''}));
    await configureNotifications(env,event.id,plan({minutes:[0]}),noSend,clock);
    const send=async(_env,method,body)=>{sent.push({method,body});return {message_id:sent.length}};
    await runEventReminders(env,send,publication);await runEventReminders(env,send,start);
    assert.equal(sent.length,2);assert.ok(sent[0].body.text.includes('Офлайн-мероприятие'));assert.ok(sent[0].body.text.includes(event.location));assert.equal(sent[0].body.reply_markup,undefined);assert.ok(sent[1].body.text.startsWith('Мероприятие начинается'));
  }finally{env.DB.close()}
});

test('editing while publication is claimed cannot hide the post or change its photo and reminder jobs',async()=>{
  const env=fixture();
  try{
    const event=await saveEvent(env,sample());await configureNotifications(env,event.id,plan(),noSend,clock);
    const batch=env.DB.batch.bind(env.DB);let race=true;
    env.DB.batch=async statements=>{if(race){race=false;await env.DB.prepare("UPDATE event_deliveries SET status='sending' WHERE id=?").bind(event.id+':announcement').run()}return batch(statements)};
    await assert.rejects(saveEvent(env,{...event,title:'Concurrent edit',photoUrl:'https://example.com/other.jpg'},event.id),/публикуется/);
    const saved=(await listEvents(env,new URL('https://example.com'),true)).events[0];
    assert.equal(saved.title,event.title);assert.equal(saved.photoUrl,event.photoUrl);assert.equal(saved.publishAt,iso(publication));
    assert.equal((await notificationStatus(env,event.id)).deliveries.filter(d=>d.kind==='reminder'&&d.status==='pending').length,3);
  }finally{env.DB.close()}
});

test('scheduling API requires the pinned administrator and returns the planned Moscow time',async()=>{
  const env=fixture();
  function auth(id){const data=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id,first_name:'Test'})});const check=[...data].sort(([a],[b])=>a<b?-1:1).map(([k,v])=>k+'='+v).join('\n');const secret=createHmac('sha256','WebAppData').update(env.BOT_TOKEN).digest();data.set('hash',createHmac('sha256',secret).update(check).digest('hex'));return 'tma '+data.toString()}
  try{
    await env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?)').bind('admin_id:testadmin','99').run();
    const event=await saveEvent(env,sample());
    const request=id=>new Request('https://example.com/api/admin/events/'+event.id+'/notifications',{method:'POST',headers:{Authorization:auth(id),'Content-Type':'application/json'},body:JSON.stringify(plan())});
    assert.equal((await worker.fetch(request(98),env)).status,403);
    const response=await worker.fetch(request(99),env);assert.equal(response.status,200);assert.equal((await response.json()).publishAt,iso(publication));
    assert.equal(eventLocalTime(iso(publication)),'2030-01-20T14:30');
  }finally{env.DB.close()}
});
