'use strict';
const el=id=>document.getElementById(id);
let preview=null,batch=null,busy=false,outdated=false;
const note=text=>{el('note').textContent=text||'';};
async function current(){
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  if(!/^https:\/\/(www\.)?autovideo\.tech\//.test(tab?.url||''))throw Error('TAB');
  return tab.id;
}
function lock(value){
  busy=value;
  for(const btn of document.querySelectorAll('button'))btn.disabled=value;
}
// The download tab does the work: leave the request in storage and make sure that tab is open.
async function downloadTab(){
  const url=chrome.runtime.getURL('download.html');
  const contexts=await chrome.runtime.getContexts({contextTypes:['TAB']});
  return contexts.find(c=>c.documentUrl?.startsWith(url))?.tabId;
}
async function showDownloadTab(front){
  const open=await downloadTab();
  if(open===undefined)await chrome.tabs.create({url:chrome.runtime.getURL('download.html'),active:front});
  else if(front)await chrome.tabs.update(open,{active:true});
}
async function send(type,tab,ids){
  if(type==='start'&&batch?.failed?.length&&!confirm('Bắt đầu lô mới sẽ thay danh sách lỗi của lô trước. Tiếp tục?'))return;
  await chrome.storage.local.set({request:{type,tab,ids}});
  preview=null;el('preview').hidden=true;
  // The folder question can only be answered in that tab, so show it when it is needed.
  const ready=await folderAllowed(await readFolder().catch(()=>null)).catch(()=>false);
  note(ready?'Đang tải trong tab “AutoVideo”. Giữ tab đó mở.':'');
  await showDownloadTab(!ready);
}
async function handle(fn){
  if(busy)return;
  lock(true);note('');
  try{await fn();}
  catch(e){note('Mở trang Tác vụ trên AutoVideo, đăng nhập rồi thử lại.');}
  finally{lock(false);}
}
for(const scope of ['selected','missing','auto','page']){
  el(scope).onclick=()=>handle(async()=>{
    preview=null;el('preview').hidden=true;
    const tab=await current();
    note(scope==='auto'?'Đang tự chuyển trang và gom video… Giữ tiện ích mở, đừng đổi bộ lọc.':'Đang đếm video… Giữ tiện ích mở cho đến khi đếm xong.');
    const results=await onSite(tab,pageSelection,[scope==='missing'?'all':scope],'MAIN');
    const ids=[...new Set(results.filter(isJob))];
    if(!ids.length){note('Chưa có video Drive phù hợp. Kiểm tra lựa chọn và bộ lọc.');return;}
    const excluded=results.length-ids.length;
    note(excluded?'Bỏ qua '+excluded+' mục không thuộc kho video Drive hoặc trùng lặp.':'');
    if(scope!=='missing'&&ids.length>100){
      preview={tab,ids};el('preview').hidden=false;
      el('description').textContent='Tải '+ids.length.toLocaleString('vi-VN')+' video? Video đã có trong máy sẽ được bỏ qua. Kiểm tra bộ lọc và dung lượng ổ đĩa trước khi tải.';
    }else await send('start',tab,ids);
  });
}
el('back').onclick=()=>{preview=null;el('preview').hidden=true;note('');};
el('go').onclick=()=>handle(()=>send('start',preview.tab,preview.ids));
// Windows opens the folder: CAI-NUT-MO-THU-MUC.cmd registers this link once.
el('explore').onclick=async()=>{
  note('Nếu thư mục không mở ra, chạy file CAI-NUT-MO-THU-MUC.cmd trong thư mục tiện ích một lần rồi thử lại.');
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  await chrome.tabs.update(tab.id,{url:'autovideo-folder:open'}).catch(e=>note(e.message));
};
// A newer version on GitHub must be installed before new downloads can be started.
async function checkUpdate(asked){
  if(asked)note('Đang kiểm tra bản mới…');
  try{
    const release=await readRelease();
    outdated=release.isNew;
    el('update').hidden=!outdated;
    el('updateTitle').textContent='Có bản mới '+release.version+'. Hãy cập nhật để dùng tiếp.';
    el('updateNews').textContent=release.notes;
    if(asked)note(outdated?'':'Bạn đang dùng bản mới nhất ('+ownVersion()+').');
    render(batch);
  }catch(e){
    // Without an answer from GitHub the current version stays usable.
    if(asked)note('Không kiểm tra được bản mới: '+e.message+'.');
  }
}
el('own').textContent=ownVersion();
el('checkUpdate').onclick=()=>checkUpdate(true);
el('updateNow').onclick=()=>chrome.tabs.create({url:chrome.runtime.getURL('update.html')});
checkUpdate(false);
el('open').onclick=e=>{e.preventDefault();showDownloadTab(true);};
el('pause').onclick=()=>handle(async()=>batch.paused||await downloadTab()===undefined?send('resume'):send('pause'));
el('stop').onclick=()=>handle(async()=>{if(confirm('Bỏ các video chưa bắt đầu? Các file đang tải sẽ tiếp tục.'))await send('stop');});
el('retry').onclick=()=>handle(async()=>send('retry'));
function render(b){
  batch=b;
  el('choose').hidden=outdated;
  if(!b)return;
  const have=b.done+(b.existing||0),waiting=b.queue.length,active=b.active.length,errors=b.failed.length;
  el('stats').hidden=false;
  el('choose').hidden=outdated||!!(waiting||active);
  el('count').textContent=have+' / '+b.total+' video';
  el('state').textContent=waiting&&b.paused?'Đã tạm dừng':active||waiting?'Đang tải':have===b.total?(b.done?'Hoàn thành':'Đã có sẵn'):'Chưa đủ file';
  document.querySelector('progress').value=have/b.total;
  el('summary').textContent=active+' đang tải · '+waiting+' chờ · '+errors+' lỗi'+(b.existing?' · '+b.existing+' đã có sẵn':'')+(b.skipped?' · '+b.skipped+' đã bỏ':'');
  el('pause').hidden=el('stop').hidden=!waiting;
  el('pause').textContent=b.paused?'Tiếp tục':'Tạm dừng';
  el('retry').hidden=!errors||!!(waiting||active);
  if(b.notice)note(b.notice);
  el('active').replaceChildren();el('errors').replaceChildren();
  for(const item of [...b.active,...b.failed.slice(0,100)]){
    const div=document.createElement('div');div.className='file';
    div.textContent=(item.name||item.id)+(item.reason?' · '+item.reason:'');
    if(item.reason){
      const open=document.createElement('button');open.textContent='Mở Drive riêng';
      open.onclick=()=>handle(async()=>{
        const tab=await current();
        const link=await onSite(tab,readLink,[item.id]);
        if(!driveURL(link.url))return note('Chưa có link Drive hợp lệ.');
        await chrome.tabs.create({url:link.url});
      });
      div.append(document.createElement('br'),open);
    }
    el(item.reason?'errors':'active').append(div);
  }
}
chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&changes.batch)render(changes.batch.newValue);});
(async()=>{
  const folder=await readFolder().catch(()=>null);
  if(folder)el('where').textContent=folder.name;
  const {batch:b}=await chrome.storage.local.get('batch');
  // Without its tab nothing is downloading, whatever the last saved state says.
  if(b&&(b.queue.length||b.active.length)&&await downloadTab()===undefined){
    b.queue.unshift(...b.active);b.active=[];b.paused=true;
    b.notice='Tab tải đã đóng. Bấm Tiếp tục để tải nốt.';
  }
  render(b);
})();
