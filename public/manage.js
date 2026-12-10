import { escapeHTML as esc } from './lib.js';
import { photoBlob } from './content-editor.js';
import { eventPhotoHTML } from './events.js';
import { externalURL, eventTime, eventLocalTime, validateEvent, validateReminderTexts, notificationMessageText } from './community-data.js';

export function mountSettings(panel,api,onSettings){
  panel.innerHTML='<h2>Ссылка регистрации</h2><p class="muted">Кнопка «Присоединиться к сообществу» в разделе «Сообщество».</p><form class="manage-form" id="registration-form"><label>Ссылка регистрации<input name="registrationUrl" type="url" placeholder="https://…" maxlength="2048" required disabled></label><button class="btn" type="submit" disabled>Сохранить ссылку</button><p class="form-status" role="status">Загрузка…</p></form>';
  const form=panel.querySelector('form'),status=form.querySelector('.form-status'),button=form.querySelector('button');
  async function load(){try{const data=await api('/api/admin/settings');if(!panel.isConnected)return;form.elements.registrationUrl.value=data.registrationUrl;form.elements.registrationUrl.disabled=false;button.disabled=false;status.textContent=''}catch(error){if(panel.isConnected){status.innerHTML=`${esc(error.message)} <button type="button" class="btn secondary" id="settings-retry">Повторить</button>`}}}
  panel.addEventListener('click',e=>{if(e.target.closest('#settings-retry'))load()});
  form.addEventListener('submit',async e=>{e.preventDefault();const url=externalURL(form.elements.registrationUrl.value);if(!url){status.textContent='Введите ссылку https:// без логина и пароля.';return}button.disabled=true;status.textContent='Сохраняем…';try{const data=await api('/api/admin/settings',{method:'PUT',body:JSON.stringify({registrationUrl:url})});onSettings?.(data);status.textContent='Ссылка сохранена. Кнопка в сообществе обновлена.'}catch(error){status.textContent=error.message}finally{button.disabled=false}});
  load();
}

export function eventForm(event={}){
  return `<h2>${event.id?'Редактировать мероприятие':'Новое мероприятие'}</h2><form class="manage-form" id="event-form"><label>Название<input name="title" maxlength="120" value="${esc(event.title||'')}" required></label><label>Описание<textarea name="description" maxlength="4000" rows="4">${esc(event.description||'')}</textarea></label><fieldset class="event-photo-editor"><legend>Фотография мероприятия</legend><input type="hidden" name="photoUrl" value="${esc(externalURL(event.photoUrl))}"><div data-event-photo-preview>${eventPhotoHTML(event)}</div><label>Загрузить фотографию<input type="file" id="event-photo" accept="image/jpeg,image/png,image/webp"></label><button class="btn secondary" type="button" id="event-photo-remove" ${event.photoUrl?'':'hidden'}>Убрать фотографию</button><p class="muted">Одна фотография для карточки в Академии, анонса и всех напоминаний в группе. Фото и текст придут одним сообщением. JPEG, PNG или WebP до 20 МБ — размер подготовится автоматически.</p></fieldset><div class="manage-row"><label>Формат<select name="format"><option value="online" ${event.format!=='offline'?'selected':''}>Онлайн</option><option value="offline" ${event.format==='offline'?'selected':''}>Офлайн</option></select></label><label>Дата и время (МСК)<input name="startsAt" type="datetime-local" value="${eventLocalTime(event.startsAt)}" required></label></div><label>Место / город и адрес<input name="location" maxlength="300" value="${esc(event.location||'')}" placeholder="Для офлайн-встреч — город и точный адрес"></label><label>Ссылка подключения или регистрации<input name="joinUrl" type="url" maxlength="2048" value="${esc(event.joinUrl||'')}" placeholder="https://…"></label><p class="muted">Для онлайн-встреч нужна ссылка подключения, для офлайн-встреч — город и адрес. Всё время указано по Москве.</p><label class="manage-checkbox"><input type="checkbox" name="published" ${event.published?'checked':''}> Опубликовать для участников</label><p class="muted">Без этой отметки мероприятие сохранится как черновик. Снимите отметку у опубликованного мероприятия, чтобы скрыть его.</p><p class="muted" data-publication-status>${event.publishAt?'Публикация запланирована: '+esc(eventTime(event.publishAt))+'. Настройки и отмена — ниже.':'Для отложенной публикации сохраните черновик, затем выберите дату и напоминания ниже.'}</p><div class="manage-actions"><button class="btn" type="submit">${event.id?'Сохранить изменения':'Сохранить мероприятие'}</button><button class="btn secondary" type="button" id="event-reset">Новое мероприятие</button><button class="btn secondary" type="button" id="event-reminders">К публикации и напоминаниям</button></div><p class="form-status" role="status"></p></form>`;
}

