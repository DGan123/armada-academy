import { emptyEvent, eventDraft as parseDraft, publicationDraft as parsePublication } from '../public/event-model.js';
import { columns, eventById, notificationStatus, notificationTarget, configureNotifications } from './events.mjs';
import { actor, audit, fail, foldSQL, getRecord, requirePermission, revision, writeRecord } from './management.mjs';

const key=id=>'manage:event:'+id;
const eventDraft=raw=>{try{return parseDraft(raw)}catch(e){throw fail(e.message)}};
const publicationDraft=(raw,action,now)=>{try{return parsePublication(raw,action,now)}catch(e){throw fail(e.message)}};
export async function readEventEditor(env,id,{includeRecord=false}={}){
  const live=await eventById(env,id),saved=await getRecord(env,key(id));
  const notifications=await notificationStatus(env,id,live);
  const fallback={...emptyEvent(),...live,minutes:notifications.minutes,texts:notifications.texts};
  return {id,live,notifications,version:null,draft:eventDraft(fallback),history:[],archived:false,...saved,...(includeRecord?{stored:saved}:{})};
}
export async function listManagedEvents(env,url){
  const filter=url.searchParams.get('filter')||'all',q=(url.searchParams.get('q')||'').trim().toLowerCase().slice(0,120),offset=Number(url.searchParams.get('offset')||0);
  if(!['all','draft','scheduled','published','archived'].includes(filter)||!Number.isSafeInteger(offset)||offset<0)throw fail('Проверьте фильтр.');
  const record="(SELECT value FROM settings WHERE key='manage:event:'||events.id)";
  const archived=`COALESCE(json_extract(${record},'$.archived'),0)`;
  const planned="EXISTS (SELECT 1 FROM settings WHERE key='events:publish:'||events.id)";
  const published="(published=1 OR EXISTS (SELECT 1 FROM settings WHERE key='events:released:'||events.id AND value='1'))";
  const states={all:`${archived}=0`,archived:`${archived}=1`,draft:`${archived}=0 AND NOT ${planned} AND NOT ${published}`,scheduled:`${archived}=0 AND ${planned}`,published:`${archived}=0 AND NOT ${planned} AND ${published}`};
  const where=`(${states[filter]}) AND (instr(${foldSQL('title')},?)>0 OR instr(${foldSQL(`COALESCE(json_extract(${record},'$.draft.title'),'')`)},?)>0)`;
  const total=await env.DB.prepare(`SELECT COUNT(*) AS n FROM events WHERE ${where}`).bind(q,q).first();
  const rows=await env.DB.prepare(`SELECT ${columns},${record} AS editor FROM events WHERE ${where} ORDER BY updated_at DESC,id LIMIT 20 OFFSET ?`).bind(q,q,offset).all();
  return {events:rows.results.map(e=>{const r=e.editor?JSON.parse(e.editor):null;delete e.editor;return {...e,draftTitle:r?.draft?.title||e.title,hasDraft:!!r?.dirty,archived:!!r?.archived,status:r?.archived?'archived':e.publishAt?'scheduled':e.published||e.released==='1'?'published':'draft'}}),total:total.n,limit:20,offset};
}
export async function createEventDraft(env,user,raw=emptyEvent()){
  const draft=eventDraft(raw),id=crypto.randomUUID(),now=Date.now();
  const record={version:crypto.randomUUID(),draft,history:[],archived:false,dirty:true,updatedAt:now,updatedBy:actor(user)};
  await env.DB.batch([
    env.DB.prepare('INSERT INTO events (id,title,description,format,starts_at,location,join_url,published,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').bind(id,draft.title||'Без названия',draft.description,draft.format,draft.startsAt,draft.location,draft.joinUrl,0,now),
    env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?)').bind(key(id),JSON.stringify(record))
  ]);
  await audit(env,user,'event:create',id,draft.title||'Черновик мероприятия');return readEventEditor(env,id);
}
export async function editEvent(env,user,role,id,raw,telegram){
  requirePermission(role,'edit');
  if(!id)return createEventDraft(env,user,raw.data||emptyEvent());
  const {stored:previous,...current}=await readEventEditor(env,id,{includeRecord:true});
  const action=raw.action;
  if(!['save','publish','schedule','duplicate','archive','unarchive','cancel_publication','restore'].includes(action))throw fail('Неизвестное действие.');
  if(action==='duplicate')return createEventDraft(env,user,{...current.draft,title:('Копия: '+current.draft.title).slice(0,120),publishAt:''});
  if(raw.version!==current.version)throw fail('Мероприятие изменил другой редактор. Скопируйте свой текст и обновите карточку.',409);
  if(['publish','schedule','archive','unarchive','cancel_publication'].includes(action))requirePermission(role,'publish');
  if(action==='cancel_publication'){
    if(!current.live.publishAt)throw fail('Отложенной публикации уже нет. Обновите карточку и проверьте историю доставки.',409);
    const result=await configureNotifications(env,id,{action},telegram);
    if(result.deliveries.some(d=>d.kind==='announcement'&&['sending','sent','unknown'].includes(d.status)))throw fail('Публикация уже началась. Проверьте историю доставки и сообщения в группе.',409);
    await audit(env,user,'event:cancel_publication',id,current.draft.title);return readEventEditor(env,id);
  }
  let data=raw.data?eventDraft(raw.data):current.draft;
  if(action==='restore'){
    const snapshot=current.history.find(h=>h.version===raw.restoreVersion);if(!snapshot)throw fail('Версия не найдена.',404);data=eventDraft(snapshot.data);
  }
  const publishing=['publish','schedule'].includes(action),now=Date.now();
  if(publishing){
    if(current.archived)throw fail('Сначала верните мероприятие из архива.');
    data=publicationDraft(data,action,now);
    if(data.audience!=='academy'&&!await notificationTarget(env))throw fail('Группа не подключена. Подключите её в настройках или выберите только Академию.');
    const announced=current.notifications.deliveries.find(d=>d.kind==='announcement');
    if(action==='schedule'&&['sent','sending','unknown'].includes(announced?.status))throw fail('Анонс уже отправлен или доставка требует проверки. Для новой публикации создайте копию.',409);
    if(announced?.status==='unknown'&&action==='publish')throw fail('Сначала проверьте доставку предыдущего анонса в группе. Повторная отправка заблокирована.',409);
    if(announced?.status==='sent'&&current.live.audience!==data.audience)throw fail('Место уже вышедшей публикации нельзя менять. Создайте копию мероприятия.');
  }
  const next={...(previous||{}),version:crypto.randomUUID(),draft:data,history:revision(current,user,action,current.draft),archived:action==='archive'?true:action==='unarchive'?false:current.archived,dirty:!publishing,updatedAt:now,updatedBy:actor(user)};
  if(!publishing&&!['archive','unarchive'].includes(action))await writeRecord(env,key(id),next,previous);
  else {
    // Reserve the exact editor/live versions and reject a publication already claimed by cron.
    const guard="EXISTS (SELECT 1 FROM settings WHERE key=? AND value=?)";
    const guardArgs=[key(id),JSON.stringify(next)];
    const statements=[env.DB.prepare("INSERT INTO settings (key,value) SELECT ?,? WHERE EXISTS (SELECT 1 FROM events WHERE id=? AND updated_at=?) AND NOT EXISTS (SELECT 1 FROM event_deliveries WHERE event_id=? AND status='sending') ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value=?").bind(key(id),JSON.stringify(next),id,current.live.updatedAt,id,previous?JSON.stringify(previous):'')];
    statements.push(env.DB.prepare(`UPDATE event_deliveries SET status='cancelled' WHERE event_id=? AND status='pending' AND ${guard}`).bind(id,...guardArgs),env.DB.prepare(`DELETE FROM settings WHERE key IN (?,?) AND ${guard}`).bind('events:publish:'+id,'events:released:'+id,...guardArgs));
    if(publishing){
      statements.push(env.DB.prepare(`UPDATE events SET title=?,description=?,format=?,starts_at=?,location=?,join_url=?,published=?,updated_at=? WHERE id=? AND ${guard}`).bind(data.title,data.description,data.format,data.startsAt,data.location,data.joinUrl,Number(action==='publish'&&data.audience!=='group'),Math.max(now,current.live.updatedAt+1),id,...guardArgs));
      for(const [name,value] of [['photo',data.photoUrl],['audience',data.audience],['released',action==='publish'?'1':'']])statements.push(env.DB.prepare(`INSERT INTO settings (key,value) SELECT ?,? WHERE ${guard} ON CONFLICT(key) DO UPDATE SET value=excluded.value`).bind('events:'+name+':'+id,value,...guardArgs));
    }else statements.push(env.DB.prepare(`UPDATE events SET published=0,updated_at=MAX(updated_at+1,?) WHERE id=? AND ${guard}`).bind(now,id,...guardArgs));
    const results=await env.DB.batch(statements);
    if(Number(results[0].meta?.changes??results[0].changes)!==1)throw fail('Мероприятие уже изменилось или публикуется. Обновите карточку.',409);
    if(publishing)await configureNotifications(env,id,{action:action==='schedule'?'publish_later':'announce',publishAt:data.publishAt,minutes:data.minutes,texts:data.texts},telegram,now);
  }
  // Autosaves keep a bounded history; the audit records deliberate management actions.
  if(action!=='save'||!raw.autosave)await audit(env,user,'event:'+action,id,data.title);
  return readEventEditor(env,id);
}
