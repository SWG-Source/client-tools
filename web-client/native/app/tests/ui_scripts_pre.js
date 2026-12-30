// load host files into MEMFS before main (no NODERAWFS): argv paths /in/... come from UI_IN (dir or file)
Module['preRun'] = Module['preRun'] || [];
Module['preRun'].push(() => { const fs = require('fs'), p = require('path'); FS.mkdirTree('/in');
  const cp = (s, d) => { if (fs.statSync(s).isDirectory()) { FS.mkdirTree(d); for (const n of fs.readdirSync(s)) cp(p.join(s, n), d + '/' + n); } else FS.writeFile(d, fs.readFileSync(s)); };
  for (const e of (process.env.UI_IN || '').split(':').filter(Boolean)) cp(e, '/in/' + p.basename(e)); });
Module['onExit'] = () => { try { const s = process.env.UI_SNAP; if (s) require('fs').writeFileSync(s, FS.readFile('/snap')); } catch (e) {} };
