import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash,createHmac } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { validateInitData } from '../server/auth.mjs';
import worker from '../server/worker.mjs';
import { cleanProgress,mergeProgress,markdown,safeURL,routeParts } from '../public/lib.js';
import { modules } from '../public/curriculum.js';
import { contentCatalog, defaultContent, validateContent, contentHTML, applyCurriculum } from '../public/content-model.js';
import { vpnImages } from '../server/vpn-images.mjs';
const token='123:test-token-for-unit-tests';
const now=Math.floor(Date.now()/1000);
function signed({user={id:12345,first_name:'Test',username:'ArmadaCommunitySUPPORT'},time=now}={}){const data=new URLSearchParams({auth_date:String(time),user:JSON.stringify(user),query_id:'test-query'});const check=[...data].sort(([a],[b])=>a<b?-1:1).map(([k,v])=>`${k}=${v}`).join('\n');const secret=createHmac('sha256','WebAppData').update(token).digest();data.set('hash',createHmac('sha256',secret).update(check).digest('hex'));return data.toString();}
function db(){const sql=new DatabaseSync(':memory:');for(const file of ['0001_init.sql','0002_events.sql','0003_event_notifications.sql'])sql.exec(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));return {prepare(query){let params=[];return {bind(...values){params=values;return this},async first(){return sql.prepare(query).get(...params)||null},async all(){return {results:sql.prepare(query).all(...params)}},async run(){return sql.prepare(query).run(...params)}}},async batch(statements){sql.exec('BEGIN');try{const results=[];for(const stmt of statements)results.push(await stmt.run());sql.exec('COMMIT');return results}catch(e){sql.exec('ROLLBACK');throw e}},close(){sql.close()}}}
function environment(){return {DB:db(),BOT_TOKEN:token,APP_URL:'https://example.github.io/armada-academy/',ADMIN_USERNAME:'ArmadaCommunitySUPPORT',ALLOW_ADMIN_BOOTSTRAP:'true',WEBHOOK_SECRET:'secret-webhook-value'}}
const req=(path,method='GET',body,auth=signed())=>new Request('https://worker.example'+path,{method,headers:{Authorization:'tma '+auth,Origin:'https://example.github.io','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
test('Telegram signature accepts genuine initData and rejects tampering, duplicate keys, expiry and future timestamps',async()=>{
  assert.equal((await validateInitData(signed(),token,now)).id,12345);
  for(const raw of [signed().replace('Test','Other'),signed()+'&auth_date='+now,signed({time:now-86401}),signed({time:now+60})])await assert.rejects(validateInitData(raw,token,now));
  await assert.rejects(validateInitData(signed(),'wrong-token',now));
});
test('all 24 lessons and 16 questions refer to complete course content',()=>{
  assert.equal(modules.length,8);assert.equal(new Set(modules.flatMap(m=>m.lessons.map(l=>l.id))).size,24);
  const refs=JSON.parse(readFileSync(new URL('../public/reference.json',import.meta.url),'utf8'));
  for(const m of modules){assert.ok(refs[m.reference]);assert.equal(m.lessons.length,3);assert.equal(m.quiz.length,2);for(const q of m.quiz)assert.ok(q.options[q.correct]);}
});

test('security: expired Telegram credentials cannot read or change private data',async()=>{
  const env=environment();try{
    assert.equal((await validateInitData(signed({time:now-3590}),token,now)).id,12345);
    await assert.rejects(validateInitData(signed({time:now-3601}),token,now));
    for(const [path,method,body] of [['/api/me','GET'],['/api/progress','PUT',{completed:[],passed:[]}],['/api/admin/claim','POST']]){
      assert.equal((await worker.fetch(req(path,method,body,signed({time:now-3601})),env)).status,401);
    }
    assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first()).n,0);
  }finally{env.DB.close()}
});

test('security: disabled username enrollment preserves pinned admins and rejects new claims',async()=>{
  const env=environment();try{
    env.ALLOW_ADMIN_BOOTSTRAP='false';
    assert.equal((await(await worker.fetch(req('/api/me'),env)).json()).isAdmin,false);
    assert.equal((await worker.fetch(req('/api/admin/claim','POST'),env)).status,403);
    assert.equal(await env.DB.prepare("SELECT value FROM settings WHERE key='admin_id:armadacommunitysupport'").first(),null);
    await env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?)').bind('admin_id:armadacommunitysupport','12345').run();
    const renamed=signed({user:{id:12345,first_name:'Admin',username:'renamed'}});
    assert.equal((await worker.fetch(req('/api/admin/stats','GET',null,renamed),env)).status,200);
    const impostor=signed({user:{id:55,first_name:'Other',username:'ArmadaCommunitySUPPORT'}});
    assert.equal((await worker.fetch(req('/api/admin/claim','POST',null,impostor),env)).status,403);
  }finally{env.DB.close()}
});

test('security: API limits run before database work and use verified identity',async()=>{
  const env=environment();try{
    const keys=[];env.USER_LIMITER={limit:async({key})=>{keys.push(key);return {success:false}}};
    const response=await worker.fetch(req('/api/me'),env);
    assert.equal(response.status,429);assert.equal(response.headers.get('Retry-After'),'60');assert.deepEqual(keys,['user:12345']);
    assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first()).n,0);
    keys.length=0;assert.equal((await worker.fetch(req('/api/me','GET',null,'fake'),env)).status,401);assert.equal(keys.length,0);
    env.EDGE_LIMITER={limit:async({key})=>{keys.push(key);return {success:false}}};
    const edge=new Request('https://worker.example/api/config',{headers:{'CF-Connecting-IP':'192.0.2.1','X-Forwarded-For':'198.51.100.1'}});
    assert.equal((await worker.fetch(edge,env)).status,429);assert.deepEqual(keys,['ip:192.0.2.1']);
    delete env.USER_LIMITER;env.SECURITY_LIMITS_REQUIRED='true';
    assert.equal((await worker.fetch(req('/api/me'),env)).status,503);
  }finally{env.DB.close()}
});

test('security: Telegram spam is acknowledged without replies or database writes',async()=>{
  const env=environment(),originalFetch=globalThis.fetch;let sent=0,limited=0;
  globalThis.fetch=async()=>{sent++;return Response.json({ok:true,result:{}})};
  const hook=(secret)=>new Request('https://worker.example/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':secret},body:JSON.stringify({update_id:900,message:{text:'/start',from:{id:51},chat:{id:51,type:'private'}}})});
  env.BOT_LIMITER={limit:async({key})=>{assert.equal(key,'bot:51');limited++;return {success:false}}};
  try{
    assert.equal((await worker.fetch(hook('wrong'),env)).status,401);assert.equal(limited,0);
    assert.equal((await worker.fetch(hook(env.WEBHOOK_SECRET),env)).status,200);assert.equal(limited,1);assert.equal(sent,0);
    assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM bot_updates').first()).n,0);
  }finally{globalThis.fetch=originalFetch;env.DB.close()}
});

test('security: bounded readers stop oversized streams, malformed updates never reach storage',async()=>{
  const env=environment();try{
    await worker.fetch(req('/api/me'),env);
    for(const [path,method,limit,headers] of [
      ['/api/progress','PUT',10000,{Authorization:'tma '+signed()}],
      ['/api/admin/settings','PUT',5000,{Authorization:'tma '+signed()}],
      ['/api/admin/events','POST',32000,{Authorization:'tma '+signed()}],
      ['/telegram/webhook','POST',65536,{'X-Telegram-Bot-Api-Secret-Token':env.WEBHOOK_SECRET}]
    ]){
      let cancelled=false;
      const body=new ReadableStream({pull(controller){controller.enqueue(new Uint8Array(limit+1));},cancel(){cancelled=true;}});
      const r=await worker.fetch(new Request('https://worker.example'+path,{method,headers,body,duplex:'half'}),env);
      assert.equal(r.status,413,path);assert.equal(cancelled,true,path);
    }
    for(const value of ['null','[]','{','{"update_id":-1}']){
      const r=await worker.fetch(new Request('https://worker.example/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':env.WEBHOOK_SECRET},body:value}),env);
      assert.equal(r.status,400);
    }
    assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM bot_updates').first()).n,0);
  }finally{env.DB.close()}
});

test('security: MIME prototype names cannot bypass upload allowlist and API adds headers',async()=>{
  const env=environment();try{
    await worker.fetch(req('/api/me'),env);
    for(const mime of ['toString','constructor','__proto__','text/html','image/svg+xml']){
      const r=await worker.fetch(new Request('https://worker.example/api/admin/media',{method:'POST',headers:{Authorization:'tma '+signed(),'Content-Type':mime},body:'<script>alert(1)</script>'}),env);
      assert.equal(r.status,400,mime);
    }
    const r=await worker.fetch(req('/api/me'),env);assert.equal(r.headers.get('X-Content-Type-Options'),'nosniff');assert.equal(r.headers.get('Referrer-Policy'),'no-referrer');assert.equal(r.headers.get('Cache-Control'),'no-store');
    const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
    assert.match(html,/script-src 'self' https:\/\/telegram\.org;/);assert.match(html,/base-uri 'none'/);assert.match(html,/name="referrer" content="no-referrer"/);
  }finally{env.DB.close()}
});

