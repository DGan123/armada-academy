import { draftSession } from './draft-session.js';
import { contentCatalog, contentEntry, defaultContent, pages, validateContent, contentHTML } from './content-model.js';
import { escapeHTML as esc } from './lib.js';

let currentEditor=null;
export function registerEditor(editor){disposeEditor();currentEditor=editor;}
export const confirmEditorLeave=()=>!currentEditor||currentEditor.canLeave();
export function disposeEditor(){currentEditor?.dispose();currentEditor=null;}
const field=(name,label,value,{rows=0,type='text',max=2000}={})=>`<label>${esc(label)}${rows?`<textarea name="${name}" rows="${rows}" maxlength="${max}">${esc(value)}</textarea>`:`<input name="${name}" type="${type}" maxlength="${max}" value="${esc(value)}">`}</label>`;
const button=(action,label)=>`<button class="btn secondary" type="button" data-action="${action}">${label}</button>`;

export async function photoBlob(file){
  if(!['image/jpeg','image/png','image/webp'].includes(file.type))throw new Error('Выберите фото JPEG, PNG или WebP.');
  if(file.size>20*1024*1024)throw new Error('Исходное фото должно быть меньше 20 МБ.');
  const image=await createImageBitmap(file);
  try{
    let scale=Math.min(1,1600/Math.max(image.width,image.height));
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    for(let attempt=0;attempt<5;attempt++){
      canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
      ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.84-attempt*.08));
      if(blob&&blob.size<=400*1024)return blob;scale*=.8;
    }
    throw new Error('Не удалось уменьшить фото. Выберите другое изображение.');
  }finally{image.close()}
}

