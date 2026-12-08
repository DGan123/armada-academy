import { contentEntry, validateContent } from '../public/content-model.js';

const prefix='cms:doc:';
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
export async function boundedBody(request,limit){
  if(Number(request.headers.get('Content-Length'))>limit)throw fail('Файл или текст слишком большой',413);
  const reader=request.body?.getReader();if(!reader)return new Uint8Array();
  const chunks=[];let size=0;
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>limit){await reader.cancel();throw fail('Файл или текст слишком большой',413)}chunks.push(value)}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length}return bytes;
}
export async function publishedContent(env){
  const rows=await env.DB.prepare("SELECT key,value FROM settings WHERE key LIKE 'cms:doc:%'").all();const documents={};
  for(const row of rows.results){const key=row.key.slice(prefix.length);if(!contentEntry(key))continue;const record=JSON.parse(row.value);if(record.published)documents[key]=validateContent(key,record.published)}
  return {documents};
}
export async function editContent(request,env){
  const method=request.method;
  if(!['GET','PUT'].includes(method))throw fail('Method not allowed',405);
  let input;if(method==='PUT'){try{input=JSON.parse(new TextDecoder().decode(await boundedBody(request,128*1024)))}catch(error){if(error.status)throw error;throw fail('Некорректный JSON')}}
  const key=method==='GET'?new URL(request.url).searchParams.get('key'):input?.key;
  if(!contentEntry(key))throw fail('Материал не найден',404);
  const row=await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(prefix+key).first();
  const old=row?JSON.parse(row.value):{version:null,draft:null,published:null,previous:null,updatedAt:null};
  if(method==='GET')return {key,...old};
  if(!['save','publish','restore'].includes(input.action))throw fail('Неизвестное действие');
  if(input.version!==old.version)throw fail('Материал уже изменён. Скопируйте свой текст и загрузите свежую версию.',409);
  let data;
  if(input.action==='restore'){if(!old.previous)throw fail('Предыдущей публикации пока нет');data=old.previous}
  else {try{data=validateContent(key,input.data)}catch(error){throw fail(error.message)}}
  const next={...old,version:crypto.randomUUID(),draft:data,updatedAt:Date.now()};
  if(input.action!=='save'){next.previous=old.published;next.published=data;}
  // Compare the entire previous record atomically: two editors cannot overwrite one another.
  const result=await env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value = ?').bind(prefix+key,JSON.stringify(next),row?.value??'').run();
  if(Number(result.meta?.changes??result.changes)!==1)throw fail('Материал уже изменён. Загрузите свежую версию.',409);
  return {key,...next};
}
export async function uploadMedia(request,env){
  if(request.method!=='POST')throw fail('Method not allowed',405);
  const bytes=await boundedBody(request,400*1024);const mime=request.headers.get('Content-Type');
  const png=bytes.length>=8&&[137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v);
  const jpeg=bytes.length>=4&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
  const webp=bytes.length>=12&&new TextDecoder().decode(bytes.slice(0,4))==='RIFF'&&new TextDecoder().decode(bytes.slice(8,12))==='WEBP';
  if(!(mime==='image/png'&&png||mime==='image/jpeg'&&jpeg||mime==='image/webp'&&webp))throw fail('Допустимы фотографии JPEG, PNG и WebP.');
  let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.slice(i,i+8192));
  const id=crypto.randomUUID();await env.DB.prepare('INSERT INTO settings (key,value) VALUES (?,?)').bind('cms:asset:'+id,JSON.stringify({mime,base64:btoa(binary)})).run();
  return {url:new URL('/api/media/'+id,request.url).href};
}
export async function readMedia(env,id,headers){
  const row=await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind('cms:asset:'+id).first();if(!row)return new Response('Not found',{status:404,headers});
  const asset=JSON.parse(row.value);return new Response(Uint8Array.from(atob(asset.base64),c=>c.charCodeAt(0)),{headers:{...headers,'Content-Type':asset.mime,'X-Content-Type-Options':'nosniff','Cache-Control':'public, max-age=31536000, immutable'}});
}
