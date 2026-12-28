'use strict';
// The folder chosen by the user (a FileSystemDirectoryHandle) lives in IndexedDB,
// because chrome.storage cannot hold it.
function folderStore(mode,run){
  return new Promise((resolve,reject)=>{
    const open=indexedDB.open('autovideo',1);
    open.onupgradeneeded=()=>open.result.createObjectStore('handles');
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const request=run(open.result.transaction('handles',mode).objectStore('handles'));
      request.onsuccess=()=>{resolve(request.result);open.result.close();};
      request.onerror=()=>{reject(request.error);open.result.close();};
    };
  });
}
const readHandle=key=>folderStore('readonly',s=>s.get(key));
const writeHandle=(key,handle)=>folderStore('readwrite',s=>s.put(handle,key));
const dropHandle=key=>folderStore('readwrite',s=>s.delete(key));
const readFolder=()=>readHandle('root');
const writeFolder=handle=>writeHandle('root',handle);
const folderAllowed=async root=>!!root&&await root.queryPermission({mode:'readwrite'})==='granted';

// Same video = same file name (ignoring " (1)" added for duplicates) and same byte size.
function fileKey(path,size){
  const name=String(path||'').split(/[\\/]/).pop().toLowerCase().replace(/ \(\d+\)(?=\.mp4$)/,'');
  return name+'|'+size;
}
// Fills "found" with fileKey -> path inside the folder.
async function listVideos(folder,found,prefix='',depth=0){
  for await(const entry of folder.values()){
    if(entry.kind==='directory'){
      if(depth<4)await listVideos(entry,found,prefix+entry.name+'/',depth+1);
    }else if(/\.mp4$/i.test(entry.name)){
      const file=await entry.getFile().catch(()=>null);
      if(file?.size)found.set(fileKey(entry.name,file.size),prefix+entry.name);
    }
  }
  return found;
}
// Only files really present in the chosen folder count as "already there".
// "saved" remembers which file belongs to which job, which avoids asking the site for the link.
async function loadLibrary(root){
  const [found,{saved={}}]=await Promise.all([listVideos(root,new Map()),chrome.storage.local.get('saved')]);
  return {
    whereJob:id=>saved[id]&&found.get(fileKey(saved[id].path,saved[id].size)),
    whereFile:(name,size)=>found.get(fileKey(name,size)),
    async remember(id,path,size){
      if(!found.has(fileKey(path,size)))found.set(fileKey(path,size),path);
      saved[id]={path,size,at:Date.now()};
      await chrome.storage.local.set({saved});
    }
  };
}