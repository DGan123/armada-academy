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
  if(ephemeral){
    // Albums do not support ephemeral delivery. Every photo must be private too.
    await telegram(env,'sendMessage',{chat_id:chatId,text,parse_mode:'HTML',link_preview_options:{is_disabled:true},...ephemeral});
    for(const [i,base64] of vpnImages.entries()){
      const form=new FormData();
      form.set('chat_id',String(chatId));
      for(const [key,value] of Object.entries(ephemeral))form.set(key,typeof value==='object'?JSON.stringify(value):String(value));
      const raw=atob(base64),bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));
      form.set('photo',new Blob([bytes],{type:'image/png'}),`happ-${i+1}.png`);
      await telegram(env,'sendPhoto',form);
    }
    return;
  }
  const form=new FormData();
  form.set('chat_id',String(chatId));
  form.set('media',JSON.stringify(vpnImages.map((_,i)=>({type:'photo',media:`attach://photo${i}`}))));
  vpnImages.forEach((base64,i)=>{
    const raw=atob(base64),bytes=new Uint8Array(raw.length);
    for(let n=0;n<raw.length;n++)bytes[n]=raw.charCodeAt(n);
    form.set(`photo${i}`,new Blob([bytes],{type:'image/png'}),`happ-${i+1}.png`);
  });
  await telegram(env,'sendMediaGroup',form);
  await telegram(env,'sendMessage',{chat_id:chatId,text,parse_mode:'HTML',link_preview_options:{is_disabled:true}});
}
