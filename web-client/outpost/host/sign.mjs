// The local gateway and the public host use the same envelope verification.
import {
  createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify
} from 'node:crypto';
import {
  closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, openSync,
  readSync, realpathSync, unlinkSync, writeFileSync
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { stable, validateCatalog, validateUpgrade } from '../../public/outpost/model.mjs';
import { parseData } from '../../public/outpost/parse.mjs';

const WEB = resolve(import.meta.dirname, '../..');
const BUNDLED = join(WEB, 'public', 'outpost', 'catalog.json');
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PEM = 4096;
const usage = `node outpost/host/sign.mjs keygen --private-key PRIVATE.pem --public-key PUBLIC.pem
node outpost/host/sign.mjs sign --catalog CATALOG.json --private-key PRIVATE.pem --out SIGNED.json [--previous SIGNED.json]`;

// Resolve the existing parent before creating anything. A link into the source
// tree must not turn a private key or publication artifact into a source file.
function external(path) {
  const root = existsSync(join(dirname(WEB), '.git')) ? dirname(WEB) : WEB;
  const dir = realpathSync.native(dirname(resolve(path)));
  const rel = relative(realpathSync.native(root), dir);
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
    throw new Error('Keep keys and generated files outside the source tree.');
  return join(dir, basename(path));
}

function readText(path, limit, secret = false) {
  const before = lstatSync(path);
  if (!before.isFile() || before.size > limit) throw new Error(`Expected a regular file of at most ${limit} bytes.`);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.dev !== before.dev || file.ino !== before.ino || file.size !== before.size)
      throw new Error('Input changed while opening it.');
    if (secret && (file.nlink !== 1 || (process.platform !== 'win32' &&
        (file.uid !== process.getuid() || (file.mode & 0o077) !== 0))))
      throw new Error('Use a private key owned only by this user with mode 0600 and no links.');
    const bytes = Buffer.alloc(file.size);
    for (let offset = 0; offset < bytes.length;) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw new Error('Input ended before the expected length.');
      offset += count;
    }
    const after = fstatSync(fd);
    if (after.size !== file.size || after.mtimeMs !== file.mtimeMs || after.ctimeMs !== file.ctimeMs)
      throw new Error('Input changed while reading it.');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } finally {
    closeSync(fd);
  }
}

function requireEd25519(key, type) {
  if (key?.type !== type || key.asymmetricKeyType !== 'ed25519')
    throw new Error(`Expected an Ed25519 ${type} key.`);
  return key;
}

export function readPublicKey(path) {
  return parsePublicKey(readText(path, MAX_PEM));
}

export function parsePublicKey(value) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > MAX_PEM)
    throw new Error('Expected an Ed25519 public key.');
  const pem = value.replaceAll('\r\n', '\n').trim();
  // createPublicKey can also derive a public key from a private PEM. Refuse
  // such input here so the server never needs a copy of the signing key.
  if (!/^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----$/.test(pem))
    throw new Error('Supply only the public key in SPKI PEM format.');
  return requireEd25519(createPublicKey(pem), 'public');
}

export function readSigningKey(path) {
  const pem = readText(external(path), MAX_PEM, true);
  return requireEd25519(createPrivateKey(pem), 'private');
}

export function fingerprint(publicKey) {
  const der = requireEd25519(publicKey, 'public').export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex');
}

export function verifyEnvelope(envelope, publicKey) {
  requireEd25519(publicKey, 'public');
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) ||
      Object.keys(envelope).length !== 2 || !Object.hasOwn(envelope, 'catalog') ||
      !Object.hasOwn(envelope, 'signature') || typeof envelope.signature !== 'string' ||
      envelope.signature.length !== 88) throw new Error('Expected a signed JAFFM Outpost catalog.');
  const { catalog, signature } = envelope;
  const bytes = Buffer.from(signature, 'base64');
  validateCatalog(catalog);
  if (Buffer.byteLength(JSON.stringify(envelope)) > MAX_BYTES) throw new Error('Signed catalog exceeds 2 MiB.');
  if (bytes.length !== 64 || bytes.toString('base64') !== signature ||
      !verify(null, Buffer.from(stable(catalog), 'utf8'), publicKey, bytes))
    throw new Error('Catalog signature does not match the trusted public key.');
  return catalog;
}

