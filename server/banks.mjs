import { bankGuidePdf } from './banks-pdf.mjs';

export const caption=`<b>Банки: что важно знать</b>

Памятка по P2P-операциям и общению с банком.

Откройте PDF или сохраните его, чтобы прочитать позже.`;

export async function sendBanksGuide(env,chatId,telegram){
  const raw=atob(bankGuidePdf),bytes=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
  const form=new FormData();
  form.set('chat_id',String(chatId));
  form.set('document',new Blob([bytes],{type:'application/pdf'}),'P2P_bank_blocking_guide.pdf');
  form.set('caption',caption);
  form.set('parse_mode','HTML');
  form.set('reply_markup',JSON.stringify({inline_keyboard:[[{text:'← К инструкциям',callback_data:'menu:instructions'}]]}));
  await telegram(env,'sendDocument',form);
}
