import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../server/worker.mjs';

const group=-1001234567890;
function fixture(t,{target=group}={}){
  const sql=new DatabaseSync(':memory:');
  for(const name of ['0001_init.sql','0002_events.sql','0003_event_notifications.sql'])sql.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
  if(target)sql.prepare('INSERT INTO settings (key,value) VALUES (?,?)').run('events:target',JSON.stringify({id:String(target),title:'Test group'}));
  const env={BOT_TOKEN:'123:reaction-tests',WEBHOOK_SECRET:'test-secret',APP_URL:'https://example.test',DB:{prepare(query){let params=[];return {bind(...values){params=values;return this},async first(){return sql.prepare(query).get(...params)||null},async run(){return sql.prepare(query).run(...params)}}}}};
  const calls=[],original=globalThis.fetch;
  let respond=()=>Response.json({ok:true,result:true});
  globalThis.fetch=async(url,options)=>{calls.push({method:String(url).split('/').at(-1),body:JSON.parse(options.body)});return respond()};
  t.after(()=>{globalThis.fetch=original;sql.close()});
  let sequence=1;
  const message=(extra={})=>({message_id:sequence++,chat:{id:group,type:'supergroup'},from:{id:12345,is_bot:false,first_name:'Member'},text:'Hello',...extra});
  const deliver=(update,secret=env.WEBHOOK_SECRET)=>worker.fetch(new Request('https://worker.test/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':secret},body:JSON.stringify(update)}),env);
  return {env,calls,message,deliver,send:msg=>deliver({update_id:sequence++,message:msg}),respond:fn=>{respond=fn},completed:()=>sql.prepare('SELECT COUNT(*) AS n FROM bot_updates').get().n};
}

test('group reactions: every member text and media receives thumbs-up, including forums and forwarded content',async t=>{
  const f=fixture(t);
  for(const content of [{text:'Hello'},{text:'/start@armadacommunityhub_bot'},{text:'Forward',forward_origin:{type:'channel'}},{text:'Topic',message_thread_id:7},...['animation','audio','document','photo','sticker','video','video_note','voice','contact','dice','game','poll','venue','location','story','paid_media','live_photo','rich_message'].map(key=>({text:undefined,[key]:key==='photo'?[{file_id:'mock'}]:{}}))]){
    const msg=f.message(content);
    assert.equal((await f.send(msg)).status,200);
    assert.deepEqual(f.calls.at(-1),{method:'setMessageReaction',body:{chat_id:group,message_id:msg.message_id,reaction:[{type:'emoji',emoji:'👍'}]}});
  }
  assert.equal(f.calls.length,22);
  assert.equal(f.completed(),22);
});

test('group reactions: bots, service messages, anonymous senders, private chats and unrelated groups are excluded',async t=>{
  const f=fixture(t);
  for(const extra of [
    {from:{id:456,is_bot:true}},{from:{id:0,is_bot:false}},{from:undefined},{sender_chat:{id:group}},
    {message_id:0},{message_id:1.5},{ephemeral_message_id:21},{chat:{id:group,type:'channel'}},
    {chat:{id:12345,type:'private'}},{chat:{id:-100999,type:'supergroup'}},
    {text:undefined,new_chat_members:[{id:555}]},{text:undefined,pinned_message:{text:'Hello'}},
    {text:undefined,forum_topic_created:{name:'Topic'}},{text:'/connectevents@armadacommunityhub_bot'}
  ])assert.equal((await f.send(f.message(extra))).status,200);
  const message=f.message();
  for(const update of [{update_id:100,edited_message:message},{update_id:101,callback_query:{id:'old',from:message.from,message,data:'vpn:guide'}},{update_id:102,channel_post:message}])assert.equal((await f.deliver(update)).status,200);
  assert.equal(f.calls.length,0);
});

test('group reactions: no connected group means no reaction',async t=>{
  const f=fixture(t,{target:null});
  assert.equal((await f.send(f.message())).status,200);
  assert.equal(f.calls.length,0);
});

test('group reactions: authenticated duplicate updates do not repeat calls and invalid secrets never send',async t=>{
  const f=fixture(t),update={update_id:500,message:f.message()};
  assert.equal((await f.deliver(update,'wrong')).status,401);
  assert.equal(f.calls.length,0);assert.equal(f.completed(),0);
  assert.equal((await f.deliver(update)).status,200);
  assert.equal((await f.deliver(update)).status,200);
  assert.equal(f.calls.length,1);assert.equal(f.completed(),1);
});

test('group reactions: the private command limiter does not discard member messages or media bursts',async t=>{
  const f=fixture(t);let limited=0;
  f.env.BOT_LIMITER={limit:async()=>{limited++;return {success:false}}};
  for(let n=0;n<20;n++)assert.equal((await f.send(f.message({text:undefined,photo:[{file_id:'mock'}],media_group_id:'album'}))).status,200);
  assert.equal(f.calls.length,20);assert.equal(limited,0);
  for(const extra of [{text:'/start',chat:{id:12345,type:'private'}},{text:'/connectevents'}])assert.equal((await f.send(f.message(extra))).status,200);
  assert.equal(limited,2);assert.equal(f.calls.length,20);
});

test('group reactions: permanent rejections are acknowledged while rate limits, outages and network errors retry safely',async t=>{
  const f=fixture(t);
  for(const code of [400,403,404]){
    f.respond(()=>Response.json({ok:false,error_code:code},{status:code}));
    const update={update_id:1000+code,message:f.message()};
    assert.equal((await f.deliver(update)).status,200);
    const count=f.calls.length;
    assert.equal((await f.deliver(update)).status,200);assert.equal(f.calls.length,count);
  }
  assert.equal(f.completed(),3);
  for(const [index,response] of [()=>Response.json({ok:false,error_code:429,parameters:{retry_after:1}},{status:429}),()=>Response.json({ok:false,error_code:500},{status:500}),()=>{throw new Error('network timeout')}].entries()){
    const update={update_id:2000+index,message:f.message()},before=f.completed();
    f.respond(response);
    assert.equal((await f.deliver(update)).status,503);assert.equal(f.completed(),before);
    const attempt=f.calls.at(-1);
    f.respond(()=>Response.json({ok:true,result:true}));
    assert.equal((await f.deliver(update)).status,200);assert.deepEqual(f.calls.at(-1),attempt);
    assert.equal(f.completed(),before+1);
  }
});
