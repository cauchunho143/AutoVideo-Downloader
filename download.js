'use strict';
// This tab fetches the videos and writes them into the chosen folder itself. It does not use
// chrome.downloads.download(): Chrome drops the requested sub-folder as soon as another
// installed extension listens to onDeterminingFilename.
const SLOTS=3,TRIES=4,STALL_MS=60000,PART=16*1024*1024,FOLDER='Video TOOL WAN';
const el=id=>document.getElementById(id);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let batch=null,root=null,library=null,running=0;
const progress=new Map(),reserved=new Set();
// What happened to each video of this batch, newest first.
let files=[];
let chain=Promise.resolve();
function serial(fn){
  const task=chain.then(fn);
  chain=task.catch(e=>{console.error(e);el('note').textContent='Lỗi: '+e.message;});
  return task;
}
class Failure extends Error{
  constructor(reason,again){super(reason);this.again=again;}
}
async function save(){
  render();
  if(!batch)return;
  await chrome.storage.local.set({batch});
  const busy=batch.active.length||(!batch.paused&&batch.queue.length);
  await chrome.action.setBadgeBackgroundColor({color:batch.failed.length?'#ad4216':'#087a68'});
  await chrome.action.setBadgeText({text:busy?String(batch.done):(batch.failed.length||batch.skipped)?'!':batch.total?'OK':''});
}
async function siteTab(){
  const tabs=await chrome.tabs.query({url:['https://autovideo.tech/*','https://www.autovideo.tech/*']});
  return (tabs.find(t=>t.id===batch.tab)||tabs[0])?.id;
}
function hold(notice){
  batch.paused=true;
  batch.notice=notice;
}

