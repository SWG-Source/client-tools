import {measureIdle} from './idle.mjs';
// Request one frame from every real worker on each turn. The dedicated
// binary uses swg_frame_hidden() from the checkout to decide whether to
// submit a draw. The parent checks the result, never feeds that decision.
const target=document.getElementById('proof');
const $=id=>document.getElementById(id);
const count=sessionStorage.getItem('classicSyntheticProof')==='2'?2:8;
sessionStorage.removeItem('classicSyntheticProof');
const report={ok:false,fixture:'classic-pthread-host-v6',size:count,phase:'imports',
  control:'swg_frame_hidden, FrameYield.cpp and library_swg_frame.js',sceneKeys:['rori','naboo'],
  payloadPerReplica:163840,clients:[],turns:[],checks:[],logs:[]};
const frames=new Map(), gate=new Map();
const sheet=document.createElement('canvas');
sheet.width=64-7+1; sheet.height=1;
const reader=sheet.getContext('2d',{willReadFrequently:true});
const wait=()=>{let done; const promise=new Promise(resolve=>{done=resolve;}); return {promise,done};};
const fault=wait();
let pool, physical, active, watchdog;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function observeOwner(gl,renderer) {
  ++report.owners;
  physical=gl; pool=renderer;
}
function check(ok, note) { if (!ok) throw Error(note); }
function guard(c, fn) {
  return (...args)=>{
    try { return fn(...args); }
    catch(e) { fault.done(Error(c.name+' '+String(e?.message||e))); return false; }
  };
}
function verifyPixel(c,color,stage,source,vector=false) {
  const token=8*stage+32*c.id;
  const expected=stage===0 ? (c.id?[0,255,0,255]:[255,0,0,255]) :
    vector ? [98+token,130+token,179-token,255] : (c.id?[97,43,213,255]:[213,97,43,255]);
  check(color.length===4 && color.every((v,i)=>Number.isInteger(v) && Math.abs(v-expected[i])<=1),
    c.name+' stage '+stage+' '+source+(vector?' vector':' center')+' expected '+expected+', saw '+color);
}
function display(c,stage) {
  reader.clearRect(0,0,sheet.width,1);
  reader.drawImage(c.output,7,64,sheet.width,1,0,0,sheet.width,1);
  const row=reader.getImageData(0,0,sheet.width,1).data;
  verifyPixel(c,row.slice(-4),stage,'canvas');
  const stripe=Array.from(row.slice(0,4));
  verifyPixel(c,stripe,stage,'canvas',true);
  return stripe;
}
function evidence(label) {
  report.phase=label;
  const count=frames.size, stats=pool.stats(), s=stats?.pool??stats;
  const row={label,count,refs:s.activeRefs,savedBytes:s.savedBytes,uniqueBytes:s.uniqueBytes,hits:s.hits,
    logicalBytes:s.logicalBytes,activeObjects:s.activeObjects,witnessBytes:s.witnessBytes,
    witnessEntries:s.witnessEntries,metadataBytes:s.metadataBytes,misses:s.misses,contexts:report.owners};
  report.checks.push(row);
  check((!count || !physical.isContextLost()) && report.owners===1, 'physical owner changed');
  check(stats.clients===count,'incorrect attached client count');
  const unique=count?report.payloadPerReplica:0, logical=count*report.payloadPerReplica;
  const expected={refs:count*2,uniqueBytes:unique,logicalBytes:logical,savedBytes:logical-unique,
    activeObjects:count?2:0,witnessEntries:count?2:0,witnessBytes:unique,
    hits:2*(report.clients.length-1),misses:2};
  for (const [key,value] of Object.entries(expected))
    check(row[key]===value,label+' '+key+' expected '+value+', saw '+row[key]);
  check(Number.isSafeInteger(row.metadataBytes) && (count?row.metadataBytes>0:row.metadataBytes===0),
    label+' invalid metadataBytes '+row.metadataBytes);
  for (const c of frames.values()) display(c,c.info.presentations-1);
  return row;
}
function register(child,draw) {
  const c=frames.get(child.frameElement);
  check(c && !c.draw && child===c.frame.contentWindow && draw.ownerDocument===child.document &&
    draw===child.document.getElementById('draw'),'unexpected requester');
  c.draw=draw; c.output=child.document.getElementById('canvas');
  return {
    id:c.id,
    log:s=>{if (report.logs.length<8) report.logs.push(c.name+' '+String(s).slice(0,400));},
    fail:message=>fault.done(Error(c.name+' '+message)),
    ready:guard(c,instance=>{
      c.instance=instance;
      const buf=instance.HEAPU8.buffer;
      check(Object.prototype.toString.call(buf)==='[object SharedArrayBuffer]','missing pthread heap');
      check(instance.PThread && instance._swg_shared_gpu_abi()===1,'missing native ABI');
      for(const prior of frames.values()) if(prior!==c)
        check(prior.instance.PThread!==instance.PThread && prior.instance.HEAPU8.buffer!==buf,'shared worker or heap');
      c.info.heapBytes=buf.byteLength;
      check(c.info.heapBytes===48*1024*1024,'unexpected initial heap size '+c.info.heapBytes);
    }),
    boundBridge:guard(c,(bridge,stale)=>{
      check(!c.view,'unexpected second acquisition');
      check(child.location.pathname+child.location.search==='/native/?sharedGpu=1','wrong child route');
      c.view=bridge;
      c.stale=stale;
      c.info.boundByHost=true;
    }),
    bound:guard(c,(ctx,id,width,mesh,texture)=>{
      check(ctx===c.view.context && ctx.canvas===draw && ctx!==physical && id===c.id && width===8,'wrong binding');
      const planet=c.view.stats().planet;
      check(planet===report.sceneKeys[c.id] && mesh===98304 && texture===65536,'bad native upload shape');
      c.info.planet=planet;
      for(const prior of frames.values()) if(prior!==c)
        check(ctx!==prior.view.context && c.output!==prior.output,'reused canvas or context');
      return true;
    }),
    drawn:guard(c,(stage,...rgba)=>{
      check(stage===c.info.presentations++,'missing or extra presentation');
      verifyPixel(c,rgba.slice(0,4),stage,'GL');
      const gl=rgba.slice(4);
      verifyPixel(c,gl,stage,'GL',true);
      const presented=display(c,stage);
      if(stage>0) c.info.vectors.push({stage,gl,presented});
      if(stage===1) c.opened.done();
      if(stage>1) {
        const job=gate.get(c);
        check(job?.accepted && active===c,'unscheduled draw');
        gate.delete(c);
        job.done();
      }
    }),
    next:guard(c,foreground=>{
      if(c.closing) return 2;
      const job=gate.get(c);
      if (!job || job.issued) return 0;
      check(foreground===c.view.active && foreground===(active===c),'foreground mismatch');
      job.issued=true;
      return job.idle?4:3;
    }),
    idleStart:guard(c,(...args)=>gate.get(c).start(...args)),
    idleEnd:guard(c,(...args)=>gate.get(c).end(...args)),
    idleDone:guard(c,()=>gate.get(c).done()),
    visibility:guard(c,hidden=>{
      const job=gate.get(c);
      check(job?.issued && job.hidden===undefined && (hidden===0 || hidden===1),'unexpected visibility reply');
      job.hidden=Boolean(hidden);
      job.accepted=!job.hidden;
      if (job.hidden) { gate.delete(c); job.done(); }
    }),
    closed:guard(c,()=>{
      check(!c.view.active && c.view.stats()===null && c.view.present()===false,'retired view is live');
      c.info.detached=true;
      c.closed.done();
    })
  };
}
async function open(n,replace=false) {
  const name='client-'+n;
  report.phase='open '+name;
  if(!replace) $(n===1?'first':'add').click();
  const frame=$('stage').querySelector('iframe[aria-hidden="false"]');
  check(frame && !frames.has(frame),'expected a new iframe');
  const c={name,frame,id:(n-1)%2,info:{name,presentations:0,vectors:[]},opened:wait(),closed:wait()};
  report.clients.push(c.info);
  c.tab=$(frame.getAttribute('aria-labelledby'));
  check(c.tab && c.tab.getAttribute('aria-selected')==='true','new client is not selected');
  frames.set(frame,c);
  active=c;
  await c.opened.promise;
  evidence(name+' acquired');
  return c;
}
async function request(selected,label) {
  report.phase=label;
  const visible=selected || active;
  active=selected;
  const all=[...frames.values()];
  // Use the real tab strip and switcher, including the modal case in which
  // the former client still occupies the display but no game has focus.
  if ($('choices').open) $('cancel-list').click();
  if (selected) selected.tab.click();
  else $('switch').click();
  await delay(0);
  for(const c of all)
    check(c.frame.inert===(c!==visible) && c.frame.getAttribute('aria-hidden')===String(c!==visible),
      'incorrect frame visibility for '+c.name);
  const row={label,selected:selected?.name??null,requested:all.length,
    topFocus:document.hasFocus(),visible:document.visibilityState,actualFocus:
      all.filter(c=>c.frame.contentDocument.hasFocus()).map(c=>c.name)};
  report.turns.push(row);
  check(row.topFocus && row.visible==='visible','keep the isolated test page focused during the run');
  check(row.actualFocus.length===(selected?1:0) && (!selected || row.actualFocus[0]===selected.name),
    'failed to transfer DOM focus to '+(selected?.name||'the host'));
  const sample=c=>({...c.view.stats(),active:c.view.active});
  const before=all.map(sample);
  const work=all.map(c=>{
    check(!gate.has(c),'pending command');
    const job=wait();
    gate.set(c,job);
    return job.promise.then(()=>job.hidden);
  });
  const hidden=await Promise.all(work);
  const after=all.map(sample);
  row.samples=all.map((c,i)=>({client:c.name,active:after[i].active,nativeHidden:hidden[i],
    draws:after[i].draws-before[i].draws,frames:after[i].frames-before[i].frames}));
  for(const s of row.samples) {
    const expected=s.client===row.selected?1:0;
    check(s.active===Boolean(expected) && s.nativeHidden===!expected &&
      s.draws===expected && s.frames===expected,
      'wrong draw activity in '+s.client);
  }
  check(!gate.size,'unanswered game threads');
  evidence(label);
  if (report.turns.length===1) {
    for (let i=0;i<35 && $('drawing').textContent!=='1/'+count+' drawing';i++) await delay(50);
    report.meter={draws:$('drawing').textContent,shared:$('shared').textContent,
      status:$('activity').textContent,background:$('meter').dataset.warning};
    check(report.meter.draws==='1/'+count+' drawing' && report.meter.background==='false',
       'meter failed to display a single active client');
    check(report.meter.shared===(count===2?'Est. 160 KiB shared':'Est. 1.1 MiB shared'),'payload meter mismatch');
  }
}
function discard(c) {
  try { c.instance?.PThread?.terminateAllThreads?.(); }
  finally {
    try { c.view?.dispose(); }
    finally { c.frame.remove(); frames.delete(c.frame); gate.delete(c); }
  }
}
async function close(c,restart=false) {
  report.phase='close '+c.name;
  c.tab.click();
  c.closing=true;
  if (active===c) active=null;
  await c.closed.promise;
  await delay(0);
  check(!$('restart').hidden && document.activeElement===$('restart'),'exit focus was not recovered');
  $(restart?'restart':'close').click();
  check($('confirm').open && c.frame.isConnected,'missing close or restart confirmation');
  $('accept').click();
  check(!c.frame.isConnected && c.stale(),'retired frame still owns the host');
  c.info.staleRejected=true;
  discard(c);
  evidence(c.name+' released');
}
async function run(){
  check(self.crossOriginIsolated && reader,'need isolation and 2D readback');
  report.owners=0;
  window.classicProof=Object.freeze({register,owner:observeOwner});
  for(let i=0;i<300 && !window.SWGClassicHost;i++) await delay(20);
  check(window.SWGClassicHost && !$('first').disabled,'multi host did not start');
  const clients=[];
  for(let n=1;n<=count;n++) clients.push(await open(n));
  report.virtualHeapBytes=report.clients.reduce((n,c)=>n+c.heapBytes,0);
  for (const c of clients) await request(c,'select '+c.name);
  await request(null,'focus moved to host with last frame still visible');
  const idx=count/2-1;
  report.phase='measure covered graphics work';
  report.idle=await measureIdle(physical,clients[idx],gate,wait,check);
  await request(clients[idx],'focus recovered');
  $('close').click();
  $('cancel').click();
  await delay(0);
  check(clients[idx].frame.contentDocument.hasFocus() && clients[idx].view.active,'cancel lost focus');
  report.cancelRecovered=true;
  const old=clients[idx].view;
  await close(clients[idx],true);
  clients[idx]=await open(count+1,true);
  check(old.present()===false && old.active===false,'old view took back control');
  old.dispose();
  await request(clients[idx],'replacement selected');
  await request(clients.at(-1),'survivors redraw');
  for (const c of clients.reverse()) await close(c);
  check(!frames.size && !pool.stats().clients && report.owners===1 && !$('stage').querySelector('iframe') &&
    document.activeElement===$('first') && $('meter').hidden,'incomplete disposal');
  report.returnedToStart=true;
  report.ok=true;
  report.phase='done';
}
try {
  watchdog=setTimeout(()=>fault.done(Error('scale watchdog expired')),48000);
  const error=await Promise.race([fault.promise,run()]);
  if(error) throw error;
} catch(e) {
  report.error=String(e?.message??e);
  try {report.failureStats=pool?.stats();}catch{}
} finally {
  clearTimeout(watchdog);
  for(const c of frames.values()){try{discard(c);}catch{}}
  if (!report.ok) {
    try {
      if ($('choices').open) $('cancel-list').click();
      if ($('confirm').open) $('cancel').click();
      for(let i=0;i<=count && !$('close').disabled;i++) { $('close').click(); $('accept').click(); }
    } catch {}
  }
  delete window.classicProof;
  target.append(document.createTextNode(JSON.stringify(report,(_,v)=>typeof v==='bigint'?String(v):v)));
  target.dataset.status=report.ok?'passed':'failed';
}
