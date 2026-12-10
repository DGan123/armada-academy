import { externalURL, validateEvent, validateReminderTexts } from './community-data.js';

export const emptyEvent=()=>({title:'',description:'',photoUrl:'',format:'online',startsAt:'',location:'',joinUrl:'',audience:'both',publishAt:'',minutes:[60,30,15],texts:{}});
export function eventDraft(raw){
  if(!raw||typeof raw!=='object')throw new Error('Проверьте данные мероприятия.');
  const out=emptyEvent();
  for(const [key,max] of Object.entries({title:120,description:4000,photoUrl:2048,startsAt:30,location:300,joinUrl:2048,publishAt:30})){
    if(typeof raw[key]!=='string'||raw[key].length>max)throw new Error('Проверьте поле «'+key+'».');out[key]=raw[key];
  }
  for(const key of ['photoUrl','joinUrl'])if(out[key]&&!externalURL(out[key]))throw new Error('Ссылки должны начинаться с https://.');
  for(const key of ['startsAt','publishAt'])if(out[key]&&(!Number.isFinite(Date.parse(out[key]))||new Date(out[key]).toISOString()!==out[key]))throw new Error('Проверьте дату и время.');
  if(!['online','offline'].includes(raw.format)||!['academy','group','both'].includes(raw.audience))throw new Error('Выберите формат и место публикации.');
  if(!Array.isArray(raw.minutes)||raw.minutes.length>8||raw.minutes.some(n=>!Number.isInteger(n)||n<0||n>10080))throw new Error('Выберите до 8 интервалов от 0 до 10080 минут.');
  return {...out,format:raw.format,audience:raw.audience,minutes:[...new Set(raw.minutes)].sort((a,b)=>b-a),texts:validateReminderTexts(raw.texts)};
}
export function publicationDraft(raw,action,now=Date.now()){
  const data=eventDraft(raw);validateEvent({...data,published:false});
  if(Date.parse(data.startsAt)<=now)throw new Error('Укажите будущее время проведения.');
  if(action==='schedule'&&(!data.publishAt||Date.parse(data.publishAt)<=now||Date.parse(data.publishAt)>=Date.parse(data.startsAt)))throw new Error('Публикация должна выйти в будущем, до начала мероприятия.');
  return {...data,minutes:data.audience==='academy'?[]:data.minutes};
}
