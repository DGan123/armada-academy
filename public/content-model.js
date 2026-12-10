import { modules as originalModules, glossary as originalGlossary } from './curriculum.js';
import { escapeHTML as esc, markdown } from './lib.js';
import { externalURL } from './community-data.js';

const field=(key,label,value,selector)=>({key,label,value,selector});
const page=(label,title,subtitle,extra=[])=>({label,fields:[field('title','Заголовок',title,'.page-head h1'),field('subtitle','Описание',subtitle,'.page-head p'),...extra]});
export const pages={
  home:page('Главная','Ваш путь начинается здесь','Разберитесь в экосистеме Armada. Шаг за шагом, от основ к продуктам.',[
    field('heroTitle','Заголовок обложки','Понимать больше. Двигаться увереннее.','.hero h2'),field('heroText','Текст обложки','Знакомство с экосистемой, её продуктами и возможностями — в одном маршруте.','.hero-content > p'),
    field('bannerTitle','Заголовок сообщества','Вы не одни на этом пути','.bottom-banner h3'),field('bannerText','Текст сообщества','Вопросы, опыт и поддержка — в пространстве Armada.','.bottom-banner p')]),
  courses:page('Обучение','Обучение','Выберите тему или двигайтесь по маршруту: основы, продукты, сообщество.'),
  library:page('Библиотека','Библиотека','Конспекты и термины — когда хочется разобраться подробнее.',[
    field('notice','Примечание','Закрытые уроки, записи BoostCamp и материалы личного кабинета не входят в эту подборку.','.notice')]),
  community:page('Сообщество','Вместе с Armada','Оставайтесь на связи и задавайте вопросы по ходу обучения.',[
    field('heroTitle','Заголовок обложки','Сообщество, с которым растёшь','.community-hero h1'),field('heroText','Текст обложки','Обменивайтесь опытом, изучайте новое и помогайте друг другу разобраться.','.community-hero p'),
    field('joinTitle','Заголовок приглашения','Станьте частью Armada','.join-banner h2'),field('joinText','Текст приглашения','Регистрация в сообществе на платформе Pulse.','.join-banner p')]),
  events:page('Мероприятия','Мероприятия','Онлайн-встречи и живое общение с Armada Community.'),
  profile:page('Мой прогресс','Мой прогресс','Каждый пройденный урок — ещё одна часть общей картины.'),
  glossary:page('Словарь','Словарь новичка','Короткие объяснения терминов, которые встречаются в уроках.')
};
export const original=structuredClone(originalModules);
export const contentCatalog=[
  ...[['vpn','VPN'],['exchanges','Биржи и кошельки'],['crypto','Покупка криптовалюты'],['banks','Банки: что важно знать'],['communication','Как общаться без VPN'],['navigation','Навигация по проекту']].map(([id,label])=>({key:'guide:'+id,label,group:'Инструкции бота',type:'guide'})),
  ...Object.entries(pages).map(([id,p])=>({key:`page:${id}`,label:p.label,group:'Вкладки',type:'page'})),
  ...original.flatMap(m=>[
    {key:`module:${m.id}`,label:m.title,group:'Модули',type:'module'},
    ...m.lessons.map(l=>({key:`lesson:${l.id}`,label:`${m.title} → ${l.title}`,group:'Уроки',type:'lesson'})),
    {key:`quiz:${m.id}`,label:`Тест: ${m.title}`,group:'Тесты',type:'quiz'},
    {key:`reference:${m.id}`,label:m.reference,group:'Конспекты',type:'reference'}]),
  {key:'reference:comparison',label:'Сравнение финансовых продуктов',group:'Конспекты',type:'reference'},
  {key:'glossary:terms',label:'Термины и определения',group:'Словарь',type:'glossary'}
];
export const contentEntry=key=>contentCatalog.find(x=>x.key===key);
export function defaultContent(key,reference={}){
  const [type,id]=key.split(':');const m=original.find(x=>x.id===id);
  if(type==='page')return {...Object.fromEntries(pages[id].fields.map(f=>[f.key,f.value])),body:'',media:[]};
  if(type==='module')return {title:m.title,description:m.description,tag:m.tag,minutes:m.minutes,body:'',media:[]};
  if(type==='lesson'){const l=original.flatMap(x=>x.lessons).find(x=>x.id===id);return {title:l.title,body:l.body,takeaway:l.takeaway,media:[]};}
  if(type==='quiz')return {questions:structuredClone(m.quiz)};
  if(type==='reference')return {title:id==='comparison'?'Сравнение финансовых продуктов':m.reference,body:(reference[id==='comparison'?'Сравнение финансовых продуктов':m.reference]||[]).join('\n\n'),media:[]};
  if(type==='glossary')return {terms:structuredClone(originalGlossary)};
  if(type==='guide')return {title:contentEntry(key).label,body:'Материал готовится.',media:[],attachment:'original',attachmentUrl:''};
  throw new Error('Раздел не найден');
}
const text=(v,max,required=false)=>{if(typeof v!=='string'||v.length>max||(required&&!v.trim()))throw new Error(`Проверьте текст: максимум ${max} символов, обязательные поля не должны быть пустыми.`);return v.trim();};
export function validateContent(key,raw,{draft=false}={}){
  const entry=contentEntry(key);if(!entry||!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Неизвестный материал');
  const data={};
  if(entry.type==='quiz'){
    if(!Array.isArray(raw.questions)||raw.questions.length<1||raw.questions.length>20)throw new Error('В тесте должно быть от 1 до 20 вопросов.');
    data.questions=raw.questions.map(q=>{if(!q||!Array.isArray(q.options)||q.options.length<2||q.options.length>6||!Number.isInteger(q.correct)||q.correct<0||q.correct>=q.options.length)throw new Error('Укажите 2–6 вариантов ответа и один правильный.');return {text:text(q.text,1000,!draft),options:q.options.map(x=>text(x,500,!draft)),correct:q.correct,explanation:text(q.explanation,2000)};});return data;
  }
  if(entry.type==='glossary'){
    if(!Array.isArray(raw.terms)||raw.terms.length<1||raw.terms.length>100)throw new Error('Добавьте от 1 до 100 терминов.');
    return {terms:raw.terms.map(pair=>{if(!Array.isArray(pair)||pair.length!==2)throw new Error('Проверьте термин и определение');return [text(pair[0],160,!draft),text(pair[1],2000,!draft)];})};
  }
  if(entry.type==='page')for(const f of pages[key.split(':')[1]].fields)data[f.key]=text(raw[f.key],2000,f.key==='title'&&!draft);
  else data.title=text(raw.title,200,!draft);
  data.body=text(raw.body,50000);
  if(entry.type==='guide'){
    data.body=text(raw.body,3500,!draft);
    if(!['original','none','photo','document'].includes(raw.attachment))throw new Error('Выберите вложение.');
    data.attachment=raw.attachment;data.attachmentUrl=text(raw.attachmentUrl,2048);
    if(['photo','document'].includes(data.attachment)&&!(draft&&!data.attachmentUrl)&&!externalURL(data.attachmentUrl))throw new Error('Добавьте HTTPS-ссылку на вложение.');
    if((data.attachment==='document'||key==='guide:banks'&&data.attachment==='original')&&data.body.length+data.title.length>900)throw new Error('Текст подписи к PDF — до 900 символов вместе с заголовком.');
    data.media=[];return data;
  }
  if(entry.type==='lesson')data.takeaway=text(raw.takeaway,2000);
  if(entry.type==='module'){data.description=text(raw.description,2000);data.tag=text(raw.tag,80);if(!Number.isInteger(raw.minutes)||raw.minutes<1||raw.minutes>600)throw new Error('Продолжительность — от 1 до 600 минут.');data.minutes=raw.minutes;}
  if(!Array.isArray(raw.media)||raw.media.length>8)throw new Error('Можно добавить до 8 фото и видео.');
  data.media=raw.media.map(item=>{if(!item||!['image','video'].includes(item.type)||!externalURL(item.url))throw new Error('Для фото и видео нужна действующая ссылка https://.');return {type:item.type,url:externalURL(item.url),caption:text(item.caption,300)};});
  return data;
}
export function mediaHTML(media=[]){return media.map(item=>{
  const url=externalURL(item.url);if(!url)return '';const caption=esc(item.caption||'');
  if(item.type==='image')return `<figure class="content-media"><img src="${esc(url)}" alt="${caption}" loading="lazy" referrerpolicy="no-referrer">${caption?`<figcaption>${caption}</figcaption>`:''}</figure>`;
  const parsed=new URL(url);let youtube='';if(['youtube.com','www.youtube.com','m.youtube.com'].includes(parsed.hostname))youtube=parsed.searchParams.get('v')||parsed.pathname.match(/^\/(?:shorts|embed)\/([\w-]{11})$/)?.[1]||'';if(parsed.hostname==='youtu.be')youtube=parsed.pathname.slice(1);
  if(/^[\w-]{11}$/.test(youtube))return `<figure class="content-media"><iframe src="https://www.youtube-nocookie.com/embed/${youtube}" title="${caption||'Видео урока'}" loading="lazy" referrerpolicy="no-referrer" allow="fullscreen; picture-in-picture" allowfullscreen></iframe>${caption?`<figcaption>${caption}</figcaption>`:''}</figure>`;
  if(/\.(mp4|webm)$/i.test(parsed.pathname))return `<figure class="content-media"><video controls playsinline preload="metadata" src="${esc(url)}"></video>${caption?`<figcaption>${caption}</figcaption>`:''}</figure>`;
  return `<p><a class="btn secondary" href="${esc(url)}" target="_blank" rel="noopener noreferrer">▶ ${caption||'Открыть видео'}</a></p>`;
}).join('');}
export const contentHTML=data=>`${data.body?`<div class="content-body">${markdown(data.body)}</div>`:''}${mediaHTML(data.media)}`;
export function applyCurriculum(documents){
  return original.map(m=>({...m,...documents[`module:${m.id}`],lessons:m.lessons.map(l=>({...l,...documents[`lesson:${l.id}`]})),quiz:documents[`quiz:${m.id}`]?.questions||m.quiz}));
}
