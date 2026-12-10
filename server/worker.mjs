import { roleFor, permissions } from './management.mjs';
import { managementAPI } from './management-api.mjs';
import { sendManagedGuide } from './guide-content.mjs';
import { validateInitData, secureEqual } from './auth.mjs';
import { modules } from '../public/curriculum.js';
import { cleanProgress } from '../public/lib.js';
import { DEFAULT_REGISTRATION_URL, externalURL, validateEvent } from '../public/community-data.js';
import { listEvents, saveEvent, bindNotificationGroup, notificationTarget, notificationStatus, configureNotifications, runEventReminders } from './events.mjs';
import { publishedContent, editContent, uploadMedia, readMedia, boundedBody } from './content.mjs';
import { sendVpnGuide } from './vpn.mjs';
import { sendCommunicationGuide } from './communication.mjs';
import { sendBybitGuide } from './bybit.mjs';
import { sendBanksGuide } from './banks.mjs';
const SUPPORT_LABEL='Поддержка';
const SUPPORT_URL='https://t.me/ArmadaCommunitySUPPORT?text='+encodeURIComponent('Здравствуйте! У меня вопрос по Armada Community. Помогите, пожалуйста.');
const INSTRUCTIONS_LABEL='Инструкция';
const MAIN_MENU_LABEL='Главное меню';
const instructionSections=[
  {label:'VPN',callback:'vpn:guide'},
  {label:'Биржи и кошельки',callback:'guide:exchanges'},
  {label:'Покупка криптовалюты',callback:'guide:crypto'},
  {label:'Банки: что важно знать',callback:'guide:banks'},
  {label:'Как общаться без VPN',callback:'guide:communication'},
  {label:'Навигация по проекту',callback:'guide:navigation'}
];
const mainKeyboard={keyboard:[[{text:'Академия'},{text:'Личный кабинет'}],[{text:INSTRUCTIONS_LABEL}],[{text:MAIN_MENU_LABEL},{text:SUPPORT_LABEL}]],resize_keyboard:true,is_persistent:true,one_time_keyboard:false};
async function sendMainMenu(env,chatId,admin=false){
  const url=new URL(env.APP_URL);if(url.protocol!=='https:')throw new Error('Invalid app URL');
  if(admin)url.hash='/admin';
  await telegram(env,'sendMessage',{chat_id:chatId,text:'<b>Armada Community</b>\n\nОбучение, полезные инструкции и сервисы проекта — в одном месте.\n\n<b>Академия</b> — уроки, тесты и библиотека.\n<b>Личный кабинет</b> — ваш аккаунт Armada.\n<b>Инструкция</b> — помощь с настройкой и использованием сервисов.\n<b>Поддержка</b> — вопросы команде проекта.\n\nВыберите раздел ниже.',parse_mode:'HTML',reply_markup:{inline_keyboard:[
    [{text:'Академия',web_app:{url:url.href}}],
    [{text:'Личный кабинет',url:'https://app.armadacommunity.com/ru/login'}],
    [{text:INSTRUCTIONS_LABEL,callback_data:'menu:instructions'}],
    [{text:MAIN_MENU_LABEL,callback_data:'menu:main'}],
    [{text:SUPPORT_LABEL,url:SUPPORT_URL}]
  ]}});
  await telegram(env,'sendMessage',{chat_id:chatId,text:'Разделы доступны и на клавиатуре.\nЧтобы вернуться сюда, нажмите «Главное меню».',reply_markup:mainKeyboard});
}
async function sendInstructionsMenu(env,chatId){
  await telegram(env,'sendMessage',{chat_id:chatId,text:'<b>Инструкция</b>\n\nПошаговая помощь по сервисам проекта.\nВыберите нужную тему.',parse_mode:'HTML',reply_markup:{inline_keyboard:[...instructionSections.map(section=>[{text:section.label,callback_data:section.callback}]),[{text:'← Главное меню',callback_data:'menu:main'}]]}});
}
import { BUY_CRYPTO_URL, BUY_CRYPTO_GUIDE } from './crypto-content.mjs';
async function sendCryptoGuide(env,chatId){
  await telegram(env,'sendMessage',{chat_id:chatId,text:BUY_CRYPTO_GUIDE,parse_mode:'HTML',link_preview_options:{is_disabled:true},reply_markup:{inline_keyboard:[[{text:'Открыть BestChange',url:BUY_CRYPTO_URL}],[{text:'← К инструкциям',callback_data:'menu:instructions'}]]}});
}
async function sendInstructionPlaceholder(env,chatId,section){
  await telegram(env,'sendMessage',{chat_id:chatId,text:'<b>'+section.label+'</b>\n\nМатериал готовится. Пока можно посмотреть другие инструкции.',parse_mode:'HTML',reply_markup:{inline_keyboard:[[{text:'← К инструкциям',callback_data:'menu:instructions'}]]}});
}
const securityHeaders={'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",'Strict-Transport-Security':'max-age=31536000'};
const json=(body,status=200,headers={})=>new Response(JSON.stringify(body),{status,headers:{...securityHeaders,'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers}});
async function readJSON(request,limit){
  const bytes=await boundedBody(request,limit);
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}catch{throw Object.assign(new Error('Invalid JSON'),{status:400})}
}
async function withinLimit(env,name,key){
  const limiter=env[name];
  if(!limiter){if(env.SECURITY_LIMITS_REQUIRED==='true')throw new Error('Rate limiter unavailable');return true;}
  return (await limiter.limit({key})).success===true;
}
const throttled=cors=>json({error:'Слишком много запросов. Подождите минуту и попробуйте снова.'},429,{...cors,'Retry-After':'60'});
async function setting(env,key){return (await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first())?.value||'';}
const adminNames=env=>[...new Set([env.ADMIN_USERNAME||'',...(env.ADDITIONAL_ADMIN_USERNAMES||'').split(',')].map(name=>name.trim().replace(/^@/,'').toLowerCase()).filter(Boolean))];
const adminKey=name=>`admin_id:${name}`;
async function isAdmin(env,user){
  return permissions(await roleFor(env,user)).publish;
}
async function claimAdmin(env,user){
  if(await roleFor(env,user))return true;
  // Initial enrollment is a deliberate maintenance operation, disabled in production.
  if(env.ALLOW_ADMIN_BOOTSTRAP!=='true')return false;
  const name=user.username?.toLowerCase();
  if(!name||!adminNames(env).includes(name))return false;
  // The first verified account is pinned permanently; username reuse cannot replace it.
  await env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO NOTHING').bind(adminKey(name),String(user.id)).run();
  return isAdmin(env,user);
}
async function saveUser(env,user){await env.DB.prepare('INSERT INTO users (id,first_name,username,last_seen) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET first_name=excluded.first_name,username=excluded.username,last_seen=excluded.last_seen').bind(user.id,user.first_name,user.username||'',Date.now()).run();}
async function getProgress(env,id){const rows=await env.DB.prepare('SELECT item_id,kind FROM progress WHERE user_id = ?').bind(id).all();return cleanProgress({completed:rows.results.filter(r=>r.kind==='lesson').map(r=>r.item_id),passed:rows.results.filter(r=>r.kind==='quiz').map(r=>r.item_id)},modules);}
async function stats(env){const users=await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();const counts=await env.DB.prepare('SELECT kind, COUNT(*) AS n FROM progress GROUP BY kind').all();return {users:users.n,lessons:counts.results.find(r=>r.kind==='lesson')?.n||0,quizzes:counts.results.find(r=>r.kind==='quiz')?.n||0};}
function telegramURL(value){try{const u=new URL(value);return u.protocol==='https:'&&u.hostname==='t.me'&&!u.username&&!u.password&&u.pathname.length>1?u.href:null}catch{return null}}
export async function telegram(env,method,body){if(!env.BOT_TOKEN)throw new Error('Bot unavailable');const multipart=body instanceof FormData;const response=await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`,{method:'POST',...(multipart?{body}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),signal:AbortSignal.timeout(multipart?25000:10000)});const result=await response.json();if(!response.ok||!result.ok)throw Object.assign(new Error('Telegram API failed'),{telegramRejected:result.ok===false&&result.error_code>=400&&result.error_code<500,telegramErrorCode:result.error_code||response.status});return result.result;}
const groupConnectionCommand=msg=>typeof msg?.text==='string'&&/^\/connectevents(?:@armadacommunityhub_bot)?$/i.test(msg.text.trim());
function groupReactionMessage(msg){
  if(!['group','supergroup'].includes(msg?.chat?.type)||!Number.isSafeInteger(msg.chat.id)||msg.chat.id>=0)return false;
  if(!Number.isSafeInteger(msg.message_id)||msg.message_id<=0||msg.ephemeral_message_id!==undefined||msg.sender_chat)return false;
  if(!Number.isSafeInteger(msg.from?.id)||msg.from.id<=0||msg.from.is_bot!==false)return false;
  // Only actual member content: service updates (joins, pins, topics, etc.)
  // have none of these fields. Forwarded content sent by a member is included.
  return (typeof msg.text==='string'&&msg.text.length>0)||['animation','audio','document','photo','sticker','video','video_note','voice','contact','dice','game','poll','venue','location','story','paid_media','live_photo','rich_message'].some(key=>msg[key]!=null);
}
async function reactToGroupMessage(msg,env){
  if(!groupReactionMessage(msg))return;
  const target=await notificationTarget(env);
  if(target?.id!==String(msg.chat.id))return;
  try{
    await telegram(env,'setMessageReaction',{chat_id:msg.chat.id,message_id:msg.message_id,reaction:[{type:'emoji',emoji:'👍'}]});
  }catch(error){
    // Deleted messages, disabled reactions and lost access are terminal for
    // this message. Rate limits, outages and ambiguous timeouts remain retryable:
    // setting the same reaction again is idempotent and creates no chat messages.
    if(![400,403,404].includes(error.telegramErrorCode))throw error;
  }
}
async function groupBotUpdate(update,env){
  const callback=update.callback_query,msg=callback?.message||update.message;
  if(!['group','supergroup'].includes(msg?.chat?.type))return false;
  // Old commands and buttons stay inert; normal member messages receive only
  // a reaction in the explicitly connected group, including command-like text.
  if(callback)return true;
  if(!groupConnectionCommand(msg)){await reactToGroupMessage(msg,env);return true;}
  const user=msg.from;
  // Anonymous/channel senders and malformed identities never receive private data.
  if(!Number.isSafeInteger(msg.chat.id)||msg.chat.id>=0||!Number.isSafeInteger(user?.id)||user.id<=0||user.is_bot||(!callback&&msg.sender_chat))return true;
  if(!await isAdmin(env,user))return true;
  const ephemeral={ephemeral_message_parameters:{receiver_user_id:user.id}};
  if(Number.isSafeInteger(msg.ephemeral_message_id))ephemeral.reply_parameters={ephemeral_message_id:msg.ephemeral_message_id};
  if(Number.isSafeInteger(msg.message_thread_id))ephemeral.message_thread_id=msg.message_thread_id;
  const reply=(text,extra={})=>telegram(env,'sendMessage',{chat_id:msg.chat.id,text,...extra,...ephemeral});
  try{
    // Older clients may send ordinary commands. Remove only this bot's recognized
    // command, when permitted; never delete discussion or another bot's commands.
    if(!Number.isSafeInteger(msg.ephemeral_message_id)&&Number.isSafeInteger(msg.message_id)&&msg.message_id>0){
      try{await telegram(env,'deleteMessage',{chat_id:msg.chat.id,message_id:msg.message_id})}catch{}
    }
    try{await bindNotificationGroup(env,msg,telegram);await reply('<b>Группа подключена</b>\n\nЗдесь будут появляться анонсы и напоминания о мероприятиях Armada Community.\n\nНастроить отправку можно в разделе управления академией.',{parse_mode:'HTML'})}
    catch(error){if(!error.status)throw error;await reply(error.message)}
  }catch(error){
    // Expired/unsupported ephemeral delivery must never fall back to a public
    // reply. A permanent rejection is acknowledged to avoid webhook retries.
    if(!error.telegramRejected)throw error;
  }
  return true;
}
async function botUpdate(update,env){
  if(await groupBotUpdate(update,env))return;
  const callback=update.callback_query;
  if(callback){
    const chat=callback.message?.chat;
    if(chat?.type!=='private'||!Number.isSafeInteger(callback.from?.id)||callback.from.id<=0||chat.id!==callback.from.id)return;
    const section=instructionSections.find(item=>item.callback===callback.data);
    if(!section&&!['menu:instructions','menu:main'].includes(callback.data))return;
    await telegram(env,'answerCallbackQuery',{callback_query_id:callback.id});
    if(callback.data==='menu:main')await sendMainMenu(env,chat.id);
    else if(callback.data==='menu:instructions')await sendInstructionsMenu(env,chat.id);
    else if(section&&await sendManagedGuide(env,chat.id,callback.data==='vpn:guide'?'guide:vpn':callback.data,telegram))return;
    else if(callback.data==='vpn:guide')await sendVpnGuide(env,chat.id,telegram);
    else if(callback.data==='guide:communication')await sendCommunicationGuide(env,chat.id,telegram);
    else if(callback.data==='guide:exchanges')await sendBybitGuide(env,chat.id,telegram);
    else if(callback.data==='guide:crypto')await sendCryptoGuide(env,chat.id);
    else if(callback.data==='guide:banks')await sendBanksGuide(env,chat.id,telegram);
    else await sendInstructionPlaceholder(env,chat.id,section);
    return;
  }
  const msg=update.message;
  if(!msg||msg.chat?.type!=='private'||!Number.isSafeInteger(msg.from?.id)||msg.from.id<=0||msg.chat.id!==msg.from.id||typeof msg.text!=='string')return;
  const input=msg.text.trim().replace(/^[🎓👤🌐💬💳🏠📖]\uFE0F?\s*/u,'').trim().toLowerCase();
  const [cmd,...args]=msg.text.trim().split(/\s+/);const command=['меню','главное меню'].includes(input)?'/start':cmd.split('@')[0].toLowerCase();const reply=(text,extra={})=>telegram(env,'sendMessage',{chat_id:msg.chat.id,text,parse_mode:'HTML',...extra});
  if(['инструкция','инструкции'].includes(input)||command==='/instructions'){await sendInstructionsMenu(env,msg.chat.id);return;}
  const legacySection={'buy crypto':'guide:crypto','купить крипту':'guide:crypto','покупка крипты':'guide:crypto','банки: что важно знать!':'guide:banks'};
  const section=instructionSections.slice(1).find(item=>item.label.toLowerCase()===input||item.callback===legacySection[input]);
  if(section){
    if(await sendManagedGuide(env,msg.chat.id,section.callback,telegram))return;
    if(section.callback==='guide:communication')await sendCommunicationGuide(env,msg.chat.id,telegram);
    else if(section.callback==='guide:exchanges')await sendBybitGuide(env,msg.chat.id,telegram);
    else if(section.callback==='guide:crypto')await sendCryptoGuide(env,msg.chat.id);
    else if(section.callback==='guide:banks')await sendBanksGuide(env,msg.chat.id,telegram);
    else await sendInstructionPlaceholder(env,msg.chat.id,section);
    return;
  }
  if(['нужна помощь','есть вопросы или нужна помощь?','поддержка'].includes(input)){await reply('<b>Поддержка</b>\n\nПоможем с вопросами по проекту и работе сервисов.\n\nОткройте чат, опишите вопрос и отправьте сообщение. Если возникла ошибка, приложите скриншот.',{reply_markup:{inline_keyboard:[[{text:SUPPORT_LABEL,url:SUPPORT_URL}]]}});return;}
  if(['открыть академию','академия'].includes(input)){
    const url=new URL(env.APP_URL);if(url.protocol!=='https:')throw new Error('Invalid app URL');
    // Inline launch preserves signed Telegram identity for progress and admin access.
    await reply('<b>Академия</b>\n\n24 коротких урока в 8 модулях, тесты и библиотека.\nУчитесь в удобном темпе и следите за своим прогрессом.\n\nНажмите кнопку, чтобы начать.',{reply_markup:{inline_keyboard:[[{text:'Академия',web_app:{url:url.href}}]]}});return;
  }
  if(['личный кабинет armada','личный кабинет'].includes(input)){await reply('<b>Личный кабинет</b>\n\nВойдите в свой аккаунт на сайте Armada Community.',{reply_markup:{inline_keyboard:[[{text:'Личный кабинет',url:'https://app.armadacommunity.com/ru/login'}]]}});return;}
  if(command==='/id'){await reply(`<b>Ваш Telegram ID</b>\n\n<code>${msg.from.id}</code>`);return;}
  if(command==='/vpn'||input==='vpn'){if(!await sendManagedGuide(env,msg.chat.id,'guide:vpn',telegram))await sendVpnGuide(env,msg.chat.id,telegram);return;}
  if(command==='/claimadmin'){
    await reply(await claimAdmin(env,msg.from)?'<b>Доступ администратора подключён</b>\n\nОткройте: Академия → Мой прогресс → Управление.\n\n<b>Команды</b>\n/admin — статистика\n/setchannel — ссылка на канал\n/setchat — ссылка на чат':'<b>Нет доступа</b>\n\nАккаунт не назначен администратором или доступ уже закреплён за другим аккаунтом.\n\nОбратитесь к администратору проекта.');return;
  }
  if(['/admin','/setchannel','/setchat'].includes(command)){
    if(!await isAdmin(env,msg.from)){await reply('<b>Нет доступа</b>\n\nЭтот раздел доступен администраторам проекта.');return;}
    if(command==='/admin'){const s=await stats(env);await reply(`<b>Академия · Статистика</b>\n\nУчастников: <b>${s.users}</b>\nПрочитано уроков: <b>${s.lessons}</b>\nПройдено тестов: <b>${s.quizzes}</b>\n\n<b>Ссылки сообщества</b>\n/setchannel https://t.me/… — канал\n/setchat https://t.me/… — чат\n\nУроки и мероприятия: Академия → Мой прогресс → Управление.`);return;}
    if(!permissions(await roleFor(env,msg.from)).settings){await reply('Настройки ссылок доступны владельцу проекта.');return;}
    const url=telegramURL(args[0]);if(!url){await reply('<b>Проверьте ссылку</b>\n\nПосле команды укажите ссылку на канал или чат:\n<code>https://t.me/имя</code>\nили <code>https://t.me/+приглашение</code>');return;}
    await env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(command==='/setchannel'?'channel_url':'chat_url',url).run();await reply('<b>Ссылка сохранена</b>\n\nОна доступна в академии, в разделе «Сообщество».');return;
  }
  if(['/start','/learn','/help'].includes(command)){
    await sendMainMenu(env,msg.chat.id,command==='/start'&&args[0]==='admin');
  }
}
export default {async scheduled(controller,env){await runEventReminders(env,telegram)},async fetch(request,env){
  const url=new URL(request.url);const origin=request.headers.get('Origin');let allowed='';try{allowed=new URL(env.APP_URL).origin}catch{}
  const cors=origin&&origin===allowed?{'Access-Control-Allow-Origin':origin,'Vary':'Origin','Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'GET, PUT, POST, OPTIONS'}:{};
  if(origin&&origin!==allowed)return json({error:'Origin not allowed'},403);
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
  if(url.pathname==='/api/health')return json({ok:true},200,cors);
  try{
    if(url.pathname==='/telegram/webhook'){
      if(request.method!=='POST')return json({error:'Method not allowed'},405);
      if(!secureEqual(request.headers.get('X-Telegram-Bot-Api-Secret-Token'),env.WEBHOOK_SECRET))return json({error:'Unauthorized'},401);
      const update=await readJSON(request,65536);
      if(!update||typeof update!=='object'||Array.isArray(update)||!Number.isSafeInteger(update.update_id)||update.update_id<0)return json({error:'Invalid update'},400);
      const actor=update.message?.from?.id??update.callback_query?.from?.id;
      // Only trust the actor after verifying Telegram's webhook secret. Acknowledge spam
      // without sending a reply, so Telegram does not retry and amplify the flood.
      // Reactions do not execute commands or expose private data. Do not lose
      // the 16th member message to the private bot's 15 commands/minute limit.
      const reactionOnly=!update.callback_query&&groupReactionMessage(update.message)&&!groupConnectionCommand(update.message);
      if(!reactionOnly&&Number.isSafeInteger(actor)&&actor>0&&!await withinLimit(env,'BOT_LIMITER','bot:'+actor))return json({ok:true});
      // Completed updates are skipped. Failed delivery remains retryable by Telegram.
      if(await env.DB.prepare('SELECT update_id FROM bot_updates WHERE update_id = ?').bind(update.update_id).first())return json({ok:true});
      await botUpdate(update,env);
      await env.DB.prepare('INSERT OR IGNORE INTO bot_updates (update_id,created_at) VALUES (?,?)').bind(update.update_id,Date.now()).run();
      await env.DB.prepare('DELETE FROM bot_updates WHERE created_at < ?').bind(Date.now()-7*86400000).run();
      return json({ok:true});
    }
    // Cloudflare supplies this header; never use caller-supplied forwarding headers.
    const ip=request.headers.get('CF-Connecting-IP');
    if(url.pathname.startsWith('/api/')&&ip&&!await withinLimit(env,'EDGE_LIMITER','ip:'+ip))return throttled(cors);
    if(url.pathname==='/api/config'&&request.method==='GET')return json({channelUrl:await setting(env,'channel_url'),chatUrl:await setting(env,'chat_url'),registrationUrl:await setting(env,'registration_url')||DEFAULT_REGISTRATION_URL},200,cors);
    if(url.pathname==='/api/content')return request.method==='GET'?json(await publishedContent(env),200,cors):json({error:'Method not allowed'},405,cors);
    const mediaId=url.pathname.match(/^\/api\/media\/([a-f0-9-]{36})$/)?.[1];
    if(mediaId)return request.method==='GET'?await readMedia(env,mediaId,{...securityHeaders,...cors}):json({error:'Method not allowed'},405,cors);
    const notificationId=url.pathname.match(/^\/api\/admin\/events\/([a-f0-9-]{36})\/notifications$/)?.[1];
    const eventId=url.pathname.match(/^\/api\/admin\/events\/([a-f0-9-]{36})$/)?.[1];
    if(url.pathname==='/api/events'){
      if(request.method!=='GET')return json({error:'Method not allowed'},405,cors);
      if(!Number.isSafeInteger(Number(url.searchParams.get('offset')||0))||Number(url.searchParams.get('offset')||0)<0||!['','online','offline'].includes(url.searchParams.get('format')||''))return json({error:'Некорректный фильтр'},400,cors);
      return json(await listEvents(env,url),200,cors);
    }
    if(!url.pathname.startsWith('/api/admin/management/')&&!eventId&&!notificationId&&!['/api/me','/api/progress','/api/admin/claim','/api/admin/stats','/api/admin/learners','/api/admin/settings','/api/admin/events','/api/admin/content','/api/admin/media'].includes(url.pathname))return json({error:'Not found'},404,cors);
    let user;try{const auth=request.headers.get('Authorization')||'';if(!auth.startsWith('tma '))throw new Error();user=await validateInitData(auth.slice(4),env.BOT_TOKEN)}catch{return json({error:'Откройте приложение заново через Telegram'},401,cors)}
    if(!await withinLimit(env,'USER_LIMITER','user:'+user.id))return throttled(cors);
    if(url.pathname==='/api/admin/claim'){
      if(request.method!=='POST')return json({error:'Method not allowed'},405,cors);
      if(!await claimAdmin(env,user))return json({error:'Доступ разрешён только назначенному Telegram-аккаунту администратора.'},403,cors);
      await saveUser(env,user);return json({isAdmin:true},200,cors);
    }
    if(url.pathname.startsWith('/api/admin/')){
      const role=await roleFor(env,user);if(!role)return json({error:'Forbidden'},403,cors);
      if(url.pathname.startsWith('/api/admin/management/')){try{return json(await managementAPI(request,env,user,role,telegram),200,cors)}catch(error){if(error.status)return json({error:error.message},error.status,cors);throw error}}
      if(!['/api/admin/content','/api/admin/media'].includes(url.pathname)&&!permissions(role).publish)return json({error:'Недостаточно прав для этого действия.'},403,cors);
      if(['/api/admin/content','/api/admin/media'].includes(url.pathname)){
        try{return json(await (url.pathname==='/api/admin/content'?editContent(request,env,user,role):uploadMedia(request,env)),200,cors)}catch(error){if(error.status)return json({error:error.message},error.status,cors);throw error}
      }
      if(url.pathname==='/api/admin/settings'){
        if(request.method==='GET')return json({registrationUrl:await setting(env,'registration_url')||DEFAULT_REGISTRATION_URL},200,cors);
        if(request.method!=='PUT')return json({error:'Method not allowed'},405,cors);
        if(!permissions(role).settings)return json({error:'Настройки доступны владельцу проекта.'},403,cors);
        const raw=await readJSON(request,5000);
        const registrationUrl=externalURL(raw?.registrationUrl);
        if(!registrationUrl)return json({error:'Укажите действующую ссылку https:// без логина и пароля.'},400,cors);
        await env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind('registration_url',registrationUrl).run();
        return json({registrationUrl},200,cors);
      }
      if(notificationId){
        if(!['GET','POST'].includes(request.method))return json({error:'Method not allowed'},405,cors);
        try{return json(await(request.method==='GET'?notificationStatus(env,notificationId):configureNotifications(env,notificationId,await readJSON(request,100000),telegram)),200,cors)}catch(error){if([400,404,409].includes(error.status))return json({error:error.message},error.status,cors);throw error}
      }
      if(url.pathname==='/api/admin/events'||eventId){
        if(!eventId&&request.method==='GET'){
          if(!Number.isSafeInteger(Number(url.searchParams.get('offset')||0))||Number(url.searchParams.get('offset')||0)<0||!['','online','offline'].includes(url.searchParams.get('format')||''))return json({error:'Некорректный фильтр'},400,cors);
          return json(await listEvents(env,url,true),200,cors);
        }
        if(request.method!==(eventId?'PUT':'POST'))return json({error:'Method not allowed'},405,cors);
        const raw=await readJSON(request,32000);
        try{validateEvent(raw)}catch(error){return json({error:error.message},400,cors)}
        let event;
        try{event=await saveEvent(env,raw,eventId)}catch(error){if(error.status===409)return json({error:error.message},409,cors);throw error}
        return event?json({event},eventId?200:201,cors):json({error:'Мероприятие не найдено'},404,cors);
      }
      if(request.method!=='GET')return json({error:'Method not allowed'},405,cors);
      if(url.pathname==='/api/admin/stats')return json(await stats(env),200,cors);
      const q=(url.searchParams.get('q')||'').trim().replace(/^@/,'').slice(0,100).toLowerCase();
      const offset=Number(url.searchParams.get('offset')||0);const limit=20;
      if(!Number.isSafeInteger(offset)||offset<0)return json({error:'Invalid offset'},400,cors);
      const where="WHERE instr(lower(username),?) > 0 OR instr(CAST(id AS TEXT),?) > 0";
      const total=await env.DB.prepare(`SELECT COUNT(*) AS n FROM users ${where}`).bind(q,q).first();
      const rows=await env.DB.prepare(`SELECT id,first_name,username,last_seen FROM users ${where} ORDER BY last_seen DESC,id DESC LIMIT ? OFFSET ?`).bind(q,q,limit,offset).all();
      const learners=await Promise.all(rows.results.map(async learner=>({...learner,progress:await getProgress(env,learner.id)})));
      return json({learners,total:total.n,offset,limit},200,cors);
    }
    if(url.pathname==='/api/me'&&request.method==='GET'){
      await saveUser(env,user);
      await claimAdmin(env,user);const role=await roleFor(env,user);
      return json({user,isAdmin:!!role,role,permissions:permissions(role),progress:await getProgress(env,user.id)},200,cors);
    }
    if(url.pathname==='/api/progress'&&request.method==='PUT'){
      const raw=await readJSON(request,10000);
      if(!Array.isArray(raw?.completed)||!Array.isArray(raw?.passed))return json({error:'Invalid progress'},400,cors);
      await saveUser(env,user);
      const p=cleanProgress(raw,modules);const values=[...p.completed.map(id=>[id,'lesson']),...p.passed.map(id=>[id,'quiz'])];
      if(values.length)await env.DB.batch(values.map(([id,kind])=>env.DB.prepare('INSERT OR IGNORE INTO progress (user_id,item_id,kind) VALUES (?,?,?)').bind(user.id,id,kind)));
      return json({ok:true,progress:await getProgress(env,user.id)},200,cors);
    }
    return json({error:'Method not allowed'},405,cors);
  }catch(error){if([400,413].includes(error.status))return json({error:error.status===413?'Файл или текст слишком большой':'Некорректный JSON'},error.status,cors);return json({error:'Сервис временно недоступен'},503,cors);}
}};
