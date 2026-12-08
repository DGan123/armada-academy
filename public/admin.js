import { mountSettings, mountEventManager } from './manage.js';
import { modules } from './curriculum.js';
import { escapeHTML as esc, cleanProgress } from './lib.js';
import { mountContentEditor, confirmEditorLeave, disposeEditor } from './content-editor.js';

export const adminEntry=()=>`<a class="library-row admin-entry" href="#/manage"><div class="module-icon">↗</div><div><h3>Управление</h3><p>Обучение, сообщество и мероприятия</p></div></a>`;

export function adminView({isAdmin}){
  if(!isAdmin)return '';
  return '<a class="back-link" href="#/profile">← Мой прогресс</a><div class="page-head"><div><h1>Управление</h1><p>Обучение, сообщество и мероприятия Armada Community.</p></div></div><div id="admin-panel"></div>';
}

export function mountAdmin(panel,api,onSettings,contentOptions={}){
  panel.innerHTML='<div class="filter-bar manage-tabs" role="group" aria-label="Раздел управления">'+[['content','Содержимое'],['learners','Ученики'],['settings','Сообщество'],['events','Мероприятия']].map(([value,label])=>`<button class="chip" data-manage-tab="${value}" aria-pressed="false">${label}</button>`).join('')+'</div><div id="manage-content"></div>';
  function show(tab){disposeEditor();panel.querySelectorAll('[data-manage-tab]').forEach(x=>{const selected=x.dataset.manageTab===tab;x.classList.toggle('active',selected);x.setAttribute('aria-pressed',String(selected))});const previous=panel.querySelector('#manage-content');const content=document.createElement('div');content.id='manage-content';previous.replaceWith(content);if(tab==='content')mountContentEditor(content,api,contentOptions);else if(tab==='settings')mountSettings(content,api,onSettings);else if(tab==='events')mountEventManager(content,api);else mountLearners(content,api,contentOptions.getModules?.()||modules);}
  panel.addEventListener('click',e=>{const b=e.target.closest('[data-manage-tab]');if(!b||!confirmEditorLeave())return;show(b.dataset.manageTab)});
  show('content');
}

function learnerCard(learner,modules){
  const p=cleanProgress(learner.progress,modules);
  const percent=Math.round((p.completed.length+p.passed.length)/32*100);
  const date=new Date(learner.last_seen).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short'});
  return `<details class="admin-learner"><summary><span class="admin-person"><strong>${esc(learner.first_name)}</strong><small>${learner.username?'@'+esc(learner.username)+' · ':''}ID ${esc(String(learner.id))}</small></span><span class="admin-score"><strong>${percent}%</strong><small>${p.completed.length}/24 уроков · ${p.passed.length}/8 тестов</small></span><span class="admin-expand" aria-hidden="true">⌄</span></summary><div class="admin-detail"><p class="muted">Последняя активность: ${esc(date)}</p><div class="progress-track" role="progressbar" aria-label="Общий прогресс" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100"><span style="width:${percent}%"></span></div>${modules.map(m=>`<div class="admin-module"><h3>${esc(m.title)}</h3><p class="admin-test">${p.passed.includes(m.id)?'✓ Тест пройден':'Тест ещё не пройден'}</p><ul>${m.lessons.map(l=>`<li class="${p.completed.includes(l.id)?'is-complete':''}"><span>${p.completed.includes(l.id)?'✓ Прочитан':'○ Не отмечен'}</span>${esc(l.title)}</li>`).join('')}</ul></div>`).join('')}</div></details>`;
}

function mountLearners(panel,api,modules){
  let version=0,query='',offset=0;
  const active=()=>panel.isConnected;
  panel.innerHTML='<div id="admin-summary"></div><form id="admin-search" class="admin-search"><div class="search-wrap"><input type="search" name="q" placeholder="Username или Telegram ID" aria-label="Найти ученика по username или Telegram ID" maxlength="100"></div><button class="btn" type="submit">Найти</button></form><div class="section-head"><h2>Участники обучения</h2><button class="btn secondary" id="admin-refresh" type="button">Обновить</button></div><div id="admin-learners" aria-live="polite"></div>';
  const list=panel.querySelector('#admin-learners');
  async function load(){
    const current=++version;list.innerHTML='<div class="notice">Загрузка участников…</div>';
    try{
      const [stats,data]=await Promise.all([api('/api/admin/stats'),api(`/api/admin/learners?q=${encodeURIComponent(query)}&offset=${offset}`)]);
      if(!active()||current!==version)return;
      panel.querySelector('#admin-summary').innerHTML=`<div class="stats">${[[stats.users,'Участников'],[stats.lessons,'Уроков прочитано'],[stats.quizzes,'Тестов пройдено']].map(([value,label])=>`<div class="stat"><strong>${Number(value)}</strong><span>${label}</span></div>`).join('')}</div><p class="muted">Синхронизированные отметки участников. Откройте карточку, чтобы увидеть каждый модуль. Тесты показываются как «пройден / ещё не пройден».</p>`;
      list.innerHTML=data.learners.length?`<p class="muted admin-count">Показано ${data.offset+1}–${data.offset+data.learners.length} из ${data.total}</p>${data.learners.map(learner=>learnerCard(learner,modules)).join('')}<div class="admin-pagination"><button class="btn secondary" data-page="${Math.max(0,offset-data.limit)}" ${offset===0?'disabled':''}>Назад</button><button class="btn secondary" data-page="${offset+data.limit}" ${offset+data.limit>=data.total?'disabled':''}>Далее</button></div>`:`<div class="notice">${query?'Участники не найдены. Проверьте username или ID.':'Пока нет участников. Они появятся после первого входа в приложение через Telegram.'}</div>`;
    }catch(error){if(active()&&current===version)list.innerHTML=`<div class="notice" role="alert">${esc(error.message)}<br><button class="btn secondary" id="admin-retry">Повторить загрузку</button></div>`;}
  }
  panel.addEventListener('submit',event=>{if(event.target.id!=='admin-search')return;event.preventDefault();query=new FormData(event.target).get('q').trim();offset=0;load();});
  panel.addEventListener('click',event=>{const target=event.target.closest('button');if(!target)return;if(target.dataset.page!==undefined){offset=Number(target.dataset.page);load()}else if(['admin-refresh','admin-retry'].includes(target.id))load();});
  load();
}