export function mountEventManager(panel,api){
  let offset=0,events=[],version=0,editing=null,saving=false,uploading=false;
  panel.innerHTML='<div id="event-editor"></div><div class="section-head"><h2>Все мероприятия</h2><button class="btn secondary" id="manage-events-refresh">Обновить</button></div><div id="manage-events-list" aria-live="polite"></div>';
  const editor=panel.querySelector('#event-editor'),list=panel.querySelector('#manage-events-list');
  function form(event={}){editing=event.id||null;editor.innerHTML=eventForm(event)+'<div id="event-notifications"></div>';requirements();const markDirty=mountNotifications(editor.querySelector('#event-notifications'),api,event,data=>{event.publishAt=data.publishAt||'';event.published=data.published;const f=editor.querySelector('#event-form');f.elements.published.checked=!!data.published;f.querySelector('[data-publication-status]').textContent=data.publishAt?'Публикация запланирована: '+eventTime(data.publishAt)+'. Настройки и отмена — ниже.':data.published?'Мероприятие опубликовано для участников.':'Мероприятие сохранено как черновик.';load()});editor.querySelector('#event-form').addEventListener('input',markDirty)}
  function requirements(){const f=editor.querySelector('form');f.elements.location.required=f.elements.format.value==='offline';f.elements.joinUrl.required=f.elements.format.value==='online'}
  async function load(){const current=++version;list.innerHTML='<div class="notice">Загрузка мероприятий…</div>';try{const data=await api(`/api/admin/events?offset=${offset}`);if(!panel.isConnected||current!==version)return;events=data.events;list.innerHTML=events.length?events.map(e=>`<div class="manage-event-row"><div><span class="event-badge">${e.publishAt?'Запланировано':e.published?'Опубликовано':'Черновик'} · ${e.format==='online'?'Онлайн':'Офлайн'}</span><h3>${esc(e.title)}</h3><p>Начало: ${esc(eventTime(e.startsAt))}</p>${e.publishAt?`<p>Публикация: ${esc(eventTime(e.publishAt))}</p>`:''}</div><button class="btn secondary" data-edit-event="${esc(e.id)}">Редактировать</button></div>`).join('')+`<div class="admin-pagination"><button class="btn secondary" data-manage-page="${Math.max(0,offset-data.limit)}" ${offset===0?'disabled':''}>Назад</button><span class="muted">${offset+1}–${offset+events.length} из ${data.total}</span><button class="btn secondary" data-manage-page="${offset+data.limit}" ${offset+data.limit>=data.total?'disabled':''}>Далее</button></div>`:'<div class="notice">Мероприятий пока нет. Создайте первое в форме выше.</div>'}catch(error){if(panel.isConnected&&current===version)list.innerHTML=`<div class="notice" role="alert">${esc(error.message)}<br><button class="btn secondary" id="manage-events-retry">Повторить</button></div>`}}
  panel.addEventListener('change',e=>{if(e.target.name==='format')requirements()});
  function showPhoto(f,url){
    f.elements.photoUrl.value=url;
    f.querySelector('[data-event-photo-preview]').innerHTML=eventPhotoHTML({photoUrl:url,title:f.elements.title.value});
    f.querySelector('#event-photo-remove').hidden=!url;
    f.dispatchEvent(new Event('input',{bubbles:true}));
  }
  panel.addEventListener('change',async e=>{
    if(e.target.id!=='event-photo'||saving||uploading)return;
    const input=e.target,file=input.files?.[0];if(!file)return;
    const f=input.form,status=f.querySelector('.form-status');
    const controls=[...f.querySelectorAll('input,textarea,select,button')].map(control=>[control,control.disabled]);
    uploading=true;controls.forEach(([control])=>control.disabled=true);status.textContent='Подготавливаем и загружаем фото…';
    try{
      const blob=await photoBlob(file);
      if(!f.isConnected)return;
      const response=await api('/api/admin/media',{method:'POST',headers:{'Content-Type':blob.type},body:blob});
      if(!f.isConnected)return;
      const url=externalURL(response.url);if(!url)throw new Error('Не удалось получить ссылку на фотографию.');
      showPhoto(f,url);status.textContent='Фото добавлено. Сохраните мероприятие, чтобы применить его к карточке и будущим сообщениям.';
    }catch(error){if(f.isConnected)status.textContent=error.message}
    finally{uploading=false;if(f.isConnected){controls.forEach(([control,disabled])=>control.disabled=disabled);input.value=''}}
  });
  panel.addEventListener('click',e=>{const b=e.target.closest('button');if(!b||saving||uploading)return;if(b.id==='event-photo-remove'){const f=editor.querySelector('#event-form');showPhoto(f,'');f.querySelector('.form-status').textContent='Фото убрано из формы. Сохраните мероприятие.';return;}if(b.dataset.editEvent){form(events.find(x=>x.id===b.dataset.editEvent));editor.scrollIntoView({block:'start',behavior:'smooth'})}else if(b.id==='event-reminders')editor.querySelector('#event-notifications').scrollIntoView({block:'start',behavior:'smooth'});else if(b.id==='event-reset')form();else if(b.dataset.managePage!==undefined){offset=Number(b.dataset.managePage);load()}else if(['manage-events-refresh','manage-events-retry'].includes(b.id))load()});
  panel.addEventListener('submit',async e=>{
    if(e.target.id!=='event-form')return;e.preventDefault();if(saving||uploading)return;
    const f=e.target,status=f.querySelector('.form-status');let data;
    try{const fields=Object.fromEntries(new FormData(f));const timestamp=Date.parse(fields.startsAt+':00+03:00');if(!Number.isFinite(timestamp))throw new Error('Укажите дату и время.');data=validateEvent({...fields,startsAt:new Date(timestamp).toISOString(),published:f.elements.published.checked})}catch(error){status.textContent=error.message;return}
    saving=true;const button=f.querySelector('[type=submit]');button.disabled=true;status.textContent='Сохраняем…';
    try{const response=await api('/api/admin/events'+(editing?'/'+editing:''),{method:editing?'PUT':'POST',body:JSON.stringify(data)});if(!panel.isConnected)return;form(response.event);editor.querySelector('.form-status').textContent=response.event.publishAt?'Изменения сохранены. Отложенная публикация остаётся на '+eventTime(response.event.publishAt)+'.':data.published?'Мероприятие опубликовано для участников.':'Черновик сохранён. Выберите время публикации и напоминания ниже.';load()}catch(error){status.textContent=error.message}finally{saving=false;button.disabled=false}
  });
  form();load();
}

