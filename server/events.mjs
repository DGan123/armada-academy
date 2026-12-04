import { validateEvent } from '../public/community-data.js';
const columns='id,title,description,format,starts_at AS startsAt,location,join_url AS joinUrl,published,updated_at AS updatedAt';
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
  const e=validateEvent(raw);const updatedAt=Date.now();
  if(id){
    if(!await env.DB.prepare('SELECT id FROM events WHERE id = ?').bind(id).first())return null;
    await env.DB.prepare('UPDATE events SET title=?,description=?,format=?,starts_at=?,location=?,join_url=?,published=?,updated_at=? WHERE id=?').bind(e.title,e.description,e.format,e.startsAt,e.location,e.joinUrl,Number(e.published),updatedAt,id).run();
  }else{
    id=crypto.randomUUID();
    await env.DB.prepare('INSERT INTO events (id,title,description,format,starts_at,location,join_url,published,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').bind(id,e.title,e.description,e.format,e.startsAt,e.location,e.joinUrl,Number(e.published),updatedAt).run();
  }
  return {id,...e,updatedAt};
}
