const encoder=new TextEncoder();
async function hmac(key, text){const k=await crypto.subtle.importKey('raw',typeof key==='string'?encoder.encode(key):key,{name:'HMAC',hash:'SHA-256'},false,['sign']);return crypto.subtle.sign('HMAC',k,encoder.encode(text));}
export async function validateInitData(raw,token,now=Math.floor(Date.now()/1000)){
  if(!token||!raw||raw.length>16384)throw new Error('Unauthorized');
  const data=new URLSearchParams(raw);const keys=[...data.keys()];if(new Set(keys).size!==keys.length)throw new Error('Unauthorized');
  const hash=data.get('hash');if(!/^[a-f0-9]{64}$/i.test(hash||''))throw new Error('Unauthorized');
  const date=data.get('auth_date');if(!/^[1-9]\d{0,10}$/.test(date||''))throw new Error('Unauthorized');
  const timestamp=Number(date);if(!Number.isSafeInteger(timestamp)||timestamp>now+30||now-timestamp>3600)throw new Error('Unauthorized');
  data.delete('hash');const check=[...data.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>`${k}=${v}`).join('\n');
  const secret=await hmac('WebAppData',token);const signed=new Uint8Array(await hmac(secret,check));const expected=Uint8Array.from(hash.match(/../g),x=>parseInt(x,16));
  let diff=0;for(let i=0;i<32;i++)diff|=signed[i]^expected[i];if(diff)throw new Error('Unauthorized');
  let user;try{user=JSON.parse(data.get('user'))}catch{throw new Error('Unauthorized')}
  if(!user||!Number.isSafeInteger(user.id)||user.id<=0||typeof user.first_name!=='string')throw new Error('Unauthorized');
  return {id:user.id,first_name:user.first_name.slice(0,128),username:typeof user.username==='string'?user.username.slice(0,64):''};
}
export function secureEqual(a,b){if(typeof a!=='string'||typeof b!=='string'||!a||a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;}