export function readCatalog(path = BUNDLED) {
  return validateCatalog(parseData(readText(path, MAX_BYTES)));
}

export function readDocument(path) {
  return parseData(readText(path, MAX_BYTES));
}

export function readEnvelope(path, publicKey) {
  const envelope = readDocument(path);
  verifyEnvelope(envelope, publicKey);
  return envelope;
}

// Reserve every destination before writing the first byte. Never truncate
// an existing key, even if the two --key paths happen to name the same file.
function writeNew(files) {
  const opened = [];
  try {
    for (const [name, data] of files) {
      const path = external(name);
      opened.push({ path, data, fd: openSync(path, 'wx', 0o600) });
    }
    for (const { fd, data } of opened) {
      writeFileSync(fd, data);
      fsyncSync(fd);
    }
  } catch (error) {
    for (const { fd, path } of opened) {
      try {
        const file = fstatSync(fd), entry = lstatSync(path);
        if (entry.dev === file.dev && entry.ino === file.ino) unlinkSync(path);
      } catch { /* Retain the original write error. */ }
    }
    throw error;
  } finally {
    for (const { fd } of opened) closeSync(fd);
  }
}

export function parseHostOptions(args, names) {
  const options = Object.fromEntries(names.map(name => [name, { type: 'string', multiple: true }]));
  const { values } = parseArgs({ args, options, strict: true, allowPositionals: false });
  const result = Object.create(null);
  for (const [name, valuesForName] of Object.entries(values)) {
    if (valuesForName.length !== 1 || !valuesForName[0].trim())
      throw new Error(`Provide one value for --${name}.`);
    result[name] = valuesForName[0];
  }
  return result;
}

function main([command, ...args]) {
  if (command === '--help' || command === '-h') return console.log(usage);
  if (command === 'keygen') {
    const opts = parseHostOptions(args, ['private-key', 'public-key']);
    if (!opts['private-key'] || !opts['public-key']) throw new Error(usage);
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeNew([
      [opts['private-key'], privateKey.export({ format: 'pem', type: 'pkcs8' })],
      [opts['public-key'], publicKey.export({ format: 'pem', type: 'spki' })]
    ]);
    console.log(`Public key SHA-256 (SPKI DER) ${fingerprint(publicKey)}`);
    return;
  }
  if (command !== 'sign') throw new Error(usage);
  const opts = parseHostOptions(args, ['catalog', 'private-key', 'out', 'previous']);
  if (!opts.catalog || !opts['private-key'] || !opts.out) throw new Error(usage);
  const catalog = readCatalog(opts.catalog);
  const privateKey = readSigningKey(opts['private-key']);
  const publicKey = createPublicKey(privateKey);
  // A newer client can ship an updated bundle. Match the gateway's checks
  // against both its baseline and any already accepted publication.
  validateUpgrade(readCatalog(), catalog);
  if (opts.previous) validateUpgrade(readEnvelope(opts.previous, publicKey).catalog, catalog);
  const signature = sign(null, Buffer.from(stable(catalog), 'utf8'), privateKey).toString('base64');
  const envelope = { catalog, signature };
  verifyEnvelope(envelope, publicKey);
  writeNew([[opts.out, stable(envelope)]]);
  console.log(`Signed catalog sequence ${catalog.sequence}. Public key SHA-256 (SPKI DER) ${fingerprint(publicKey)}`);
}

if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === import.meta.filename)) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error(`JAFFM Outpost signing failed. ${error.message}`);
    process.exitCode = 1;
  }
}
