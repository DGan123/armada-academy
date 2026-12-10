export const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function routeParts(hash='') {
  // Telegram adds launch parameters to the fragment; only #/ denotes an app route.
  const route=hash.startsWith('#/')?hash.slice(2).split(/[?&]/,1)[0]:'';
  return route?route.split('/'):['home'];
}
export function safeURL(value) { try { const u=new URL(value); return u.protocol==='https:' ? u.href : ''; } catch { return ''; } }
export function inline(text) {
  return escapeHTML(text).replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,(_,label,url)=> { const safe=safeURL(url.replace(/&amp;/g,'&')); return safe ? `<a href="${escapeHTML(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label; }).replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>');
}
export function markdown(text) {
  const chunks=text.split(/\n\n+/);
  return chunks.map(chunk=>{
    if(chunk.startsWith('|')) {
      const rows=chunk.trim().split('\n').filter(l=>!/^\|[\s:|\-]+\|$/.test(l));
      return '<div class="table-wrap"><table>'+rows.map((r,i)=>'<tr>'+r.split('|').slice(1,-1).map(c=>`<${i?'td':'th'}>${inline(c.trim())}</${i?'td':'th'}>`).join('')+'</tr>').join('')+'</table></div>';
    }
    const heading=chunk.match(/^(#{1,3}) (.*)$/);
    if(heading)return `<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`;
    if(chunk.startsWith('- '))return '<ul>'+chunk.split('\n').map(l=>`<li>${inline(l.replace(/^- (\[ \] )?/,''))}</li>`).join('')+'</ul>';
    if(chunk.startsWith('> '))return '<blockquote>'+chunk.split('\n').map(l=>inline(l.replace(/^> ?/,''))).join('<br>')+'</blockquote>';
    return `<p>${inline(chunk).replace(/\n/g,'<br>')}</p>`;
  }).join('');
}
export function cleanProgress(raw, modules) {
  const ids=new Set(modules.flatMap(m=>m.lessons.map(l=>l.id)));
  return { completed:[...new Set(Array.isArray(raw?.completed)?raw.completed:[])].filter(id=>ids.has(id)), passed:[...new Set(Array.isArray(raw?.passed)?raw.passed:[])].filter(id=>modules.some(m=>m.id===id)) };
}
export function mergeProgress(a,b,modules) { return cleanProgress({completed:[...(a.completed||[]),...(b.completed||[])],passed:[...(a.passed||[]),...(b.passed||[])]},modules); }
