import test from 'node:test';
import assert from 'node:assert/strict';
import { configureBotCommands, privateCommands } from '../scripts/bot-commands.mjs';

test('command setup removes group fallback while preserving private and localized menus on repeated runs',async()=>{
  const menus=new Map([
    ['default:',privateCommands],['all_group_chats:',privateCommands],
    ['default:ru',[{command:'learn',description:'Обучение'}]],
    ['all_group_chats:ru',privateCommands],['all_chat_administrators:en',privateCommands],
    ['all_private_chats:en',[{command:'learn',description:'Learn'}]]
  ]);
  const call=async(method,body)=>{
    const key=body.scope.type+':'+(body.language_code||'');
    if(method==='getMyCommands')return menus.get(key)||[];
    if(method==='setMyCommands'){menus.set(key,structuredClone(body.commands));return true;}
    if(method==='deleteMyCommands'){menus.delete(key);return true;}
    throw new Error('Unexpected API method');
  };
  for(let run=0;run<2;run++){
    await configureBotCommands(call);
    for(const language of ['','ru','en'])for(const scope of ['default','all_group_chats','all_chat_administrators'])assert.deepEqual(menus.get(scope+':'+language)||[],[]);
    assert.deepEqual(menus.get('all_private_chats:'),privateCommands);
    assert.deepEqual(menus.get('all_private_chats:ru'),[{command:'learn',description:'Обучение'}]);
    assert.deepEqual(menus.get('all_private_chats:en'),[{command:'learn',description:'Learn'}]);
  }
});
