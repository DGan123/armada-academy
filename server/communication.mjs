import { teamsImage } from './teams-image.mjs';

const caption=`💚 <b>Регистрация и установка Teams</b>

❗️ <b>Важно:</b> <i>все действия выполняйте с отключённым VPN. Если VPN включён — сначала отключите его.</i>

1. <b>Создайте аккаунт Microsoft:</b>
https://www.microsoft.com/ru-ru

2. <b>Скачайте Microsoft Teams:</b>
https://play.google.com/store/apps/details?id=com.microsoft.teams

3. <b>Войдите в Teams под созданным аккаунтом.</b>`;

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
