import { caption as bybit } from './bybit.mjs';
import { caption as teams } from './communication.mjs';
import { caption as banks } from './banks.mjs';
import { BUY_CRYPTO_GUIDE, BUY_CRYPTO_URL } from './crypto-content.mjs';
import { vpnInstructions, sendVpnGuide } from './vpn.mjs';
import { bybitImage } from './bybit-image.mjs';
import { teamsImage } from './teams-image.mjs';
import { bankGuidePdf } from './banks-pdf.mjs';
import { escapeHTML as esc } from '../public/lib.js';
import { contentEntry, validateContent } from '../public/content-model.js';

const toMarkdown=html=>html.replace(/<a href="([^"]+)">([\s\S]*?)<\/a>/g,'[$2]($1)').replace(/<b>([\s\S]*?)<\/b>/g,'**$1**').replace(/<blockquote(?: expandable)?>([\s\S]*?)<\/blockquote>/g,(_,s)=>s.split('\n').map(l=>'> '+l).join('\n')).replace(/<[^>]*>/g,'').replaceAll('&amp;','&').replaceAll('&lt;','<').replaceAll('&gt;','>');
export function defaultGuide(key){
  const html={exchanges:bybit,communication:teams,banks,crypto:BUY_CRYPTO_GUIDE,vpn:vpnInstructions('https://configuration.invalid/').replace('https://configuration.invalid/','{{vpn_config}}'),navigation:'<b>Навигация по проекту</b>\n\nМатериал готовится. Пока можно посмотреть другие инструкции.'}[key.split(':')[1]];
  if(!html)return null;
  const lines=toMarkdown(html).split('\n');
  return {title:lines.shift().replaceAll('**',''),body:lines.join('\n').trim(),media:[],attachment:'original',attachmentUrl:''};
}
// Render only the small Telegram-supported Markdown subset. Raw HTML is escaped.
export function guideHTML(data,config=''){
  const inline=s=>esc(s).replace(/\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)/g,'<a href="$2">$1</a>').replace(/\*\*([^*\n]+)\*\*/g,'<b>$1</b>');
  const blocks=data.body.split('\n');let output=[],quote=[];
  const flush=()=>{if(quote.length){output.push('<blockquote>'+quote.join('\n')+'</blockquote>');quote=[]}};
  for(const line of blocks){if(line.startsWith('> ')){quote.push(inline(line.slice(2)));continue}flush();output.push(inline(line.replace(/^#{1,3} (.*)$/,'**$1**')))}flush();
  let html='<b>'+esc(data.title)+'</b>\n\n'+output.join('\n');
  if(html.includes('{{vpn_config}}'))html=html.replaceAll('{{vpn_config}}',config?'<code>'+esc(config)+'</code>':'Ссылка пока недоступна. Обратитесь в поддержку.');
  return html;
}
export async function sendManagedGuide(env,chatId,key,telegram){
  if(contentEntry(key)?.type!=='guide')return false;
  const row=await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind('cms:doc:'+key).first();
  const raw=row?JSON.parse(row.value).published:null;if(!raw)return false;
  const data=validateContent(key,raw),html=guideHTML(data,key==='guide:vpn'?env.VPN_CONFIG_URL||'':'');
  if(key==='guide:vpn'&&data.attachment==='original'){await sendVpnGuide(env,chatId,telegram,null,html);return true}
  const reply_markup={inline_keyboard:[...(key==='guide:crypto'?[[{text:'Открыть BestChange',url:BUY_CRYPTO_URL}]]:[]),[{text:'← К инструкциям',callback_data:'menu:instructions'}]]};
  let photo=data.attachment==='photo'?data.attachmentUrl:'',document=data.attachment==='document'?data.attachmentUrl:'',original='';
  if(data.attachment==='original'){if(key==='guide:exchanges')original=bybitImage;else if(key==='guide:communication')original=teamsImage;else if(key==='guide:banks')original=bankGuidePdf;}
  const pdf=data.attachment==='document'||data.attachment==='original'&&key==='guide:banks';
  if(!photo&&!document&&!original){await telegram(env,'sendMessage',{chat_id:chatId,text:html,parse_mode:'HTML',link_preview_options:{is_disabled:true},reply_markup});return true}
  const form=new FormData();form.set('chat_id',String(chatId));form.set('reply_markup',JSON.stringify(reply_markup));
  if(original){const bytes=Uint8Array.from(atob(original),c=>c.charCodeAt(0));form.set('asset',new Blob([bytes],{type:pdf?'application/pdf':'image/png'}),pdf?'guide.pdf':'guide.png');if(pdf)document='attach://asset';else photo='attach://asset'}
  if(!pdf&&html.replace(/<[^>]*>/g,'').length>1000){
    const body=html.split(/(<blockquote>[\s\S]*?<\/blockquote>)/).map(p=>p.startsWith('<blockquote>')?p:p.split('\n\n').map(l=>'<p>'+l.replaceAll('\n','<br>')+'</p>').join('')).join('');
    form.set('rich_message',JSON.stringify({html:'<img src="tg://photo?id=guide_photo"/>'+body,media:[{id:'guide_photo',media:{type:'photo',media:photo}}]}));
    await telegram(env,'sendRichMessage',form);
  }else{form.set(pdf?'document':'photo',pdf?document:photo);form.set('caption',html);form.set('parse_mode','HTML');await telegram(env,pdf?'sendDocument':'sendPhoto',form)}
  return true;
}
