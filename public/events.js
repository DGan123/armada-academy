import { escapeHTML as esc } from './lib.js';
import { externalURL, eventTime } from './community-data.js';

export function eventCard(event){
  const past=Date.parse(event.startsAt)<Date.now();
  const url=externalURL(event.joinUrl);
  return `<article class="event-card">${eventPhotoHTML(event)}<div class="event-badges"><span class="event-badge">${event.format==='online'?'Онлайн':'Офлайн'}</span>${past?'<span class="muted">Уже началось / прошло</span>':''}</div><h2>${esc(event.title)}</h2><p class="event-date">${esc(eventTime(event.startsAt))}</p>${event.location?`<p class="event-location">${esc(event.location)}</p>`:''}<p class="event-description">${esc(event.description)}</p>${url?`<a class="btn ${past?'secondary':''}" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${event.format==='online'?'Перейти к встрече':'Регистрация на мероприятие'}</a>`:''}</article>`;
}

export function eventPhotoHTML(event){
  const photo=externalURL(event.photoUrl);
  return photo?`<img class="event-photo" src="${esc(photo)}" alt="${esc(event.title?'Фото мероприятия «'+event.title+'»':'Фото мероприятия')}" loading="lazy" referrerpolicy="no-referrer">`:'';
}

export const eventsView=()=>'<div class="page-head"><div><h1>Мероприятия</h1><p>Онлайн-встречи и живое общение с Armada Community.</p></div></div><div id="events-panel"></div>';

export function mountEvents(panel,api,configured){
  let format='',offset=0,version=0;
  panel.innerHTML='<div class="filter-bar" role="group" aria-label="Формат мероприятий">'+[['','Все'],['online','Онлайн'],['offline','Офлайн']].map(([value,label])=>`<button class="chip ${value===''?'active':''}" data-event-filter="${value}" aria-pressed="${value===''}">${label}</button>`).join('')+'</div><div id="events-content" aria-live="polite"></div>';
  const content=panel.querySelector('#events-content');
  async function load(){
    const request=++version;
    if(!configured){content.innerHTML='<div class="notice">Расписание появится после подключения сервера. Здесь будут опубликованные встречи сообщества.</div>';return}
    content.innerHTML='<div class="notice">Загрузка мероприятий…</div>';
    try{
      const data=await api(`/api/events?format=${format}&offset=${offset}`);
      if(!panel.isConnected||request!==version)return;
      content.innerHTML=data.events.length?`<div class="events-grid">${data.events.map(eventCard).join('')}</div><div class="admin-pagination"><button class="btn secondary" data-events-page="${Math.max(0,offset-data.limit)}" ${offset===0?'disabled':''}>Назад</button><span class="muted">${offset+1}–${offset+data.events.length} из ${data.total}</span><button class="btn secondary" data-events-page="${offset+data.limit}" ${offset+data.limit>=data.total?'disabled':''}>Далее</button></div>`:'<div class="notice">Пока нет опубликованных мероприятий'+(format?' в этом формате':'')+'. Следите за обновлениями!</div>';
    }catch(error){if(panel.isConnected&&request===version)content.innerHTML=`<div class="notice" role="alert">${esc(error.message)}<br><button class="btn secondary" id="events-retry">Повторить</button></div>`}
  }
  panel.addEventListener('click',event=>{const b=event.target.closest('button');if(!b)return;if(b.dataset.eventFilter!==undefined){format=b.dataset.eventFilter;offset=0;panel.querySelectorAll('[data-event-filter]').forEach(x=>{x.classList.toggle('active',x===b);x.setAttribute('aria-pressed',String(x===b))});load()}else if(b.dataset.eventsPage!==undefined){offset=Number(b.dataset.eventsPage);load()}else if(b.id==='events-retry')load()});
  load();
}