export function mountContentEditor(panel,api,{initialKey,onPublish,permissions={publish:true}}={}){
  disposeEditor();
  let key=contentEntry(initialKey)?initialKey:'page:home',record=null,data=null,dirty=false,busy=false,loadId=0;
  const controller=new AbortController();
  const canLeave=()=>{if(busy){status('Дождитесь окончания загрузки или сохранения.');return false}return session.canLeave()};
  currentEditor={canLeave,dispose:()=>{controller.abort();session.dispose()}};
  window.addEventListener('beforeunload',event=>{if(panel.isConnected&&(dirty||busy)){event.preventDefault();event.returnValue=''}},{signal:controller.signal});
  const groups=[...new Set(contentCatalog.map(x=>x.group))];
  panel.innerHTML=`<div class="cms-intro"><h2>${esc(contentEntry(key).label)}</h2><p class="muted">Изменения сохраняются в черновик автоматически. Участники увидят их после публикации.</p></div><label class="cms-select">Что редактируем<select id="cms-key">${groups.map(group=>`<optgroup label="${esc(group)}">${contentCatalog.filter(x=>x.group===group).map(x=>`<option value="${x.key}" ${x.key===key?'selected':''}>${esc(x.label)}</option>`).join('')}</optgroup>`).join('')}</select></label><div id="cms-editor"></div>`;
  const select=panel.querySelector('#cms-key'),editor=panel.querySelector('#cms-editor');
  const status=message=>{const el=editor.querySelector('[role=status]');if(el)el.textContent=message};
  const active=()=>panel.isConnected&&!controller.signal.aborted;
  const session=draftSession({capture:()=>{capture();return validateContent(key,data,{draft:true})},save:snapshot=>api('/api/admin/content',{method:'PUT',body:JSON.stringify({key,version:record.version,action:'save',data:snapshot,autosave:true})}),onSaved:saved=>{record=saved;dirty=session.dirty();},onStatus:status});
  if(initialKey)select.closest('label').hidden=true;
  function lock(value){busy=value;select.disabled=value;editor.querySelectorAll('button,input,textarea,select').forEach(el=>el.disabled=value);if(!value){const restore=editor.querySelector('[data-action=restore]');if(restore)restore.disabled=!record?.previous}}
  function capture(){
    const form=editor.querySelector('form');if(!form)return;const values=Object.fromEntries(new FormData(form));
    const type=contentEntry(key).type;
    if(type==='quiz')data.questions=data.questions.map((q,i)=>({text:values[`q${i}`],explanation:values[`ex${i}`],correct:Number(values[`correct${i}`]),options:q.options.map((_,j)=>values[`opt${i}_${j}`])}));
    else if(type==='glossary')data.terms=data.terms.map((_,i)=>[values[`term${i}`],values[`def${i}`]]);
    else {for(const name of Object.keys(data))if(name!=='media')data[name]=name==='minutes'?Number(values[name]):values[name];data.media=data.media.map((_,i)=>({type:values[`mediaType${i}`],url:values[`mediaUrl${i}`],caption:values[`mediaCaption${i}`]}))}
  }
  function draw(message=''){
    const type=contentEntry(key).type;
    let fields='';
    if(type==='quiz')fields=`<p class="notice">От 1 до 20 вопросов. У каждого — 2–6 ответов и один правильный. Ранее пройденные тесты останутся в прогрессе участников.</p>${data.questions.map((q,i)=>`<fieldset class="cms-card"><legend>Вопрос ${i+1}</legend>${field(`q${i}`,'Вопрос',q.text,{rows:2,max:1000})}${q.options.map((option,j)=>`<div class="cms-option"><label class="cms-correct"><input type="radio" name="correct${i}" value="${j}" ${q.correct===j?'checked':''} aria-label="Правильный ответ ${j+1} на вопрос ${i+1}"><span>${j+1}</span></label>${field(`opt${i}_${j}`,`Ответ ${j+1}`,option,{max:500})}${button(`remove-option:${i}:${j}`,'×')}</div>`).join('')}<p class="muted">Отметьте кружком правильный ответ.</p>${field(`ex${i}`,'Объяснение после проверки',q.explanation,{rows:2})}<div class="manage-actions">${button(`add-option:${i}`,'+ Вариант ответа')}${button(`move-question:${i}`,'↑ Выше')}${button(`remove-question:${i}`,'Удалить вопрос')}</div></fieldset>`).join('')}${button('add-question','+ Вопрос')}`;
    else if(type==='glossary')fields=data.terms.map(([term,definition],i)=>`<fieldset class="cms-card"><legend>Термин ${i+1}</legend>${field(`term${i}`,'Термин',term,{max:160})}${field(`def${i}`,'Определение',definition,{rows:3})}${button(`remove-term:${i}`,'Удалить термин')}</fieldset>`).join('')+button('add-term','+ Термин');
    else {
      fields=type==='page'?pages[key.split(':')[1]].fields.map(f=>field(f.key,f.label,data[f.key],{rows:f.key==='title'?0:2})).join(''):field('title','Название',data.title,{max:200});
      if(type==='module')fields+=field('description','Краткое описание',data.description,{rows:3})+field('tag','Метка карточки',data.tag,{max:80})+field('minutes','Продолжительность, минут',data.minutes,{type:'number'});
      fields+=field('body',type==='page'||type==='module'?'Дополнительный текст':'Текст материала',data.body,{rows:12,max:50000})+'<p class="muted">Можно использовать **жирный текст**, заголовки ##, списки с «-» и ссылки [текст](https://…).</p>';
      if(type==='lesson')fields+=field('takeaway','Главная мысль',data.takeaway,{rows:3});
      if(type==='guide')fields+=`<label>Вложение<select name="attachment">${[['original','Исходное вложение'],['none','Без вложения'],['photo','Новое фото'],['document','PDF']].map(([value,label])=>`<option value="${value}" ${data.attachment===value?'selected':''}>${label}</option>`).join('')}</select></label>${field('attachmentUrl','Ссылка на новое фото или PDF',data.attachmentUrl,{type:'url',max:2048})}<label class="btn secondary cms-upload">Загрузить фото или PDF<input type="file" id="cms-guide-file" accept="image/jpeg,image/png,image/webp,application/pdf"></label><p class="muted">PDF — до 1 МБ. Для исходного вложения ссылка не нужна.${key==='guide:vpn'?' В тексте VPN используйте {{vpn_config}}: бот подставит настроенную ссылку при отправке.':''}</p>`;
      else fields+=`<h3>Фото и видео</h3><p class="muted">До 8 вложений. Фото можно загрузить с устройства или добавить по HTTPS-ссылке. Для видео: YouTube, прямая ссылка MP4/WebM или ссылка на страницу просмотра.</p>${data.media.map((item,i)=>`<fieldset class="cms-card"><legend>Вложение ${i+1}</legend><label>Тип<select name="mediaType${i}"><option value="image" ${item.type==='image'?'selected':''}>Фото</option><option value="video" ${item.type==='video'?'selected':''}>Видео</option></select></label>${field(`mediaUrl${i}`,'Ссылка https://',item.url,{type:'url',max:2048})}${field(`mediaCaption${i}`,'Подпись',item.caption,{max:300})}${button(`remove-media:${i}`,'Удалить вложение')}</fieldset>`).join('')}<div class="manage-actions">${button('add-image','+ Фото по ссылке')}${button('add-video','+ Видео по ссылке')}<label class="btn secondary cms-upload">Загрузить фото<input type="file" id="cms-photo" accept="image/jpeg,image/png,image/webp"></label></div>`;
    }
    editor.innerHTML=`<form class="manage-form cms-form"><p class="cms-state">${record.published?'Есть опубликованная версия':'Пока используется исходный материал'}${record.updatedAt?' · Сохранено '+esc(new Date(record.updatedAt).toLocaleString('ru-RU')):''}</p>${fields}<div class="manage-actions cms-actions">${button('preview','Предпросмотр')}${button('save','Сохранить черновик')}${permissions.publish?'<button class="btn" type="button" data-action="publish">Опубликовать</button>':''}${button('reload','Загрузить свежую версию')}</div><p class="form-status" role="status">${esc(message)}</p><section id="cms-preview" class="article cms-preview" hidden aria-label="Предпросмотр"></section></form>`;
    editor.insertAdjacentHTML('beforeend',`<details class="cms-card"><summary>История версий</summary><p class="muted">До 20 последних сохранений. Восстановление создаёт черновик и не меняет публикацию.</p>${(record.history||[]).slice().reverse().map(h=>`<div class="manage-history-row"><span>${esc(new Date(h.at).toLocaleString('ru-RU'))} · ${esc(h.actor?.name||'Администратор')}</span>${button('history:'+h.version,'Восстановить в черновик')}</div>`).join('')||'<p class="muted">История появится после изменений.</p>'}</details>`);
  }
  async function load(){
    const requestId=++loadId;busy=true;select.disabled=true;editor.innerHTML='<p class="notice">Загрузка материала…</p>';
    try{
      const saved=await api('/api/admin/content?key='+encodeURIComponent(key));
      let reference={};if(contentEntry(key).type==='reference'&&!saved.draft&&!saved.published){const response=await fetch('./reference.json');if(!response.ok)throw new Error('Не удалось загрузить исходный конспект');reference=await response.json()}
      if(!active()||requestId!==loadId)return;record=saved;data=structuredClone(saved.draft||saved.published||saved.defaultData||defaultContent(key,reference));dirty=false;session.reset();draw();
    }catch(error){if(active()&&requestId===loadId)editor.innerHTML=`<div class="notice" role="status">${esc(error.message)}</div>${button('reload','Повторить загрузку')}`}
    finally{if(active()&&requestId===loadId){busy=false;select.disabled=false}}
  }
  select.addEventListener('change',()=>{if(!canLeave()){select.value=key;return}key=select.value;load()});
  editor.addEventListener('submit',e=>e.preventDefault());
  editor.addEventListener('input',()=>{dirty=true;session.change()});
  editor.addEventListener('change',async event=>{
    if(!['cms-photo','cms-guide-file'].includes(event.target.id))return;const file=event.target.files[0];if(!file||busy)return;
    try{await session.flush()}catch(error){status(error.message);return}
    capture();if(data.media.length>=8){status('Можно добавить до 8 вложений.');return}lock(true);status('Подготавливаем и загружаем фото…');
    try{const blob=file.type==='application/pdf'?file:await photoBlob(file);if(blob.size>1024*1024)throw new Error('PDF должен быть меньше 1 МБ.');const result=await api('/api/admin/media',{method:'POST',headers:{'Content-Type':blob.type},body:blob});if(!active())return;if(contentEntry(key).type==='guide'){data.attachment=blob.type==='application/pdf'?'document':'photo';data.attachmentUrl=result.url}else data.media.push({type:'image',url:result.url,caption:''});dirty=true;draw('Вложение добавлено.');session.change()}catch(error){status(error.message)}finally{if(active())lock(false)}
  });
  editor.addEventListener('click',async event=>{
    const action=event.target.closest('[data-action]')?.dataset.action;if(!action||busy)return;
    if(action==='reload'){if(canLeave())load();return}
    capture();
    if(action.startsWith('history:')){try{await session.flush();lock(true);record=await api('/api/admin/content',{method:'PUT',body:JSON.stringify({key,version:record.version,action:'restore_draft',restoreVersion:action.slice(8)})});data=structuredClone(record.draft);dirty=false;session.reset();draw('Версия восстановлена в черновик.')}catch(error){status(error.message)}finally{lock(false)}return}
    if(['save','publish','restore','preview'].includes(action)){
      try{
        let valid=action==='restore'?null:validateContent(key,data,{draft:action==='save'});
        if(action!=='preview'){await session.flush();if(action==='save'){status('Черновик сохранён. Участники его не видят.');return}capture();valid=action==='restore'?null:validateContent(key,data)}
        if(action==='preview'){
          const preview=editor.querySelector('#cms-preview');preview.hidden=false;
          preview.innerHTML=contentEntry(key).type==='quiz'?valid.questions.map((q,i)=>`<h3>${i+1}. ${esc(q.text)}</h3><ul>${q.options.map((o,j)=>`<li>${j===q.correct?'✓ ':''}${esc(o)}</li>`).join('')}</ul><p>${esc(q.explanation)}</p>`).join(''):contentEntry(key).type==='glossary'?valid.terms.map(([t,d])=>`<h3>${esc(t)}</h3><p>${esc(d)}</p>`).join(''):`<h1>${esc(valid.title)}</h1>${contentEntry(key).type==='page'?pages[key.split(':')[1]].fields.filter(f=>f.key!=='title').map(f=>`<p><small>${esc(f.label)}</small><br>${esc(valid[f.key])}</p>`).join(''):''}${valid.description?`<p>${esc(valid.description)}</p>`:''}${contentHTML(valid)}${valid.takeaway?`<div class="takeaway">${esc(valid.takeaway)}</div>`:''}`;
          preview.scrollIntoView({block:'start',behavior:'smooth'});return;
        }
        if(action==='restore'&&!window.confirm('Заменить текущую публикацию и черновик предыдущей опубликованной версией?'))return;
        lock(true);status('Сохраняем…');
        const saved=await api('/api/admin/content',{method:'PUT',body:JSON.stringify({key,version:record.version,action,data:valid})});
        if(!active())return;record=saved;data=structuredClone(saved.draft);dirty=false;session.reset();
        if(action!=='save')onPublish?.(key,saved.published);
        draw(action==='save'?'Черновик сохранён. Участники его не видят.':action==='restore'?'Предыдущая публикация восстановлена.':'Опубликовано. Участники увидят изменения при открытии приложения.');
      }catch(error){status(error.message)}finally{if(active())lock(false)}
      return;
    }
    const [kind,first,second]=action.split(':'),i=Number(first),j=Number(second);
    if(kind==='add-question'&&data.questions.length<20)data.questions.push({text:'',options:['',''],correct:0,explanation:''});
    else if(kind==='remove-question'&&data.questions.length>1)data.questions.splice(i,1);
    else if(kind==='move-question'&&i>0)[data.questions[i-1],data.questions[i]]=[data.questions[i],data.questions[i-1]];
    else if(kind==='add-option'&&data.questions[i].options.length<6)data.questions[i].options.push('');
    else if(kind==='remove-option'&&data.questions[i].options.length>2){const q=data.questions[i];q.options.splice(j,1);q.correct=q.correct===j?0:q.correct>j?q.correct-1:q.correct;}
    else if(kind==='add-term'&&data.terms.length<100)data.terms.push(['','']);
    else if(kind==='remove-term'&&data.terms.length>1)data.terms.splice(i,1);
    else if(['add-image','add-video'].includes(kind)&&data.media.length<8)data.media.push({type:kind==='add-image'?'image':'video',url:'',caption:''});
    else if(kind==='remove-media')data.media.splice(i,1);
    else {status('Достигнут предел количества элементов.');return}
    dirty=true;draw('Есть несохранённые изменения.');session.change();
  });
  load();
}
