// A player receipt is bound to a reviewed package layout. The fields in
// an imported document are never interpreted as game paths by the gateway.
import { assertId, validateRef } from './model.mjs';
import kit from './resources/kit-index.json' with { type: 'json' };

export const clientKit = kit.kit;
export const clientId = kit.id;
export const clientPaths = Object.freeze([...kit.outputs.client]);
export const maxArchiveSize = 129 * 1024 * 1024;

function exact(data, keys) {
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      Object.keys(data).length !== keys.length || keys.some(key => !Object.hasOwn(data, key)))
    throw Error('Choose a complete client.json from the galaxy operator.');
}

function sha(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))
    throw Error('The operator’s receipt is missing a SHA-256 digest.');
}

export function validateClient(data) {
  exact(data, ['format', 'id', 'kit', 'galaxy', 'version', 'credit', 'archive', 'files']);
  if (data.format !== 'outpost.client/1' || data.id !== clientId || data.kit !== clientKit)
    throw Error('This client file list needs a different version of the kit or Web Client.');
  assertId(data.galaxy);
  validateRef({ project: data.id, version: data.version });
  if (typeof data.credit !== 'string' || !data.credit || data.credit.trim() !== data.credit ||
      [...data.credit].length > 80 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(data.credit))
    throw Error('Check the operator credit on the receipt.');
  exact(data.archive, ['name', 'bytes', 'sha256']);
  if (data.archive.name !== clientId + '.tre' || !Number.isSafeInteger(data.archive.bytes) ||
      data.archive.bytes < 36 || data.archive.bytes > maxArchiveSize)
    throw Error('Unexpected client archive name or size.');
  sha(data.archive.sha256);
  const expected = new Set(clientPaths);
  if (!Array.isArray(data.files) || data.files.length !== expected.size)
    throw Error('The list of client resources is incomplete.');
  for (const row of data.files) {
    exact(row, ['path', 'sha256']);
    if (!expected.delete(row.path)) throw Error('Unknown or repeated client resource.');
    sha(row.sha256);
  }
  return data;
}
