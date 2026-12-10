import { validateEvent, validateReminderTexts, notificationMessageParts, externalURL } from '../public/community-data.js';
import { escapeHTML } from '../public/lib.js';
const columns="id,title,description,format,starts_at AS startsAt,location,join_url AS joinUrl,published,updated_at AS updatedAt,COALESCE((SELECT value FROM settings WHERE key='events:photo:'||events.id),'') AS photoUrl";
export async function listEvents(env,url,admin=false){
  const offset=Number(url.searchParams.get('offset')||0),format=url.searchParams.get('format')||'';
  if(!Number.isSafeInteger(offset)||offset<0||!['','online','offline'].includes(format))throw new Error('Некорректный фильтр или номер страницы.');
  const clauses=admin?[]:['published = 1'];const params=[];
  if(format){clauses.push('format = ?');params.push(format)}
  const where=clauses.length?'WHERE '+clauses.join(' AND '):'';
  const total=await env.DB.prepare(`SELECT COUNT(*) AS n FROM events ${where}`).bind(...params).first();
  const now=new Date().toISOString();
  const rows=await env.DB.prepare(`SELECT ${columns} FROM events ${where} ORDER BY CASE WHEN starts_at >= ? THEN 0 ELSE 1 END, CASE WHEN starts_at >= ? THEN starts_at END ASC, starts_at DESC,id ASC LIMIT 20 OFFSET ?`).bind(...params,now,now,offset).all();
  return {events:rows.results.map(e=>({...e,published:!!e.published})),total:total.n,offset,limit:20};
}
export async function saveEvent(env,raw,id){
  const e=validateEvent(raw);const updatedAt=Date.now();const statements=[];
  if(id){
    if(!await env.DB.prepare('SELECT id FROM events WHERE id = ?').bind(id).first())return null;
    statements.push(
      env.DB.prepare("UPDATE event_deliveries SET status='cancelled' WHERE event_id=? AND status='pending' AND (starts_at<>? OR ?=0 OR ?<>'online')").bind(id,e.startsAt,Number(e.published),e.format),
      env.DB.prepare('UPDATE events SET title=?,description=?,format=?,starts_at=?,location=?,join_url=?,published=?,updated_at=? WHERE id=?').bind(e.title,e.description,e.format,e.startsAt,e.location,e.joinUrl,Number(e.published),updatedAt,id)
    );
  }else{
    id=crypto.randomUUID();
    statements.push(env.DB.prepare('INSERT INTO events (id,title,description,format,starts_at,location,join_url,published,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').bind(id,e.title,e.description,e.format,e.startsAt,e.location,e.joinUrl,Number(e.published),updatedAt));
  }
  // Old clients that omit photoUrl must not erase a saved photo.
  if(raw.photoUrl!==undefined)statements.push(env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind('events:photo:'+id,e.photoUrl));
  await env.DB.batch(statements);
  return {id,...e,photoUrl:await getSetting(env,'events:photo:'+id),updatedAt};
}

