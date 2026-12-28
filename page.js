'use strict';
const isJob=id=>typeof id==='string'&&/^job_[a-z0-9]+_[a-z0-9]+$/i.test(id);
// These functions execute only in a tab selected by the user.
async function onSite(tabId,func,args=[],world='ISOLATED'){
  const tab=await chrome.tabs.get(tabId);
  if(!/^https:\/\/(www\.)?autovideo\.tech\//.test(tab.url||''))throw Error('TAB');
  const [frame]=await chrome.scripting.executeScript({target:{tabId},world,func,args});
  if(!frame?.result)throw Error('TAB');
  return frame.result;
}
async function pageSelection(scope){
  if(!/^(www\.)?autovideo\.tech$/.test(location.hostname)||!document.querySelector('#jobsList'))return null;
  const visible=[...document.querySelectorAll('#jobsList input[data-job-download]')];
  if(scope==='page')return visible.map(e=>e.dataset.jobDownload);
  if(scope==='selected')return typeof jobsDownloadSelected!=='undefined'?[...jobsDownloadSelected]:visible.filter(e=>e.checked).map(e=>e.dataset.jobDownload);
  if(typeof buildJobsPageRequest!=='function'||!window.api?.listJobsPage)return null;
  const ok=j=>j.status==='completed'&&j.job_type!=='image_gen'&&!j.browser_pending;
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  if(scope==='auto'){
    // Turn the pages of the site itself, from the open page to the last one.
    if(typeof changeJobsPage!=='function'||typeof refreshJobs!=='function')return null;
    const filterKey=()=>{const {page,...rest}=buildJobsPageRequest();return JSON.stringify(rest);};
    const first=buildJobsPageRequest().page,size=buildJobsPageRequest().pageSize,key=filterKey();
    const found=new Set();
    for(let page=first;;page++){
      let loaded=false;
      for(let attempt=0;attempt<4&&!loaded;attempt++){
        if(attempt)await wait(1500);
        const before=jobsCacheLast;
        changeJobsPage(page);
        // The site replaces jobsCacheLast only when the requested page has arrived.
        for(let i=0;i<100&&!loaded;i++){await wait(100);loaded=jobsCacheLast!==before;}
        if(filterKey()!==key)return null;
      }
      if(!loaded)return null;
      for(const j of jobsCacheLast)if(ok(j))found.add(j.id);
      if(page*size>=jobsServerTotal)break;
      await wait(300);
    }
    changeJobsPage(first);
    return [...found];
  }
  const req=structuredClone(buildJobsPageRequest());
  if(['queued','running','failed','cancelled'].includes(req.filter))return [];
  if(req.advanced.statuses.length&&!req.advanced.statuses.includes('completed'))return [];
  req.advanced.statuses=['completed'];
  req.advanced.dateTo=Math.min(req.advanced.dateTo||Date.now(),Date.now());
  req.pageSize=100;
  req.includeFacets=false;
  const ids=new Set();
  // The list can change while it is read. Read it again (and merge) until it stays stable.
  for(let round=0;round<4;round++){
    let expected,stable=true;
    for(let page=1;;page++){
      const r=await window.api.listJobsPage({...req,page});
      if(!Array.isArray(r?.items)||!Number.isSafeInteger(Number(r.total)))return null;
      if(page===1)expected=Number(r.total);
      if(Number(r.total)!==expected||(r.items.length&&Number(r.page)!==page)){stable=false;break;}
      for(const j of r.items)if(ok(j))ids.add(j.id);
      if(page*req.pageSize>=expected)break;
      if(r.items.length!==req.pageSize){stable=false;break;}
    }
    if(stable)return [...ids];
    await wait(1000);
  }
  return null;
}
async function readLink(id){
  if(!/^(www\.)?autovideo\.tech$/.test(location.hostname)||!/^job_[a-z0-9]+_[a-z0-9]+$/i.test(id))return null;
  try{
    const r=await fetch('/api/storage/job/'+encodeURIComponent(id)+'?direct=1&link=1',{
      credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)
    });
    if(!r.ok){
      if(r.status===503&&(await r.json().catch(()=>({}))).code==='MAINTENANCE')return {status:403};
      return {status:r.status};
    }
    const data=await r.json();
    return {url:data.url,size:data.size,filename:data.filename};
  }catch{return {status:0};}
}
function driveURL(value){
  try{
    const url=new URL(value);
    return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&
      ((url.hostname==='drive.usercontent.google.com'&&url.pathname==='/download')||
       (url.hostname==='drive.google.com'&&url.pathname==='/uc'))&&
      /^[\w-]{8,}$/.test(url.searchParams.get('id')||'');
  }catch{return false;}
}
// Folder of the day, from the clock of this computer. Windows does not allow "/" in a name.
function dayFolder(now=new Date()){
  const two=n=>String(n).padStart(2,'0');
  return two(now.getDate())+'-'+two(now.getMonth()+1)+'-'+now.getFullYear();
}
function safeName(name){
  const base=String(name||'video').split(/[\\/]/).pop().replace(/\.mp4$/i,'')
    .replace(/[\x00-\x1f<>:"|?*\u202a-\u202e\u2066-\u2069]/g,'_').replace(/^[. ]+|[. ]+$/g,'').slice(0,140);
  return (!base||/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base)?'video_'+base:base)+'.mp4';
}
