import { bybitImage } from './bybit-image.mjs';

export const caption=`<b>Bybit — краткая инструкция</b>

<b>1. Установите приложение</b>
<a href="https://play.google.com/store/apps/details?id=com.bybit.app">Скачать Bybit для Android</a>

<b>2. Создайте аккаунт</b>
Зарегистрируйтесь по email или номеру телефона.

<b>3. Пройдите верификацию (KYC)</b>
<blockquote><b>Standard</b> — основной уровень.
<b>Advanced / Pro</b> — повышенные лимиты и дополнительные возможности.</blockquote>

<b>4. Защитите аккаунт</b>
Подключите Google Authenticator (2FA) для защиты аккаунта и вывода средств.

<b>5. Изучите возможности</b>
<blockquote expandable>• Покупка, продажа и хранение USDT, BTC, ETH и других активов.
• Пополнение, вывод, обмен и P2P.
• Торговля на Spot и Futures.
• Earn, Copy Trading и торговые боты.</blockquote>

<b>6. Начните с тестовой суммы</b>
Сначала внесите небольшую сумму. Убедитесь, что она зачислена, затем переходите к основным операциям.

<b>Порядок действий</b>
<blockquote>Установка → регистрация → KYC → 2FA → тестовое пополнение → основные операции.</blockquote>

<b>Дополнительно:</b> <a href="https://vchange.io/">vchange.io</a>`;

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
