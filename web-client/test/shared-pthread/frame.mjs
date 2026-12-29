// One independent module, heap and game thread per document. A page can
// receive the result without allowing either thread to choose a planet.
const draw = document.getElementById('draw');
const input = document.getElementById('canvas');
if (window === window.parent || !window.parent.classicProof) throw Error('Open the proof page.');
const hooks = parent.classicProof.register(window, draw);
const fail = e => hooks.fail(String(e?.message || e));
window.addEventListener('error', e => fail(e.error || e.message));
window.addEventListener('unhandledrejection', e => fail(e.reason));
try {
  const {default: createModule} = await import('./commands.mjs');
  const {bindSharedGpu,sharedGpuHost} = await import('./bridge.mjs');
  const config={sharedGpu:true,present:'draw'};
  const host=sharedGpuHost(config,window);
  if(!host || host!==parent.SWGClassicHost) throw Error('wrong host');
  const bridge=bindSharedGpu(window,host,draw,config);
  hooks.boundBridge(bridge,()=>{
    try { sharedGpuHost(config,window); return false; }
    catch { return true; }
  });
  const instance = await createModule({
    canvas:input, SWG_SHARED_GPU:bridge, noInitialRun:true, printErr:hooks.log, onAbort:fail
  });
  if (instance.SWG_SHARED_GPU!==bridge) throw Error('Module lost the shared GPU bridge');
  Object.assign(instance, {
    proofIdleStart:hooks.idleStart, proofIdleEnd:hooks.idleEnd, proofIdleDone:hooks.idleDone,
    proofId:hooks.id, proofBound:hooks.bound, proofDrawn:hooks.drawn,
    proofFailure:(where, detail) => fail(where+' '+detail),
    proofClosed() { bridge.dispose(); hooks.closed(); },
    proofNext:()=>hooks.next(bridge.active), proofVisibility:hooks.visibility
  });
  hooks.ready(instance);
  instance.callMain([]);
} catch (error) { fail(error); }
