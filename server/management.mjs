import { contentCatalog, contentEntry, validateContent } from '../public/content-model.js';
import { modules } from '../public/curriculum.js';
import { DEFAULT_REGISTRATION_URL, externalURL } from '../public/community-data.js';
import { notificationTarget } from './events.mjs';

export const fail=(message,status=400)=>Object.assign(new Error(message),{status});
export const setting=async(env,key)=>(await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(key).first())?.value||'';
export const getRecord=async(env,key)=>{const value=await setting(env,key);return value?JSON.parse(value):null};
export async function writeRecord(env,key,next,previous){
  const result=await env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value=?').bind(key,JSON.stringify(next),previous?JSON.stringify(previous):'').run();
  if(Number(result.meta?.changes??result.changes)!==1)throw fail('Запись уже изменилась. Обновите её перед сохранением.',409);
}
const names=env=>[...new Set([env.ADMIN_USERNAME||'',...(env.ADDITIONAL_ADMIN_USERNAMES||'').split(',')].map(n=>n.trim().replace(/^@/,'').toLowerCase()).filter(Boolean))];
export async function roleFor(env,user){
  if(!Number.isSafeInteger(user?.id)||user.id<=0)return null;
  const configured=names(env);
  if(configured[0]&&String(user.id)===await setting(env,'admin_id:'+configured[0]))return 'owner';
  const override=await setting(env,'manage:access:'+user.id);
  if(override)return ['admin','editor'].includes(override)?override:null;
  for(const name of configured.slice(1))if(String(user.id)===await setting(env,'admin_id:'+name))return 'admin';
  return null;
}
export const permissions=role=>({edit:!!role,publish:['owner','admin'].includes(role),learners:['owner','admin'].includes(role),settings:role==='owner',access:role==='owner',backup:role==='owner'});
export function requirePermission(role,permission){if(!permissions(role)[permission])throw fail('Недостаточно прав для этого действия.',403)}
export async function audit(env,user,action,target,label=''){
  const entry={id:crypto.randomUUID(),at:Date.now(),actor:{id:user.id,name:String(user.first_name||'Администратор').slice(0,100)},action,target,label:String(label).slice(0,200)};
  await env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?)').bind('manage:audit:'+entry.at+':'+entry.id,JSON.stringify(entry)).run();
}
export function revision(old,user,action,data){
  const entry={version:old.version,at:old.updatedAt||Date.now(),actor:old.updatedBy||{id:user.id,name:user.first_name},action,data};
  const history=[...(old.history||[]),entry].filter(e=>e.data).slice(-20);
  // Keep the whole record below D1's 2 MB row limit, including Cyrillic UTF-8.
  while(history.length&&new TextEncoder().encode(JSON.stringify(history)).length>900000)history.shift();
  return history;
}
export const actor=user=>({id:user.id,name:String(user.first_name||'Администратор').slice(0,100)});
export const foldSQL=column=>[...'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ'].reduce((sql,char)=>`replace(${sql},'${char}','${char.toLowerCase()}')`,`lower(${column})`);