const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const getSetting=async(env,key)=>(await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(key).first())?.value||'';
export async function notificationTarget(env){
  const raw=await getSetting(env,'events:target');
  if(!raw)return null;
  try{const target=JSON.parse(raw);return /^-\d+$/.test(target.id)&&Number.isSafeInteger(Number(target.id))?target:null}catch{return null}
}
export async function bindNotificationGroup(env,msg,telegram){
  const current=await notificationTarget(env);
  if(current&&current.id!==String(msg.chat.id))throw fail('Уже подключена другая группа. Изменение назначения требует отдельной настройки.',409);
  const me=await telegram(env,'getMe',{});
  const member=await telegram(env,'getChatMember',{chat_id:msg.chat.id,user_id:me.id});
  const allowed=['administrator','creator'].includes(member.status)||(member.status==='member'&&msg.chat.permissions?.can_send_messages!==false)||(member.status==='restricted'&&member.is_member&&member.can_send_messages);
  if(!allowed)throw fail('Разрешите боту отправлять сообщения в этой группе и повторите команду.');
  const target={id:String(msg.chat.id),title:String(msg.chat.title||'Armada Community').slice(0,200)};
  // First group wins even when two administrators connect simultaneously.
  await env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO NOTHING').bind('events:target',JSON.stringify(target)).run();
  if((await notificationTarget(env))?.id!==target.id)throw fail('Уже подключена другая группа.',409);
  return target;
}
export function reminderMinutes(raw){
  if(!Array.isArray(raw)||raw.length>8||raw.some(n=>!Number.isInteger(n)||n<0||n>10080))throw fail('Выберите до 8 интервалов: от 0 до 10080 минут (7 дней).');
  return [...new Set(raw)].sort((a,b)=>b-a);
}
async function eventById(env,id){
  const event=await env.DB.prepare(`SELECT ${columns} FROM events WHERE id=?`).bind(id).first();
  if(!event)throw fail('Мероприятие не найдено.',404);
  return event;
}
export async function notificationStatus(env,id){
  await eventById(env,id);
  const saved=await env.DB.prepare('SELECT minutes FROM event_notifications WHERE event_id=?').bind(id).first();
  const rows=await env.DB.prepare('SELECT kind,minutes,starts_at AS startsAt,due_at AS dueAt,status,message_id AS messageId,error FROM event_deliveries WHERE event_id=? ORDER BY due_at DESC LIMIT 50').bind(id).all();
  return {target:await notificationTarget(env),minutes:saved?JSON.parse(saved.minutes):[],texts:await reminderTexts(env,id),deliveries:rows.results};
}
async function reminderTexts(env,id){
  return validateReminderTexts(JSON.parse(await getSetting(env,'events:texts:'+id)||'{}'));
}
export function eventMessage(event,kind,minutes,texts={}){
  const parts=notificationMessageParts(event,kind,minutes,texts),text=parts.join('\n\n');
  // Telegram entity offsets use UTF-16, just like JS string lengths. Keep
  // authored titles and descriptions literal, even if they contain HTML.
  let offset=0;
  const entities=parts.slice(0,3).map((part,i)=>{const entity={type:i===2?'blockquote':'bold',offset,length:part.length};offset+=part.length+2;return entity});
  const reply_markup={inline_keyboard:[[{text:minutes===0&&kind==='reminder'?'Подключиться к эфиру':'Подключиться / зарегистрироваться',url:event.joinUrl}]]};
  const photo=externalURL(event.photoUrl);
  if(!photo)return {text,entities,link_preview_options:{is_disabled:true},reply_markup};
  if(text.length<=1024)return {photo,caption:text,caption_entities:entities,reply_markup};
  // Rich messages keep the full authored text and one photo in a single message.
  const html=parts.map((part,i)=>{const safe=escapeHTML(part).replaceAll('\n','<br>');return i===2?'<blockquote>'+safe+'</blockquote>':'<p>'+(i<2?'<b>'+safe+'</b>':safe)+'</p>'}).join('');
  return {rich_message:{html:'<img src="tg://photo?id=event_photo"/>'+html,media:[{id:'event_photo',media:{type:'photo',media:photo}}]},reply_markup};
}
async function deliver(env,id,telegram,now=Date.now()){
  // An atomic claim prevents duplicate sends from overlapping cron/API requests.
  const job=await env.DB.prepare("UPDATE event_deliveries SET status='sending',claimed_at=? WHERE id=? AND status='pending' RETURNING *").bind(now,id).first();
  if(!job)return;
  const event=await eventById(env,job.event_id);
  const target=await notificationTarget(env);
  const starts=Date.parse(event.startsAt);
  const stale=job.kind==='reminder'&&(now-job.due_at>5*60000||(job.minutes>0&&now>=starts));
  if(!event.published||event.format!=='online'||event.startsAt!==job.starts_at||target?.id!==job.chat_id||stale){
    await env.DB.prepare('UPDATE event_deliveries SET status=? WHERE id=?').bind(stale?'expired':'cancelled',id).run();return;
  }
  let result;
  const texts=await reminderTexts(env,job.event_id);
  try{
    const message=eventMessage(event,job.kind,job.minutes,texts);
    const method=message.rich_message?'sendRichMessage':message.photo?'sendPhoto':'sendMessage';
    result=await telegram(env,method,{chat_id:job.chat_id,...message});
  }
  catch(error){
    // Timeouts are ambiguous: Telegram may already have accepted the message.
    // Never automatically resend such a job and risk duplicate group messages.
    const definite=error.telegramRejected===true;
    await env.DB.prepare('UPDATE event_deliveries SET status=?,error=? WHERE id=?').bind(definite?'failed':'unknown',definite?'Telegram отклонил сообщение. Проверьте фотографию и права бота на отправку сообщений и фото.':'Доставка не подтверждена. Проверьте сообщения в группе; автоматического повтора не будет.',id).run();return;
  }
  await env.DB.prepare("UPDATE event_deliveries SET status='sent',message_id=?,error='' WHERE id=?").bind(result.message_id,id).run();
}
export async function configureNotifications(env,id,raw,telegram,now=Date.now()){
  if(!raw||!['announce','schedule','cancel','texts'].includes(raw.action))throw fail('Неизвестное действие.');
  const event=await eventById(env,id);
  if(raw.action==='cancel'){
    await env.DB.prepare("UPDATE event_deliveries SET status='cancelled' WHERE event_id=? AND kind='reminder' AND status='pending'").bind(id).run();
    return notificationStatus(env,id);
  }
  let texts;
  try{texts=raw.texts===undefined?await reminderTexts(env,id):validateReminderTexts(raw.texts)}catch(error){throw fail(error.message)}
  const saveTexts=()=>env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind('events:texts:'+id,JSON.stringify(texts));
  if(raw.action==='texts'){
    await saveTexts().run();
    return notificationStatus(env,id);
  }
  const target=await notificationTarget(env);
  if(!target)throw fail('Сначала подключите группу командой /connectevents@armadacommunityhub_bot.',409);
  if(!event.published||event.format!=='online')throw fail('Анонсы доступны только для опубликованных онлайн-мероприятий.');
  if(Date.parse(event.startsAt)<=now)throw fail('Мероприятие уже началось. Укажите будущую дату.');
  const minutes=reminderMinutes(raw.minutes);
  const statements=[saveTexts(),env.DB.prepare('INSERT INTO event_notifications (event_id,minutes) VALUES (?,?) ON CONFLICT(event_id) DO UPDATE SET minutes=excluded.minutes').bind(id,JSON.stringify(minutes)),env.DB.prepare("UPDATE event_deliveries SET status='cancelled' WHERE event_id=? AND kind='reminder' AND status='pending'").bind(id)];
  for(const n of minutes){
    const due=Date.parse(event.startsAt)-n*60000;
    if(due<=now)continue; // Do not flood the group with already missed reminders.
    const key=`${id}:reminder:${event.startsAt}:${n}`;
    statements.push(env.DB.prepare("INSERT INTO event_deliveries (id,event_id,chat_id,kind,minutes,starts_at,due_at,status) VALUES (?,?,?,'reminder',?,?,?,'pending') ON CONFLICT(id) DO UPDATE SET status='pending',error='',chat_id=excluded.chat_id WHERE event_deliveries.status IN ('cancelled','failed','expired')").bind(key,id,target.id,n,event.startsAt,due));
  }
  const announceId=id+':announcement';
  if(raw.action==='announce')statements.push(env.DB.prepare("INSERT INTO event_deliveries (id,event_id,chat_id,kind,minutes,starts_at,due_at,status) VALUES (?,?,?,'announcement',0,?,?,'pending') ON CONFLICT(id) DO UPDATE SET status='pending',error='',starts_at=excluded.starts_at,chat_id=excluded.chat_id WHERE event_deliveries.status IN ('failed','cancelled')").bind(announceId,id,target.id,event.startsAt,now));
  await env.DB.batch(statements);
  if(raw.action==='announce')await deliver(env,announceId,telegram,now);
  return notificationStatus(env,id);
}
export async function runEventReminders(env,telegram,now=Date.now()){
  await env.DB.prepare("UPDATE event_deliveries SET status='unknown',error='Доставка не подтверждена. Проверьте группу.' WHERE status='sending' AND claimed_at<?").bind(now-120000).run();
  const jobs=await env.DB.prepare("SELECT id FROM event_deliveries WHERE status='pending' AND kind='reminder' AND due_at<=? ORDER BY due_at LIMIT 10").bind(now).all();
  for(const job of jobs.results)await deliver(env,job.id,telegram,now);
}