test('Telegram launch fragments open home while explicit learning and admin routes remain intact',()=>{
  for(const hash of ['', '#', '#/', '#tgWebAppVersion=8.0&tgWebAppPlatform=android', '#tgWebAppData=user%3Ddemo%26hash%3Dexample&tgWebAppThemeParams=%7B%7D', '#/?tgWebAppVersion=8.0'])assert.deepEqual(routeParts(hash),['home']);
  for(const suffix of ['', '?tgWebAppVersion=8.0&tgWebAppPlatform=android', '&tgWebAppData=example']){
    assert.deepEqual(routeParts('#/home'+suffix),['home']);
    assert.deepEqual(routeParts('#/lesson/ecosystem/ecosystem-1'+suffix),['lesson','ecosystem','ecosystem-1']);
    assert.deepEqual(routeParts('#/admin'+suffix),['admin']);
    assert.deepEqual(routeParts('#/manage/page%3Ahome'+suffix),['manage','page%3Ahome']);
  }
  const title=encodeURIComponent('Вопросы & ответы');assert.deepEqual(routeParts('#/reference/'+title+'?tgWebAppVersion=8.0'),['reference',title]);
  assert.deepEqual(routeParts('#/unknown'),['unknown']);
});
test('progress sanitizes unknown ids and merges two devices without losing earlier completion',()=>{
  assert.deepEqual(cleanProgress({completed:['ecosystem-1','ecosystem-1','hack'],passed:['invalid']},modules),{completed:['ecosystem-1'],passed:[]});
  assert.deepEqual(mergeProgress({completed:['ecosystem-1'],passed:['ecosystem']},{completed:['ecosystem-2'],passed:[]},modules),{completed:['ecosystem-1','ecosystem-2'],passed:['ecosystem']});
});
test('reference renderer escapes HTML and blocks executable URLs',()=>{
  assert.ok(markdown('<script>alert(1)</script>').includes('&lt;script&gt;'));
  assert.equal(safeURL('javascript:alert(1)'), '');assert.equal(safeURL('http://evil.example'),'');
  assert.ok(markdown('| A | B |\n| --- | --- |\n| 1 | 2 |').includes('<table>'));
});
test('API rejects spoofed identity, wrong origins and non-admin access',async()=>{
  const env=environment();try{
    assert.equal((await worker.fetch(req('/api/me','GET',null,'fake'),env)).status,401);
    assert.equal((await worker.fetch(new Request('https://worker.example/api/config',{headers:{Origin:'https://evil.example'}}),env)).status,403);
    assert.equal((await worker.fetch(req('/api/admin/stats'),env)).status,403);
    assert.equal((await worker.fetch(req('/api/me'),env)).status,200);
  }finally{env.DB.close()}
});
test('progress persists by verified user id and updates never erase another device data',async()=>{
  const env=environment();try{
    await worker.fetch(req('/api/me'),env);
    await worker.fetch(req('/api/progress','PUT',{completed:['ecosystem-1'],passed:[]}),env);
    await worker.fetch(req('/api/progress','PUT',{completed:['ecosystem-2'],passed:['ecosystem']}),env);
    const me=await (await worker.fetch(req('/api/me'),env)).json();assert.deepEqual(new Set(me.progress.completed),new Set(['ecosystem-1','ecosystem-2']));assert.deepEqual(me.progress.passed,['ecosystem']);
    const other=await (await worker.fetch(req('/api/me','GET',null,signed({user:{id:99,first_name:'Other'}})),env)).json();assert.equal(other.progress.completed.length,0);
  }finally{env.DB.close()}
});
test('webhook requires secret, admin claim pins numeric id, unknown accounts cannot overwrite settings',async()=>{
  const env=environment();const originalFetch=globalThis.fetch;const sent=[];globalThis.fetch=async(url,options)=>{sent.push(JSON.parse(options.body));return Response.json({ok:true,result:{message_id:1}})};
  const webhook=(id,text,user={id:12345,username:'ArmadaCommunitySUPPORT'},secret=env.WEBHOOK_SECRET)=>new Request('https://worker.example/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':secret},body:JSON.stringify({update_id:id,message:{text,from:user,chat:{id:user.id,type:'private'}}})});
  try{
    assert.equal((await worker.fetch(webhook(1,'/claimadmin',undefined,'bad'),env)).status,401);
    assert.equal((await worker.fetch(webhook(1,'/claimadmin'),env)).status,200);
    assert.equal(await env.DB.prepare("SELECT value FROM settings WHERE key='admin_id:armadacommunitysupport'").first().then(x=>x.value),'12345');
    await worker.fetch(webhook(2,'/setchannel https://t.me/armada_test'),env);
    await worker.fetch(webhook(3,'/claimadmin',{id:99,username:'ArmadaCommunitySUPPORT'}),env);
    await worker.fetch(webhook(4,'/setchannel https://t.me/evil',{id:99,username:'ArmadaCommunitySUPPORT'}),env);
    assert.equal(await env.DB.prepare("SELECT value FROM settings WHERE key='channel_url'").first().then(x=>x.value),'https://t.me/armada_test');
    const before=sent.length;await worker.fetch(webhook(4,'/setchannel https://t.me/evil',{id:99,username:'ArmadaCommunitySUPPORT'}),env);assert.equal(sent.length,before);
    assert.equal((await worker.fetch(req('/api/admin/stats'),env)).status,200);
  }finally{globalThis.fetch=originalFetch;env.DB.close()}
});

test('private main menu has five sections and preserves academy, account, support and admin launch',async()=>{
  const env=environment(),originalFetch=globalThis.fetch,sent=[];
  globalThis.fetch=async(url,options)=>{sent.push(JSON.parse(options.body));return Response.json({ok:true,result:{message_id:1}})};
  let id=400;
  const deliver=(text,type='private')=>worker.fetch(new Request('https://worker.example/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':env.WEBHOOK_SECRET},body:JSON.stringify({update_id:id++,message:{text,from:{id:51},chat:{id:51,type}}})}),env);
  try{
    await deliver('/start');assert.equal(sent.length,2);
    const start=structuredClone(sent),buttons=start[0].reply_markup.inline_keyboard.flat();
    const labels=['Академия','Личный кабинет','Инструкция','Главное меню','Поддержка'];
    assert.deepEqual(buttons.map(b=>b.text),labels);
    assert.deepEqual(start[1].reply_markup.keyboard.flat().map(b=>b.text),labels);
    assert.equal(start[1].reply_markup.is_persistent,true);assert.equal(start[1].reply_markup.one_time_keyboard,false);
    assert.equal(buttons[0].web_app.url,env.APP_URL);
    assert.equal(buttons[1].url,'https://app.armadacommunity.com/ru/login');
    assert.equal(buttons[2].callback_data,'menu:instructions');assert.equal(buttons[3].callback_data,'menu:main');
    const support=new URL(buttons[4].url);assert.equal(support.origin+support.pathname,'https://t.me/ArmadaCommunitySUPPORT');
    assert.equal(support.searchParams.get('text'),'Здравствуйте! У меня вопрос по Armada Community. Помогите, пожалуйста.');
    for(const [text,button] of [['Академия',buttons[0]],['🎓 Академия',buttons[0]],['Открыть академию',buttons[0]],['Личный кабинет Armada',buttons[1]],['👤 Личный кабинет',buttons[1]],['💬 Поддержка',buttons[4]],['Нужна Помощь',buttons[4]],['Есть вопросы или нужна помощь?',buttons[4]]]){
      sent.length=0;await deliver(text);assert.equal(sent.length,1);assert.deepEqual(sent[0].reply_markup.inline_keyboard,[[button]]);
    }
    for(const text of ['Главное меню',' главное МЕНЮ ','🏠 Главное меню','МЕНЮ','/learn','/help']){sent.length=0;await deliver(text);assert.deepEqual(sent,start);}
    sent.length=0;await deliver('МЕНЮ другое');await deliver('Главное меню другое');assert.equal(sent.length,0);
    for(const text of [...labels,'Инструкции','Buy Crypto']){await deliver(text,'group');assert.equal(sent.length,0);}
    await deliver('/start admin');assert.ok(sent[0].reply_markup.inline_keyboard[0][0].web_app.url.endsWith('#/admin'));
  }finally{globalThis.fetch=originalFetch;env.DB.close()}
});