export async function catalog(env){
  const rows=await env.DB.prepare("SELECT key,value FROM settings WHERE key LIKE 'cms:doc:%'").all();
  const saved=new Map(rows.results.map(r=>[r.key.slice(8),JSON.parse(r.value)]));
  return contentCatalog.map(entry=>{const r=saved.get(entry.key);return {...entry,title:r?.draft?.title||r?.published?.title||entry.label,status:r?.archived?'archived':r?.draft&&JSON.stringify(r.draft)!==JSON.stringify(r.published)?'draft':r?.published?'published':'original',updatedAt:r?.updatedAt||null,updatedBy:r?.updatedBy||null}});
}
export async function overview(env,role){
  const now=new Date().toISOString();
  const events=await env.DB.prepare("SELECT id,title,starts_at AS startsAt,(published=1 OR EXISTS (SELECT 1 FROM settings WHERE key='events:released:'||events.id AND value='1')) AS published,COALESCE((SELECT value FROM settings WHERE key='events:publish:'||events.id),'') AS publishAt FROM events WHERE starts_at>=? AND NOT EXISTS (SELECT 1 FROM settings WHERE key='manage:event:'||events.id AND json_extract(value,'$.archived')=1) ORDER BY starts_at LIMIT 6").bind(now).all();
  const docs=await catalog(env);
  const drafts=await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE published=0 AND NOT EXISTS (SELECT 1 FROM settings WHERE key='events:released:'||events.id AND value='1') AND NOT EXISTS (SELECT 1 FROM settings WHERE key='events:publish:'||events.id) AND NOT EXISTS (SELECT 1 FROM settings WHERE key='manage:event:'||events.id AND json_extract(value,'$.archived')=1)").first();
  const failed=await env.DB.prepare("SELECT d.event_id AS eventId,e.title,d.kind,d.minutes,d.status,d.error,d.due_at AS dueAt FROM event_deliveries d JOIN events e ON e.id=d.event_id WHERE d.status IN ('failed','unknown') AND d.due_at>? ORDER BY d.due_at DESC LIMIT 10").bind(Date.now()-7*86400000).all();
  const users=permissions(role).learners?await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first():null;
  return {events:events.results,materialDrafts:docs.filter(d=>d.status==='draft').slice(0,6),counts:{materialDrafts:docs.filter(d=>d.status==='draft').length,eventDrafts:drafts.n,participants:users?.n??null},alerts:permissions(role).publish?failed.results:[]};
}
export async function learners(env,url){
  const q=(url.searchParams.get('q')||'').trim().replace(/^@/,'').slice(0,100).toLowerCase();
  const offset=Number(url.searchParams.get('offset')||0),filter=url.searchParams.get('filter')||'all';
  if(!Number.isSafeInteger(offset)||offset<0||!['all','new','active','inactive','completed','learning'].includes(filter))throw fail('Некорректный фильтр.');
  const totalUnits=modules.reduce((n,m)=>n+m.lessons.length+1,0),week=Date.now()-7*86400000;
  const count="(SELECT COUNT(*) FROM progress WHERE user_id=u.id)";
  const filters={all:'1',new:count+'=0',active:'last_seen>='+week,inactive:'last_seen<'+week,completed:count+'>='+totalUnits,learning:count+'>0 AND '+count+'<'+totalUnits};
  // SQLite lower() is ASCII-only; names in this Academy are often Cyrillic.
  const nameFold=foldSQL('first_name');
  const where=`(instr(${nameFold},?)>0 OR instr(lower(username),?)>0 OR instr(CAST(id AS TEXT),?)>0) AND (${filters[filter]})`;
  const total=await env.DB.prepare(`SELECT COUNT(*) AS n FROM users u WHERE ${where}`).bind(q,q,q).first();
  const rows=await env.DB.prepare(`SELECT id,first_name,username,last_seen,${count} AS completedUnits FROM users u WHERE ${where} ORDER BY last_seen DESC,id DESC LIMIT 20 OFFSET ?`).bind(q,q,q,offset).all();
  const people=await Promise.all(rows.results.map(async user=>{const p=await env.DB.prepare('SELECT item_id,kind FROM progress WHERE user_id=?').bind(user.id).all();return {...user,progress:{completed:p.results.filter(r=>r.kind==='lesson').map(r=>r.item_id),passed:p.results.filter(r=>r.kind==='quiz').map(r=>r.item_id)}}}));
  return {learners:people,total:total.n,offset,limit:20,totalUnits};
}
export async function settingsView(env,role){
  requirePermission(role,'publish');
  return {registrationUrl:await setting(env,'registration_url')||DEFAULT_REGISTRATION_URL,channelUrl:await setting(env,'channel_url'),chatUrl:await setting(env,'chat_url'),target:await notificationTarget(env),timezone:'Europe/Moscow'};
}
export async function saveSettings(env,user,role,raw){
  requirePermission(role,'settings');
  const values=[];
  for(const [name,key] of [['registrationUrl','registration_url'],['channelUrl','channel_url'],['chatUrl','chat_url']]){
    const value=raw[name];if(typeof value!=='string'||value.length>2048)throw fail('Проверьте ссылки.');
    const url=value.trim()?externalURL(value.trim()):'';
    if((!url&&name==='registrationUrl')||(value.trim()&&!url)||(['channelUrl','chatUrl'].includes(name)&&url&&new URL(url).hostname!=='t.me'))throw fail('Для канала и чата укажите ссылку https://t.me/…, для регистрации — действующую HTTPS-ссылку.');
    values.push(env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key,url));
  }
  await env.DB.batch(values);await audit(env,user,'settings','links','Ссылки проекта');return settingsView(env,role);
}
export async function accessView(env,role){
  requirePermission(role,'access');const configured=names(env),entries=new Map();
  for(const [i,name] of configured.entries()){const id=Number(await setting(env,'admin_id:'+name));if(id)entries.set(id,{id,role:i===0?'owner':'admin',username:name})}
  const overrides=await env.DB.prepare("SELECT key,value FROM settings WHERE key LIKE 'manage:access:%'").all();
  for(const row of overrides.results){const id=Number(row.key.slice(14));if(entries.get(id)?.role==='owner')continue;if(row.value==='none')entries.delete(id);else entries.set(id,{id,role:row.value})}
  return {people:await Promise.all([...entries.values()].map(async e=>({...e,...await env.DB.prepare('SELECT first_name,username FROM users WHERE id=?').bind(e.id).first()})))};
}
export async function saveAccess(env,user,role,raw){
  requirePermission(role,'access');const id=Number(raw.userId);
  if(!Number.isSafeInteger(id)||id<=0||!['admin','editor','none'].includes(raw.role))throw fail('Укажите Telegram ID и роль.');
  if(id===user.id||await roleFor(env,{id})==='owner')throw fail('Доступ владельца нельзя изменить здесь.');
  if(!await env.DB.prepare('SELECT id FROM users WHERE id=?').bind(id).first())throw fail('Пользователь должен сначала открыть Академию через Telegram.');
  await env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind('manage:access:'+id,raw.role).run();
  await audit(env,user,'access',String(id),raw.role);return accessView(env,role);
}
export async function auditView(env,role,url){
  requirePermission(role,'publish');const offset=Number(url.searchParams.get('offset')||0);if(!Number.isSafeInteger(offset)||offset<0)throw fail('Некорректная страница.');
  const rows=await env.DB.prepare("SELECT value FROM settings WHERE key LIKE 'manage:audit:%' ORDER BY key DESC LIMIT 30 OFFSET ?").bind(offset).all();return {entries:rows.results.map(r=>JSON.parse(r.value)),offset};
}
export async function exportBackup(env,role){
  requirePermission(role,'backup');
  const docs=await env.DB.prepare("SELECT key,value FROM settings WHERE key LIKE 'cms:doc:%'").all();
  const events=await env.DB.prepare("SELECT id,title,description,format,starts_at AS startsAt,location,join_url AS joinUrl,COALESCE((SELECT value FROM settings WHERE key='events:photo:'||events.id),'') AS photoUrl,COALESCE((SELECT value FROM settings WHERE key='events:audience:'||events.id),'both') AS audience,COALESCE((SELECT minutes FROM event_notifications WHERE event_id=events.id),'[]') AS reminderMinutes,COALESCE((SELECT value FROM settings WHERE key='events:texts:'||events.id),'{}') AS reminderTexts FROM events").all();
  const eventDrafts=await env.DB.prepare("SELECT key,value FROM settings WHERE key LIKE 'manage:event:%'").all();
  const assets=await env.DB.prepare("SELECT key,value FROM settings WHERE key LIKE 'cms:asset:%'").all();
  return {format:'armada-content-backup',version:1,createdAt:new Date().toISOString(),documents:docs.results.map(r=>({key:r.key.slice(8),data:JSON.parse(r.value).draft||JSON.parse(r.value).published})).filter(d=>d.data),events:events.results.map(e=>{const record=eventDrafts.results.find(r=>r.key==='manage:event:'+e.id),{reminderMinutes,reminderTexts,...data}=e;return {id:e.id,data:record?JSON.parse(record.value).draft:{...data,publishAt:'',minutes:JSON.parse(reminderMinutes),texts:JSON.parse(reminderTexts)}}}),assets:assets.results.map(r=>({id:r.key.slice(10),...JSON.parse(r.value)}))};
}
export function validateBackup(raw){
  if(raw?.format!=='armada-content-backup'||raw.version!==1||!Array.isArray(raw.documents)||!Array.isArray(raw.events)||!Array.isArray(raw.assets)||raw.documents.length>100||raw.events.length>1000||raw.assets.length>500)throw fail('Это не поддерживаемая резервная копия Академии.');
  const seen=new Set();
  const documents=raw.documents.map(d=>{if(!contentEntry(d.key)||seen.has(d.key))throw fail('Проверьте материалы в резервной копии.');seen.add(d.key);return {key:d.key,data:validateContent(d.key,d.data,{draft:true})}});
  const assets=raw.assets.map(a=>{if(!/^[a-f0-9-]{36}$/.test(a.id)||!['image/png','image/jpeg','image/webp','application/pdf'].includes(a.mime)||typeof a.base64!=='string'||a.base64.length>7*1024*1024||!/^[A-Za-z0-9+/]*={0,2}$/.test(a.base64))throw fail('Некорректное вложение в резервной копии.');const bytes=atob(a.base64);const valid=a.mime==='application/pdf'?bytes.startsWith('%PDF-'):a.mime==='image/png'?bytes.startsWith('\x89PNG\r\n\x1a\n'):a.mime==='image/jpeg'?bytes.startsWith('\xff\xd8\xff'):bytes.startsWith('RIFF')&&bytes.slice(8,12)==='WEBP';if(!valid)throw fail('Содержимое вложения не соответствует формату.');return {id:a.id,mime:a.mime,base64:a.base64}});
  return {documents,assets,events:raw.events};
}
