'use strict';
// New versions are published at https://github.com/cauchunho143/AutoVideo-Downloader.
// version.json there lists the current version and the SHA-256 of every file.
const REPO='cauchunho143/AutoVideo-Downloader';
const RAW='https://raw.githubusercontent.com/'+REPO+'/main/';
const ZIP='https://github.com/'+REPO+'/raw/main/AutoVideo-Downloader.zip';
const ownVersion=()=>chrome.runtime.getManifest().version;
function newer(a,b){
  const x=a.split('.').map(Number),y=b.split('.').map(Number);
  for(let i=0;i<Math.max(x.length,y.length);i++)if((x[i]||0)!==(y[i]||0))return (x[i]||0)>(y[i]||0);
  return false;
}
// Throws when GitHub cannot be reached or answers something unexpected.
async function readRelease(){
  const r=await fetch(RAW+'version.json?t='+Date.now(),{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(8000)});
  if(!r.ok)throw Error('GitHub trả về lỗi '+r.status);
  const data=await r.json(),names=Object.keys(data.files||{});
  const valid=/^\d+(\.\d+){1,3}$/.test(data.version)&&names.includes('manifest.json')&&
    names.every(n=>/^[\w-]+\.(js|html|css|json|txt|md|cmd|png)$/i.test(n)&&/^[0-9a-f]{64}$/.test(data.files[n]));
  if(!valid)throw Error('Thông tin phiên bản không hợp lệ');
  return {version:data.version,notes:String(data.notes||''),files:data.files,isNew:newer(data.version,ownVersion())};
}

// ─── update.html ─────────────────────────────────────────────────────
async function downloadRelease(release){
  return Promise.all(Object.entries(release.files).map(async([name,hash])=>{
    const r=await fetch(RAW+name+'?v='+hash.slice(0,16),{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(30000)});
    if(!r.ok)throw Error('Không tải được '+name+' (lỗi '+r.status+')');
    const data=await r.arrayBuffer();
    const sum=[...new Uint8Array(await crypto.subtle.digest('SHA-256',data))].map(b=>b.toString(16).padStart(2,'0')).join('');
    if(sum!==hash)throw Error('File '+name+' chưa đồng bộ trên GitHub. Đợi khoảng 5 phút rồi thử lại');
    return {name,data};
  }));
}
async function writeFile(folder,name,data){
  const writer=await (await folder.getFileHandle(name,{create:true})).createWritable();
  try{await writer.write(data);await writer.close();}
  catch(e){await writer.abort().catch(()=>{});throw e;}
}
// True only for the folder this running extension was loaded from: a file written there
// can be read back through the extension's own address.
async function isOwnFolder(folder){
  const name='update-check.txt',mark=crypto.randomUUID();
  await folder.getFileHandle('manifest.json');
  await writeFile(folder,name,mark);
  try{return await fetch(chrome.runtime.getURL(name),{cache:'no-store'}).then(r=>r.text())===mark;}
  catch{return false;}
  finally{await folder.removeEntry(name).catch(()=>{});}
}
async function downloading(){
  const url=chrome.runtime.getURL('download.html');
  const open=(await chrome.runtime.getContexts({contextTypes:['TAB']})).some(c=>c.documentUrl?.startsWith(url));
  return open&&!!(await chrome.storage.local.get('batch')).batch?.active?.length;
}
async function install(release,say){
  if(await downloading())throw Error('Đang tải video. Chờ tải xong hoặc bấm Tạm dừng rồi cập nhật');
  let folder=await readHandle('extension').catch(()=>null);
  if(!folder)folder=await showDirectoryPicker({id:'autovideo-extension',mode:'readwrite'});
  if(await folder.queryPermission({mode:'readwrite'})!=='granted'&&await folder.requestPermission({mode:'readwrite'})!=='granted')
    throw Error('Bạn chưa cho phép ghi vào thư mục tiện ích');
  if(!await isOwnFolder(folder).catch(()=>false)){
    await dropHandle('extension').catch(()=>{});
    throw Error('Thư mục “'+folder.name+'” không phải thư mục của tiện ích này. Bấm lại và chọn đúng thư mục có file manifest.json');
  }
  await writeHandle('extension',folder);
  say('Đang tải bản '+release.version+'…');
  // Everything is downloaded and checked before the first file is replaced; manifest.json goes last.
  const files=await downloadRelease(release);
  files.sort((a,b)=>(a.name==='manifest.json')-(b.name==='manifest.json'));
  say('Đang ghi file…');
  for(const f of files){
    try{await writeFile(folder,f.name,f.data);}
    catch(e){
      // Browsers may refuse to write command files. The extension works without a new one.
      if(!/\.cmd$/i.test(f.name))throw Error('Không ghi được '+f.name+' ('+(e.message||e.name)+')');
    }
  }
}
if(location.pathname==='/update.html'){
  const el=id=>document.getElementById(id);
  let release=null;
  const say=text=>{el('note').textContent=text||'';};
  const check=async()=>{
    el('install').hidden=el('manual').hidden=true;
    el('title').textContent='Đang kiểm tra…';el('news').textContent='';say('');
    try{release=await readRelease();}
    catch(e){el('title').textContent='Không kiểm tra được';say(e.message+'. Kiểm tra mạng rồi thử lại.');return;}
    el('title').textContent=release.isNew?'Có bản mới '+release.version:'Bạn đang dùng bản mới nhất';
    el('news').textContent=release.isNew?release.notes:'';
    el('install').hidden=el('manual').hidden=!release.isNew;
  };
  el('own').textContent=ownVersion();
  el('zip').href=ZIP;
  el('check').onclick=check;
  el('reload').onclick=()=>chrome.runtime.reload();
  el('install').onclick=async()=>{
    el('install').disabled=el('check').disabled=true;say('');
    try{
      await install(release,say);
      say('Đã cập nhật lên bản '+release.version+'. Tiện ích đang khởi động lại, tab này sẽ tự đóng…');
      setTimeout(()=>chrome.runtime.reload(),1500);
    }catch(e){
      say(e.name==='AbortError'?'Bạn chưa chọn thư mục.':e.message+'.');
      el('install').disabled=el('check').disabled=false;
    }
  };
  check();
}
