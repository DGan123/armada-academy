import * as manage from './management.mjs';
import { listManagedEvents, readEventEditor, editEvent } from './admin-events.mjs';
import { emptyEvent, eventDraft } from '../public/event-model.js';
import { boundedBody } from './content.mjs';

async function body(request,limit=128*1024){try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await boundedBody(request,limit)))}catch(e){if(e.status)throw e;throw manage.fail('Некорректный JSON.')}}
function method(request,allowed){if(!allowed.includes(request.method))throw manage.fail('Method not allowed',405)}
export async function managementAPI(request,env,user,role,telegram){
  manage.requirePermission(role,'edit');
  const url=new URL(request.url),path=url.pathname.replace('/api/admin/management/','');
  if(path==='overview'){method(request,['GET']);return manage.overview(env,role)}
  if(path==='catalog'){method(request,['GET']);return {items:await manage.catalog(env)}}
  if(path==='learners'){method(request,['GET']);manage.requirePermission(role,'learners');return manage.learners(env,url)}
  if(path==='settings'){method(request,['GET','PUT']);return request.method==='GET'?manage.settingsView(env,role):manage.saveSettings(env,user,role,await body(request))}
  if(path==='access'){method(request,['GET','PUT']);return request.method==='GET'?manage.accessView(env,role):manage.saveAccess(env,user,role,await body(request))}
  if(path==='audit'){method(request,['GET']);return manage.auditView(env,role,url)}
  if(path==='backup'){method(request,['GET','POST']);manage.requirePermission(role,'backup');return request.method==='GET'?manage.exportBackup(env,role):restoreBackup(env,user,await body(request,12*1024*1024))}
  if(path==='events'){method(request,['GET','POST']);return request.method==='GET'?listManagedEvents(env,url):editEvent(env,user,role,null,await body(request),telegram)}
  const id=path.match(/^events\/([a-f0-9-]{36})$/)?.[1];
  if(id){method(request,['GET','PUT']);return request.method==='GET'?readEventEditor(env,id):editEvent(env,user,role,id,await body(request),telegram)}
  throw manage.fail('Not found',404);
}

export async function restoreBackup(env,user,raw){
  let checked,events;const eventIds=new Set(),now=Date.now(),assetIds=new Set();
  try{
    checked=manage.validateBackup(raw);
    events=checked.events.map(e=>{if(typeof e?.id!=='string'||eventIds.has(e.id))throw manage.fail('Проверьте мероприятия в копии.');eventIds.add(e.id);return {id:crypto.randomUUID(),draft:eventDraft({...emptyEvent(),...e.data,publishAt:''})}});
    for(const a of checked.assets){if(assetIds.has(a.id)||a.base64.length>1400000)throw manage.fail('Повторяющееся или слишком большое вложение.');assetIds.add(a.id)}
  }catch(e){if(e.status)throw e;throw manage.fail(e.message)}
  const docs=(await env.DB.prepare("SELECT key,value FROM settings WHERE key LIKE 'cms:doc:%'").all()).results;
  const settings=[],expected=[];
  for(const d of checked.documents){
    const key='cms:doc:'+d.key,old=JSON.parse(docs.find(r=>r.key===key)?.value||'null');
    expected.push({key,version:old?.version??null});
    settings.push({key,value:JSON.stringify({...old,version:crypto.randomUUID(),draft:d.data,history:manage.revision(old||{},user,'backup:restore',old?.draft||old?.published),updatedAt:now,updatedBy:manage.actor(user)})});
  }
  for(const e of events)settings.push({key:'manage:event:'+e.id,value:JSON.stringify({version:crypto.randomUUID(),draft:e.draft,history:[],archived:false,dirty:true,updatedAt:now,updatedBy:manage.actor(user)})});
  const assets=checked.assets.map(a=>({key:'cms:asset:'+a.id,value:JSON.stringify({mime:a.mime,base64:a.base64})}));
  const existing=(await env.DB.prepare("SELECT key,value FROM settings WHERE key LIKE 'cms:asset:%'").all()).results;
  for(const a of assets)if(existing.some(r=>r.key===a.key&&r.value!==a.value))throw manage.fail('Вложение с таким ID уже существует и отличается. Восстановление отменено.',409);
  const marker='manage:restore:'+crypto.randomUUID();
  const guard='EXISTS (SELECT 1 FROM settings WHERE key=?)';
  const statements=[env.DB.prepare("INSERT INTO settings (key,value) SELECT ?,'1' WHERE NOT EXISTS (SELECT 1 FROM json_each(?) j LEFT JOIN settings s ON s.key=json_extract(j.value,'$.key') WHERE COALESCE(json_extract(s.value,'$.version'),'')<>COALESCE(json_extract(j.value,'$.version'),''))").bind(marker,JSON.stringify(expected))];
  const chunks=rows=>{const out=[];let current=[],size=2;for(const row of rows){const n=new TextEncoder().encode(JSON.stringify(row)).length;if(n>1800000)throw manage.fail('Один из материалов или файлов слишком большой.');if(size+n>1800000){out.push(current);current=[];size=2}current.push(row);size+=n+1}if(current.length)out.push(current);return out};
  // An immutable-asset conflict aborts the transaction, including concurrent restores.
  for(const chunk of chunks(assets))statements.push(env.DB.prepare(`INSERT INTO settings (key,value) SELECT json_extract(value,'$.key'),json_extract(value,'$.value') FROM json_each(?) WHERE ${guard} ON CONFLICT(key) DO UPDATE SET value=CASE WHEN settings.value=excluded.value THEN settings.value ELSE NULL END`).bind(JSON.stringify(chunk),marker));
  for(const chunk of chunks(settings))statements.push(env.DB.prepare(`INSERT INTO settings (key,value) SELECT json_extract(value,'$.key'),json_extract(value,'$.value') FROM json_each(?) WHERE ${guard} ON CONFLICT(key) DO UPDATE SET value=excluded.value`).bind(JSON.stringify(chunk),marker));
  for(const chunk of chunks(events))statements.push(env.DB.prepare(`INSERT INTO events (id,title,description,format,starts_at,location,join_url,published,updated_at) SELECT json_extract(value,'$.id'),COALESCE(NULLIF(json_extract(value,'$.draft.title'),''),'Без названия'),json_extract(value,'$.draft.description'),json_extract(value,'$.draft.format'),json_extract(value,'$.draft.startsAt'),json_extract(value,'$.draft.location'),json_extract(value,'$.draft.joinUrl'),0,? FROM json_each(?) WHERE ${guard}`).bind(now,JSON.stringify(chunk),marker));
  statements.push(env.DB.prepare('DELETE FROM settings WHERE key=?').bind(marker));
  if(statements.length>35)throw manage.fail('Копия слишком большая для одного восстановления.');
  const result=await env.DB.batch(statements);
  if(Number(result[0].meta?.changes??result[0].changes)!==1)throw manage.fail('Материалы изменились во время восстановления. Повторите после обновления.',409);
  await manage.audit(env,user,'backup:restore','content',`${checked.documents.length} материалов, ${events.length} мероприятий`);
  return {documents:checked.documents.length,events:events.length,message:'Восстановлено в черновики. Публикации и напоминания не запускались.'};
}