// ─── One video ───────────────────────────────────────────────────────
async function freeName(day,dayName,name){
  const stem=name.replace(/\.mp4$/i,'');
  for(let n=0;;n++){
    const file=n?stem+' ('+n+').mp4':stem+'.mp4';
    const mark=(dayName+'/'+file).toLowerCase();
    if(reserved.has(mark))continue;
    reserved.add(mark);
    const old=await day.getFileHandle(file).then(h=>h.getFile()).catch(e=>{
      if(e.name==='NotFoundError')return null;
      reserved.delete(mark);throw e;
    });
    // An empty file is what remains when the tab was closed during a download.
    if(!old||!old.size)return {file,mark};
    reserved.delete(mark);
  }
}
// Another program (Explorer thumbnails, antivirus, a video player) may hold a new file for a
// moment, and Chrome then refuses to finish it. The video is already here, so only the writing
// is repeated; the last attempts use another file name.
async function writeVideo(video,name){
  const waits=[500,1500,3000,5000,8000],marks=[];
  try{
    for(let n=0;;n++){
      const dayName=dayFolder(),day=await root.getDirectoryHandle(dayName,{create:true});
      const slot=await freeName(day,dayName,name);
      marks.push(slot.mark);
      let writer;
      try{
        const handle=await day.getFileHandle(slot.file,{create:true});
        writer=await handle.createWritable();
        await writer.write(video);
        await writer.close();
        writer=null;
        if((await handle.getFile()).size!==video.size)throw new Error('File trên ổ đĩa không đủ dung lượng');
        return dayName+'/'+slot.file;
      }catch(e){
        await writer?.abort().catch(()=>{});
        await day.removeEntry(slot.file).catch(()=>{});
        if(n>=waits.length||['NotAllowedError','QuotaExceededError','NotFoundError'].includes(e.name))throw e;
        console.warn('Ghi lại lần '+(n+1)+': '+slot.file,e);
        if(n<2)reserved.delete(marks.pop());
        await sleep(waits[n]);
      }
    }
  }finally{marks.forEach(m=>reserved.delete(m));}
}
async function fetchTo(t,url,name,size){
  const abort=new AbortController();
  let timer;
  const alive=()=>{clearTimeout(timer);timer=setTimeout(()=>abort.abort(),STALL_MS);};
  const network=e=>{throw new Failure(abort.signal.aborted?'Mạng đứng quá lâu':'Lỗi mạng: '+e.message,true);};
  try{
    alive();
    const r=await fetch(url,{credentials:'include',cache:'no-store',signal:abort.signal}).catch(network);
    if(!r.ok)throw new Failure(r.status===403?'Drive từ chối (có thể hết lượt tải)':'Drive báo lỗi '+r.status,r.status>=500||r.status===429);
    if(/text\/html|application\/xhtml/i.test(r.headers.get('content-type')||''))throw new Failure('Drive trả về trang xác nhận',false);
    // Nothing appears in the folder until the whole video is here. Blobs, unlike arrays,
    // can be moved out of memory by the browser.
    const reader=r.body.getReader(),blobs=[];
    let got=0,part=[],partSize=0;
    for(;;){
      alive();
      const {done,value}=await reader.read().catch(network);
      if(done)break;
      got+=value.length;
      if(got>size)break;
      part.push(value);partSize+=value.length;
      if(partSize>=PART){blobs.push(new Blob(part));part=[];partSize=0;}
      progress.set(t.id,got/size);
    }
    clearTimeout(timer);
    if(got!==size)throw new Failure('Dung lượng không khớp',true);
    return await writeVideo(new Blob([...blobs,...part]),name);
  }catch(e){
    abort.abort();
    throw e;
  }finally{
    clearTimeout(timer);
    progress.delete(t.id);
  }
}
// Returns 'done', 'existing' or 'later' (put back in the queue); throws Failure for a failed video.
async function handleVideo(t){
  t.path=library.whereJob(t.id);
  if(t.path)return 'existing';
  for(let attempt=1;;attempt++){
    try{
      const tab=await siteTab();
      const link=tab?await onSite(tab,readLink,[t.id]).catch(()=>null):null;
      if(!link||[401,403].includes(link.status)){
        hold('Mở lại tab AutoVideo, đăng nhập rồi bấm Tiếp tục.');
        return 'later';
      }
      if(!driveURL(link.url)||!Number.isSafeInteger(link.size)||link.size<1)throw new Failure('Link chưa sẵn sàng hoặc thiếu dung lượng',true);
      t.name=safeName(link.filename);
      render();
      t.path=library.whereFile(t.name,link.size);
      if(t.path){
        await library.remember(t.id,t.path,link.size);
        return 'existing';
      }
      t.path=await fetchTo(t,link.url,t.name,link.size);
      await library.remember(t.id,t.path,link.size);
      return 'done';
    }catch(e){
      if(e instanceof Failure){
        if(!e.again||attempt>=TRIES)throw e;
        await sleep(3000*attempt);
        continue;
      }
      // Anything else comes from the folder: stop the queue instead of failing every video.
      if(e.name==='NotAllowedError'){hold('Cần cho phép lại quyền ghi vào thư mục.');batch.waitingFolder=true;await showFolder();}
      else if(e.name==='QuotaExceededError')hold('Ổ đĩa đã đầy. Dọn bớt rồi bấm Tiếp tục.');
      else if(e.name==='NotFoundError')hold('Không thấy thư mục lưu. Kiểm tra ổ đĩa hoặc bấm Đổi thư mục, rồi bấm Tiếp tục.');
      else hold('Không ghi được file ('+(e.message||e.name)+'). File có thể đang bị chương trình khác giữ: đóng cửa sổ thư mục video rồi bấm Tiếp tục.');
      return 'later';
    }
  }
}