function mountNotifications(box,api,event,onChange){
  const endpoint='/api/admin/events/'+event.id+'/notifications';
  let busy=false,dirty=false,textDraft={};
  const labels={pending:'Запланировано',sending:'Отправляется',sent:'Отправлено',failed:'Ошибка отправки',unknown:'Проверьте доставку в группе',cancelled:'Отменено',expired:'Пропущено: время истекло'};
  const cleanupLabels={pending:'Предыдущее напоминание: ожидается удаление.',deleted:'Удалено из группы после нового напоминания.',failed:'Не удалось удалить из группы. Проверьте права бота или удалите вручную.',expired:'Не удалено: сообщение старше 48 часов.'};
  function render(data,message=''){
    if(!box.isConnected)return;
    const preset=[60,30,15,0],chosen=data.minutes||[],custom=chosen.filter(n=>!preset.includes(n));
    textDraft={...(data.texts||{})};
    const announcement=data.deliveries.find(d=>d.kind==='announcement');
    const blocked=announcement&&['sent','sending','unknown'].includes(announcement.status);
    event.publishAt=data.publishAt||'';if(typeof data.published==='boolean')event.published=data.published;
    const liveLabel=event.format==='offline'?'Мероприятие начинается':'Мы в эфире';
    const eligible=event.id&&!dirty&&Date.parse(event.startsAt)>Date.now();
    const disabled=!eligible||!data.target;
    box.innerHTML=`<section class="notice manage-form notification-panel"><h3>Анонс и напоминания в группу</h3><p>${!event.id?'Сохраните мероприятие — после этого здесь появится подключённая группа и станут доступны настройки отправки.':data.target?'Группа: <strong>'+esc(data.target.title)+'</strong>':'Группа пока не подключена. Добавьте @armadacommunityhub_bot в чат Armada Community, разрешите отправку сообщений и от имени администратора академии отправьте в группе команду <code>/connectevents@armadacommunityhub_bot</code>.'}</p><p class="muted">Опубликуйте мероприятие сразу или назначьте время ниже. Выбранные напоминания отсчитываются от начала мероприятия и отправляются только после публикации. Сохранение черновика не запускает рассылку.</p>${!eligible?'<p>Сначала сохраните мероприятие с будущей датой начала. Затем здесь можно настроить публикацию и напоминания.</p>':''}<details class="event-message-preview"><summary>Предпросмотр анонса</summary>${eventPhotoHTML(event)}<p class="event-description">${esc(notificationMessageText(event,'announcement',0))}</p><p class="muted">${event.format==='offline'?(event.joinUrl?'Кнопка: Регистрация на мероприятие':'Без кнопки регистрации'):'Кнопка: Подключиться / зарегистрироваться'}</p></details><fieldset ${disabled?'disabled':''}><legend>Когда напоминать участникам</legend>${preset.map(n=>`<label class="manage-checkbox"><input type="checkbox" name="reminder" value="${n}" ${chosen.includes(n)?'checked':''}> ${n===0?liveLabel+' — в момент начала':n===60?'За 1 час':'За '+n+' минут'}</label>`).join('')}<label>Другие интервалы до начала, в минутах<input name="custom-reminders" value="${esc(custom.join(', '))}" inputmode="numeric" placeholder="Например: 5, 120" maxlength="60"></label><p class="muted">Можно выбрать несколько интервалов, всего до 8. Максимум — 7 дней (10080 минут). Время мероприятия — МСК. Отправка с точностью примерно до минуты; прошедшие интервалы пропускаются.</p><p class="muted">После отправки нового напоминания бот удаляет предыдущее об этом же мероприятии. Основной анонс и последнее напоминание остаются. Telegram позволяет удалять сообщения младше 48 часов.</p></fieldset><fieldset ${disabled||blocked?'disabled':''}><legend>Отложенная публикация</legend><label>Дата и время публикации (МСК)<input type="datetime-local" name="publication-at" value="${eventLocalTime(data.publishAt)}"></label><p class="muted">До указанного времени мероприятие будет скрыто от участников. Затем оно появится в Академии, а бот отправит в группу анонс с фотографией и текстом. Публикация должна быть раньше начала мероприятия. Напоминания до публикации и в тот же момент пропускаются.</p><button class="btn" type="button" data-notification="publish_later">${data.publishAt?'Изменить время публикации':'Запланировать публикацию'}</button></fieldset>${data.publishAt?`<p><strong>Запланировано: ${esc(eventTime(data.publishAt))}</strong></p><button class="btn secondary" type="button" data-notification="cancel_publication" ${dirty?'disabled':''}>Отменить публикацию и напоминания</button>`:''}<fieldset data-message-fields ${!event.id||dirty?'disabled':''}><legend>Текст каждого напоминания</legend><p class="muted">Напишите отдельный текст для каждого интервала. Название, дата, время и кнопка подключения добавятся автоматически. Пустое поле — стандартный текст из описания мероприятия. До 2000 символов в каждом поле.</p><div data-message-editors></div><button class="btn secondary" type="button" data-notification="texts" ${!event.id||dirty?'disabled':''}>Сохранить тексты</button><p class="muted">Эта кнопка меняет только тексты будущих напоминаний: расписание не включается и не меняется. Уже отправленные сообщения останутся без изменений.</p></fieldset><div class="manage-actions"><button class="btn" type="button" data-notification="announce" ${disabled||blocked||!event.published||data.publishAt?'disabled':''}>${announcement?.status==='sent'?'Анонс отправлен':announcement?.status==='failed'?'Повторить отправку анонса':'Отправить в группу'}</button><button class="btn secondary" type="button" data-notification="schedule" ${disabled||(!event.published&&!data.publishAt)?'disabled':''}>Сохранить напоминания</button><button class="btn secondary" type="button" data-notification="cancel" ${!event.id||dirty?'disabled':''}>Отключить напоминания</button><button class="btn secondary" type="button" data-notification="refresh" ${!event.id||dirty?'disabled':''}>Обновить статус</button></div><p role="status" class="form-status">${esc(message)}</p>${data.deliveries.length?'<h4>История и расписание</h4>'+data.deliveries.map(d=>`<p>${d.kind==='announcement'?'Публикация / анонс':d.minutes===0?liveLabel:'За '+d.minutes+' мин.'} · ${esc(eventTime(new Date(d.dueAt).toISOString()))}<br><strong>${esc(labels[d.status]||d.status)}</strong>${d.error?'<br>'+esc(d.error):''}${d.cleanupStatus?'<br>'+esc(cleanupLabels[d.cleanupStatus]||''):''}</p>`).join(''):''}<p class="muted">Текст и фото можно менять до отправки. Перенос начала или смена формата отменяют прежнее расписание — настройте его заново. Чтобы оставить черновик без отправки, отмените публикацию. Уже отправленные сообщения не меняются.</p></section>`;
    renderTextEditors();
  }
  function collectTexts(){for(const field of box.querySelectorAll('[data-reminder-text]'))textDraft[field.dataset.reminderText]=field.value}
  function renderTextEditors(){
    const host=box.querySelector('[data-message-editors]');if(!host)return;
    const input=box.querySelector('[name=custom-reminders]')?.value||'';
    const custom=input.split(/[,;\s]+/).filter(v=>/^\d+$/.test(v)&&Number(v)>0&&Number(v)<=10080).map(Number).slice(0,8);
    const keys=[...new Set([60,30,15,0,...custom])];
    host.innerHTML=keys.map(n=>`<label class="manage-form">${n===0?(event.format==='offline'?'Мероприятие начинается — текст':'Мы в эфире — текст'):n===60?'За 1 час — текст':'За '+n+' минут — текст'}<textarea data-reminder-text="${n}" maxlength="2000" rows="3" placeholder="Оставьте пустым для стандартного текста">${esc(textDraft[n]||'')}</textarea></label><details><summary>Предпросмотр: ${n===0?(event.format==='offline'?'начало мероприятия':'мы в эфире'):'за '+n+' мин.'}</summary>${eventPhotoHTML(event)}<p class="event-description" data-message-preview="${n}"></p><p class="muted">Кнопка: ${event.format==='offline'?(event.joinUrl?'Регистрация на мероприятие':'Без кнопки регистрации'):n===0?'Подключиться к эфиру':'Подключиться / зарегистрироваться'}</p></details>`).join('');
    updatePreviews();
  }
  function updatePreviews(){for(const preview of box.querySelectorAll('[data-message-preview]'))preview.textContent=notificationMessageText(event,'reminder',Number(preview.dataset.messagePreview),textDraft)}
  box.addEventListener('input',e=>{if(e.target.matches('[data-reminder-text]')){collectTexts();updatePreviews()}});
  box.addEventListener('input',e=>{if(e.target.name==='custom-reminders'){collectTexts();renderTextEditors()}});
  async function load(){if(!event.id){render({target:null,minutes:[],deliveries:[]});return}box.innerHTML='<div class="notice">Загрузка настроек рассылки…</div>';try{const data=await api(endpoint);if(!dirty)onChange?.(data);render(data)}catch(error){if(box.isConnected)box.innerHTML=`<div class="notice">${esc(error.message)} <button class="btn secondary" type="button" data-notification="refresh">Повторить</button></div>`}}
  box.addEventListener('click',async e=>{
    const button=e.target.closest('[data-notification]');if(!button||busy||dirty||!event.id)return;
    const action=button.dataset.notification;
    if(action==='refresh'){load();return}
    const status=box.querySelector('[role=status]');let minutes=[],texts;
    const intervalDraft={custom:box.querySelector('[name=custom-reminders]').value,checked:[...box.querySelectorAll('[name=reminder]:checked')].map(field=>field.value)};
    if(!['cancel','cancel_publication'].includes(action)){
      collectTexts();
      const visibleTexts=Object.fromEntries([...box.querySelectorAll('[data-reminder-text]')].map(field=>[field.dataset.reminderText,field.value]));
      try{texts=validateReminderTexts(visibleTexts)}catch(error){status.textContent=error.message;return}
    }
    if(['announce','schedule','publish_later'].includes(action)){
      minutes=[...box.querySelectorAll('[name=reminder]:checked')].map(x=>Number(x.value));
      const custom=box.querySelector('[name=custom-reminders]').value.trim();
      if(custom){const parts=custom.split(/[,;\s]+/);if(parts.some(x=>!/^\d+$/.test(x))){status.textContent='Укажите целые минуты через запятую.';return}minutes.push(...parts.map(Number))}
      minutes=[...new Set(minutes)];
      if(minutes.length>8||minutes.some(n=>n<0||n>10080)){status.textContent='Выберите до 8 интервалов от 0 до 10080 минут.';return}
    }
    let publishAt;
    if(action==='publish_later'){const input=box.querySelector('[name=publication-at]').value;const timestamp=Date.parse(input+':00+03:00');if(!Number.isFinite(timestamp)||eventLocalTime(new Date(timestamp).toISOString())!==input||timestamp<=Date.now()||timestamp>=Date.parse(event.startsAt)){status.textContent='Укажите будущее время публикации раньше начала мероприятия (МСК).';return}publishAt=new Date(timestamp).toISOString()}
    busy=true;box.querySelectorAll('button').forEach(b=>b.disabled=true);status.textContent=action==='announce'?'Отправляем анонс…':'Сохраняем расписание…';
    try{const data=await api(endpoint,{method:'POST',body:JSON.stringify({action,minutes,texts,...(publishAt?{publishAt}:{})})});const announcement=data.deliveries.find(d=>d.kind==='announcement');onChange?.(data);render(data,action==='publish_later'?'Публикация запланирована на '+eventTime(data.publishAt)+'. Выбранные напоминания после публикации сохранены.':action==='cancel_publication'?(data.published?'Мероприятие уже опубликовано. Актуальный статус — в истории ниже.':'Публикация и её напоминания отменены. Мероприятие осталось черновиком.'):action==='texts'?'Тексты сохранены. Расписание не изменено.':action==='cancel'?'Оставшиеся напоминания отключены.':action==='announce'?(announcement?.status==='sent'?'Анонс отправлен. Выбранные будущие напоминания запланированы.':'Результат отправки — в истории ниже.'): 'Будущие напоминания сохранены. Уже прошедшие интервалы не отправляются.');if(action==='texts'){box.querySelector('[name=custom-reminders]').value=intervalDraft.custom;box.querySelectorAll('[name=reminder]').forEach(field=>field.checked=intervalDraft.checked.includes(field.value));renderTextEditors()}}
    catch(error){status.textContent=error.message;const retry=document.createElement('button');retry.type='button';retry.className='btn secondary';retry.dataset.notification='refresh';retry.textContent='Обновить статус';status.append(' ',retry)}
    finally{busy=false}
  });
  load();
  return ()=>{
    dirty=true;
    box.querySelectorAll('fieldset,button').forEach(element=>element.disabled=true);
    const status=box.querySelector('[role=status]');
    if(status)status.textContent='Сохраните изменения мероприятия выше, чтобы настроить напоминания. Текущее расписание пока не изменено.';
  };
}
