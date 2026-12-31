// One private, versioned document. SQLite serializes competing local gateways.
// Browser approval always names the revision it actually reviewed.
import { createRequire } from 'node:module';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const sources = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const maxDocument = 6 * 1024 * 1024;

export class UserError extends Error {}
export const requireState = (ok, message) => { if (!ok) throw new UserError(message); };

function canonical(path) {
  let p = resolve(path);
  const suffix = [];
  while (!existsSync(p)) {
    const parent = dirname(p);
    if (parent === p) throw new UserError('Choose an accessible local storage folder.');
    suffix.unshift(relative(parent, p));
    p = parent;
  }
  return resolve(realpathSync.native(p), ...suffix);
}

function within(a, b) {
  const part = relative(a, b);
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
}

export function openStorage(appDir) {
  const raw = process.env.SWG_OUTPOST_HOME || join(homedir(), '.swg-web-client', 'outpost');
  requireState(isAbsolute(raw) && resolve(raw) !== parse(raw).root,
    'Choose an absolute private JAFFM Outpost folder.');
  const base = canonical(raw);
  const path = join(base, 'library.sqlite');
  function check(folder) {
    requireState(canonical(raw) === base, 'JAFFM Outpost storage moved. Restart the gateway.');
    for (const dir of [sources, appDir, folder, process.env.SWG_CLIENT].filter(Boolean)) {
      const game = canonical(dir);
      requireState(!within(game, base) && !within(base, game),
        'Keep JAFFM Outpost storage outside your game, build and source folders.');
    }
    if (existsSync(path)) {
      const st = lstatSync(path);
      requireState(st.isFile() && st.nlink === 1, 'JAFFM Outpost requires a private library file.');
    }
  }
  check();
  function using(write, folder, run) {
    check(folder);
    if (!existsSync(path)) {
      if (!write) return { revision: 0, state: null };
      mkdirSync(base, { recursive: true, mode: 0o700 });
      check(folder);
      try { closeSync(openSync(path, 'wx', 0o600)); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      check(folder);
    }
    // Defer loading SQLite entirely for the stock client.
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path, { readOnly: !write, timeout: 1500 });
    try {
      db.exec('PRAGMA trusted_schema=OFF');
      if (write) {
        db.exec('PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
        db.exec('CREATE TABLE IF NOT EXISTS library(id INTEGER PRIMARY KEY CHECK(id=1), rev INTEGER NOT NULL, body TEXT NOT NULL) STRICT');
      } else if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='library'").get()) {
        return { revision: 0, state: null };
      }
      // A concurrent gateway can publish between separate SELECTs. Only
      // return a revision and document observed in the same snapshot.
      const row = db.prepare(`SELECT rev, length(CAST(body AS BLOB)) AS bytes,
        CASE WHEN length(CAST(body AS BLOB)) <= ? THEN body END AS body
        FROM library WHERE id=1`).get(maxDocument);
      requireState(!row || row.bytes <= maxDocument, 'The library exceeds its storage limit.');
      const current = row ? JSON.parse(row.body) : null;
      const revision = row?.rev ?? 0;
      if (!write) return { revision, state: current };
      const result = run(current, revision);
      if (result !== undefined) {
        const body = JSON.stringify(result);
        requireState(Buffer.byteLength(body) <= maxDocument, 'The library is full. Clear unused registry copies or remove an extra publisher. Back up imports and profiles before removing them.');
        db.prepare('INSERT OR REPLACE INTO library(id,rev,body) VALUES (1,?,?)').run(revision + 1, body);
      }
      db.exec('COMMIT');
      return result;
    } finally {
      db.close(); // An uncommitted transaction is rolled back.
    }
  }
  return {
    read: folder => using(false, folder),
    write: (folder, run) => using(true, folder, run),
    check,
  };
}
