import { bybitImage } from './bybit-image.mjs';

const caption=`📈 <b>Bybit — краткая инструкция</b>

<b>1️⃣ Скачайте приложение:</b>
<a href="https://play.google.com/store/apps/details?id=com.bybit.app"><b>Bybit</b></a> 👈☝

2️⃣ <b>Зарегистрируйтесь через email или номер телефона.</b>

3️⃣ <b>Пройдите верификацию личности (KYC):</b>
<blockquote><i>Standard — основной уровень для работы с платформой;
Advanced / Pro — для повышенных лимитов и дополнительных возможностей.</i></blockquote>

4️⃣ <b>Обязательно подключите Google Authenticator (2FA) для защиты аккаунта и вывода средств.</b>

5️⃣ <b>После настройки можно:</b>
<blockquote expandable><i>❤️ покупать и продавать криптовалюту;
❤️ хранить USDT, BTC, ETH и другие активы;
❤️ пополнять и выводить криптовалюту;
❤️ пользоваться P2P;
❤️ обменивать валюты;
❤️ торговать на Spot и Futures;
❤️ использовать Earn, Copy Trading и торговых ботов.</i></blockquote>

6️⃣ <b>Для первого пополнения используйте небольшую тестовую сумму. После успешного зачисления можно работать с основной суммой.</b>

<b>Порядок:</b>
<i>Скачать → регистрация → KYC → Google Authenticator → тестовое пополнение → основные операции.</i>

Дополнительно — <a href="https://vchange.io/">https://vchange.io/</a>`;

export async function sendBybitGuide(env,chatId,telegram){
  const raw=atob(bybitImage),bytes=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
  const form=new FormData();
  form.set('chat_id',String(chatId));
  form.set('photo',new Blob([bytes],{type:'image/png'}),'bybit.png');
  form.set('caption',caption);
  form.set('parse_mode','HTML');
  form.set('reply_markup',JSON.stringify({inline_keyboard:[[{text:'← К инструкциям',callback_data:'menu:instructions'}]]}));
  await telegram(env,'sendPhoto',form);
}
