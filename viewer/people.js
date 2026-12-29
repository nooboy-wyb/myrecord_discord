(() => {
'use strict';
const find = selector => document.querySelector(selector);
const icons = {
  board:'M3 4h18v16H3zM9 4v16m6-16v16', bookmark:'M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4z',
  images:'M3 4h18v16H3zM3 17l5-5 4 4 4-6 5 7M10 9a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0',
  compact:'M4 5h16M4 10h16M4 15h16M4 20h16', search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  full:'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5', expand:'M14 4h6v6M20 4l-7 7m-3 9H4v-6m0 6 7-7',
  close:'M5 5l14 14M19 5 5 19', left:'M15 5l-7 7 7 7',right:'M9 5l7 7-7 7',down:'M6 9l6 6 6-6',
  date:'M3 5h18v16H3zM3 10h18M8 3v4m8-4v4', hash:'M10 3 6 21m12-18-4 18M4 9h17M3 15h17',
  copy:'M9 9h12v12H9zM15 6V3H3v12h3',back:'M20 12H4m7-7-7 7 7 7',check:'M4 12l5 5L20 6'
};
const icon = name => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
function platform(name){
  const symbol = name==='Discord'
    ? '<path fill="#6071ed" d="M5 5 9 3l1 2h4l1-2 4 2c2 3 3 7 3 12l-5 3-2-2 2-1a14 14 0 0 1-10 0l2 1-2 2-5-3c0-4 1-9 3-12Z"/><g fill="white"><ellipse cx="8.6" cy="12" rx="1.6" ry="2"/><ellipse cx="15.4" cy="12" rx="1.6" ry="2"/></g>'
    : '<circle cx="12" cy="12" r="11" fill="#31a6de"/><path fill="white" d="m5 12 13-5-2 11-6-4 5-5-7 4z"/>';
  return `<svg class="service" aria-hidden="true" viewBox="0 0 24 24">${symbol}</svg>`;
}
const pictures = {
  peak:'<rect width="64" height="64" fill="#86b4ea"/><circle cx="44" cy="18" r="9" fill="#ffe6be"/><path fill="#597cc7" d="M0 40 14 24 36 48 54 24 64 33V64H0Z"/><path fill="#293f78" d="M0 59 29 13 64 58V64H0Z"/><path fill="#e7f5ff" d="m15 35 14-22 16 21-10-6-2 7-6-11-3 7-2-2Z"/><path fill="#152a61" d="m0 44 30 8 34-12v24H0Z"/>',
  cat:'<rect width="64" height="64" fill="#ffc77c"/><path fill="#fff1d7" d="M10 36 9 11l16 10h15L53 9l1 21c8 14-3 28-22 28S4 47 10 36"/><path fill="#db793c" d="m9 11 16 10 8-1-9 11-14 5ZM39 21 53 9l1 21-6 3Z"/><path stroke="#442d2a" stroke-linecap="round" stroke-width="4" d="M20 36v3m23-3v3"/><path stroke="#442d2a" stroke-width="2" fill="none" d="M27 44q2 5 5 0 3 5 5 0m-7-3h4l-2 2Z"/>',
  forest:'<rect width="64" height="64" fill="#9cd7cd"/><circle cx="25" cy="19" r="10" fill="#ffe4ae"/><path d="M0 27Q10 19 34 33T64 29V64H0" fill="#56a89a"/><path d="M0 48Q20 45 64 25V64H0" fill="#2f756e"/><path d="m45 9-8 18h4l-9 15h5l-10 15h34L50 40h6l-8-14h4ZM13 23 6 38h4L2 52h6L1 64h32l-12-18h5l-9-10h3Z" fill="#174d50"/>',
  night:'<rect width="64" height="64" fill="#8e87d2"/><path fill="#fff4cf" d="M39 9a20 20 0 1 0 15 26A20 20 0 0 1 39 9"/><path fill="white" d="m44 11 2 6 6 2-6 2-2 6-2-6-6-2 6-2Z"/><path fill="#504790" d="M0 44Q22 57 64 37V64H0"/>',
  sea:'<rect width="64" height="64" fill="#a8deef"/><path fill="#3586b5" d="M0 40Q30 48 64 30V64H0"/><path fill="#fff" d="M32 7 11 36h21zm4 7v21h15z"/><path fill="#184078" d="M8 38h48L43 48H20z"/><path fill="#236598" d="M0 42Q28 63 64 41V64H0"/>',
  sunset:'<rect width="64" height="64" fill="#ee9996"/><circle cx="32" cy="36" r="21" fill="#ffe1a1"/><path fill="#ad5571" d="M0 40h64v24H0Z"/><path stroke="#f6b893" stroke-width="2" d="M12 43h39M26 47h18M19 52h18M30 57h9"/>'
};
const live=window.MUSE_VIEWER, demo=window.peopleDemo;
const escape=value=>String(value??'').replace(/[&<>"']/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
let people=demo?.people||[], posts=demo?.posts||[];
function portrait(person){
  if(!live)return `<svg class="portrait" viewBox="0 0 64 64" aria-hidden="true">${pictures[person.id]}</svg>`;
  return `<span class="portrait initial" aria-hidden="true" style="background:${person.tint}">${escape(Array.from(person.name)[0])}</span>`;
}
const beijingDay=value=>new Date(Date.parse(value)+8*3600000).toISOString().slice(0,10);
const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,timeStyle:'medium'});
function archiveRows(snapshot){
  const authors=new Map();
  const today=beijingDay(snapshot.sampledAt);
  const yesterday=beijingDay(new Date(Date.parse(snapshot.sampledAt)-86400000));
  const rows=snapshot.messages.map(message=>{
    const author=message.authorKey;
    if(!authors.has(author)){
      const source=message.source==='telegram'?'Telegram':'Discord';
      const name=message.unsigned?`未署名 · ${message.channel}`:message.author;
      const tint=`hsl(${parseInt(author.slice(0,4),16)%360} 65% 92%)`;
      authors.set(author,{id:author,name,source,tint});
    }
    const stamp=Number.isFinite(Date.parse(message.sourceAt))?message.sourceAt:message.capturedAt;
    const date=Number.isFinite(Date.parse(stamp))?beijingDay(stamp):'';
    const day=date===today?'today':date===yesterday?'yesterday':'older';
    const time=date?`${day==='today'?'':day==='yesterday'?'昨天 ':date+' '}${clock.format(new Date(stamp))}`:'时间未知';
    return {id:message.id,author,time,day,channel:message.channel,body:message.body,images:message.images,
      origin:message.sourceAt===stamp?'入库 '+(message.capturedTime||'未记录'):'上方为入库时间'};
  });
  const ordered=people.filter(person=>authors.has(person.id)).map(person=>authors.get(person.id));
  const existing=new Set(ordered.map(person=>person.id));
  return {rows,authors:[...ordered,...[...authors.values()].filter(person=>!existing.has(person.id))]};
}
const board=find('#board'), search=find('#query'), dates=find('#date'), dialog=find('dialog');
const views={board:'人物看板',bookmark:'我的收藏',images:'图片消息'};
const state={view:'board',person:null,source:'全部',page:0};
const savedKey=live?'muse.people.saved.v1':'muse.demo.saved.v1';
let saved=new Set(live?[]:[0,5]);
try{saved=new Set(JSON.parse(localStorage.getItem(savedKey)||'null')??saved)}catch{}
const columns=()=>window.innerWidth>=1120?3:window.innerWidth>=740?2:1;
const selected = active => `class="${active?'active':''}" aria-pressed="${active}"`;
let timer;
function toast(text){
  const notice=find('#toast');
  notice.textContent=text;notice.hidden=false;
  clearTimeout(timer);timer=setTimeout(()=>notice.hidden=true,1900);
}
function button(action,label,symbol,extra=''){
  return `<button class="square" data-action="${action}" title="${label}" aria-label="${label}" ${extra}>${icon(symbol)}</button>`;
}
function bookmark(id){
  const active=saved.has(id), title=active?'取消收藏':'收藏消息';
  return `<button class="square ${active?'saved':''}" data-save="${id}" title="${title}" aria-label="${title}" aria-pressed="${active}">${icon('bookmark')}</button>`;
}
function imageURL(image){
  if(image.status!=='saved'||!/^(tg:\d+|dc:\d{4}-\d\d-\d\d:\d+)$/.test(image.id))return '';
  return `/viewer/v1/attachments/${image.id}`;
}
function photo(image,index){
  const url=imageURL(image);
  if(!url)return `<span class="unavailable">图片 ${index+1} · ${image.status==='failed'?'原图不可用':'等待归档'}</span>`;
  return `<button class="media" data-image="${image.id}" aria-label="放大图片 ${index+1}"><img class="photo" loading="lazy" src="${url}" alt="归档图片 ${index+1}"></button>`;
}
function card(post){
  const {id,time,channel,body,topic,art}=post;
  return `<article data-record="${id}">
    <div class="stamp row">${icon('hash')}<span title="${escape(channel)}">${escape(channel)}</span><time class="auto">${escape(time)}</time></div>
    ${body?`<p>${escape(body)}</p>`:''}
    ${live?post.images.map(photo).join(''):art?`<button class="media" data-preview="${id}" aria-label="放大图片：${topic}">${demo.chart(art)}</button>`:''}
    <div class="tools row">${live?`<span class="origin">${escape(post.origin)}</span>`:`<button class="topic" data-topic="${topic}"># ${topic}</button>`}
      ${button('copy','复制正文','copy',`data-post="${id}"`)}${bookmark(id)}
    </div></article>`;
}
function column({person,messages}){
  const {id,name,source,tint}=person;
  const title=state.person?'返回多列':'单独查看 '+escape(name);
  return `<section class="column" data-column="${id}" aria-label="${escape(name)}">
    <div class="row profile" style="--tint:${tint}">${portrait(person)}
      <div><button class="name" data-focus="${id}" title="${title}">${escape(name)}</button>
      <div class="meta row">${platform(source)}${source}<span>·</span>${messages.length} 条</div></div>
      <button class="square auto" data-focus="${id}" title="${title}" aria-label="${title}">${icon(state.person?'close':'expand')}</button>
    </div>
    <div class="feed" tabindex="0" aria-label="${escape(name)}的消息">${messages.map(card).join('')}<div class="end">${live?'已到当前窗口末尾':'已读到最早一条'}</div></div>
  </section>`;
}
function navigation(){
  find('#total').textContent=people.length;
  find('nav').innerHTML=Object.entries(views).map(([view,label])=>
    `<button data-view="${view}" title="${label}" ${selected(state.view===view&&!state.person)}>${icon(view)}<span>${label}</span>${view==='bookmark'?`<small class="auto">${posts.filter(post=>saved.has(post.id)).length}</small>`:''}</button>`).join('');
  find('#authors').innerHTML=people.map(person=>
    `<button data-author="${person.id}" title="${escape(person.name)} · ${person.source}" ${selected(state.person===person.id)}>${portrait(person)}<span>${escape(person.name)}</span><small class="auto">${posts.filter(post=>post.author===person.id).length}</small></button>`).join('');
  find('#sources').innerHTML=['全部','Discord','Telegram'].map(source=>
    `<button data-source="${source}" ${selected(state.source===source)}>${source==='全部'?'':platform(source)}${source}</button>`).join('');
}
function render(refresh=false){
  navigation();
  const query=search.value.trim().toLowerCase();
  find('h1').textContent=views[state.view];
  const groups=[];
  for(const person of people){
    if(state.person && person.id!==state.person)continue;
    if(state.source!=='全部' && person.source!==state.source)continue;
    const messages=posts.filter(post=>{
      if(post.author!==person.id)return false;
      if(state.view==='bookmark' && !saved.has(post.id))return false;
      if(state.view==='images' && !post.art && !post.images?.length)return false;
      const day=post.day||(post.time.startsWith('昨天')?'yesterday':'today');
      if(dates.value!=='all' && dates.value!==day)return false;
      return [person.name,post.body,post.channel,post.topic].some(value=>value?.toLowerCase().includes(query));
    });
    if(messages.length)groups.push({person,messages});
  }
  const count=columns(),last=Math.max(0,Math.ceil(groups.length/count)-1);
  state.page=Math.max(0,Math.min(state.page,last));
  const start=state.page*count,visible=groups.slice(start,start+count);
  const pager=find('#pager');
  pager.innerHTML=state.person?`<button class="link" data-action="return">${icon('back')}返回看板</button>`:
    `<span>${visible.length?`${start+1} – ${start+visible.length} / ${groups.length} 人`:'0 人'}</span>`+
    button('prev','上一组','left',state.page===0?'disabled':'')+button('next','下一组','right',state.page===last?'disabled':'');
  board.style.setProperty('--columns',visible.length||1);
  board.classList.toggle('single',visible.length===1);
  const empty=live&&!live.sampledAt?(live.disconnected?'暂时无法连接归档':'正在读取远端归档…'):state.view==='bookmark'?'当前窗口没有符合条件的收藏':'没有符合条件的消息';
  if(!visible.length){
    board.innerHTML=`<div class="empty">${icon('search')}<p>${empty}</p><button class="link" data-view="board">查看全部消息</button></div>`;
    return;
  }
  const next=visible.map(group=>{
    const previous=refresh?board.querySelector(`[data-column="${group.person.id}"]`):null;
    const markup=column(group);
    if(previous?.markup===markup)return previous;
    const template=document.createElement('template');template.innerHTML=markup;
    const element=template.content.firstElementChild;
    element.markup=markup;
    const feed=previous?.querySelector('.feed');
    if(feed?.scrollTop){
      const top=feed.getBoundingClientRect().top;
      const anchor=[...feed.querySelectorAll('article')].find(article=>article.getBoundingClientRect().bottom>top);
      if(anchor)element.anchor={id:anchor.dataset.record,offset:anchor.getBoundingClientRect().top-top};
    }
    return element;
  });
  next.forEach((element,index)=>{
    if(board.children[index]!==element)board.insertBefore(element,board.children[index]||null);
  });
  while(board.children.length>next.length)board.lastElementChild.remove();
  for(const element of next){
    if(!element.anchor)continue;
    const feed=element.querySelector('.feed');
    const anchor=feed.querySelector(`[data-record="${element.anchor.id}"]`);
    if(anchor)feed.scrollTop=anchor.getBoundingClientRect().top-feed.getBoundingClientRect().top-element.anchor.offset;
    delete element.anchor;
  }
}
function reset(view='board',person=null){
  Object.assign(state,{view,person,source:'全部',page:0});
  search.value=''; dates.value='all';render();
}
function toggleBookmark(target){
  const id=live?target.dataset.save:Number(target.dataset.save);
  if(saved.has(id))saved.delete(id);else saved.add(id);
  let message=saved.has(id)?'已加入我的收藏':'已取消收藏';
  try{localStorage.setItem(savedKey,JSON.stringify([...saved]))}catch{message+='（仅本次有效）'}
  toast(message);
  if(state.view==='bookmark')render();
  else{target.outerHTML=bookmark(id);navigation()}
}
document.addEventListener('click',async event=>{
  const target=event.target.closest('button');
  if(!target)return;
  const {action,author,view,source,focus,topic,save,preview,post,image}=target.dataset;
  if(view)return reset(view);
  if(author)return reset('board',author);
  if(save!==undefined)return toggleBookmark(target);
  if(image){
    const selectedImage=posts.flatMap(item=>item.images).find(item=>item.id===image);
    if(!selectedImage||!imageURL(selectedImage))return;
    const picture=new Image();picture.alt='归档原图';picture.src=imageURL(selectedImage);
    find('#caption').textContent=`归档原图 · ${selectedImage.size}`;
    find('#preview').replaceChildren(picture);dialog.showModal();return;
  }
  if(preview!==undefined){
    const item=posts[Number(preview)];
    find('#caption').textContent=`${item.channel} · ${item.topic}（演示图片）`;
    find('#preview').innerHTML=demo.chart(item.art);dialog.showModal();return;
  }
  if(action==='copy'){
    const message=posts.find(item=>String(item.id)===post);
    if(!message?.body)return toast('此消息没有文字正文');
    try{await navigator.clipboard.writeText(message.body);toast('正文已复制')}
    catch{toast('浏览器未授权，请选中正文手动复制')}
    return;
  }
  if(source){state.source=source;state.page=0;state.person=null}
  else if(focus)state.person=state.person?null:focus;
  else if(topic){search.value=topic;state.page=0}
  else if(action==='return')state.person=null;
  else if(action==='prev')state.page--;
  else if(action==='next')state.page++;
  else return;
  render();
});
find('#compact').insertAdjacentHTML('afterbegin',icon('compact'));
find('#compact').onclick=event=>event.currentTarget.setAttribute('aria-pressed',document.body.classList.toggle('compact'));
find('#full').innerHTML=icon('full');
find('#full').onclick=async()=>{
  try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen()}
  catch{toast('当前窗口不支持全屏，请在浏览器中打开')}
};
find('.monitor').insertAdjacentHTML('afterbegin',icon('back'));
find('#close').innerHTML=icon('close');
find('#close').onclick=()=>dialog.close();
dialog.onclick=event=>{if(event.target===dialog)dialog.close()};
find('.choice').insertAdjacentHTML('afterbegin',icon('date'));
find('.choice').insertAdjacentHTML('beforeend',icon('down'));
find('.search').insertAdjacentHTML('afterbegin',icon('search'));
search.oninput=dates.onchange=()=>{state.page=0;render()};
document.addEventListener('keydown',event=>{
  if(dialog.open||event.ctrlKey||event.metaKey||event.altKey)return;
  if(event.key==='/' && event.target!==search){event.preventDefault();search.focus()}
  if(event.key==='Escape' && event.target!==search && state.person){state.person=null;render()}
});
let lastColumns=columns();
window.addEventListener('resize',()=>{if(lastColumns!==columns()){lastColumns=columns();state.page=0;render()}});
function updateArchive(){
  const status=find('#status'), warning=find('.warning');
  const asOf=live.sampledAt?clock.format(new Date(live.sampledAt)):'';
  const problems=live.disconnected?['连接中断，已暂停更新']:live.errors;
  status.textContent=live.disconnected?'已断线':asOf?`只读 · ${asOf}`:'连接中';
  status.classList.toggle('status-ok',!!asOf&&!problems.length);
  status.title='北京时间 · 每 5 秒更新 · DC 今昨归档日和 TG 各最近 100 条版本 · 按平台及署名分组';
  warning.hidden=!problems.length;
  warning.textContent=problems.join('；')+(live.disconnected&&asOf?` · 保留 ${asOf} 的快照`:'');
  if(!live.sampledAt){render();return}
  const next=archiveRows(live);
  if(posts.length && JSON.stringify(next.rows)===JSON.stringify(posts) && JSON.stringify(next.authors)===JSON.stringify(people))return;
  posts=next.rows;people=next.authors;render(true);
}
document.addEventListener('error',event=>{
  if(event.target.tagName!=='IMG')return;
  const label=document.createElement('span');label.className='unavailable';label.textContent='图片暂时无法读取';
  event.target.replaceWith(label);
},true);
if(live){
  window.addEventListener('muse-snapshot',updateArchive);
  updateArchive();
}else if(demo){
  find('#status').textContent='演示数据';render();
}else find('#status').textContent='数据模块加载失败';
})();
