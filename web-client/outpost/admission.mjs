// A player chooses the trust anchor and network endpoint outside the catalog.
// No URL, trust key, path or executable can be supplied by a downloaded mod.
import { createPublicKey, sign, verify } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { formatStamp } from '../lib/native-archive-handles.js';
import { validHost, validPort } from '../public/endpoint.js';
import { stable } from '../public/outpost/model.mjs';
import { adapterFor, familyOf } from '../public/outpost/adapters/index.mjs';
import { assetMember, worldOperations } from '../public/outpost/operations/world.mjs';
import { parseDefinition, releaseIdentity } from '../public/outpost/operations/contracts.mjs';
import { digest, exact, readField } from '../public/outpost/operations/fields.mjs';
import { fingerprint as publicId, parsePublicKey } from './host/sign.mjs';
import { check, digest as sha256, fingerprint, readBytes } from './studio/content-source.mjs';
import { buildSha256 } from './studio/surface-files.mjs';
import { inspectRequiredAssets } from './required-assets.mjs';

const domain = 'JAFFM Outpost client requirements v1\n';
const format = 'outpost-required-assets/1';
const enrollment = 'outpost-enrollment/1';
const sha = digest();
const fields = worldOperations['galaxy.assets/1'].fields;
const stock = Object.freeze({
  'web.hud/1':'supportsHud', 'web.palette/1':'supportsPalette', 'web.accent/1':'supportsPalette',
  'web.painting/1':'supportsPainting','web.typography/1':'supportsTypography'
});

function support(id) {
  const adapter = adapterFor(id);
  if (adapter) return familyOf(adapter) === 'resources' ? 'supportsResources' : 'supportsPresentation';
  check(Object.hasOwn(stock,id),'Unknown required client capability.');
  return stock[id];
}

export function requirements(review) {
  if (!review.assets) return null;
  const { issuer,galaxy,release,sequence,rootSha256,assets } = review;
  return { schema:format,issuer,galaxy,release,sequence,rootSha256,assets };
}

function message(document) {
  const bytes = Buffer.from(domain + stable(document),'utf8');
  check(bytes.length <= 512 * 1024, 'Too many client requirements for one galaxy.');
  return bytes;
}

export function signRequirements(review,key) {
  const document = requirements(review);
  if (!document) return null;
  check(publicId(createPublicKey(key)) === document.issuer,'Use the release signing key.');
  return { document, signature:sign(null,message(document),key).toString('base64') };
}

export function verifyRequirements(envelope,key) {
  const { document:r,signature } = exact(envelope,['document','signature'],'Signed requirements');
  exact(r,['schema','issuer','galaxy','release','sequence','rootSha256','assets'],'Galaxy requirements');
  check(r.schema === format && r.issuer === publicId(key),'The issuing authority or file type has changed.');
  check(typeof signature === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(signature),'Invalid signature.');
  const sig = Buffer.from(signature,'base64');
  check(sig.length === 64 && sig.toString('base64') === signature && verify(null,message(r),key,sig),
    'Could not authenticate the client requirements.');
  releaseIdentity(r);
  readField(sha,r.rootSha256,'Release digest');
  readField(fields.sequence,r.sequence,'Release sequence');
  const a = exact(r.assets,['members','rootSha256','sku','clientBuilds','capabilities'],'Required files');
  for (const field of ['sku','clientBuilds','capabilities']) readField(fields[field],a[field],field);
  for (const list of [a.sku,a.clientBuilds,a.capabilities])
    check(new Set(list).size === list.length,'Repeated SKU, client build or capability in the required files.');
  for (const name of a.capabilities) support(name);
  check(Array.isArray(a.members) && a.members.length > 0 && a.members.length <= 1024,'Unsupported required file count.');
  let previous = '', total = 0;
  for (const row of a.members) {
    const {path,bytes,sha256} = exact(row,['path','bytes','sha256'],'Required file');
    const encoded = readField(fields.members.element,[path,bytes,sha256].join(':'),'Virtual file');
    const member = assetMember(encoded);
    check(member.path === path && member.bytes === bytes && member.sha256 === sha256 &&
      path.length <= 259 && path > previous && (total += bytes) <= 8*1024**3,
    'Use unique sorted virtual files within the supported size limit.');
    previous = path;
  }
  check(fingerprint(a.members) === a.rootSha256,'Required file inventory changed.');
  return r;
}

export function enroll(envelope,key,{galaxy,sequence,rootSha256,ip,port,connectionIp = null}) {
  const r = verifyRequirements(envelope,key);
  check(r.galaxy === galaxy && r.sequence === sequence && r.rootSha256 === rootSha256,
    'The galaxy, sequence and release digest must match the agreed release.');
  check(validHost(ip) && validPort(port) && (connectionIp === null || validHost(connectionIp)),
    'Verify the numeric login endpoint, port and optional connection address.');
  const publicKey = key.export({type:'spki',format:'pem'}).toString();
  return { schema:enrollment,galaxy,sequence,rootSha256,ip,port,connectionIp,publicKey,envelope };
}

