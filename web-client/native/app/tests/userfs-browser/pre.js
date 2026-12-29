// persist_probe page side: each launch provides its own display settings.
var q = new URLSearchParams(location.search);
Module.arguments = [q.get('phase') || 'read'];
Module.print = t => { console.log(t); (globalThis.__out ||= []).push(t); };
Module.printErr = t => console.error(t);
Module.preRun = [() => {
  addRunDependency('userfs');
  globalThis.__written = [];
  Module.SWGUSERFS.onFileWritten = p => globalThis.__written.push(p);
  const width = q.get('width') === '3840' ? 3840 : 1920;
  const inputs = { 'options.cfg': new TextEncoder().encode('[ClientGraphics]\nscreenWidth=' + width + '\n') };
  Module.SWGUSERFS.attach({ mountpoint: '/swg', namespace: 'swg-v1-source-0123456789ab', inputs, ignoreRootConfigs: true })
    .then(r => { globalThis.__attach = r; FS.chdir('/swg'); removeRunDependency('userfs'); },
          e => { globalThis.__done = { error: String(e) }; });
}];
Module.onExit = code => Module.SWGUSERFS.flush().then(
  () => { globalThis.__done = { code, attach: globalThis.__attach, out: globalThis.__out, written: globalThis.__written,
                                list: Module.SWGUSERFS.list(), stats: Module.SWGUSERFS.mounts[0].stats }; },
  e => { globalThis.__done = { code, error: String(e) }; });
