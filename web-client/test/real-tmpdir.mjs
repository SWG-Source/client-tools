// Preload for `npm test`. macOS sets TMPDIR under /var, a symlink to /private/var, and the readers
// under test refuse a path with a link in it. Give fixtures the real path; the checks stay as they are.
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';

if (process.platform !== 'win32') process.env.TMPDIR = realpathSync(tmpdir());
