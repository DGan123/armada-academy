import { teamsImage } from './teams-image.mjs';

export const caption=`<b>Как общаться без VPN · Microsoft Teams</b>

<blockquote>Перед началом отключите VPN. Регистрацию, установку и вход выполняйте без него.</blockquote>

<b>1. Создайте аккаунт Microsoft</b>
<a href="https://www.microsoft.com/ru-ru">Перейти на сайт Microsoft</a>

<b>2. Установите Teams</b>
<a href="https://play.google.com/store/apps/details?id=com.microsoft.teams">Скачать Teams для Android</a>

<b>3. Войдите в приложение</b>
Используйте созданный аккаунт Microsoft.`;

export async function sendCommunicationGuide(env,chatId,telegram){
  const raw=atob(teamsImage),bytes=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
  const form=new FormData();
  form.set('chat_id',String(chatId));
  form.set('photo',new Blob([bytes],{type:'image/png'}),'teams.png');
  form.set('caption',caption);
  form.set('parse_mode','HTML');
  form.set('reply_markup',JSON.stringify({inline_keyboard:[[{text:'← К инструкциям',callback_data:'menu:instructions'}]]}));
  await telegram(env,'sendPhoto',form);
}
