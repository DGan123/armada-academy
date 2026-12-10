import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../server/worker.mjs';
import { saveEvent, configureNotifications, runEventReminders, notificationStatus, eventMessage } from '../server/events.mjs';
import { notificationMessageText, validateEvent } from '../public/community-data.js';
import { eventCard } from '../public/events.js';
import { escapeHTML } from '../public/lib.js';

const token='123:photos-test-token',photo='https://example.com/event.jpg';
const clock=Date.parse('2030-01-01T10:00:00Z');
const sample=(changes={})=>({title:'Встреча сообщества',description:'Приходите на встречу!',format:'online',startsAt:new Date(clock+2*3600000).toISOString(),location:'',joinUrl:'https://example.com/join',published:true,photoUrl:photo,...changes});
function fixture(){
  const sql=new DatabaseSync(':memory:');
  for(const name of ['0001_init.sql','0002_events.sql','0003_event_notifications.sql'])sql.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
  const DB={prepare(query){let params=[];return {bind(...values){params=values;return this},async first(){return sql.prepare(query).get(...params)||null},async all(){return {results:sql.prepare(query).all(...params)}},async run(){return sql.prepare(query).run(...params)}}},async batch(statements){sql.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sql.exec('COMMIT');return result}catch(error){sql.exec('ROLLBACK');throw error}},close(){sql.close()}};
  sql.prepare('INSERT INTO settings (key,value) VALUES (?,?)').run('admin_id:photo_admin','51');
  sql.prepare('INSERT INTO settings (key,value) VALUES (?,?)').run('events:target',JSON.stringify({id:'-100111',title:'Test group'}));
  return {DB,BOT_TOKEN:token,APP_URL:'https://example.com/',ADMIN_USERNAME:'photo_admin',ALLOW_ADMIN_BOOTSTRAP:'false'};
}
function signed(id=51){
  const data=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id,first_name:'Test',username:'photo_admin'})});
  const check=[...data].sort(([a],[b])=>a<b?-1:1).map(([k,v])=>`${k}=${v}`).join('\n');
  const secret=createHmac('sha256','WebAppData').update(token).digest();
  data.set('hash',createHmac('sha256',secret).update(check).digest('hex'));return data.toString();
}
const request=(path,method='GET',body,id=51)=>new Request('https://worker.example'+path,{method,headers:{Authorization:'tma '+signed(id),'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});

test('event photo API persists, replaces and removes photos while preserving old clients and private drafts',async()=>{
  const env=fixture();try{
    assert.equal((await worker.fetch(request('/api/admin/events','POST',sample(),99),env)).status,403);
    const created=await worker.fetch(request('/api/admin/events','POST',sample({published:false})),env);assert.equal(created.status,201);
    let event=(await created.json()).event;assert.equal(event.photoUrl,photo);
    assert.equal((await(await worker.fetch(request('/api/events'),env)).json()).total,0);
    let listing=await(await worker.fetch(request('/api/admin/events'),env)).json();assert.equal(listing.events[0].photoUrl,photo);
    const {photoUrl,...legacy}=event;
    event=await saveEvent(env,{...legacy,published:true,title:'Обновление из старой версии'},event.id);assert.equal(event.photoUrl,photo);
    listing=await(await worker.fetch(request('/api/events'),env)).json();assert.equal(listing.events[0].photoUrl,photo);
    const other=await saveEvent(env,sample({photoUrl:'https://example.com/other.png'}));
    event=await saveEvent(env,{...event,photoUrl:'https://example.com/new.png'},event.id);assert.equal(event.photoUrl,'https://example.com/new.png');
    event=await saveEvent(env,{...event,photoUrl:''},event.id);assert.equal(event.photoUrl,'');
    listing=await(await worker.fetch(request('/api/events'),env)).json();assert.equal(listing.events.find(e=>e.id===other.id).photoUrl,'https://example.com/other.png');
    for(const bad of ['javascript:alert(1)','http://example.com/x.png','https://user:pass@example.com/x.png',null,[],123]){
      assert.equal((await worker.fetch(request('/api/admin/events/'+event.id,'PUT',{...event,photoUrl:bad}),env)).status,400);
    }
    const old=sample();delete old.photoUrl;assert.equal(validateEvent(old).photoUrl,'');
  }finally{env.DB.close()}
});

test('one photo and authored caption are sent once for announcements and each scheduled reminder',async()=>{
  const env=fixture(),calls=[];const telegram=async(_,method,body)=>{if(method==='deleteMessages')return true;calls.push({method,body});return {message_id:calls.length}};
  try{
    let event=await saveEvent(env,sample());assert.equal(calls.length,0);
    await configureNotifications(env,event.id,{action:'announce',minutes:[60,30,15,7,0],texts:{60:'Через час ждём вас!',0:'Присоединяйтесь сейчас!'}},telegram,clock);
    await configureNotifications(env,event.id,{action:'announce',minutes:[60,30,15,7,0]},telegram,clock);assert.equal(calls.length,1);
    assert.equal(calls[0].method,'sendPhoto');assert.equal(calls[0].body.photo,photo);assert.ok(calls[0].body.caption.endsWith(event.description));
    await Promise.all([runEventReminders(env,telegram,clock+3600000),runEventReminders(env,telegram,clock+3600000)]);
    assert.equal(calls.length,2);assert.ok(calls[1].body.caption.endsWith('Через час ждём вас!'));
    event=await saveEvent(env,{...event,photoUrl:'https://example.com/replacement.jpg'},event.id);
    for(const minute of [30,15,7,0])await runEventReminders(env,telegram,Date.parse(event.startsAt)-minute*60000);
    assert.equal(calls.length,6);assert.ok(calls.at(-1).body.caption.endsWith('Присоединяйтесь сейчас!'));
    for(const [i,call] of calls.entries()){
      assert.equal(call.method,'sendPhoto');assert.equal(call.body.chat_id,'-100111');assert.equal(call.body.photo,i<2?photo:event.photoUrl);
      assert.equal(call.body.text,undefined);assert.equal(call.body.parse_mode,undefined);assert.ok(call.body.caption.length<=1024);
      assert.deepEqual(call.body.caption_entities.map(e=>e.type),['bold','bold','blockquote']);
      const title=call.body.caption_entities[1];assert.equal(call.body.caption.slice(title.offset,title.offset+title.length),event.title);
      assert.equal(call.body.reply_markup.inline_keyboard[0][0].url,event.joinUrl);assert.equal(call.body.ephemeral_message_parameters,undefined);
    }
    assert.equal((await notificationStatus(env,event.id)).deliveries.filter(d=>d.status==='sent').length,6);
  }finally{env.DB.close()}
});

test('long photo publications preserve full text, escaping and one attachment in one rich message',async()=>{
  const env=fixture(),calls=[];const telegram=async(_,method,body)=>{if(method==='deleteMessages')return true;calls.push({method,body});return {message_id:calls.length}};
  try{
    const description=('<script> & текст\n😀 '.repeat(230)).slice(0,3970)+' КОНЕЦ';
    const event=await saveEvent(env,sample({description}));
    const reminder='Отдельный текст '.repeat(110)+' ФИНАЛ';
    await configureNotifications(env,event.id,{action:'announce',minutes:[60],texts:{60:reminder}},telegram,clock);
    await runEventReminders(env,telegram,clock+3600000);
    assert.equal(calls.length,2);
    for(const [i,call] of calls.entries()){
      const expected=notificationMessageText(event,i?'reminder':'announcement',i?60:0,{60:reminder});
      assert.equal(call.method,'sendRichMessage');assert.equal(call.body.text,undefined);assert.equal(call.body.caption,undefined);
      assert.ok(expected.endsWith(i?reminder:description));assert.ok(!expected.endsWith('…'));
      assert.ok(!call.body.rich_message.html.includes('<script>'));
      assert.ok(call.body.rich_message.html.includes('<blockquote>Начало: '));
      assert.ok(call.body.rich_message.html.includes('<p><b>'+escapeHTML(event.title)+'</b></p>'));
      assert.ok(call.body.rich_message.html.endsWith('<p>'+escapeHTML(i?reminder:description).replaceAll('\n','<br>')+'</p>'));
      assert.deepEqual(call.body.rich_message.media,[{id:'event_photo',media:{type:'photo',media:photo}}]);
      assert.equal(call.body.reply_markup.inline_keyboard[0][0].url,event.joinUrl);
    }
    const overhead=notificationMessageText({...event,description:''},'announcement',0).length+2;
    assert.equal(eventMessage({...event,description:'a'.repeat(1024-overhead)},'announcement',0).caption.length,1024);
    assert.ok(eventMessage({...event,description:'a'.repeat(1025-overhead)},'announcement',0).rich_message);
  }finally{env.DB.close()}
});

test('photo delivery errors never send a separate fallback or duplicate uncertain messages',async()=>{
  for(const definite of [true,false]){
    const env=fixture();let calls=0;
    try{
      const event=await saveEvent(env,sample());
      const telegram=async(_,method)=>{calls++;assert.equal(method,'sendPhoto');throw Object.assign(new Error('Delivery failed'),{telegramRejected:definite})};
      await configureNotifications(env,event.id,{action:'announce',minutes:[]},telegram,clock);
      assert.equal(calls,1);assert.equal((await notificationStatus(env,event.id)).deliveries[0].status,definite?'failed':'unknown');
      if(!definite){await configureNotifications(env,event.id,{action:'announce',minutes:[]},telegram,clock);assert.equal(calls,1)}
    }finally{env.DB.close()}
  }
});

test('event cards render one safe photo and plain-text events remain compatible',()=>{
  const event=sample({title:'"><script>bad()</script>',photoUrl:'https://example.com/photo.png?x=1&y=2'});
  const html=eventCard(event);assert.equal((html.match(/<img /g)||[]).length,1);assert.ok(html.includes('x=1&amp;y=2'));assert.ok(!html.includes('<script>'));assert.ok(html.indexOf('<img ')<html.indexOf('<h2>'));
  assert.ok(!eventCard({...event,photoUrl:'javascript:alert(1)'}).includes('<img '));
  const message=eventMessage({...event,photoUrl:''},'announcement',0);assert.ok(message.text);assert.equal(message.photo,undefined);assert.equal(message.rich_message,undefined);
});
