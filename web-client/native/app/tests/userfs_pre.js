// userfs_test page side (node): mount the writable game folder at /swg with one staged cfg, as the page does.
Module.preRun = (Module.preRun || []).concat([() => {
  addRunDependency('userfs');
  Module.SWGUSERFS.attach({ mountpoint: '/swg', namespace: 'swg-v1-source-0123456789ab', ignoreRootConfigs: true,
                            inputs: [['client.cfg', new TextEncoder().encode('[ClientGame]\n')]] })
    .then(r => { FS.chdir('/swg'); console.log('[userfs] attached ' + JSON.stringify(r)); removeRunDependency('userfs'); },
          e => { console.error('[userfs] attach failed', e); throw e; });
}]);