test('instructions submenu opens six sections, keeps unfinished guides honest and validates private callbacks',async()=>{
  const env=environment(),originalFetch=globalThis.fetch,calls=[];
  globalThis.fetch=async(url,options)=>{calls.push({method:url.split('/').at(-1),body:JSON.parse(options.body)});return Response.json({ok:true,result:{message_id:1}})};
  let id=700;
  const deliver=body=>worker.fetch(new Request('https://worker.example/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':env.WEBHOOK_SECRET},body:JSON.stringify({update_id:id++,...body})}),env);
  const text=value=>({message:{text:value,from:{id:51},chat:{id:51,type:'private'}}});
  const callback=(data,changes={})=>({callback_query:{id:'query-'+id,data,from:{id:51},message:{chat:{id:51,type:'private'}},...changes}});
  try{
    await deliver(text('📖 Инструкция'));assert.equal(calls.length,1);
    const menu=calls[0].body,buttons=menu.reply_markup.inline_keyboard.flat(),sections=buttons.slice(0,6);
    assert.deepEqual(sections.map(b=>b.text),['VPN','Биржи и кошельки','Покупка криптовалюты','Банки: что важно знать','Как общаться без VPN','Навигация по проекту']);
    assert.equal(sections[0].callback_data,'vpn:guide');assert.equal(buttons.at(-1).callback_data,'menu:main');
    for(const input of ['Инструкция','инструкции','/instructions']){calls.length=0;await deliver(text(input));assert.deepEqual(calls.map(c=>c.body),[menu]);}
    calls.length=0;await deliver(callback('menu:instructions'));assert.deepEqual(calls.map(c=>c.method),['answerCallbackQuery','sendMessage']);assert.deepEqual(calls[1].body,menu);
    for(const section of sections.slice(1).filter(s=>!['guide:communication','guide:exchanges','guide:banks','guide:crypto'].includes(s.callback_data))){
      calls.length=0;const update=callback(section.callback_data);assert.equal((await deliver(update)).status,200);
      assert.deepEqual(calls.map(c=>c.method),['answerCallbackQuery','sendMessage']);
      const guide=calls[1].body;assert.equal(guide.chat_id,51);assert.ok(guide.text.startsWith('<b>'+section.text+'</b>'));assert.ok(guide.text.includes('Материал готовится.'));
      assert.deepEqual(guide.reply_markup.inline_keyboard,[[{text:'← К инструкциям',callback_data:'menu:instructions'}]]);
      assert.ok(!JSON.stringify(guide).includes('bestchange'));
      calls.length=0;await deliver(text(section.text));assert.deepEqual(calls.map(c=>c.body),[guide]);
    }
    calls.length=0;await deliver(callback('menu:main'));assert.deepEqual(calls.map(c=>c.method),['answerCallbackQuery','sendMessage','sendMessage']);assert.equal(calls.at(-1).body.reply_markup.keyboard.flat().length,5);
    calls.length=0;
    for(const data of ['menu:instructions','menu:main',...sections.map(s=>s.callback_data)]){
      for(const changes of [{from:{id:52}},{from:{id:0}},{message:{chat:{id:-100111,type:'supergroup'}}},{message:undefined}])await deliver(callback(data,changes));
    }
    await deliver(callback('guide:unknown'));assert.equal(calls.length,0);
  }finally{globalThis.fetch=originalFetch;env.DB.close()}
});

test('crypto purchase guide opens from current and legacy buttons without duplicate or group replies',async()=>{
  const env=environment(),originalFetch=globalThis.fetch,calls=[];
  globalThis.fetch=async(url,options)=>{calls.push({method:url.split('/').at(-1),body:JSON.parse(options.body)});return Response.json({ok:true,result:{message_id:1}})};
  const deliver=body=>worker.fetch(new Request('https://worker.example/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':env.WEBHOOK_SECRET},body:JSON.stringify(body)}),env);
  const callback=(id,changes={})=>({update_id:id,callback_query:{id:'query-'+id,data:'guide:crypto',from:{id:51},message:{chat:{id:51,type:'private'}},...changes}});
  const message=(id,text,type='private')=>({update_id:id,message:{text,from:{id:51},chat:{id:type==='private'?51:-100111,type}}});
  try{
    assert.equal((await deliver(callback(970))).status,200);
    assert.deepEqual(calls.map(c=>c.method),['answerCallbackQuery','sendMessage']);
    assert.equal(calls[0].body.callback_query_id,'query-970');
    const guide=calls[1].body;
    assert.equal(guide.chat_id,51);assert.equal(guide.parse_mode,'HTML');
    assert.ok(guide.text.startsWith('<b>Покупка криптовалюты</b>'));
    for(const text of ['<b>1. Подготовьте адрес кошелька</b>','<b>6. Проверьте зачисление</b>','BestChange','TRC20','seed-фразу','<blockquote>'])assert.ok(guide.text.includes(text),text);
    assert.ok(!guide.text.includes('Материал готовится.'));assert.ok(guide.text.length<=4096);
    assert.deepEqual(guide.link_preview_options,{is_disabled:true});
    assert.deepEqual(guide.reply_markup.inline_keyboard,[[{text:'Открыть BestChange',url:'https://www.bestchange.net/visa-mastercard-rub-to-tether-trc20.html'}],[{text:'← К инструкциям',callback_data:'menu:instructions'}]]);
    await deliver(callback(970));assert.equal(calls.length,2,'a repeated update must not resend the guide');
    let id=971;
    for(const text of ['Покупка криптовалюты','Покупка крипты','Купить крипту','💳 Купить крипту','Buy Crypto',' buy CRYPTO ']){
      calls.length=0;await deliver(message(id++,text));assert.deepEqual(calls,[{method:'sendMessage',body:guide}]);
    }
    calls.length=0;
    await deliver(callback(id++,{data:'menu:instructions'}));
    assert.deepEqual(calls.map(c=>c.method),['answerCallbackQuery','sendMessage']);
    assert.ok(calls[1].body.reply_markup.inline_keyboard.flat().some(b=>b.callback_data==='guide:crypto'));
    calls.length=0;
    for(const type of ['group','supergroup'])await deliver(message(id++,'Покупка криптовалюты',type));
    for(const changes of [{from:{id:52}},{message:{chat:{id:-100111,type:'supergroup'}}},{message:undefined}])await deliver(callback(id++,changes));
    assert.equal(calls.length,0);
  }finally{globalThis.fetch=originalFetch;env.DB.close()}
});

test('communication guide sends the original Teams banner and caption together only in private chats',async()=>{
  const env=environment(),originalFetch=globalThis.fetch,sent=[];
  globalThis.fetch=async(url,options)=>{sent.push({method:url.split('/').at(-1),body:options.body instanceof FormData?options.body:JSON.parse(options.body),headers:options.headers});return Response.json({ok:true,result:{message_id:1}})};
  const deliver=body=>worker.fetch(new Request('https://worker.example/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':env.WEBHOOK_SECRET},body:JSON.stringify(body)}),env);
  const callback=(id,changes={})=>({update_id:id,callback_query:{id:'query-'+id,data:'guide:communication',from:{id:51},message:{chat:{id:51,type:'private'}},...changes}});
  const message=(id,type='private')=>({update_id:id,message:{text:'Как общаться без VPN',from:{id:51},chat:{id:type==='private'?51:-100111,type}}});
  try{
    assert.equal((await deliver(callback(800))).status,200);
    assert.deepEqual(sent.map(c=>c.method),['answerCallbackQuery','sendPhoto']);
    assert.equal(sent[0].body.callback_query_id,'query-800');
    const form=sent[1].body,caption=form.get('caption'),photo=form.get('photo');
    assert.equal(form.get('chat_id'),'51');assert.equal(sent[1].headers,undefined);
    assert.equal(form.get('parse_mode'),'HTML');assert.equal(photo.type,'image/png');assert.equal(photo.name,'teams.png');
    assert.equal(createHash('sha256').update(Buffer.from(await photo.arrayBuffer())).digest('hex'),'0395d34a9132ac5a6c9eea4071dcdfdae00aa1339f90e02d0d56fe1b4acfdf54');
    assert.ok(caption.length<=1024);
    assert.equal(caption,`<b>Как общаться без VPN · Microsoft Teams</b>

<blockquote>Перед началом отключите VPN. Регистрацию, установку и вход выполняйте без него.</blockquote>

<b>1. Создайте аккаунт Microsoft</b>
<a href="https://www.microsoft.com/ru-ru">Перейти на сайт Microsoft</a>

<b>2. Установите Teams</b>
<a href="https://play.google.com/store/apps/details?id=com.microsoft.teams">Скачать Teams для Android</a>

<b>3. Войдите в приложение</b>
Используйте созданный аккаунт Microsoft.`);
    assert.deepEqual(JSON.parse(form.get('reply_markup')),{inline_keyboard:[[{text:'← К инструкциям',callback_data:'menu:instructions'}]]});
    await deliver(callback(800));assert.equal(sent.length,2,'duplicate delivery does not send the guide twice');
    await deliver(message(801));assert.equal(sent.length,3);assert.equal(sent[2].method,'sendPhoto');assert.equal(sent[2].body.get('caption'),caption);
    for(const [id,type] of [[802,'group'],[803,'supergroup']])await deliver(message(id,type));
    await deliver(callback(804,{from:{id:52}}));
    await deliver(callback(805,{message:{chat:{id:-100111,type:'supergroup'}}}));
    await deliver(callback(806,{message:undefined}));assert.equal(sent.length,3);
  }finally{globalThis.fetch=originalFetch;env.DB.close()}
});

