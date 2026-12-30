// A private SQLite database for one catalog origin. Session creation does
// not allocate a row. Persist only explicit choices and aggregate counters.
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, lstatSync, openSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const APP_ID = 0x4f505354; // OPST
const require = createRequire(import.meta.url);

function databaseFile(path) {
  if (!isAbsolute(path)) throw new Error('Choose an absolute path for the community database.');
  const parent = realpathSync.native(dirname(path));
  const web = resolve(import.meta.dirname, '../..');
  const root = existsSync(join(dirname(web), '.git')) ? dirname(web) : web;
  const rel = relative(realpathSync.native(root), parent);
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
    throw new Error('Keep the community database outside the checkout.');
  const privateEntry = stat => process.platform === 'win32' ||
    (stat.uid === process.getuid() && !(stat.mode & 0o077));
  const dir = lstatSync(parent);
  if (!dir.isDirectory() || !privateEntry(dir))
    throw new Error('Choose a private community directory (0700) owned by the service user.');
  const file = join(parent, basename(path));
  if (!existsSync(file)) closeSync(openSync(file, 'wx', 0o600));
  const entry = lstatSync(file);
  if (!entry.isFile() || entry.nlink !== 1 || !privateEntry(entry))
    throw new Error('Use a private community file (0600) with no links.');
  return file;
}

function transaction(db, change) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = change();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function initialize(db, origin) {
  // Refuse other SQLite applications and bound space even if the host is
  // flooded with fresh browsers. The journal needs additional free space.
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA max_page_count=65536');
  return transaction(db, () => {
    const id = db.prepare('PRAGMA application_id').get().application_id;
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (id === 0 && version === 0 && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
      db.exec(`
        PRAGMA application_id=${APP_ID};
        PRAGMA user_version=1;
        CREATE TABLE settings(
          id INTEGER PRIMARY KEY CHECK(id=1), origin TEXT NOT NULL, secret BLOB NOT NULL
        ) STRICT;
        CREATE TABLE reactions(
          visitor BLOB NOT NULL, listing TEXT NOT NULL,
          rating INTEGER CHECK(rating BETWEEN 1 AND 5), rated INTEGER,
          endorsed INTEGER NOT NULL CHECK(endorsed IN (0,1)), endorsed_at INTEGER,
          PRIMARY KEY(visitor, listing)
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE receipts(day INTEGER, tag BLOB, PRIMARY KEY(day, tag)) STRICT, WITHOUT ROWID;
        CREATE TABLE daily(
          listing TEXT NOT NULL, day INTEGER NOT NULL,
          ratings INTEGER NOT NULL DEFAULT 0 CHECK(ratings >= 0),
          stars INTEGER NOT NULL DEFAULT 0 CHECK(stars >= 0),
          endorsements INTEGER NOT NULL DEFAULT 0 CHECK(endorsements >= 0),
          downloads INTEGER NOT NULL DEFAULT 0 CHECK(downloads >= 0),
          referrals INTEGER NOT NULL DEFAULT 0 CHECK(referrals >= 0),
          PRIMARY KEY(listing, day)
        ) STRICT, WITHOUT ROWID;
      `);
      db.prepare('INSERT INTO settings VALUES (1,?,?)').run(origin, randomBytes(32));
    } else if (id !== APP_ID || version !== 1) {
      throw new Error('Expected a JAFFM Outpost community database, version 1.');
    }
    const settings = db.prepare('SELECT origin,secret FROM settings WHERE id=1').get();
    if (settings?.origin !== origin || settings.secret?.length !== 32)
      throw new Error('Choose the database created for this exact catalog origin.');
    return settings.secret;
  });
}

function queries(db) {
  const reaction = db.prepare('SELECT rating,rated,endorsed,endorsed_at FROM reactions WHERE visitor=? AND listing=?');
  const update = db.prepare('INSERT OR REPLACE INTO reactions VALUES(?,?,?,?,?,?)');
  const bucket = db.prepare('INSERT INTO daily(listing,day) VALUES(?,?) ON CONFLICT DO NOTHING');
  const adjust = db.prepare(`
    UPDATE daily SET ratings=ratings+?, stars=stars+?, endorsements=endorsements+?,
      downloads=downloads+?, referrals=referrals+? WHERE listing=? AND day=?`);
  const expired = db.prepare('DELETE FROM receipts WHERE day < ?');
  const record = db.prepare('INSERT INTO receipts VALUES(?,?) ON CONFLICT DO NOTHING');
  const totals = db.prepare(`
    WITH counts AS (
      SELECT listing, sum(ratings) ratings, sum(stars) stars, sum(endorsements) endorsements,
        sum(downloads) downloads, sum(referrals) referrals,
        sum(ratings) FILTER (WHERE day >= ?) recentRatings,
        sum(endorsements) FILTER (WHERE day >= ?) recentEndorsements,
        sum(downloads) FILTER (WHERE day >= ?) recentDownloads,
        sum(referrals) FILTER (WHERE day >= ?) recentReferrals
      FROM daily WHERE day <= ? GROUP BY listing
    )
    SELECT counts.*, r.rating, r.endorsed FROM counts
      LEFT JOIN reactions r ON r.visitor=? AND r.listing=counts.listing`);

  function react(visitor, key, day, action, value) {
    transaction(db, () => {
      const old = reaction.get(visitor, key);
      const before = old?.rating ?? null;
      const was = old?.endorsed ?? 0;
      const rating = action === 'rate' ? value : before;
      const endorsed = action === 'endorse' ? Number(value) : was;
      if (rating === before && endorsed === was) return;

      // Correct the original UTC bucket on an edit, even after removal and
      // re-adding. Changing one's mind cannot turn an old vote into a trend.
      const rated = old?.rated ?? (rating === null ? null : day);
      const first = old?.endorsed_at ?? (endorsed ? day : null);
      update.run(visitor, key, rating, rated, endorsed, first);
      const since = action === 'rate' ? rated : first;
      bucket.run(key, since);
      adjust.run(Number(rating !== null) - Number(before !== null), (rating ?? 0) - (before ?? 0),
        endorsed - was, 0, 0, key, since);
    });
  }

  function count(tag, key, day, download) {
    transaction(db, () => {
      expired.run(day);
      if (!record.run(day, tag).changes) return;
      bucket.run(key, day);
      adjust.run(0, 0, 0, Number(download), Number(!download), key, day);
    });
  }

  return {
    react, count,
    totals: (visitor, start, day) => totals.all(start, start, start, start, day, visitor),
  };
}

export function openStore(path, origin) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(databaseFile(path), { timeout: 1500 });
  try {
    const secret = initialize(db, origin);
    return { secret, ...queries(db), close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}
