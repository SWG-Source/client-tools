// userfs_clean_test: SWGUSERFS.clean() of the tree's library_swg_userfs.js
// (argv[2]) follows the native Windows path rules OsFile.cpp's userfs key() uses: '\' and '/' both separate,
// '.' segments drop, '..' / absolute / drive paths are refused. attach() drops a stored row unless
// clean(row.path) === row.path, so a non-canonical row ('.\user.cfg') can no longer dodge ignoredRootNames.
import { readFileSync } from 'node:fs';
const src = readFileSync(process.argv[2], 'utf8');
const m = src.match(/\n    clean\(path\) \{\n([\s\S]*?)\n    \},/);
if (!m) { console.log('userfs_clean_test: FAILED: clean() not found'); process.exit(1); }
const clean = new Function('path', m[1]);
let checks = 0, fails = 0;
const eq = (input, want) => { ++checks; const got = clean(input);
  if (got !== want) { ++fails; console.log(`FAIL clean(${JSON.stringify(input)}) = ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); }
  else console.log(`ok   clean(${JSON.stringify(input)}) = ${JSON.stringify(got)}`); };
// canonical names are unchanged (rows the layer wrote keep restoring)
eq('user.cfg', 'user.cfg'); eq('profiles/Acct/Galaxy/1234.uis', 'profiles/Acct/Galaxy/1234.uis'); eq('screenshots/a b.jpg', 'screenshots/a b.jpg');
// native separator rules: backslash separates, '.' drops (F5-444: '.\display_fit.cfg' is the root cfg)
eq('.\\display_fit.cfg', 'display_fit.cfg'); eq('.\\user.cfg', 'user.cfg'); eq('profiles\\Acct\\x.uis', 'profiles/Acct/x.uis');
eq('./client.cfg', 'client.cfg'); eq('a//b', 'a/b'); eq('a\\/b', 'a/b');
// leaving the folder, absolute and drive paths are refused (OsFile key() refuses the same)
eq('..\\user.cfg', ''); eq('a\\..\\b', ''); eq('../x', ''); eq('\\x', ''); eq('/x', ''); eq('c:x', ''); eq('C:\\x', '');
eq('', ''); eq('.', ''); eq('.\\', ''); eq('a\0b', ''); eq(undefined, ''); eq(7, '');
// attach()'s row rule: a non-canonical stored row is stale (not restored, not exempt from ignoredRootNames)
const restorable = p => { const r = clean(p); return !!r && r === p; };
++checks; if (restorable('.\\user.cfg') || restorable('profiles\\a.uis') || !restorable('user.cfg')) { ++fails; console.log('FAIL row rule'); } else console.log('ok   non-canonical rows are stale');
++checks; if (!/rel !== row\.path/.test(src)) { ++fails; console.log('FAIL attach no longer requires canonical row paths'); } else console.log('ok   attach requires clean(row.path) === row.path');
console.log(`userfs_clean_test: ${checks} checks, ${fails} failures`);
process.exit(fails ? 1 : 0);