test('exchanges guide sends the original Bybit banner and full formatted instructions in one private message',async()=>{
  const env=environment(),originalFetch=globalThis.fetch,sent=[];
  globalThis.fetch=async(url,options)=>{sent.push({method:url.split('/').at(-1),body:options.body instanceof FormData?options.body:JSON.parse(options.body),headers:options.headers});return Response.json({ok:true,result:{message_id:1}})};
  const deliver=body=>worker.fetch(new Request('https://worker.example/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':env.WEBHOOK_SECRET},body:JSON.stringify(body)}),env);
  const callback=(id,changes={})=>({update_id:id,callback_query:{id:'query-'+id,data:'guide:exchanges',from:{id:51},message:{chat:{id:51,type:'private'}},...changes}});
  const message=(id,type='private')=>({update_id:id,message:{text:'Биржи и кошельки',from:{id:51},chat:{id:type==='private'?51:-100111,type}}});
  try{
    assert.equal((await deliver(callback(900))).status,200);
    assert.deepEqual(sent.map(c=>c.method),['answerCallbackQuery','sendPhoto']);
    const form=sent[1].body,caption=form.get('caption'),photo=form.get('photo');
    assert.equal(form.get('chat_id'),'51');assert.equal(sent[1].headers,undefined);
    assert.equal(photo.type,'image/png');assert.equal(photo.name,'bybit.png');
    assert.equal(createHash('sha256').update(Buffer.from(await photo.arrayBuffer())).digest('hex'),'5f45f88391cda25dccf086ccaf7fe89b1029e96bdfe468d41aae7a02bd1b9ca7');
    for(const text of ['<b>Bybit — краткая инструкция</b>','https://play.google.com/store/apps/details?id=com.bybit.app','<b>Standard</b> — основной уровень','<b>Advanced / Pro</b> — повышенные лимиты','Google Authenticator (2FA)','Покупка, продажа и хранение USDT, BTC, ETH','Пополнение, вывод, обмен и P2P','Торговля на Spot и Futures','Earn, Copy Trading и торговые боты','Сначала внесите небольшую сумму.','Установка → регистрация → KYC → 2FA → тестовое пополнение → основные операции.','href="https://vchange.io/"'])assert.ok(caption.includes(text),text);
    assert.ok(!/[\p{Extended_Pictographic}\u20E3]/u.test(caption));assert.ok(caption.includes('<blockquote expandable>'));
    assert.ok(caption.replace(/<[^>]*>/g,'').length<=1024,'complete formatted caption fits the Telegram limit');assert.equal(form.get('parse_mode'),'HTML');
    assert.deepEqual(JSON.parse(form.get('reply_markup')),{inline_keyboard:[[{text:'← К инструкциям',callback_data:'menu:instructions'}]]});
    await deliver(callback(900));assert.equal(sent.length,2,'duplicate update must not send twice');
    await deliver(message(901));assert.equal(sent.length,3);assert.equal(sent[2].method,'sendPhoto');assert.equal(sent[2].body.get('caption'),caption);
    for(const [id,type] of [[902,'group'],[903,'supergroup']])await deliver(message(id,type));
    await deliver(callback(904,{from:{id:52}}));
    await deliver(callback(905,{message:{chat:{id:-100111,type:'supergroup'}}}));
    await deliver(callback(906,{message:undefined}));assert.equal(sent.length,3);
  }finally{globalThis.fetch=originalFetch;env.DB.close()}
});

test('banks instruction delivers the reviewed PDF once, with private routing and back navigation',async()=>{
  const env=environment(),originalFetch=globalThis.fetch,sent=[];
  globalThis.fetch=async(url,options)=>{sent.push({method:url.split('/').at(-1),body:options.body instanceof FormData?options.body:JSON.parse(options.body),headers:options.headers});return Response.json({ok:true,result:{message_id:1}})};
  const deliver=body=>worker.fetch(new Request('https://worker.example/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':env.WEBHOOK_SECRET},body:JSON.stringify(body)}),env);
  const callback=(id,changes={})=>({update_id:id,callback_query:{id:'query-'+id,data:'guide:banks',from:{id:51},message:{chat:{id:51,type:'private'}},...changes}});
  const message=(id,text='Банки: что важно знать',type='private')=>({update_id:id,message:{text,from:{id:51},chat:{id:type==='private'?51:-100111,type}}});
  try{
    assert.equal((await deliver(callback(950))).status,200);
    assert.deepEqual(sent.map(c=>c.method),['answerCallbackQuery','sendDocument']);
    assert.equal(sent[0].body.callback_query_id,'query-950');
    const form=sent[1].body,document=form.get('document'),caption=form.get('caption');
    assert.equal(form.get('chat_id'),'51');assert.equal(sent[1].headers,undefined);
    assert.equal(form.get('parse_mode'),'HTML');assert.equal(document.type,'application/pdf');
    assert.equal(document.name,'P2P_bank_blocking_guide.pdf');assert.equal(document.size,153250);
    const bytes=Buffer.from(await document.arrayBuffer());
    assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
    assert.equal(createHash('sha256').update(bytes).digest('hex'),'860a803bf8676e9f591abd4ed2a089a5a9893732d70eae06c7a770b76f8a4659');
    assert.ok(caption.includes('<b>Банки: что важно знать</b>'));assert.ok(caption.length<=1024);
    assert.deepEqual(JSON.parse(form.get('reply_markup')),{inline_keyboard:[[{text:'← К инструкциям',callback_data:'menu:instructions'}]]});
    await deliver(callback(950));assert.equal(sent.length,2,'a repeated update must not resend the file');
    await deliver(message(951));await deliver(message(952,'Банки: что важно знать!'));
    assert.deepEqual(sent.slice(2).map(c=>c.method),['sendDocument','sendDocument']);
    for(const call of sent.slice(2))assert.equal(call.body.get('caption'),caption);
    for(const [id,type] of [[953,'group'],[954,'supergroup']])await deliver(message(id,undefined,type));
    await deliver(callback(955,{from:{id:52}}));
    await deliver(callback(956,{message:{chat:{id:-100111,type:'supergroup'}}}));
    await deliver(callback(957,{message:undefined}));assert.equal(sent.length,4);
  }finally{globalThis.fetch=originalFetch;env.DB.close()}
});

test('VPN button sends original photo album and formatted guide only for private verified callbacks',async()=>{
  const env=environment();env.VPN_CONFIG_URL='https://vpn.example/s/test-only-config';
  const originalFetch=globalThis.fetch,sent=[];
  globalThis.fetch=async(url,options)=>{sent.push({method:url.split('/').pop(),body:options.body instanceof FormData?options.body:JSON.parse(options.body),headers:options.headers});return Response.json({ok:true,result:{message_id:1}})};
  const message=(id,text)=>({update_id:id,message:{text,from:{id:51},chat:{id:51,type:'private'}}});
  const callback=(id,changes={})=>({update_id:id,callback_query:{id:'query-'+id,data:'vpn:guide',from:{id:51},message:{chat:{id:51,type:'private'}},...changes}});
  const deliver=(body,secret=env.WEBHOOK_SECRET)=>worker.fetch(new Request('https://worker.example/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':secret},body:JSON.stringify(body)}),env);
  try{
    await deliver(message(501,'Инструкция')); 
    assert.ok(sent[0].body.reply_markup.inline_keyboard.flat().some(b=>b.text==='VPN'&&b.callback_data==='vpn:guide'));
    sent.length=0;
    assert.equal((await deliver(callback(502),'wrong-secret')).status,401);assert.equal(sent.length,0);
    await deliver(callback(502));
    assert.deepEqual(sent.map(x=>x.method),['answerCallbackQuery','sendMediaGroup','sendMessage']);
    assert.equal(sent[0].body.callback_query_id,'query-502');
    const form=sent[1].body;
    assert.equal(form.get('chat_id'),'51');assert.equal(sent[1].headers,undefined);
    assert.deepEqual(JSON.parse(form.get('media')),[{type:'photo',media:'attach://photo0'},{type:'photo',media:'attach://photo1'}]);
    for(let i=0;i<2;i++){
      assert.equal(form.get('photo'+i).type,'image/png');
      assert.deepEqual(Buffer.from(await form.get('photo'+i).arrayBuffer()),Buffer.from(vpnImages[i],'base64'));
    }
    const guide=sent[2].body;assert.equal(guide.chat_id,51);assert.equal(guide.parse_mode,'HTML');
    assert.ok(guide.text.includes('<pre>'+env.VPN_CONFIG_URL+'</pre>'));assert.ok(guide.text.includes('<blockquote>'));assert.ok(guide.text.length<4096);
    assert.equal(guide.link_preview_options.is_disabled,true);
    await deliver(callback(502));assert.equal(sent.length,3);
    for(const body of [callback(503,{data:'unknown'}),callback(504,{message:{chat:{id:51,type:'group'}}}),callback(505,{from:{id:52}})])await deliver(body);
    assert.equal(sent.length,3);
    await deliver(message(506,'/vpn'));assert.deepEqual(sent.slice(3).map(x=>x.method),['sendMediaGroup','sendMessage']);
    const beforeKeyboard=sent.length;await deliver(message(508,'VPN'));assert.deepEqual(sent.slice(beforeKeyboard).map(x=>x.method),['sendMediaGroup','sendMessage']);assert.deepEqual(sent.at(-1).body,guide);
    const beforeGroup=sent.length;await deliver({update_id:509,message:{text:'VPN',from:{id:51},chat:{id:51,type:'group'}}});assert.equal(sent.length,beforeGroup);
    const beforeEmoji=sent.length;await deliver(message(510,'🌐 VPN'));assert.deepEqual(sent.slice(beforeEmoji).map(x=>x.method),['sendMediaGroup','sendMessage']);assert.deepEqual(sent.at(-1).body,guide);
    delete env.VPN_CONFIG_URL;await deliver(message(507,'/vpn'));
    assert.equal(sent.at(-1).method,'sendMessage');assert.ok(sent.at(-1).body.text.includes('VPN пока недоступен'));
    const config=await (await worker.fetch(new Request('https://worker.example/api/config'),env)).json();assert.ok(!JSON.stringify(config).includes('test-only-config'));
  }finally{globalThis.fetch=originalFetch;env.DB.close()}
});

