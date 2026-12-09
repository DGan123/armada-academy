const {BOT_TOKEN,APP_URL,WEBHOOK_URL,WEBHOOK_SECRET}=process.env;
function httpsURL(value){try{return new URL(value).protocol==='https:'&&!value.includes('YOUR_')}catch{return false}}
if(!BOT_TOKEN||!httpsURL(APP_URL)||!httpsURL(WEBHOOK_URL)||! /^[A-Za-z0-9_-]{32,256}$/.test(WEBHOOK_SECRET||'')){
  console.error('Укажите BOT_TOKEN, действующие HTTPS APP_URL и WEBHOOK_URL, WEBHOOK_SECRET (32–256 символов A–Z, a–z, 0–9, _ и -).');process.exit(1);
}
async function call(method,body){try{const r=await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});const data=await r.json();if(!r.ok||!data.ok)throw new Error();return data.result}catch{throw new Error(`Не удалось выполнить ${method}. Проверьте сеть и настройки. Секреты скрыты.`)}}
try{
  const app=await fetch(APP_URL,{signal:AbortSignal.timeout(15000)});if(!app.ok)throw new Error('Страница приложения недоступна. Сначала опубликуйте интерфейс.');
  const health=new URL('/api/health',WEBHOOK_URL);const check=await fetch(health,{signal:AbortSignal.timeout(15000)});if(!check.ok)throw new Error('Сначала опубликуйте сервер.');
  const me=await call('getMe',{});
  const commands=[{command:'start',description:'Добро пожаловать в академию'},{command:'learn',description:'Открыть обучение'},{command:'vpn',description:'Подключение к VPN через Happ'},{command:'help',description:'Помощь'},{command:'id',description:'Мой Telegram ID'},{command:'admin',description:'Панель администратора'}];
  await call('setMyCommands',{commands});
  // Group menus must not advertise private administrator commands.
  await call('setMyCommands',{scope:{type:'all_group_chats'},commands:commands.filter(c=>c.command!=='admin').map(c=>({...c,is_ephemeral:true}))});
  await call('setChatMenuButton',{menu_button:{type:'web_app',text:'Академия',web_app:{url:APP_URL}}});
  await call('setWebhook',{url:WEBHOOK_URL,secret_token:WEBHOOK_SECRET,allowed_updates:['message','callback_query']});
  const info=await call('getWebhookInfo',{});if(info.url!==WEBHOOK_URL)throw new Error('Webhook не подтверждён.');
  console.log(`Бот @${me.username} настроен. Откройте /start. Администратору @ArmadaCommunitySUPPORT нужно отправить /claimadmin.`);
}catch(error){console.error(error.message.startsWith('fetch')?'Ошибка сети. Секреты скрыты.':error.message);process.exitCode=1;}
