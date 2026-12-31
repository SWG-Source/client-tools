// The gateway selects a row from the verified index. Browser input never
// supplies a URL, a repository, a digest or a filesystem path.
import { createHash, KeyObject, verify } from 'node:crypto';
import { get } from 'node:https';
import {
  assertId, compareVersions, stable, validateCatalog, validateCollectionExport, validateProject, validateRef
} from '../public/outpost/model.mjs';
import { parseData } from '../public/outpost/parse.mjs';

const LIMIT = 2 * 1024 * 1024;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const rowKeys = ['format', 'kind', 'id', 'version', 'repository', 'revision', 'path', 'bytes', 'sha256'];

function exact(record, keys, name) {
  if (!record || typeof record !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(record)) ||
      Reflect.ownKeys(record).length !== keys.length || !keys.every(key => {
        const field = Object.getOwnPropertyDescriptor(record, key);
        return field?.enumerable && Object.hasOwn(field, 'value');
      })) throw new Error(`Check the fields in the ${name}.`);
}

// Also used by the publisher before it has downloaded and hashed the file.
export function validateSource(repository, path) {
  if (typeof repository !== 'string' || repository.length > 140 ||
      !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/[A-Za-z0-9_.-]{1,100}$/.test(repository) ||
      repository.split('/')[0].includes('--') || /(?:\.git|\.)$/i.test(repository))
    throw new Error('Use a public GitHub owner/repository name without a URL or .git suffix.');
  if (typeof path !== 'string' || path.length > 240 || !path.endsWith('.json') ||
      path.split('/').length > 12 || !path.split('/').every(part => /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part)))
    throw new Error('Choose a relative .json path of up to 12 plain names and 240 characters.');
  return { repository, path };
}

export function validateSubmission(row) {
  exact(row, rowKeys, 'submission');
  if (row.format !== 'outpost-submission/1' || !['project', 'collection'].includes(row.kind))
    throw new Error('Choose a format 1 project or collection submission.');
  if (row.kind === 'project') validateRef({ project: row.id, version: row.version });
  else {
    assertId(row.id);
    if (typeof row.version !== 'string' || !/^[1-9][0-9]{0,5}$/.test(row.version))
      throw new Error('Use a collection revision from 1 to 999999 with no leading zeroes.');
  }
  validateSource(row.repository, row.path);
  if (typeof row.revision !== 'string' || !/^[0-9a-f]{40}$/.test(row.revision))
    throw new Error('Pin the file to the full Git commit ID in lowercase hexadecimal.');
  if (!Number.isSafeInteger(row.bytes) || row.bytes < 1 || row.bytes > LIMIT)
    throw new Error('Choose a nonempty Outpost JSON file of at most 2 MiB.');
  if (!digest(row.sha256)) throw new Error('Supply the file SHA-256 as 64 lowercase hexadecimal digits.');
  return row;
}

const history = (kind, item) => kind === 'project' ? item.releases : item.revisions;
const versionOf = (kind, entry) => kind === 'project' ? entry.manifest.version : String(entry.revision);

function requireListing(row, listings) {
  const item = listings[row.kind].get(row.id);
  if (!item || !history(row.kind, item).some(entry => versionOf(row.kind, entry) === row.version))
    throw new Error(`The signed catalog has no ${row.kind} ${row.id} at ${row.version}. Refresh the catalog.`);
  return item;
}

function listingMaps(catalog) {
  validateCatalog(catalog);
  const index = items => new Map(items.map(item => [item.id, item]));
  return { project: index(catalog.projects), collection: index(catalog.collections) };
}

export function checkFileIndex(envelope, publicKey, catalog) {
  if (!(publicKey instanceof KeyObject) || publicKey.type !== 'public' || publicKey.asymmetricKeyType !== 'ed25519')
    throw new Error('Use the same trusted Ed25519 public key as the signed catalog.');
  exact(envelope, ['index', 'signature'], 'signed file index');
  const { index, signature } = envelope;
  exact(index, ['format', 'sequence', 'catalogSha256', 'files'], 'file index');
  if (index.format !== 'outpost-files/1' || !Array.isArray(index.files) ||
      typeof signature !== 'string' || signature.length !== 88)
    throw new Error('Expected a signed format 1 file index.');
  const listings = listingMaps(catalog);
  if (index.sequence !== catalog.sequence || !digest(index.catalogSha256) ||
      index.catalogSha256 !== sha256(stable(catalog)))
    throw new Error('The file index belongs to a different catalog. Refresh the signed catalog and index together.');
  let previous;
  for (const row of index.files) {
    validateSubmission(row);
    const key = [row.kind, row.id, row.version].join('\0');
    if (previous !== undefined && key <= previous)
      throw new Error('Sort the file index by kind, ID and version with one file per release.');
    previous = key;
    requireListing(row, listings);
  }
  const signed = Buffer.from(signature, 'base64');
  if (Buffer.byteLength(JSON.stringify(envelope)) > LIMIT) throw new Error('Signed file index exceeds 2 MiB.');
  if (signed.length !== 64 || signed.toString('base64') !== signature ||
      !verify(null, Buffer.from(stable(index)), publicKey, signed))
    throw new Error('The file index signature does not match the trusted publisher.');
  return index;
}

