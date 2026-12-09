export const privateCommands=[
  {command:'start',description:'Добро пожаловать в академию'},
  {command:'learn',description:'Открыть обучение'},
  {command:'vpn',description:'Подключение к VPN через Happ'},
  {command:'help',description:'Помощь'},
  {command:'id',description:'Мой Telegram ID'},
  {command:'admin',description:'Панель администратора'}
];

export async function configureBotCommands(call){
  // Keep the private menu available before clearing the shared fallback.
  await call('setMyCommands',{scope:{type:'all_private_chats'},commands:privateCommands});
  for(const language_code of ['', 'ru', 'en']){
    // Preserve any existing localized private menu when retiring global commands.
    if(language_code){
      const current=await call('getMyCommands',{scope:{type:'all_private_chats'},language_code});
      const fallback=await call('getMyCommands',{scope:{type:'default'},language_code});
      if(!current.length&&fallback.length)await call('setMyCommands',{scope:{type:'all_private_chats'},language_code,commands:fallback});
    }
    for(const type of ['default','all_group_chats','all_chat_administrators']){
      await call('deleteMyCommands',{scope:{type},language_code});
    }
  }
}
