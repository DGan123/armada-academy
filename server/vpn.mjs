import { vpnImages } from './vpn-images.mjs';

export const VPN_DOWNLOAD_URL='https://github.com/happ-proxy';
const escapeHTML=value=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');

export function vpnInstructions(configURL){
  const url=new URL(configURL);
  if(url.protocol!=='https:'||url.username||url.password)throw new Error('Invalid VPN configuration URL');
  return `<b>VPN · Подключение через Happ</b>

<b>1. Установите Happ</b>
Выберите версию для своего устройства:
<a href="${VPN_DOWNLOAD_URL}">Скачать Happ</a>

<b>2. Скопируйте ссылку конфигурации</b>
<pre>${escapeHTML(url.href)}</pre>

<b>3. Добавьте конфигурацию</b>
Откройте Happ. Нажмите <b>«+»</b> в правом верхнем углу и выберите <b>«Вставить из буфера обмена»</b>.
Если приложение запросит разрешение на вставку, подтвердите его.

<b>4. Подключитесь к серверу</b>
Выберите локацию, нажмите <b>«Подключиться»</b> и дождитесь соединения.

<blockquote>Статус <b>«Подключено»</b> означает, что VPN работает.</blockquote>

<b>Если соединение не работает</b>
Обновите Happ, перезапустите приложение и попробуйте другую локацию.`;
}

export async function sendVpnGuide(env,chatId,telegram,ephemeral=null,overrideText=null){
  if(!env.VPN_CONFIG_URL){
    await telegram(env,'sendMessage',{chat_id:chatId,text:'<b>VPN пока недоступен</b>\n\nСсылка для подключения ещё не добавлена. Обратитесь в поддержку.',parse_mode:'HTML',...(!ephemeral?{reply_markup:{inline_keyboard:[[{text:'← К инструкциям',callback_data:'menu:instructions'}]]}}:{}),...ephemeral});
    return;
  }
  const text=overrideText||vpnInstructions(env.VPN_CONFIG_URL);
  const form=new FormData();
  form.set('chat_id',String(chatId));
  if(ephemeral){
    // A single rich message combines the original photos and the complete guide
    // without the caption limit or a public media-album fallback.
    for(const [key,value] of Object.entries(ephemeral))form.set(key,typeof value==='object'?JSON.stringify(value):String(value));
    const guide=text.split(/(<pre>[\s\S]*?<\/pre>|<blockquote>[\s\S]*?<\/blockquote>)/).map(part=>{
      if(part.startsWith('<pre>')||part.startsWith('<blockquote>'))return part;
      return part.split(/\n{2,}/).map(p=>p.trim()).filter(Boolean).map(p=>`<p>${p.replaceAll('\n','<br>')}</p>`).join('');
    }).join('');
    const collage='<tg-collage>'+vpnImages.map((_,i)=>`<img src="tg://photo?id=photo${i}"/>`).join('')+'</tg-collage>';
    form.set('rich_message',JSON.stringify({html:collage+guide,media:vpnImages.map((_,i)=>({id:`photo${i}`,media:{type:'photo',media:`attach://photo${i}`}}))}));
  }else form.set('media',JSON.stringify(vpnImages.map((_,i)=>({type:'photo',media:`attach://photo${i}`}))));
  vpnImages.forEach((base64,i)=>{
    const raw=atob(base64),bytes=new Uint8Array(raw.length);
    for(let n=0;n<raw.length;n++)bytes[n]=raw.charCodeAt(n);
    form.set(`photo${i}`,new Blob([bytes],{type:'image/png'}),`happ-${i+1}.png`);
  });
  await telegram(env,ephemeral?'sendRichMessage':'sendMediaGroup',form);
  if(!ephemeral)await telegram(env,'sendMessage',{chat_id:chatId,text,parse_mode:'HTML',link_preview_options:{is_disabled:true},reply_markup:{inline_keyboard:[[{text:'← К инструкциям',callback_data:'menu:instructions'}]]}});
}
