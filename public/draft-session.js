// Serial writes preserve the latest server version without interrupting typing.
export function draftSession({capture,save,onSaved,onStatus,delay=1200}){
  let generation=0,savedGeneration=0,timer=null,pending=null,disposed=false;
  const dirty=()=>generation!==savedGeneration;
  async function flush(){
    clearTimeout(timer);
    if(pending){await pending;if(dirty())return flush();return}
    if(!dirty()||disposed)return;
    const snapshot=capture(),sentGeneration=generation;
    onStatus('Сохраняем черновик…');
    pending=(async()=>{const result=await save(snapshot);savedGeneration=sentGeneration;onSaved(result,!dirty());onStatus(dirty()?'Сохраняем новые изменения…':'Черновик сохранён автоматически.');})().finally(()=>{pending=null});
    await pending;
    if(dirty()&&!disposed)return flush();
  }
  return {
    change(){generation++;clearTimeout(timer);onStatus('Есть несохранённые изменения.');timer=setTimeout(()=>flush().catch(e=>onStatus(e.message)),delay)},
    flush,dirty,busy:()=>!!pending,
    reset(){generation=0;savedGeneration=0;clearTimeout(timer)},
    dispose(){disposed=true;clearTimeout(timer)},
    canLeave(){if(pending){onStatus('Дождитесь сохранения черновика.');return false}return !dirty()||window.confirm('Изменения ещё не сохранены. Выйти без них?')}
  };
}