// Named, length-delimited data for one Wasm module. Native code resolves these
// names through the installed TreeFile system a second time, before login.
function encode(assets) {
  const bytes = Buffer.alloc(8+assets.members.reduce((n,m) => n+38+m.path.length,0));
  bytes.write('OPG1',0,4,'ascii');
  bytes[4] = assets.sku.reduce((mask,sku) => mask | (1 << sku),1);
  bytes.writeUInt16LE(assets.members.length,6);
  let i = 8;
  for (const row of assets.members) {
    bytes.writeUInt16LE(row.path.length,i);
    bytes.writeUInt32LE(row.bytes,i+2);
    bytes.write(row.sha256,i+6,32,'hex');
    bytes.write(row.path,i+38,row.path.length,'ascii');
    i += 38+row.path.length;
  }
  return bytes;
}

export function readEnrollment(file) {
  // The selected local enrollment is immutable for this process. Replacing
  // it must neither reauthorize a new release nor keep launching a stale one.
  function stamp() {
    try { return formatStamp(lstatSync(file,{bigint:true})); }
    catch { return null; }
  }
  const original = stamp();
  const bytes = readBytes(file,1024*1024,'Galaxy enrollment');
  check(original && stamp() === original,'Galaxy enrollment changed while reading. Restart with the intended file.');
  const info = parseDefinition(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  exact(info,['schema','galaxy','sequence','rootSha256','ip','port','connectionIp','publicKey','envelope'],'Galaxy enrollment');
  check(info.schema === enrollment,'Unsupported enrollment version.');
  const pin = enroll(info.envelope,parsePublicKey(info.publicKey),info);
  const { assets } = pin.envelope.document;
  const payload = encode(assets);
  // Loader text checks can identify a family, but only the actual module
  // can confirm each required slot. Keep this list separate from OPG1.
  const descriptor = Object.freeze({generation:sha256(payload),bytes:payload.length,
    capabilities:Object.freeze([...assets.capabilities])});
  const key = fingerprint({ digest:pin.rootSha256, generation:descriptor.generation });
  // This optional second IP comes from the operator's own enrollment
  // options, outside the signed document and all downloaded catalog data.
  const extraIp = pin.connectionIp === pin.ip ? null : pin.connectionIp;
  function connectionFor(ip, port) {
    return ip === pin.ip && port === pin.port && stamp() === original ? extraIp : null;
  }
  let active = null;
  function checkClient(context) {
    if (stamp() !== original) return 'galaxy-enrollment';
    if (!context) return 'galaxy-unverified';
    const target = context?.selectedServer;
    if (!target || target.ip !== pin.ip || target.port !== pin.port || target.connectionIp !== extraIp)
      return 'galaxy-endpoint';
    const id = buildSha256({loader:{sha256:context.loaderSha256},wasm:{sha256:context.wasmSha256}},context.mode,context.mode);
    if (!context.memory64 || context.edition !== 'source' || !context.supportsAdmission ||
        !assets.clientBuilds.includes(id) || assets.capabilities.some(c => context[support(c)] !== true))
      return 'galaxy-build';
    return null;
  }

  async function inspect(context,settings,mounts) {
    const block = checkClient(context);
    if (block) return block;
    // Concurrent starts with identical mounts share only an in-flight read.
    // A later start rescans the effective files, including loose overrides.
    const current = fingerprint([context.folder,context.dataFingerprint,context.loaderSha256,context.wasmSha256]);
    if (active) return active.current === current ? active.result : 'galaxy-busy';
    const result = inspectRequiredAssets({folder:context.folder,settings,mounts,members:assets.members,sku:assets.sku})
      .then(report => {
        if (report.ok && report.records.length === assets.members.length &&
            report.records.every((row,i) => row.path === assets.members[i].path && row.state === 'matching')) return null;
        if (report.reason === 'busy') return 'galaxy-busy';
        if (report.reason === 'sku-missing') return 'galaxy-sku';
        if (report.reason === 'timeout') return 'galaxy-timeout';
        if (report.records.some(row => row.state === 'ambiguous')) return 'galaxy-ambiguous';
        if (report.records.some(row => row.reason === 'preload')) return 'galaxy-preload';
        if (report.records.some(row => row.state === 'missing')) return 'galaxy-missing';
        if (report.records.some(row => row.state === 'different')) return 'galaxy-version';
        return 'galaxy-unverified';
      }).finally(() => { active = null; });
    active = { current,result };
    return result;
  }
  return Object.freeze({key,descriptor,connectionFor,checkClient,inspect,copy:() => Buffer.from(payload)});
}
