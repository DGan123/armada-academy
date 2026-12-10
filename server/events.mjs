import { validateEvent, validateReminderTexts, notificationMessageParts, externalURL } from '../public/community-data.js';
import { escapeHTML } from '../public/lib.js';
export const columns="id,title,description,format,starts_at AS startsAt,location,join_url AS joinUrl,published,updated_at AS updatedAt,COALESCE((SELECT value FROM settings WHERE key='events:photo:'||events.id),'') AS photoUrl,COALESCE((SELECT value FROM settings WHERE key='events:publish:'||events.id),'') AS publishAt,COALESCE((SELECT value FROM settings WHERE key='events:audience:'||events.id),'both') AS audience,COALESCE((SELECT value FROM settings WHERE key='events:released:'||events.id),'') AS released";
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
  const e=validateEvent(raw);let updatedAt=Date.now();const statements=[];
  let guard='',guardArgs=[];
  if(id){
    const previous=await env.DB.prepare(`SELECT ${columns} FROM events WHERE id = ?`).bind(id).first();
    if(!previous)return null;
    updatedAt=Math.max(updatedAt,Number(previous.updatedAt)+1);
    guard=' AND EXISTS (SELECT 1 FROM events WHERE id=? AND updated_at=?)';guardArgs=[id,updatedAt];
    statements.push(env.DB.prepare("UPDATE events SET title=?,description=?,format=?,starts_at=?,location=?,join_url=?,published=?,updated_at=? WHERE id=? AND updated_at=? AND NOT EXISTS (SELECT 1 FROM event_deliveries WHERE event_id=? AND kind='announcement' AND status='sending')").bind(e.title,e.description,e.format,e.startsAt,e.location,e.joinUrl,Number(e.published),updatedAt,id,previous.updatedAt,id));
    const keepPublication=previous.publishAt&&previous.startsAt===e.startsAt&&previous.format===e.format&&!e.published;
    if(!e.published&&!keepPublication)statements.push(env.DB.prepare('DELETE FROM settings WHERE key=?'+guard).bind('events:released:'+id,...guardArgs));
    if(previous.publishAt&&!keepPublication)statements.push(
      env.DB.prepare("UPDATE event_deliveries SET status='cancelled' WHERE event_id=? AND status='pending'"+guard).bind(id,...guardArgs),
      env.DB.prepare('DELETE FROM settings WHERE key=?'+guard).bind('events:publish:'+id,...guardArgs)
    );
    statements.push(
      env.DB.prepare("UPDATE event_deliveries SET status='cancelled' WHERE event_id=? AND kind='reminder' AND status='pending' AND (starts_at<>? OR ?=0 OR ?<>?)"+guard).bind(id,e.startsAt,Number(e.published||keepPublication),e.format,previous.format,...guardArgs)
    );
  }else{
    id=crypto.randomUUID();
    statements.push(env.DB.prepare('INSERT INTO events (id,title,description,format,starts_at,location,join_url,published,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').bind(id,e.title,e.description,e.format,e.startsAt,e.location,e.joinUrl,Number(e.published),updatedAt));
  }
  // Old clients that omit photoUrl must not erase a saved photo.
  if(raw.photoUrl!==undefined)statements.push(env.DB.prepare('INSERT INTO settings (key,value) SELECT ?,? WHERE 1'+guard+' ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind('events:photo:'+id,e.photoUrl,...guardArgs));
  const results=await env.DB.batch(statements);
  if((results[0]?.meta?.changes??results[0]?.changes)===0)throw fail('Мероприятие уже изменилось или публикуется. Обновите список и откройте его заново.',409);
  return {id,...e,photoUrl:await getSetting(env,'events:photo:'+id),publishAt:await getSetting(env,'events:publish:'+id),updatedAt};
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
export async function eventById(env,id){
  const event=await env.DB.prepare(`SELECT ${columns} FROM events WHERE id=?`).bind(id).first();
  if(!event)throw fail('Мероприятие не найдено.',404);
  return event;
}
export async function notificationStatus(env,id,knownEvent=null){
  const event=knownEvent||await eventById(env,id);
  const saved=await env.DB.prepare('SELECT minutes FROM event_notifications WHERE event_id=?').bind(id).first();
  const rows=await env.DB.prepare("SELECT kind,minutes,starts_at AS startsAt,due_at AS dueAt,status,message_id AS messageId,error,COALESCE((SELECT json_extract(value,'$.status') FROM settings WHERE key='events:cleanup:'||event_deliveries.id),'') AS cleanupStatus FROM event_deliveries WHERE event_id=? ORDER BY due_at DESC LIMIT 50").bind(id).all();
  return {target:await notificationTarget(env),publishAt:event.publishAt,published:!!event.published,minutes:saved?JSON.parse(saved.minutes):[],texts:await reminderTexts(env,id),deliveries:rows.results};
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
  const reply_markup=externalURL(event.joinUrl)?{inline_keyboard:[[{text:event.format==='offline'?'Регистрация на мероприятие':minutes===0&&kind==='reminder'?'Подключиться к эфиру':'Подключиться / зарегистрироваться',url:event.joinUrl}]]}:undefined;
  const photo=externalURL(event.photoUrl);
  if(!photo)return {text,entities,link_preview_options:{is_disabled:true},reply_markup};
  if(text.length<=1024)return {photo,caption:text,caption_entities:entities,reply_markup};
  // Rich messages keep the full authored text and one photo in a single message.
  const html=parts.map((part,i)=>{const safe=escapeHTML(part).replaceAll('\n','<br>');return i===2?'<blockquote>'+safe+'</blockquote>':'<p>'+(i<2?'<b>'+safe+'</b>':safe)+'</p>'}).join('');
  return {rich_message:{html:'<img src="tg://photo?id=event_photo"/>'+html,media:[{id:'event_photo',media:{type:'photo',media:photo}}]},reply_markup};
}
async function deliver(env,id,telegram,now=Date.now()){
  // An atomic claim prevents duplicate sends from overlapping cron/API requests.
  const job=await env.DB.prepare("UPDATE event_deliveries SET status='sending',claimed_at=? WHERE id=? AND status='pending' AND due_at<=? RETURNING *").bind(now,id,now).first();
  if(!job)return;
  const event=await eventById(env,job.event_id);
  const target=await notificationTarget(env);
  const starts=Date.parse(event.startsAt);
  const scheduledPublication=job.kind==='announcement'&&event.publishAt===new Date(job.due_at).toISOString();
  if(scheduledPublication){
    const valid=event.startsAt===job.starts_at&&(event.audience==='academy'?job.chat_id==='academy':target?.id===job.chat_id)&&now<starts;
    await env.DB.batch([
      ...(valid?[env.DB.prepare('UPDATE events SET published=?,updated_at=MAX(updated_at+1,?) WHERE id=?').bind(Number(event.audience!=='group'),now,event.id),env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind('events:released:'+event.id,'1')]:[
        env.DB.prepare("UPDATE event_deliveries SET status=? WHERE id=?").bind(now>=starts?'expired':'cancelled',id),
        env.DB.prepare("UPDATE event_deliveries SET status='cancelled' WHERE event_id=? AND kind='reminder' AND status='pending'").bind(event.id)
      ]),
      env.DB.prepare('DELETE FROM settings WHERE key=? AND value=?').bind('events:publish:'+event.id,event.publishAt)
    ]);
    if(!valid)return;
    event.published=event.audience!=='group';event.released='1';event.publishAt='';
  }
  if(event.audience==='academy'&&job.kind==='announcement'&&job.chat_id==='academy'&&!event.publishAt&&event.startsAt===job.starts_at&&(event.published||event.released==='1')){
    await env.DB.prepare("UPDATE event_deliveries SET status='sent',error='' WHERE id=?").bind(id).run();return;
  }
  const stale=job.kind==='reminder'&&(now-job.due_at>5*60000||(job.minutes>0&&now>=starts));
  if(!(event.published||event.released==='1')||event.publishAt||event.startsAt!==job.starts_at||target?.id!==job.chat_id||event.audience==='academy'||stale){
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
    await env.DB.prepare('UPDATE event_deliveries SET status=?,error=? WHERE id=?').bind(definite?'failed':'unknown',definite?'Telegram отклонил сообщение. Проверьте фотографию и права бота на отправку сообщений и фото.':'Доставка не подтверждена. Проверьте сообщения в группе; автоматического повтора не будет.',id).run();
    if(job.kind==='announcement')await env.DB.prepare("UPDATE event_deliveries SET status='cancelled' WHERE event_id=? AND kind='reminder' AND status='pending'").bind(event.id).run();
    if(job.kind==='announcement'&&event.audience==='group')await env.DB.prepare('DELETE FROM settings WHERE key=?').bind('events:released:'+event.id).run();
    return;
  }
  const sent=env.DB.prepare("UPDATE event_deliveries SET status='sent',message_id=?,error='' WHERE id=?").bind(result.message_id,id);
  if(job.kind==='reminder'){
    // Persist delivery and cleanup together. Only confirmed bot reminders in
    // this event/chat are eligible; the greatest Telegram message ID stays.
    await env.DB.batch([sent,env.DB.prepare("INSERT INTO settings (key,value) SELECT 'events:cleanup:'||old.id,? FROM event_deliveries old WHERE old.event_id=? AND old.chat_id=? AND old.kind='reminder' AND old.status='sent' AND old.message_id>0 AND EXISTS (SELECT 1 FROM event_deliveries newer WHERE newer.event_id=old.event_id AND newer.chat_id=old.chat_id AND newer.kind='reminder' AND newer.status='sent' AND newer.message_id>old.message_id) ON CONFLICT(key) DO NOTHING").bind(JSON.stringify({status:'pending',attempts:0,retryAt:now}),job.event_id,job.chat_id)]);
  }else await sent.run();
}

async function removeReplacedReminders(env,telegram,now){
  const rows=await env.DB.prepare("SELECT d.id,d.chat_id,d.message_id,d.claimed_at FROM settings cleanup JOIN event_deliveries d ON cleanup.key='events:cleanup:'||d.id WHERE json_extract(cleanup.value,'$.status')='pending' AND json_extract(cleanup.value,'$.retryAt')<=? AND d.kind='reminder' AND d.status='sent' AND d.message_id>0 AND EXISTS (SELECT 1 FROM event_deliveries newer WHERE newer.event_id=d.event_id AND newer.chat_id=d.chat_id AND newer.kind='reminder' AND newer.status='sent' AND newer.message_id>d.message_id) ORDER BY d.claimed_at,d.id LIMIT 10").bind(now).all();
  for(const row of rows.results){
    const key='events:cleanup:'+row.id;
    // The lease prevents overlapping cron runs from deleting the same message
    // concurrently. Retrying deleteMessages is safe when it is already absent.
    const claim=await env.DB.prepare("UPDATE settings SET value=json_set(value,'$.retryAt',?,'$.attempts',json_extract(value,'$.attempts')+1) WHERE key=? AND json_extract(value,'$.status')='pending' AND json_extract(value,'$.retryAt')<=? RETURNING value").bind(now+120000,key,now).first();
    if(!claim)continue;
    const state=JSON.parse(claim.value);
    if(!Number.isFinite(row.claimed_at)||now-row.claimed_at>=48*3600000){
      state.status='expired';
    }else{
      try{
        const deleted=await telegram(env,'deleteMessages',{chat_id:row.chat_id,message_ids:[row.message_id]});
        if(deleted!==true)throw new Error('Deletion not confirmed');
        state.status='deleted';
      }catch(error){
        const permanent=[400,401,403].includes(error.telegramErrorCode);
        state.status=permanent||state.attempts>=6?'failed':'pending';
        state.retryAt=now+Math.min(30,2**(state.attempts-1))*60000;
      }
    }
    await env.DB.prepare('UPDATE settings SET value=? WHERE key=? AND value=?').bind(JSON.stringify(state),key,claim.value).run();
  }
}
export async function configureNotifications(env,id,raw,telegram,now=Date.now()){
  if(!raw||!['announce','schedule','publish_later','cancel_publication','cancel','texts'].includes(raw.action))throw fail('Неизвестное действие.');
  const event=await eventById(env,id);
  const announcement=await env.DB.prepare("SELECT status FROM event_deliveries WHERE id=?").bind(id+':announcement').first();
  if(raw.action==='cancel_publication'){
    if(!event.publishAt)return notificationStatus(env,id);
    if(announcement?.status==='sending')throw fail('Публикация уже началась. Обновите статус.',409);
    await env.DB.batch([
      env.DB.prepare("UPDATE event_deliveries SET status='cancelled' WHERE id=? AND status='pending'").bind(id+':announcement'),
      env.DB.prepare("UPDATE event_deliveries SET status='cancelled' WHERE event_id=? AND kind='reminder' AND status='pending' AND EXISTS (SELECT 1 FROM event_deliveries WHERE id=? AND status IN ('cancelled','failed','unknown','expired'))").bind(id,id+':announcement'),
      env.DB.prepare("DELETE FROM settings WHERE key=? AND EXISTS (SELECT 1 FROM event_deliveries WHERE id=? AND status IN ('cancelled','failed','unknown','expired'))").bind('events:publish:'+id,id+':announcement')
    ]);
    if((await eventById(env,id)).publishAt)throw fail('Публикация уже началась. Обновите статус.',409);
    return notificationStatus(env,id);
  }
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
  const target=event.audience==='academy'?{id:'academy'}:await notificationTarget(env);
  if(!target)throw fail('Сначала подключите группу командой /connectevents@armadacommunityhub_bot.',409);
  const later=raw.action==='publish_later';
  if(!later&&!event.published&&event.released!=='1'&&!event.publishAt)throw fail('Сначала опубликуйте мероприятие или запланируйте публикацию.');
  if(Date.parse(event.startsAt)<=now)throw fail('Мероприятие уже началось. Укажите будущую дату.');
  let publishAt=event.publishAt;
  if(later){
    if(['sent','sending','unknown'].includes(announcement?.status))throw fail('Анонс уже отправлен или его доставка требует проверки. Повторную публикацию запланировать нельзя.',409);
    const timestamp=typeof raw.publishAt==='string'?Date.parse(raw.publishAt):NaN;
    if(!Number.isFinite(timestamp)||new Date(timestamp).toISOString()!==raw.publishAt||timestamp<=now||timestamp>=Date.parse(event.startsAt))throw fail('Укажите будущее время публикации раньше начала мероприятия.');
    publishAt=raw.publishAt;
  }else if(raw.action==='announce'&&publishAt)throw fail('Сначала отмените отложенную публикацию, чтобы отправить анонс сейчас.',409);
  const minutes=event.audience==='academy'?[]:reminderMinutes(raw.minutes);
  const announceId=id+':announcement',dueAt=later?Date.parse(publishAt):now;
  const queueAnnouncement=()=>env.DB.prepare("INSERT INTO event_deliveries (id,event_id,chat_id,kind,minutes,starts_at,due_at,status) VALUES (?,?,?,'announcement',0,?,?,'pending') ON CONFLICT(id) DO UPDATE SET status='pending',error='',due_at=excluded.due_at,starts_at=excluded.starts_at,chat_id=excluded.chat_id WHERE event_deliveries.status IN ('pending','failed','cancelled','expired')").bind(announceId,id,target.id,event.startsAt,dueAt);
  // All scheduling changes share the same transaction and a pending-job guard.
  // A cron claim that wins the race must never leave the event hidden again.
  const guard=later?"EXISTS (SELECT 1 FROM event_deliveries WHERE id=? AND status='pending' AND due_at=?)":'1';
  const guardArgs=later?[announceId,dueAt]:[];
  const setValue=(key,value)=>env.DB.prepare(`INSERT INTO settings (key,value) SELECT ?,? WHERE ${guard} ON CONFLICT(key) DO UPDATE SET value=excluded.value`).bind(key,value,...guardArgs);
  const statements=[...(later?[queueAnnouncement()]:[]),setValue('events:texts:'+id,JSON.stringify(texts)),env.DB.prepare(`INSERT INTO event_notifications (event_id,minutes) SELECT ?,? WHERE ${guard} ON CONFLICT(event_id) DO UPDATE SET minutes=excluded.minutes`).bind(id,JSON.stringify(minutes),...guardArgs),env.DB.prepare(`UPDATE event_deliveries SET status='cancelled' WHERE event_id=? AND kind='reminder' AND status='pending' AND ${guard}`).bind(id,...guardArgs)];
  if(later)statements.push(
    setValue('events:publish:'+id,publishAt),
    env.DB.prepare(`UPDATE events SET published=0,updated_at=MAX(updated_at+1,?) WHERE id=? AND ${guard}`).bind(now,id,...guardArgs)
  );
  for(const n of minutes){
    const due=Date.parse(event.startsAt)-n*60000;
    if(due<=Math.max(now,publishAt?Date.parse(publishAt):now))continue;
    const key=`${id}:reminder:${event.startsAt}:${n}`;
    statements.push(env.DB.prepare(`INSERT INTO event_deliveries (id,event_id,chat_id,kind,minutes,starts_at,due_at,status) SELECT ?,?,?,'reminder',?,?,?,'pending' WHERE ${guard} ON CONFLICT(id) DO UPDATE SET status='pending',error='',chat_id=excluded.chat_id WHERE event_deliveries.status IN ('cancelled','failed','expired')`).bind(key,id,target.id,n,event.startsAt,due,...guardArgs));
  }
  if(raw.action==='announce')statements.push(queueAnnouncement());
  await env.DB.batch(statements);
  if(later&&(await eventById(env,id)).publishAt!==publishAt)throw fail('Публикация уже началась. Обновите статус.',409);
  if(raw.action==='announce')await deliver(env,announceId,telegram,now);
  return notificationStatus(env,id);
}
export async function runEventReminders(env,telegram,now=Date.now()){
  await env.DB.prepare("UPDATE event_deliveries SET status='unknown',error='Доставка не подтверждена. Проверьте группу.' WHERE status='sending' AND claimed_at<?").bind(now-120000).run();
  const jobs=await env.DB.prepare("SELECT id FROM event_deliveries WHERE status='pending' AND due_at<=? ORDER BY due_at,CASE WHEN kind='announcement' THEN 0 ELSE 1 END,id LIMIT 10").bind(now).all();
  for(const job of jobs.results)await deliver(env,job.id,telegram,now);
  await removeReplacedReminders(env,telegram,now);
}