test('admin login checks signed identity, rejects legacy access and pins the designated account',async()=>{
  const env=environment();try{
    await env.DB.prepare("INSERT INTO settings (key,value) VALUES ('admin_id','77')").run();env.ADMIN_IDS='77';
    const old=signed({user:{id:77,first_name:'Old admin',username:'GromovTeam'}});
    assert.equal((await worker.fetch(req('/api/admin/claim','POST',null,old),env)).status,403);
    assert.equal((await worker.fetch(req('/api/admin/learners','GET',null,old),env)).status,403);
    assert.equal((await worker.fetch(req('/api/admin/claim','POST',null,'fake'),env)).status,401);
    assert.equal((await worker.fetch(req('/api/admin/claim'),env)).status,405);
    assert.equal((await worker.fetch(req('/api/admin/claim','POST'),env)).status,200);
    assert.equal((await worker.fetch(req('/api/admin/claim','POST'),env)).status,200);
    const recycled=signed({user:{id:99,first_name:'Other',username:'ArmadaCommunitySUPPORT'}});
    assert.equal((await worker.fetch(req('/api/admin/claim','POST',null,recycled),env)).status,403);
    assert.equal((await worker.fetch(req('/api/admin/learners','GET',null,recycled),env)).status,403);
    const renamed=signed({user:{id:12345,first_name:'Admin',username:'newname'}});
    assert.equal((await worker.fetch(req('/api/admin/stats','GET',null,renamed),env)).status,200);
  }finally{env.DB.close()}
});
test('additional admins claim independent numeric IDs, preserve existing access and can be revoked',async()=>{
  const env=environment();env.ADDITIONAL_ADMIN_USERNAMES=' @GromovTeam, gromovteam, ';
  const gromov=signed({user:{id:77,first_name:'Second admin',username:'GromovTeam'}});
  const recycled=signed({user:{id:88,first_name:'Other',username:'GromovTeam'}});
  const renamed=signed({user:{id:77,first_name:'Second admin',username:'newname'}});
  try{
    await worker.fetch(req('/api/admin/claim','POST'),env);
    assert.equal((await worker.fetch(req('/api/admin/stats','GET',null,gromov),env)).status,403);
    assert.equal((await (await worker.fetch(req('/api/me','GET',null,gromov),env)).json()).isAdmin,true);
    assert.equal(await env.DB.prepare("SELECT value FROM settings WHERE key='admin_id:gromovteam'").first().then(x=>x.value),'77');
    assert.equal(await env.DB.prepare("SELECT value FROM settings WHERE key='admin_id:armadacommunitysupport'").first().then(x=>x.value),'12345');
    assert.equal((await worker.fetch(req('/api/admin/stats','GET',null,gromov),env)).status,200);
    assert.equal((await worker.fetch(req('/api/admin/stats'),env)).status,200);
    assert.equal((await worker.fetch(req('/api/admin/claim','POST',null,recycled),env)).status,403);
    assert.equal((await worker.fetch(req('/api/admin/stats','GET',null,recycled),env)).status,403);
    assert.equal((await worker.fetch(req('/api/admin/stats','GET',null,renamed),env)).status,200);
    env.ADDITIONAL_ADMIN_USERNAMES='';
    assert.equal((await worker.fetch(req('/api/admin/claim','POST',null,gromov),env)).status,403);
    assert.equal((await worker.fetch(req('/api/admin/stats','GET',null,renamed),env)).status,403);
    assert.equal((await worker.fetch(req('/api/admin/stats'),env)).status,200);
  }finally{env.DB.close()}
});

test('admin sees isolated learner progress, aggregate totals, bounded pages and literal search',async()=>{
  const env=environment();try{
    await worker.fetch(req('/api/admin/claim','POST'),env);
    for(let i=1;i<=21;i++){
      const auth=signed({user:{id:i,first_name:'Learner '+i,username:'student_'+i}});
      assert.equal((await worker.fetch(req('/api/progress','PUT',{completed:i===1?['ecosystem-1','ecosystem-2']:[],passed:i===1?['ecosystem']:[]},auth),env)).status,200);
    }
    const stats=await (await worker.fetch(req('/api/admin/stats'),env)).json();assert.deepEqual(stats,{users:22,lessons:2,quizzes:1});
    const first=await (await worker.fetch(req('/api/admin/learners'),env)).json();assert.equal(first.learners.length,20);assert.equal(first.total,22);
    const second=await (await worker.fetch(req('/api/admin/learners?offset=20'),env)).json();assert.equal(second.learners.length,2);assert.equal(new Set([...first.learners,...second.learners].map(u=>u.id)).size,22);
    const result=await (await worker.fetch(req('/api/admin/learners?q=%40STUDENT_1'),env)).json();const learner=result.learners.find(u=>u.id===1);assert.deepEqual(new Set(learner.progress.completed),new Set(['ecosystem-1','ecosystem-2']));assert.deepEqual(learner.progress.passed,['ecosystem']);assert.ok(learner.last_seen>0);
    assert.equal((await (await worker.fetch(req('/api/admin/learners?q=%25'),env)).json()).total,0);
    assert.equal((await worker.fetch(req('/api/admin/learners?offset=-1'),env)).status,400);
    assert.equal((await worker.fetch(req('/api/admin/learners?offset=NaN'),env)).status,400);
    const outsider=signed({user:{id:1,first_name:'Learner'}});assert.equal((await worker.fetch(req('/api/admin/learners','GET',null,outsider),env)).status,403);
  }finally{env.DB.close()}
});

const sampleEvent=(overrides={})=>({title:'Встреча сообщества',description:'Обсудим обучение',format:'online',startsAt:'2030-01-20T15:00:00.000Z',location:'',joinUrl:'https://t.me/armada_meeting',published:false,...overrides});
test('event cards escape untrusted text and management view is empty for non-admins',async()=>{
  const {eventCard}=await import('../public/events.js');const {adminView}=await import('../public/admin.js');
  const html=eventCard(sampleEvent({title:'<img src=x onerror=alert(1)>',description:'<script>bad()</script>',location:'<svg/onload=bad()>',joinUrl:'javascript:bad()'}));
  assert.ok(html.includes('&lt;img'));assert.ok(!html.includes('<script>'));assert.ok(!html.includes('href="javascript:'));assert.equal(adminView({isAdmin:false}),'');
});
const publicRequest=path=>new Request('https://worker.example'+path);

test('all editable defaults validate, preserve course ids and escape authored markup',()=>{
  const refs=JSON.parse(readFileSync(new URL('../public/reference.json',import.meta.url),'utf8'));
  for(const entry of contentCatalog)assert.doesNotThrow(()=>validateContent(entry.key,defaultContent(entry.key,refs)),entry.key);
  const lesson=validateContent('lesson:ecosystem-1',{...defaultContent('lesson:ecosystem-1'),title:'<img onerror=bad()>',body:'<script>bad()</script>',media:[{type:'video',url:'https://youtu.be/abcdefghijk',caption:'<b>caption</b>'}]});
  const html=contentHTML(lesson);assert.ok(!html.includes('<script>'));assert.ok(html.includes('youtube-nocookie.com/embed/abcdefghijk'));assert.ok(html.includes('&lt;b&gt;'));
  assert.throws(()=>validateContent('lesson:ecosystem-1',{...lesson,media:[{type:'image',url:'javascript:bad()',caption:''}]}));
  assert.throws(()=>validateContent('quiz:ecosystem',{questions:[{text:'?',options:['A','B'],correct:2,explanation:''}]}));
  const updated=applyCurriculum({'lesson:ecosystem-1':lesson,'quiz:ecosystem':{questions:[modules[0].quiz[0]]}});
  assert.equal(updated[0].lessons[0].id,'ecosystem-1');assert.equal(updated[0].quiz.length,1);assert.equal(modules[0].quiz.length,2);
});