// ─── Queue ───────────────────────────────────────────────────────────
function pump(){
  while(batch&&library&&!batch.paused&&batch.queue.length&&running<SLOTS){
    const t={id:batch.queue.shift().id},b=batch;
    b.active.push(t);
    running++;
    handleVideo(t).then(
      result=>{
        if(result==='later')b.queue.unshift({id:t.id});
        else{
          b[result]=(b[result]||0)+1;
          files.unshift((result==='done'?'Đã lưu: ':'Đã có sẵn, không tải lại: ')+root.name+'\\'+t.path.replaceAll('/','\\'));
        }
      },
      e=>b.failed.push({id:t.id,name:t.name,reason:e.message})
    ).then(()=>{
      b.active.splice(b.active.indexOf(t),1);
      running--;
      serial(save);
      pump();
    });
  }
  serial(save);
}
async function begin(){
  if(!batch||batch.paused||!batch.queue.length)return save();
  if(!await folderAllowed(root)){
    hold('Chọn hoặc cho phép thư mục lưu để bắt đầu.');
    batch.waitingFolder=true;
    await showFolder();
    return save();
  }
  el('note').textContent='Đang kiểm tra video đã có trong máy…';
  try{library=await loadLibrary(root);}
  catch(e){hold('Không đọc được thư mục lưu ('+(e.message||e.name)+'). Kiểm tra ổ đĩa rồi bấm Tiếp tục.');return save();}
  el('note').textContent='';
  pump();
}
async function command({type,tab,ids}){
  if(type==='start'){
    if(batch&&(batch.queue.length||batch.active.length)){el('note').textContent='Lô trước chưa xong. Chờ tải hết hoặc bấm Bỏ hàng chờ.';return;}
    const list=[...new Set(ids)].filter(isJob);
    if(!list.length)return;
    batch={tab,total:list.length,done:0,existing:0,queue:list.map(id=>({id})),active:[],failed:[],paused:false};
    files=[];
    return begin();
  }
  if(!batch)return;
  if(tab)batch.tab=tab;
  if(type==='pause')batch.paused=true;
  else if(type==='stop'){batch.skipped=(batch.skipped||0)+batch.queue.length;batch.queue=[];batch.notice='';}
  else if(type==='resume'||type==='retry'){
    if(type==='retry'){batch.queue.push(...batch.failed.map(t=>({id:t.id})));batch.failed=[];}
    batch.paused=false;batch.notice='';
    return begin();
  }
  return save();
}
// The popup leaves its request in storage, so it also works when this tab has just been opened.
function takeRequest(){
  return serial(async()=>{
    const {request}=await chrome.storage.local.get('request');
    if(!request)return;
    await chrome.storage.local.remove('request');
    await command(request);
  });
}

// ─── Folder ──────────────────────────────────────────────────────────
async function showFolder(){
  const allowed=await folderAllowed(root);
  el('folder').hidden=allowed;
  el('where').textContent=root?root.name:'chưa chọn';
  el('folderTitle').textContent=root?'Cho phép ghi vào thư mục':'Chọn thư mục lưu video';
  el('folderText').textContent=root
    ?'Trình duyệt cần bạn đồng ý lại để lưu vào “'+root.name+'”. Nếu có lựa chọn cho phép mỗi lần truy cập, hãy chọn để lần sau không bị hỏi.'
    :'Chỉ cần làm một lần. Bấm nút dưới, +FOLDER+“'+FOLDER+'”, bấm Chọn thư mục rồi đồng ý cho phép chỉnh sửa.';
  el('allow').textContent=root?'Cho phép lưu vào '+root.name:'Chọn thư mục lưu video';
}
async function chooseFolder(){
  const picked=await showDirectoryPicker({id:'autovideo',mode:'readwrite'});
  await writeFolder(picked);
  root=picked;
}
function folderClick(change){
  // The permission dialog needs the click itself, so this must not wait in the queue first.
  (async()=>{
    try{
      if(change||!root)await chooseFolder();
      else await root.requestPermission({mode:'readwrite'});
    }catch(e){
      if(e.name!=='AbortError')el('note').textContent='Không dùng được thư mục này: '+e.message;
      return;
    }
    await serial(async()=>{
      await showFolder();
      if(batch?.waitingFolder&&await folderAllowed(root)){
        delete batch.waitingFolder;
        await command({type:'resume'});
      }
    });
  })();
}
// Windows opens the folder: CAI-NUT-MO-THU-MUC.cmd registers this link once.
// A frame is used so that this page itself never navigates while it is downloading.
el('explore').onclick=()=>{
  el('note').textContent='Nếu thư mục không mở ra, chạy file CAI-NUT-MO-THU-MUC.cmd trong thư mục tiện ích một lần rồi thử lại.';
  const frame=document.createElement('iframe');
  frame.hidden=true;frame.src='autovideo-folder:open';
  document.body.append(frame);
  setTimeout(()=>frame.remove(),10000);
};
el('allow').onclick=()=>folderClick(false);
el('change').onclick=e=>{
  e.preventDefault();
  if(running){el('note').textContent='Đang tải dở. Tạm dừng và chờ các file đang tải xong rồi hãy đổi thư mục.';return;}
  folderClick(true);
};

