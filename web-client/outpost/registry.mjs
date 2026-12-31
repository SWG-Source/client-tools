// Connection documents advertise public data. The local gateway pins a
// publisher by key and never lets a file choose an arbitrary network target.
import { assertId, stable } from '../public/outpost/model.mjs';
import { parsePublicKey, fingerprint, readDocument } from './host/sign.mjs';
import { validateSource } from './registry-files.mjs';

const primary = new URL('./default-registry.json', import.meta.url);
const bad = message => { throw new Error(message); };
const names = new Set(['format', 'id', 'name', 'publicKey', 'catalog', 'files', 'community']);
export const maxSubscriptions = 8;

function address(raw, managed) {
  if (typeof raw !== 'string' || raw.length > 1024 || !/^[\x21-\x7e]+$/.test(raw) ||
      /[\\?#@]/.test(raw) || !/^(?:https:\/\/|http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/)/.test(raw))
    bad('Use a public HTTPS address without credentials, spaces, query parameters or fragments.');
  const url = new URL(raw);
  if (url.href !== raw || url.port === '0') bad('Use the canonical publisher address.');
  if (!managed) {
    if (url.origin !== 'https://raw.githubusercontent.com')
      bad('Choose a public GitHub raw catalog. A gateway operator can configure other hosts separately.');
    const [, owner, repo, ref, ...path] = url.pathname.split('/');
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(ref ?? '') || ref.includes('..'))
      bad('Use a plain GitHub branch name or a commit.');
    validateSource(owner + '/' + repo, path.join('/'));
  }
  return url;
}

export function registryDescriptor(data, { managed = false, official = false } = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.format !== 'outpost-registry/1' ||
      Object.keys(data).some(key => !names.has(key)) || Buffer.byteLength(JSON.stringify(data)) > 8192)
    bad('Choose an Outpost registry connection file of at most 8 KiB.');
  const id = assertId(data.id);
  if (id === 'configured' || (id === 'swg-source') !== official)
    bad('This identifier is reserved for the primary registry.');
  if (typeof data.name !== 'string' || !data.name.trim() || data.name.trim() !== data.name ||
      data.name.length > 64 || /[\p{C}\p{Zl}\p{Zp}]/u.test(data.name))
    bad('Use a short, readable publisher name.');
  if (!official && /^swg[ -]*source$/i.test(data.name)) bad('Use a distinct publisher name.');
  const url = address(data.catalog, managed);
  const files = Object.hasOwn(data, 'files') ? address(data.files, managed) : null;
  if (files && (files.origin !== url.origin || files.href === url.href ||
      files.pathname.slice(0, files.pathname.lastIndexOf('/')) !== url.pathname.slice(0, url.pathname.lastIndexOf('/'))))
    bad('Keep the catalog and file index side by side at distinct addresses.');
  const community = Object.hasOwn(data, 'community') ? address(data.community, true) : null;
  if (community && (community.protocol !== 'https:' && (!managed || community.origin !== url.origin)))
    bad('Use HTTPS for the community page.');
  const key = parsePublicKey(data.publicKey);
  if (data.publicKey.trim().replaceAll('\r\n', '\n') !== key.export({ type: 'spki', format: 'pem' }).trim())
    bad('Use a single canonical Ed25519 public key.');
  const origin = url.hostname === 'raw.githubusercontent.com'
    ? 'github.com/' + url.pathname.split('/').slice(1, 3).join('/') : url.origin;
  return { id, name: data.name, key, keyId: fingerprint(key), url, files, origin,
    communityURL: community?.href, managed, official };
}

export function publicIdentity({ id, name, keyId, origin }) {
  return { id, name, fingerprint: keyId, origin };
}

export function defaultRegistry() {
  return registryDescriptor(readDocument(primary), { official: true });
}

// An operator's primary catalog may coexist with the public catalog. In
// that case its reserved name is valid only for the shipped connection.
export function supplementalDescriptor(data, managed = false) {
  const official = data?.id === 'swg-source';
  if (official && stable(data) !== stable(readDocument(primary)))
    bad('Use the SWG Source connection file that matches this Web Client.');
  return registryDescriptor(data, { official, managed });
}

export function managedRegistries() {
  const path = process.env.SWG_OUTPOST_REGISTRIES;
  if (!path) return [];
  const rows = readDocument(path);
  if (!Array.isArray(rows) || rows.length > maxSubscriptions)
    bad('Use a JSON array with up to eight additional publishers.');
  const owners = rows.map(row => supplementalDescriptor(row, true));
  for (const field of ['id', 'keyId'])
    if (new Set(owners.map(row => row[field])).size !== owners.length)
      bad('Give each additional publisher a distinct ID and signing key.');
  return owners;
}