test('content drafts are private; publishing, restoring and stale write rejection retain progress',async()=>{
  const env=environment();const key='lesson:ecosystem-1';const path='/api/admin/content';
  try{
    const member=signed({user:{id:99,first_name:'Member'}});
    assert.equal((await worker.fetch(publicRequest(path+'?key='+key),env)).status,401);
    assert.equal((await worker.fetch(req(path+'?key='+key,'GET',null,member),env)).status,403);
    await worker.fetch(req('/api/me'),env);
    await worker.fetch(req('/api/progress','PUT',{completed:['ecosystem-1'],passed:['ecosystem']}),env);
    const initial=await (await worker.fetch(req(path+'?key='+key),env)).json();assert.equal(initial.version,null);
    const data={...defaultContent(key),body:'Новый текст'};
    const save=async(action,version,body=data)=>worker.fetch(req(path,'PUT',{key,action,version,data:body}),env);
    const draftResponse=await save('save',null);assert.equal(draftResponse.status,200);const draft=await draftResponse.json();
    let listing=await (await worker.fetch(publicRequest('/api/content'),env)).json();assert.deepEqual(listing,{documents:{}});
    assert.equal((await save('publish',null)).status,409);
    const pub=await (await save('publish',draft.version)).json();assert.equal(pub.published.body,'Новый текст');
    const next={...data,body:'Следующая публикация'};
    const pub2=await (await save('publish',pub.version,next)).json();assert.equal(pub2.previous.body,data.body);
    const pending=await (await save('save',pub2.version,{...data,body:'Секретный черновик'})).json();
    listing=await (await worker.fetch(publicRequest('/api/content'),env)).json();assert.equal(listing.documents[key].body,next.body);assert.ok(!JSON.stringify(listing).includes('Секретный'));
    const restored=await (await save('restore',pending.version)).json();assert.equal(restored.published.body,data.body);
    const responses=await Promise.all([save('save',restored.version),save('save',restored.version)]);assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
    const me=await (await worker.fetch(req('/api/me'),env)).json();assert.deepEqual(me.progress,{completed:['ecosystem-1'],passed:['ecosystem']});
    assert.equal((await worker.fetch(req(path,'PUT',{key,action:'publish',version:restored.version,data},member),env)).status,403);
    assert.equal((await worker.fetch(req(path+'?key=admin_id:armadacommunitysupport'),env)).status,404);
    assert.equal((await worker.fetch(req(path,'PUT',{key:'page:home',action:'publish',version:null,data:{title:''}}),env)).status,400);
    const tooBig=new Request('https://worker.example'+path,{method:'PUT',headers:{Authorization:'tma '+signed()},body:'x'.repeat(131073)});assert.equal((await worker.fetch(tooBig,env)).status,413);
  }finally{env.DB.close()}
});

test('media uploads require admin, enforce size and format and serve immutable bytes',async()=>{
  const env=environment();
  try{
    const upload=(bytes,type,auth=signed())=>new Request('https://worker.example/api/admin/media',{method:'POST',headers:{Authorization:'tma '+auth,'Content-Type':type},body:bytes});
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
    assert.equal((await worker.fetch(upload(png,'image/png'),env)).status,403);
    await worker.fetch(req('/api/me'),env);
    assert.equal((await worker.fetch(upload('<svg/>','image/svg+xml'),env)).status,400);
    assert.equal((await worker.fetch(upload('<html>bad</html>','image/png'),env)).status,400);
    assert.equal((await worker.fetch(upload(new Uint8Array(409601),'image/png'),env)).status,413);
    const uploaded=await worker.fetch(upload(png,'image/png'),env);assert.equal(uploaded.status,200);const {url}=await uploaded.json();
    const response=await worker.fetch(new Request(url),env);assert.equal(response.status,200);assert.equal(response.headers.get('Content-Type'),'image/png');assert.ok(response.headers.get('Cache-Control').includes('immutable'));assert.deepEqual(Buffer.from(await response.arrayBuffer()),png);
    assert.deepEqual(await (await worker.fetch(publicRequest('/api/content'),env)).json(),{documents:{}});
  }finally{env.DB.close()}
});
test('ordinary Telegram login grants management only to the pinned support account',async()=>{
  const env=environment();try{
    const member=signed({user:{id:99,first_name:'Member',username:'member'}});
    assert.equal((await (await worker.fetch(req('/api/me','GET',null,member),env)).json()).isAdmin,false);
    assert.equal((await (await worker.fetch(req('/api/me'),env)).json()).isAdmin,true);
    const copy=signed({user:{id:88,first_name:'Copy',username:'ArmadaCommunitySUPPORT'}});
    assert.equal((await (await worker.fetch(req('/api/me','GET',null,copy),env)).json()).isAdmin,false);
  }finally{env.DB.close()}
});
test('registration link is public, editable only by admin and rejects unsafe URLs',async()=>{
  const env=environment();try{
    assert.equal((await (await worker.fetch(publicRequest('/api/config'),env)).json()).registrationUrl,'https://app.pulse-platform.io/register?ref=PLS44ED01DA');
    const member=signed({user:{id:99,first_name:'Member'}});
    assert.equal((await worker.fetch(req('/api/admin/settings','PUT',{registrationUrl:'https://example.com'},member),env)).status,403);
    await worker.fetch(req('/api/me'),env);
    for(const registrationUrl of ['javascript:alert(1)','http://example.com','https://user:pass@example.com',''])assert.equal((await worker.fetch(req('/api/admin/settings','PUT',{registrationUrl}),env)).status,400);
    const registrationUrl='https://app.pulse-platform.io/register?ref=NEW123';
    assert.equal((await worker.fetch(req('/api/admin/settings','PUT',{registrationUrl}),env)).status,200);
    assert.equal((await (await worker.fetch(publicRequest('/api/config'),env)).json()).registrationUrl,registrationUrl);
  }finally{env.DB.close()}
});
test('events support draft, publish, update and unpublish with admin-only writes',async()=>{
  const env=environment();try{
    const member=signed({user:{id:99,first_name:'Member'}});
    assert.equal((await worker.fetch(req('/api/admin/events','POST',sampleEvent(),member),env)).status,403);
    assert.equal((await worker.fetch(req('/api/admin/events','POST',sampleEvent(),'fake'),env)).status,401);
    await worker.fetch(req('/api/me'),env);
    const created=await worker.fetch(req('/api/admin/events','POST',sampleEvent()),env);assert.equal(created.status,201);const {event}=await created.json();
    assert.equal((await (await worker.fetch(publicRequest('/api/events'),env)).json()).total,0);
    assert.equal((await (await worker.fetch(req('/api/admin/events'),env)).json()).events[0].published,false);
    const published=sampleEvent({published:true,title:'Открытая встреча'});
    assert.equal((await worker.fetch(req('/api/admin/events/'+event.id,'PUT',published,member),env)).status,403);
    assert.equal((await worker.fetch(req('/api/admin/events/'+event.id,'PUT',published),env)).status,200);
    let listing=await (await worker.fetch(publicRequest('/api/events'),env)).json();assert.equal(listing.total,1);assert.equal(listing.events[0].title,'Открытая встреча');
    const offline=sampleEvent({format:'offline',location:'Москва, ул. Тестовая, 1',joinUrl:'',published:true});
    assert.equal((await worker.fetch(req('/api/admin/events','POST',offline),env)).status,201);
    assert.equal((await (await worker.fetch(publicRequest('/api/events?format=offline'),env)).json()).total,1);
    await worker.fetch(req('/api/admin/events/'+event.id,'PUT',sampleEvent()),env);
    assert.equal((await (await worker.fetch(publicRequest('/api/events?format=online'),env)).json()).total,0);
    assert.equal((await worker.fetch(req('/api/admin/events/00000000-0000-0000-0000-000000000000','PUT',published),env)).status,404);
    assert.equal((await worker.fetch(req('/api/admin/events','GET',null,member),env)).status,403);
  }finally{env.DB.close()}
});
test('event validation and paging reject malformed input and never leak drafts',async()=>{
  const env=environment();try{
    await worker.fetch(req('/api/me'),env);
    for(const bad of [{title:''},{title:'x'.repeat(121)},{format:'other'},{startsAt:'tomorrow'},{startsAt:'2030-02-30T12:00:00.000Z'},{joinUrl:'javascript:alert(1)'},{joinUrl:''},{format:'offline',location:''},{published:'yes'}])assert.equal((await worker.fetch(req('/api/admin/events','POST',sampleEvent(bad)),env)).status,400);
    for(let i=0;i<22;i++)await worker.fetch(req('/api/admin/events','POST',sampleEvent({title:'Event '+i,published:true})),env);
    await worker.fetch(req('/api/admin/events','POST',sampleEvent({title:'Private draft'})),env);
    const first=await (await worker.fetch(publicRequest('/api/events'),env)).json(),second=await (await worker.fetch(publicRequest('/api/events?offset=20'),env)).json();
    assert.equal(first.total,22);assert.equal(first.events.length,20);assert.equal(second.events.length,2);assert.equal(new Set([...first.events,...second.events].map(e=>e.id)).size,22);
    for(const query of ['offset=-1','offset=bad','format=unknown'])assert.equal((await worker.fetch(publicRequest('/api/events?'+query),env)).status,400);
  }finally{env.DB.close()}
});

