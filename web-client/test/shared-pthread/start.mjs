// Served only by the isolated fixture. Use real registered paths for both
// documents. Never carry this option or these routes into the gateway.
try {
  const {fixture}=await import('./fixture-origin.mjs');
  if (fixture!==true || self!==top || location.protocol!=='http:' ||
      location.hostname!=='127.0.0.1' || !crossOriginIsolated) throw Error('Use the loopback fixture root and isolation headers.');
  sessionStorage.setItem('classicSyntheticProof',location.pathname.endsWith('/shared-pthread.html')?'2':'8');
  location.replace('/native/multi.html');
} catch(e) {
  const out=document.createElement('pre');
  out.id='proof'; out.dataset.status='failed';
  out.textContent=JSON.stringify({ok:false,phase:'start',error:String(e?.message??e)});
  document.body.append(out);
}
