// The output consists only of UTF-8 source proposals. Neither the dsrc
// checkout nor an existing string table is opened for writing.
import { createStf, editStf, writeExchange } from '../../public/outpost/tools/stf-format.mjs';
import { check, digest, fingerprint, masterLimits } from './content-source.mjs';
import { master, masterAppend, serverText, sharedText } from './pack-source.mjs';

function file(path, operation, text, options = {}) {
  return { path, operation, ...options, bytes: Buffer.byteLength(text), sha256: digest(text), text };
}

export function emit(index, review) {
  const files = [];
  if (review.status === 'held' && !review.conflicts.length) {
    const { base, rows, additions, header, bytes } = masterAppend(index, review.changes);
    check(bytes <= masterLimits.bytes, 'Combined master table would exceed 8 MiB.');
    files.push(file(master, 'append-rows', additions, {
      baseSha256: base.sha256, rows: rows.length, expectedHeader: header
    }));

    let names = createStf(), details = createStf();
    for (const { key, after, serverPath, sharedPath, sharedTemplate, archetype } of rows) {
      files.push(file(serverPath, 'create', serverText(sharedTemplate)));
      files.push(file(sharedPath, 'create', sharedText(key, archetype.appearance)));
      names = editStf(names, { key, text: after.name });
      details = editStf(details, { key, text: after.description });
    }
    for (const [name, table] of [['static_item_n', names], ['static_item_d', details]]) {
      const destination = 'string/en/' + name + '.stf';
      files.push(file(destination + '.additions.json', 'propose-keys', writeExchange(table, 'json'),
        { destination, provisionalIds: true, replacementAllowed: false, requiresIdAllocation: true }));
    }
  }
  const result = {
    schema: 'outpost-pack-sources/1', status: review.status, deployable: false,
    review, files, fileCount: files.length
  };
  return { ...result, bundleSha256: fingerprint(result) };
}
