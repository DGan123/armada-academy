import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {saveEvent,configureNotifications,notificationStatus,runEventReminders} from '../server/events.mjs';

const clock=Date.parse('2030-01-20T08:00:00.000Z'),start=clock+2*3600000;
const iso=time=>new Date(time).toISOString();
function fixture(){
  const sql=new DatabaseSync(':memory:');
  for(const name of ['0001_init.sql','0002_events.sql','0003_event_notifications.sql'])sql.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
  const DB={prepare(query){let params=[];return {bind(...values){params=values;return this},async first(){return sql.prepare(query).get(...params)||null},async all(){return {results:sql.prepare(query).all(...params)}},async run(){return sql.prepare(query).run(...params)}}},async batch(statements){sql.exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.run());sql.exec('COMMIT');return results}catch(error){sql.exec('ROLLBACK');throw error}},close(){sql.close()}};
  sql.prepare('INSERT INTO settings (key,value) VALUES (?,?)').run('events:target',JSON.stringify({id:'-100111',title:'Test only'}));
  return {DB};
}
const sample=(overrides={})=>({title:'Встреча сообщества',description:'Текст встречи',format:'online',startsAt:iso(start),location:'',joinUrl:'https://example.com/meeting',published:true,photoUrl:'',...overrides});
function recorder(){
  const calls=[],present=new Set();let serial=100;
  const telegram=async(_env,method,body)=>{
    calls.push({method,body});
    if(method==='deleteMessages'){for(const id of body.message_ids)present.delete(id);return true}
    assert.ok(['sendMessage','sendPhoto','sendRichMessage'].includes(method));
    const message_id=++serial;present.add(message_id);return {message_id};
  };
  return {calls,present,telegram};
}
const rows=async(env,id)=>(await notificationStatus(env,id)).deliveries;

test('60, 30, 15 and live reminders replace each other after sending, keeping the announcement',async()=>{
  for(const media of [{},{photoUrl:'https://example.com/photo.jpg'},{photoUrl:'https://example.com/photo.jpg',description:'Я'.repeat(2000)}]){
    const env=fixture(),log=recorder();
    try{
      const event=await saveEvent(env,sample(media));
      await configureNotifications(env,event.id,{action:'announce',minutes:[60,30,15,0]},log.telegram,clock);
      for(const minute of [60,30,15,0]){
        const before=log.calls.length;
        await runEventReminders(env,log.telegram,start-minute*60000);
        const calls=log.calls.slice(before);
        assert.ok(calls[0].method.startsWith('send'));
        assert.equal(calls.length,minute===60?1:2);
        if(minute!==60)assert.equal(calls[1].method,'deleteMessages');
        assert.deepEqual([...log.present],[101,102+[60,30,15,0].indexOf(minute)]);
      }
      const status=await rows(env,event.id);
      assert.equal(status.filter(d=>d.cleanupStatus==='deleted').length,3);
      assert.equal(status.find(d=>d.kind==='announcement').cleanupStatus,'');
      assert.equal(status.find(d=>d.kind==='reminder'&&d.minutes===0).cleanupStatus,'');
      assert.ok(status.every(d=>d.status==='sent'));
      const count=log.calls.length;await runEventReminders(env,log.telegram,start+60000);assert.equal(log.calls.length,count);
    }finally{env.DB.close()}
  }
});

test('a failed or uncertain send preserves the previous reminder until a later confirmed send',async()=>{
  for(const definite of [false,true]){
    const env=fixture(),log=recorder();
    try{
      const event=await saveEvent(env,sample());
      await configureNotifications(env,event.id,{action:'schedule',minutes:[60,30,15]},log.telegram,clock);
      await runEventReminders(env,log.telegram,start-60*60000);
      await runEventReminders(env,async()=>{throw Object.assign(new Error('Send failed'),{telegramRejected:definite})},start-30*60000);
      assert.deepEqual([...log.present],[101]);assert.equal(log.calls.length,1);
      await runEventReminders(env,log.telegram,start-15*60000);
      assert.deepEqual([...log.present],[102]);
      assert.equal(log.calls.filter(c=>c.method==='deleteMessages').length,1);
      assert.equal((await rows(env,event.id)).find(d=>d.minutes===30).cleanupStatus,'');
    }finally{env.DB.close()}
  }
});

test('temporary or ambiguous deletion errors retry deletion without resending the new reminder',async()=>{
  for(const code of [undefined,429,503]){
    const env=fixture(),log=recorder();let deletes=0;
    const telegram=async(e,method,body)=>{
      if(method==='deleteMessages'&&++deletes===1){log.present.delete(body.message_ids[0]);throw Object.assign(new Error('Delete unavailable'),{telegramErrorCode:code})}
      return log.telegram(e,method,body);
    };
    try{
      const event=await saveEvent(env,sample());
      await configureNotifications(env,event.id,{action:'schedule',minutes:[60,30]},telegram,clock);
      await runEventReminders(env,telegram,start-60*60000);
      const now=start-30*60000;await runEventReminders(env,telegram,now);
      assert.equal((await rows(env,event.id)).find(d=>d.minutes===60).cleanupStatus,'pending');
      assert.equal(log.calls.filter(c=>c.method.startsWith('send')).length,2);
      await runEventReminders(env,telegram,now+59000);assert.equal(deletes,1);
      await runEventReminders(env,telegram,now+60000);assert.equal(deletes,2);
      assert.deepEqual([...log.present],[102]);
      assert.equal((await rows(env,event.id)).find(d=>d.minutes===60).cleanupStatus,'deleted');
      assert.equal(log.calls.filter(c=>c.method.startsWith('send')).length,2);
    }finally{env.DB.close()}
  }
});

