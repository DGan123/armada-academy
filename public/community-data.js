export const DEFAULT_REGISTRATION_URL='https://app.pulse-platform.io/register?ref=PLS44ED01DA';

export function externalURL(value){
  if(typeof value!=='string'||value.length>2048)return '';
  try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password?u.href:''}catch{return ''}
}

export function validateEvent(raw){
  const text=(key,max)=>typeof raw?.[key]==='string'&&raw[key].trim().length<=max?raw[key].trim():null;
  const title=text('title',120),description=text('description',4000),location=text('location',300);
  if(!title||description===null||location===null)throw new Error('Заполните название (до 120 символов), описание (до 4000) и место (до 300).');
  if(!['online','offline'].includes(raw.format))throw new Error('Выберите формат: онлайн или офлайн.');
  if(typeof raw.startsAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw.startsAt)||!Number.isFinite(Date.parse(raw.startsAt)))throw new Error('Укажите дату и время мероприятия.');
  if(new Date(raw.startsAt).toISOString()!==raw.startsAt)throw new Error('Некорректная дата мероприятия.');
  if(typeof raw.published!=='boolean')throw new Error('Укажите статус публикации.');
  if(typeof raw.joinUrl!=='string'||(raw.joinUrl.trim()&&!externalURL(raw.joinUrl.trim())))throw new Error('Ссылка должна начинаться с https:// и не содержать логин или пароль.');
  const joinUrl=raw.joinUrl.trim()?externalURL(raw.joinUrl.trim()):'';
  if(raw.photoUrl!==undefined&&(typeof raw.photoUrl!=='string'||(raw.photoUrl.trim()&&!externalURL(raw.photoUrl.trim()))))throw new Error('Для фотографии нужна ссылка https:// без логина и пароля.');
  const photoUrl=raw.photoUrl?.trim()?externalURL(raw.photoUrl.trim()):'';
  if(raw.format==='online'&&!joinUrl)throw new Error('Для онлайн-мероприятия добавьте ссылку подключения.');
  if(raw.format==='offline'&&!location)throw new Error('Для офлайн-мероприятия укажите город и адрес.');
  return {title,description,format:raw.format,startsAt:raw.startsAt,location,joinUrl,photoUrl,published:raw.published};
}

export const eventTime=value=>new Intl.DateTimeFormat('ru-RU',{dateStyle:'long',timeStyle:'short',timeZone:'Europe/Moscow'}).format(new Date(value))+' МСК';
export const eventLocalTime=value=>value?new Date(Date.parse(value)+3*3600000).toISOString().slice(0,16):'';

export function validateReminderTexts(raw={}){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Укажите текст напоминаний.');
  if(Object.keys(raw).length>12)throw new Error('Можно сохранить до 12 текстов напоминаний.');
  const result={};
  for(const [key,value] of Object.entries(raw)){
    if(!/^(0|[1-9]\d{0,4})$/.test(key)||Number(key)>10080)throw new Error('Некорректный интервал для текста напоминания.');
    if(typeof value!=='string'||value.length>2000)throw new Error('Каждый текст напоминания должен быть не длиннее 2000 символов.');
    result[key]=value.trim();
  }
  return result;
}

// Shared by the preview and Telegram. Authored content always remains literal.
export function notificationMessageParts(event,kind,minutes,texts={}){
  const heading=kind==='announcement'?(event.format==='offline'?'Офлайн-мероприятие':'Онлайн-мероприятие')+' · Armada Community':minutes===0?(event.format==='offline'?'Мероприятие начинается':'Мы в эфире'):`Начинаем через ${minutes} мин.`;
  const custom=kind==='reminder'?texts[String(minutes)]:'';
  const body=custom||event.description||'';
  const limit=externalURL(event.photoUrl)?4000:2800;
  const description=body.slice(0,limit).replace(/[\uD800-\uDBFF]$/,'');
  const date=Number.isFinite(Date.parse(event.startsAt))?eventTime(event.startsAt):'Дата и время мероприятия';
  return [heading,event.title||'Название мероприятия','Начало: '+date,...(event.format==='offline'&&event.location?['Место: '+event.location]:[]),...(description?[description+(body.length>limit?'…':'')]:[])];
}

export const notificationMessageText=(event,kind,minutes,texts={})=>notificationMessageParts(event,kind,minutes,texts).join('\n\n');