// Notifications run with an isolated database and fake Telegram responses only.
import { configureNotifications, runEventReminders, notificationStatus, eventMessage, saveEvent } from '../server/events.mjs';
async function notificationFixture(){
  const env=environment();
  await env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?)').bind('events:target',JSON.stringify({id:'-100111',title:'Test group'})).run();
  const clock=Date.parse('2030-01-01T10:00:00Z');
  const event=await saveEvent(env,{title:'Test <b>event</b>',description:'Description',format:'online',startsAt:new Date(clock+2*3600000).toISOString(),location:'',joinUrl:'https://example.com/join',published:true});
  return {env,clock,event};
}
test('event announcements require explicit action, verified admin and connected group',async()=>{
  const {env,event}=await notificationFixture();const fetchBefore=globalThis.fetch;let sends=0;
  globalThis.fetch=async()=>{sends++;return Response.json({ok:true,result:{message_id:123}})};
  try{
    const path='/api/admin/events/'+event.id+'/notifications';
    const member=signed({user:{id:99,first_name:'Member'}});
    assert.equal((await worker.fetch(req(path,'GET',null,member),env)).status,403);
    assert.equal((await worker.fetch(req(path,'POST',{action:'announce',minutes:[]},member),env)).status,403);
    assert.equal(sends,0);
    await worker.fetch(req('/api/me'),env);
    assert.equal((await worker.fetch(req(path),env)).status,200);
    await worker.fetch(req('/api/admin/events/'+event.id,'PUT',{...event,title:'Updated'}),env);
    assert.equal(sends,0);
    assert.equal((await worker.fetch(req(path,'POST',{action:'announce',minutes:[60,30,15,0]}),env)).status,200);
    assert.equal(sends,1);
    await worker.fetch(req(path,'POST',{action:'announce',minutes:[60,30,15,0]}),env);
    assert.equal(sends,1);
    const publicResponse=await(await worker.fetch(req('/api/events'),env)).json();
    assert.ok(!JSON.stringify(publicResponse).includes('-100111'));
    await env.DB.prepare("DELETE FROM settings WHERE key='events:target'").run();
    assert.equal((await worker.fetch(req(path,'POST',{action:'schedule',minutes:[15]}),env)).status,409);
  }finally{globalThis.fetch=fetchBefore;env.DB.close()}
});
test('reminders accept custom intervals, send once when due and announce live at start',async()=>{
  const {env,event,clock}=await notificationFixture();const sent=[];const telegram=async(_,method,body)=>{if(method==='deleteMessages')return true;sent.push(body);return {message_id:sent.length}};
  try{
    await configureNotifications(env,event.id,{action:'schedule',minutes:[60,30,15,0,7,7]},telegram,clock);
    assert.equal(sent.length,0);
    const before=await notificationStatus(env,event.id);assert.equal(before.deliveries.length,5);
    await runEventReminders(env,telegram,clock+3599000);assert.equal(sent.length,0);
    await Promise.all([runEventReminders(env,telegram,clock+3600000),runEventReminders(env,telegram,clock+3600000)]);
    assert.equal(sent.length,1);assert.match(sent[0].text,/60 мин/);
    for(const minute of [30,15,7,0])await runEventReminders(env,telegram,Date.parse(event.startsAt)-minute*60000);
    assert.equal(sent.length,5);assert.match(sent[4].text,/Мы в эфире/);assert.equal(sent[4].reply_markup.inline_keyboard[0][0].url,event.joinUrl);
    assert.ok(sent.every(body=>!body.ephemeral_message_parameters),'scheduled event reminders stay public');
    await configureNotifications(env,event.id,{action:'schedule',minutes:[60,30,15,0,7]},telegram,clock);
    await runEventReminders(env,telegram,Date.parse(event.startsAt));assert.equal(sent.length,5);
    for(const minutes of [[-1],[0.5],[10081],['15'],Array.from({length:9},(_,i)=>i),null])await assert.rejects(configureNotifications(env,event.id,{action:'schedule',minutes},telegram,clock));
  }finally{env.DB.close()}
});
test('cancel, reschedule and unpublish suppress pending reminders; missed times do not flood chat',async()=>{
  const {env,event,clock}=await notificationFixture();let sends=0;const telegram=async()=>{sends++;return {message_id:sends}};
  try{
    await configureNotifications(env,event.id,{action:'schedule',minutes:[60,0]},telegram,clock);
    await configureNotifications(env,event.id,{action:'cancel'},telegram,clock);
    await runEventReminders(env,telegram,clock+3600000);assert.equal(sends,0);
    await configureNotifications(env,event.id,{action:'schedule',minutes:[60,0]},telegram,clock);
    await saveEvent(env,{...event,startsAt:new Date(clock+3*3600000).toISOString()},event.id);
    await runEventReminders(env,telegram,clock+3600000);assert.equal(sends,0);
    await configureNotifications(env,event.id,{action:'schedule',minutes:[60,0]},telegram,clock);
    await saveEvent(env,{...event,published:false},event.id);
    await runEventReminders(env,telegram,clock+2*3600000);assert.equal(sends,0);
    await assert.rejects(configureNotifications(env,event.id,{action:'announce',minutes:[]},telegram,clock));
    await saveEvent(env,event,event.id);
    await configureNotifications(env,event.id,{action:'schedule',minutes:[60,0]},telegram,clock+90*60000);
    assert.equal((await notificationStatus(env,event.id)).deliveries.filter(d=>d.status==='pending').length,1);
    await runEventReminders(env,telegram,clock+3*3600000);assert.equal(sends,0);
    assert.ok((await notificationStatus(env,event.id)).deliveries.some(d=>d.status==='expired'));
  }finally{env.DB.close()}
});
test('ambiguous delivery never auto-retries; explicit Telegram rejection may be retried',async()=>{
  const {env,event,clock}=await notificationFixture();let attempts=0;
  const uncertain=async()=>{attempts++;throw new Error('timeout')};
  try{
    await configureNotifications(env,event.id,{action:'announce',minutes:[]},uncertain,clock);
    await configureNotifications(env,event.id,{action:'announce',minutes:[]},uncertain,clock);
    assert.equal(attempts,1);assert.equal((await notificationStatus(env,event.id)).deliveries[0].status,'unknown');
    const other=await saveEvent(env,{...event,title:'Second event'});
    const rejected=async()=>{attempts++;throw Object.assign(new Error('Forbidden'),{telegramRejected:true})};
    await configureNotifications(env,other.id,{action:'announce',minutes:[]},rejected,clock);
    assert.equal((await notificationStatus(env,other.id)).deliveries[0].status,'failed');
    await configureNotifications(env,other.id,{action:'announce',minutes:[]},async()=>({message_id:7}),clock);
    assert.equal((await notificationStatus(env,other.id)).deliveries[0].status,'sent');
  }finally{env.DB.close()}
});
test('group connection accepts only pinned admins in groups and cannot be overwritten elsewhere',async()=>{
  const env=environment(),fetchBefore=globalThis.fetch;let sent=0,update=100;
  globalThis.fetch=async url=>Response.json({ok:true,result:url.endsWith('/getMe')?{id:123}:url.endsWith('/getChatMember')?{status:'member'}:{message_id:++sent}});
  const invoke=(id,chat=-100222,extra={})=>worker.fetch(new Request('https://worker.example/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':env.WEBHOOK_SECRET},body:JSON.stringify({update_id:update++,message:{chat:{id:chat,type:'supergroup',title:'Test'},from:{id,username:'ArmadaCommunitySUPPORT'},text:'/connectevents@armadacommunityhub_bot',...extra}})}),env);
  try{
    await invoke(77);assert.equal(sent,0);
    await worker.fetch(req('/api/me'),env);
    await invoke(12345,-100222,{sender_chat:{id:-100222}});assert.equal(sent,0);
    await invoke(12345);assert.equal(sent,1);
    await invoke(12345,-100333);
    const target=JSON.parse((await env.DB.prepare("SELECT value FROM settings WHERE key='events:target'").first()).value);
    assert.equal(target.id,'-100222');
  }finally{globalThis.fetch=fetchBefore;env.DB.close()}
});
test('event messages preserve literal text and remain below Telegram size limit',()=>{
  const event={title:'😀 <script>Test</script>',description:'😀'.repeat(2000),startsAt:'2030-01-01T12:00:00Z',joinUrl:'https://example.com'};
  const msg=eventMessage(event,'announcement',0);assert.equal(msg.parse_mode,undefined);assert.ok(msg.text.length<4096);assert.match(msg.text,/<script>Test<\/script>/);
  assert.deepEqual(msg.entities.map(e=>({type:e.type,value:msg.text.slice(e.offset,e.offset+e.length)})),[{type:'bold',value:'Онлайн-мероприятие · Armada Community'},{type:'bold',value:event.title},{type:'blockquote',value:'Начало: 1 января 2030 г. в 15:00 МСК'}]);
});