test('permanent deletion failures and exhausted retries remain visible without blocking later reminders',async()=>{
  for(const code of [403,undefined]){
    const env=fixture(),log=recorder();let deletes=0;
    const telegram=async(e,method,body)=>{if(method==='deleteMessages'){deletes++;throw Object.assign(new Error('Delete failed'),{telegramErrorCode:code})}return log.telegram(e,method,body)};
    try{
      const event=await saveEvent(env,sample());
      await configureNotifications(env,event.id,{action:'schedule',minutes:[60,30]},telegram,clock);
      await runEventReminders(env,telegram,start-60*60000);
      const now=start-30*60000;
      for(const minute of [0,1,3,7,15,31,61])await runEventReminders(env,telegram,now+minute*60000);
      assert.equal(deletes,code===403?1:6);
      const status=await rows(env,event.id);
      assert.equal(status.find(d=>d.minutes===60).cleanupStatus,'failed');
      assert.ok(status.every(d=>d.status==='sent'));
      assert.deepEqual([...log.present],[101,102]);
    }finally{env.DB.close()}
  }
});

test('cleanup respects the 48 hour limit and keeps a warning in the delivery history',async()=>{
  const env=fixture(),log=recorder();
  try{
    const later=clock+4*24*3600000,event=await saveEvent(env,sample({startsAt:iso(later)}));
    await configureNotifications(env,event.id,{action:'schedule',minutes:[4320,60]},log.telegram,clock);
    await runEventReminders(env,log.telegram,later-4320*60000);
    await runEventReminders(env,log.telegram,later-60*60000);
    assert.ok(log.calls.every(c=>c.method.startsWith('send')));
    assert.equal((await rows(env,event.id)).find(d=>d.minutes===4320).cleanupStatus,'expired');
  }finally{env.DB.close()}
});

test('cleanup is isolated by event and chat and never deletes announcements or unknown deliveries',async()=>{
  const env=fixture(),log=recorder();
  try{
    const event=await saveEvent(env,sample()),other=await saveEvent(env,sample({title:'Other'}));
    for(const [id,eventId,chat,kind,status,message] of [
      ['announcement',event.id,'-100111','announcement','sent',90],
      ['other-event',other.id,'-100111','reminder','sent',91],
      ['other-chat',event.id,'-100222','reminder','sent',92],
      ['unknown',event.id,'-100111','reminder','unknown',93],
      ['old-reminder',event.id,'-100111','reminder','sent',94]
    ])await env.DB.prepare('INSERT INTO event_deliveries (id,event_id,chat_id,kind,minutes,starts_at,due_at,status,claimed_at,message_id) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(id,eventId,chat,kind,90,event.startsAt,clock,status,clock,message).run();
    // Existing history is not cleaned merely by deploying or running cron.
    await runEventReminders(env,log.telegram,clock);assert.equal(log.calls.length,0);
    await configureNotifications(env,event.id,{action:'schedule',minutes:[60]},log.telegram,clock);
    await runEventReminders(env,log.telegram,start-60*60000);
    assert.deepEqual(log.calls.filter(c=>c.method==='deleteMessages').map(c=>c.body),[{chat_id:'-100111',message_ids:[94]}]);
  }finally{env.DB.close()}
});

test('overlapping cron runs claim each replacement and deletion only once',async()=>{
  const env=fixture(),log=recorder();
  try{
    const event=await saveEvent(env,sample());await configureNotifications(env,event.id,{action:'schedule',minutes:[60,30]},log.telegram,clock);
    for(const minute of [60,30])await Promise.all([runEventReminders(env,log.telegram,start-minute*60000),runEventReminders(env,log.telegram,start-minute*60000)]);
    assert.deepEqual(log.calls.map(c=>c.method),['sendMessage','sendMessage','deleteMessages']);
    assert.deepEqual([...log.present],[102]);
  }finally{env.DB.close()}
});

test('a delayed older send response cannot delete the newer message',async()=>{
  const env=fixture(),log=recorder();let entered,release;
  const sending=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
  const slow=async(e,method,body)=>{const result=await log.telegram(e,method,body);if(method==='sendMessage'){entered();await gate}return result};
  try{
    const event=await saveEvent(env,sample());await configureNotifications(env,event.id,{action:'schedule',minutes:[60,30]},log.telegram,clock);
    const first=runEventReminders(env,slow,start-60*60000);await sending;
    await runEventReminders(env,log.telegram,start-30*60000);release();await first;
    assert.deepEqual([...log.present],[102]);
    assert.deepEqual(log.calls.filter(c=>c.method==='deleteMessages').map(c=>c.body.message_ids),[[101]]);
  }finally{release?.();env.DB.close()}
});