function verifyBytes(row, bytes, catalog, listing) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== row.bytes || sha256(bytes) !== row.sha256)
    throw new Error('The downloaded bytes differ from the reviewed file. Refresh the catalog before retrying.');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error('The reviewed file must contain UTF-8 JSON.'); }
  const document = parseData(text);
  const { kind, id, version } = row;
  const project = kind === 'project';
  const item = project ? validateProject(document) : validateCollectionExport(document, catalog).collection;
  if (item.id !== id || item.by !== listing.by || item.source !== listing.source || item.license !== listing.license)
    throw new Error(`The reviewed file does not match the published identity or license of ${id}.`);
  if (!project && String(document.revision) !== version)
    throw new Error(`The collection file must select revision ${version}.`);

  // An older export may have the former title, description or cover. Its
  // complete release records and all dependency pins must still match.
  const all = history(kind, listing);
  const expected = new Map();
  for (const record of all) {
    const pin = versionOf(kind, record);
    if (project ? compareVersions(pin, version) <= 0 : Number(pin) <= Number(version))
      expected.set(pin, record);
  }
  const records = history(kind, item);
  if (expected.size !== records.length || records.some(record => {
    const published = expected.get(versionOf(kind, record));
    return !published || stable(record) !== stable(published);
  })) throw new Error(`The file does not contain the exact published history of ${id} through ${version}.`);
  if (expected.size === all.length && ['title', 'description', 'art'].some(key => item[key] !== listing[key]))
    throw new Error(`The current file does not match the published listing for ${id}.`);
  return document;
}

export function verifyDocument(row, bytes, catalog) {
  const listing = requireListing(validateSubmission(row), listingMaps(catalog));
  return verifyBytes(row, bytes, catalog, listing);
}

// A fixed HTTPS origin and an exact commit only. Never follow redirects,
// attach credentials, or retain a partial response for a later request.
async function download(row, signal) {
  const response = await new Promise((resolve, reject) => {
    const request = get({
      hostname: 'raw.githubusercontent.com',
      path: `/${row.repository}/${row.revision}/${row.path}`,
      headers: { Accept: 'application/json', 'Accept-Encoding': 'identity' },
      agent: false, rejectUnauthorized: true, signal
    }, resolve);
    request.once('error', reject);
  });
  try {
    const { statusCode: status, headers } = response;
    if (status === 403 || status === 429)
      throw new Error('GitHub has limited access. Wait a few minutes and retry the download.');
    if (status === 404)
      throw new Error('The reviewed file is unavailable at this GitHub commit. Refresh the catalog or contact the publisher.');
    if (status !== 200) throw new Error(`GitHub returned HTTP ${status}. Retry from the listing.`);
    if (headers['content-encoding'] && headers['content-encoding'] !== 'identity')
      throw new Error('GitHub returned an encoded file. Retry the original download.');
    const wrongSize = 'The download size differs from the reviewed file. Refresh the listing before retrying.';
    if (headers['content-length'] !== undefined && headers['content-length'] !== String(row.bytes))
      throw new Error(wrongSize);
    const bytes = Buffer.alloc(row.bytes);
    let used = 0;
    for await (const chunk of response) {
      if (chunk.length > bytes.length - used) throw new Error(wrongSize);
      used += chunk.copy(bytes, used);
    }
    if (!response.complete || used !== bytes.length) throw new Error(wrongSize);
    return bytes;
  } finally {
    response.destroy();
  }
}

export async function fetchDocument(row, catalog, { signal } = {}) {
  signal?.throwIfAborted();
  const pin = { ...validateSubmission(row) };
  const listing = requireListing(pin, listingMaps(catalog));
  const deadline = AbortSignal.timeout(15000);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let bytes;
  try {
    bytes = await download(pin, stop);
    stop.throwIfAborted();
  } catch (error) {
    signal?.throwIfAborted();
    if (deadline.aborted) throw new Error('GitHub download timed out. Check your connection and retry from the listing.');
    if (error.code) throw new Error('The GitHub transfer was interrupted. Check your connection and retry from the listing.');
    throw error;
  }
  verifyBytes(pin, bytes, catalog, listing);
  return bytes;
}