// ─── Screen ──────────────────────────────────────────────────────────
function render(){
  const b=batch;
  el('stats').hidden=!b;
  if(!b)return;
  const have=b.done+(b.existing||0),waiting=b.queue.length,active=b.active.length,errors=b.failed.length;
  el('count').textContent=have+' / '+b.total+' video';
  el('state').textContent=b.paused&&waiting?'Đã tạm dừng':active||waiting?'Đang tải':have===b.total?(b.done?'Hoàn thành':'Đã có sẵn, không tải gì thêm'):'Chưa đủ file';
  document.title=(active||waiting?have+'/'+b.total+' • ':'')+'AutoVideo';
  document.querySelector('progress').value=have/b.total;
  el('summary').textContent=b.done+' vừa tải · '+(b.existing||0)+' đã có sẵn · '+active+' đang tải · '+waiting+' chờ · '+errors+' lỗi'+(b.skipped?' · '+b.skipped+' đã bỏ':'');
  el('pause').hidden=el('stop').hidden=!waiting;
  el('pause').textContent=b.paused?'Tiếp tục':'Tạm dừng';
  el('retry').hidden=!errors||!!(waiting||active);
  if(b.notice)el('note').textContent=b.notice;
  const row=(t,text)=>{const div=document.createElement('div');div.className='file';div.textContent=(t.name||t.id)+' · '+text;return div;};
  el('active').replaceChildren(...b.active.map(t=>row(t,Math.floor((progress.get(t.id)||0)*100)+'%')));
  el('files').hidden=!files.length;
  el('files').replaceChildren(...files.slice(0,200).map(text=>{const div=document.createElement('div');div.className='file';div.textContent=text;return div;}));
  el('errors').replaceChildren(...b.failed.slice(0,100).map(t=>row(t,t.reason)));
}
el('pause').onclick=()=>serial(()=>{el('note').textContent='';return command({type:batch.paused?'resume':'pause'});});
el('stop').onclick=()=>{if(confirm('Bỏ các video chưa bắt đầu? Các file đang tải sẽ tiếp tục.'))serial(()=>command({type:'stop'}));};
el('retry').onclick=()=>serial(()=>{el('note').textContent='';return command({type:'retry'});});
setInterval(()=>{if(running)render();},1000);
window.addEventListener('beforeunload',e=>{if(running)e.preventDefault();});

// Only one download tab may work at a time; the lock also keeps the browser from freezing this tab.
navigator.locks.request('autovideo-download',{ifAvailable:true},async lock=>{
  if(!lock){el('note').textContent='Đã có một tab tải khác đang mở. Hãy dùng tab đó.';return;}
  await serial(async()=>{
    chrome.tabs.getCurrent().then(t=>t&&chrome.tabs.update(t.id,{autoDiscardable:false})).catch(()=>{});
    root=await readFolder()||null;
    await showFolder();
    batch=(await chrome.storage.local.get('batch')).batch||null;
    if(batch){
      // Videos that were being fetched when the tab was closed start again.
      const cut=batch.active.length;
      batch.queue.unshift(...batch.active.map(t=>({id:t.id})));
      batch.active=[];
      if(batch.queue.length){
        batch.paused=true;
        batch.notice=cut||!batch.notice?'Lô trước còn '+batch.queue.length+' video. Bấm Tiếp tục để tải nốt.':batch.notice;
      }
    }
    render();
  });
  chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&changes.request?.newValue)takeRequest();});
  await takeRequest();
  await new Promise(()=>{});
});
