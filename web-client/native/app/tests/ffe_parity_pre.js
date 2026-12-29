// ffe_parity_test page side (node): mount the game folder at /swg with one real shipped archive staged in it
// (patch_12_00.tre from the x64 client install, read from the host), as the page's archive catalog would.
Module.preRun = (Module.preRun || []).concat([() => {
  addRunDependency('userfs');
  const tre = process.env.SWG_FFE_TRE;
  if (!tre) throw Error('Set SWG_FFE_TRE to the installed patch_12_00.tre');
  const bytes = new Uint8Array(require('fs').readFileSync(tre));
  Module.SWGUSERFS.attach({ mountpoint: '/swg', namespace: 'ffe-parity', inputs: [['patch_12_00.tre', bytes]] })
    .then(r => { FS.chdir('/swg'); console.log('[ffe] staged ' + tre + ' (' + bytes.length + ' bytes)'); removeRunDependency('userfs'); },
          e => { console.error('[ffe] attach failed', e); throw e; });
}]);