test('reminders use independently editable text per interval including custom and live',async()=>{
  const {env,event,clock}=await notificationFixture(),sent=[];
  const telegram=async(_,method,body)=>{if(method==='deleteMessages')return true;sent.push(body);return {message_id:sent.length}};
  const texts={'60':'Через час начинаем!','30':'Через полчаса — подготовьте вопросы.','15':'До встречи 15 минут.','0':'Мы уже онлайн, присоединяйтесь!','7':'За семь минут — отдельный текст.'};
  try{
    await configureNotifications(env,event.id,{action:'schedule',minutes:[60,30,15,7,0],texts},telegram,clock);
    assert.deepEqual((await notificationStatus(env,event.id)).texts,texts);
    for(const minute of [60,30,15,7,0])await runEventReminders(env,telegram,Date.parse(event.startsAt)-minute*60000);
    assert.equal(sent.length,5);
    for(const [i,n] of [60,30,15,7,0].entries()){
      assert.ok(sent[i].text.includes(texts[n]));assert.ok(!sent[i].text.includes(event.description));
      assert.equal(sent[i].reply_markup.inline_keyboard[0][0].url,event.joinUrl);
      assert.equal(sent[i].parse_mode,undefined);
    }
    assert.ok(eventMessage(event,'announcement',0,texts).text.includes(event.description));
  }finally{env.DB.close()}
});
test('saving reminder texts alone preserves cancelled schedules, other events and old clients',async()=>{
  const {env,event,clock}=await notificationFixture();let sends=0;const telegram=async()=>{sends++;return {message_id:sends}};
  try{
    await configureNotifications(env,event.id,{action:'schedule',minutes:[60,0]},telegram,clock);
    await configureNotifications(env,event.id,{action:'cancel'},telegram,clock);
    const before=(await notificationStatus(env,event.id)).deliveries;
    await configureNotifications(env,event.id,{action:'texts',texts:{'60':'Новый текст','0':'Эфир начался'}},telegram,clock);
    assert.deepEqual((await notificationStatus(env,event.id)).deliveries,before);assert.equal(sends,0);
    const other=await saveEvent(env,{...event,title:'Other'});assert.deepEqual((await notificationStatus(env,other.id)).texts,{});
    await configureNotifications(env,event.id,{action:'schedule',minutes:[60,0]},telegram,clock);
    assert.equal((await notificationStatus(env,event.id)).texts['60'],'Новый текст');
    await configureNotifications(env,event.id,{action:'texts',texts:{'60':'Обновили перед отправкой','0':''}},telegram,clock);
    let last;
    const capture=async(_,method,body)=>{last=body;return {message_id:7}};
    await runEventReminders(env,capture,clock+3600000);assert.match(last.text,/Обновили перед отправкой/);
    await runEventReminders(env,capture,Date.parse(event.startsAt));assert.ok(last.text.includes(event.description));
  }finally{env.DB.close()}
});
test('reminder text API validates payloads, allows long Cyrillic text and rejects non-admin writes',async()=>{
  const {env,event}=await notificationFixture();
  try{
    const path='/api/admin/events/'+event.id+'/notifications';
    const member=signed({user:{id:99,first_name:'Member'}});
    assert.equal((await worker.fetch(req(path,'POST',{action:'texts',texts:{'60':'Spoof'}},member),env)).status,403);
    await worker.fetch(req('/api/me'),env);
    for(const texts of [null,[],{'60':42},{'15':'x'.repeat(2001)},{'10081':'x'},{'01':'x'},JSON.parse('{"__proto__":"x"}'),Object.fromEntries(Array.from({length:13},(_,i)=>[i,'x']))]){
      assert.equal((await worker.fetch(req(path,'POST',{action:'texts',texts}),env)).status,400);
    }
    const texts={'60':'Я'.repeat(2000),'30':'Ж'.repeat(2000),'15':'<script>alert(1)</script>','0':'Присоединяйтесь'};
    assert.equal((await worker.fetch(req(path,'POST',{action:'texts',texts}),env)).status,200);
    assert.deepEqual((await notificationStatus(env,event.id)).texts,texts);
    assert.ok(eventMessage(event,'reminder',60,texts).text.length<4096);
    const response=await(await worker.fetch(req('/api/events'),env)).json();assert.ok(!JSON.stringify(response).includes('alert(1)'));
  }finally{env.DB.close()}
});

test('groups ignore user commands and old callback menus, including pinned admins',async()=>{
  const env=environment(),before=globalThis.fetch;let calls=0,id=7000;
  globalThis.fetch=async()=>{calls++;return Response.json({ok:true,result:true})};
  const deliver=body=>worker.fetch(new Request('https://worker.example/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':env.WEBHOOK_SECRET},body:JSON.stringify({update_id:++id,...body})}),env);
  try{
    await worker.fetch(req('/api/me'),env);
    for(const type of ['group','supergroup'])for(const user of [51,12345]){
      const chat={id:-100111,type};
      for(const text of ['/start','/learn','/vpn','/help','/id','/admin','/claimadmin','/start@armadacommunityhub_bot','/learn@armadacommunityhub_bot','/vpn@armadacommunityhub_bot','/help@armadacommunityhub_bot','/id@armadacommunityhub_bot','🏠 Главное меню','VPN']){
        for(const extra of [{message_id:15},{message_id:0,ephemeral_message_id:19}])assert.equal((await deliver({message:{chat,from:{id:user},text,...extra}})).status,200);
      }
      for(const data of ['group:menu','group:vpn','group:crypto','vpn:guide'])assert.equal((await deliver({callback_query:{id:'query-'+id,data,from:{id:user},message:{chat}}})).status,200);
    }
    assert.equal(calls,0,'no replies, callback answers, deletions or VPN delivery in groups');
  }finally{globalThis.fetch=before;env.DB.close()}
});

test('group privacy ignores discussion, other bots, anonymous senders and mismatched private callbacks',async()=>{
  const env=environment(),before=globalThis.fetch;let calls=0,id=8000;
  globalThis.fetch=async()=>{calls++;return Response.json({ok:true,result:true})};
  const base={chat:{id:-100111,type:'supergroup'},from:{id:51},text:'/start',ephemeral_message_id:5};
  const deliver=body=>worker.fetch(new Request('https://worker.example/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':env.WEBHOOK_SECRET},body:JSON.stringify({update_id:++id,...body})}),env);
  try{
    for(const changes of [{text:'/start@another_bot'},{text:'Привет всем'},{text:'VPN'},{text:'/admin'},{sender_chat:{id:-100111}},{from:{id:51,is_bot:true}},{from:{id:0}},{chat:{id:51,type:'group'}}])await deliver({message:{...base,...changes}});
    for(const changes of [{data:'unknown'},{data:'constructor'},{message:{chat:base.chat,receiver_user:{id:52}}}])await deliver({callback_query:{id:'query',data:'group:vpn',from:{id:51},message:{chat:base.chat},...changes}});
    assert.equal(calls,0);
  }finally{globalThis.fetch=before;env.DB.close()}
});

test('rejected administrator group confirmation never falls back to public delivery',async()=>{
  const env=environment(),before=globalThis.fetch,sent=[];
  globalThis.fetch=async(url,options)=>{const method=url.split('/').at(-1);sent.push({method,body:JSON.parse(options.body)});if(method==='getMe')return Response.json({ok:true,result:{id:123}});if(method==='getChatMember')return Response.json({ok:true,result:{status:'member'}});return Response.json({ok:false,error_code:400},{status:400})};
  const body={update_id:9000,message:{message_id:15,chat:{id:-100111,type:'supergroup'},from:{id:12345},text:'/connectevents@armadacommunityhub_bot'}};
  const deliver=()=>worker.fetch(new Request('https://worker.example/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':env.WEBHOOK_SECRET},body:JSON.stringify(body)}),env);
  try{
    await worker.fetch(req('/api/me'),env);
    assert.equal((await deliver()).status,200);
    assert.deepEqual(sent.map(s=>s.method),['deleteMessage','getMe','getChatMember','sendMessage']);
    assert.deepEqual(sent.at(-1).body.ephemeral_message_parameters,{receiver_user_id:12345});
    await deliver();assert.equal(sent.length,4,'permanent rejection does not trigger repeated replies');
  }finally{globalThis.fetch=before;env.DB.close()}
});
