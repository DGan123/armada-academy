import { vpnImages } from './vpn-images.mjs';

export const VPN_DOWNLOAD_URL='https://github.com/happ-proxy';
const escapeHTML=value=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');

export function vpnInstructions(configURL){
  const url=new URL(configURL);
  if(url.protocol!=='https:'||url.username||url.password)throw new Error('Invalid VPN configuration URL');
  return `🌐 <b>Подключение к VPN через Happ</b>

1. <b>Скачайте и установите клиент Happ:</b>
<a href="${VPN_DOWNLOAD_URL}">GitHub Happ Proxy</a> 👈

2. Запустите приложение Happ.

3. Скопируйте <b>ссылку конфигурации</b> 👇
<pre>${escapeHTML(url.href)}</pre>
4. В приложении нажмите на <b>➕</b> в правом верхнем углу
<b>«Вставить из буфера обмена»</b> для автоматической загрузки параметров подключения.

5. При появлении запроса <b>разрешите вставку</b> данных из буфера обмена.

6. После загрузки конфигурации выберите <b>необходимую локацию (сервер)</b>.

7. Нажмите <b>«Подключиться»</b> и дождитесь установки соединения.
<blockquote>✅ После успешного подключения статус VPN изменится на <b>«Подключено»</b>, и весь интернет-трафик будет проходить через защищённое соединение.</blockquote>

❗ ВАЖНО: Если перестал работать, обновите приложение, перезапустите его и смените страну.`;
}

export async function sendVpnGuide(env,chatId,telegram,ephemeral=null){
  if(!env.VPN_CONFIG_URL){
    await telegram(env,'sendMessage',{chat_id:chatId,text:'Инструкция VPN скоро появится. Обратитесь к администратору сообщества.',...ephemeral});
    return;
  }
  const text=vpnInstructions(env.VPN_CONFIG_URL);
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
  if(!ephemeral)await telegram(env,'sendMessage',{chat_id:chatId,text,parse_mode:'HTML',link_preview_options:{is_disabled:true}});
}
