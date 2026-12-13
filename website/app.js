const $ = selector=>document.querySelector(selector);
const menu=$('#menu'), dialog=$('dialog'), input=$('input'), results=$('#results');
menu.hidden=false;
document.documentElement.classList.add('enhanced');
menu.onclick=()=>menu.setAttribute('aria-expanded',String($('#nav').classList.toggle('open')));
document.addEventListener('keydown',event=>{
  if(event.key==='Escape' && $('#nav').classList.contains('open')) menu.click();
  if(event.key==='/' && !dialog.open && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
    $('#search').click();
  }
});
let index;
function render(){
  if(!index) return;
  const q=input.value.toLowerCase().trim().split(/\s+/);
  const rank=text=>q.every(term=>text.toLowerCase().includes(term));
  const matches=index.filter(row=>rank(row.title+' '+row.text))
    .sort((a,b)=>Number(rank(b.title))-Number(rank(a.title))).slice(0,12);
  results.replaceChildren();
  for(const row of matches){
    const a=document.createElement('a');
    a.textContent=row.title;
    a.href=row.url;
    a.onclick=()=>dialog.close();
    results.append(a);
  }
  if(!matches.length) results.textContent='No results. Try a tool name or a field.';
}
input.oninput=render;
$('form').onsubmit=e=>{
  if(e.submitter===null){e.preventDefault();results.querySelector('a')?.click();}
};
input.onkeydown=e=>{
  if(e.key==='Enter'){e.preventDefault();results.querySelector('a')?.click();}
};
$('#search').hidden=false;
$('#search').onclick=async()=>{
  dialog.showModal();
  input.select();
  if(!index){
    results.textContent='Loading…';
    try { index=await (await fetch('search.json')).json(); }
    catch { results.textContent='Search unavailable. Browse the navigation instead.'; }
  }
  render();
};
for(const code of document.querySelectorAll('pre > code')) {
  const button=document.createElement('button');
  button.textContent='Copy';
  button.onclick=async()=>{
    try {await navigator.clipboard.writeText(code.textContent);button.textContent='Copied';}
    catch {button.textContent='Select text to copy';}
    setTimeout(()=>{button.textContent='Copy';},1800);
  };
  code.parentNode.prepend(button);
}
