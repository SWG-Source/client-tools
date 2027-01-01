import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync,
  openSync, opendirSync, readSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { stable } from '../../public/outpost/model.mjs';
import { exact, readField } from '../../public/outpost/operations/fields.mjs';
import { worldOperations } from '../../public/outpost/operations/world.mjs';
import { requirements, verifyRequirements } from '../admission.mjs';
import { check, digest, fingerprint, master, masterLimits } from './content-source.mjs';
import { verifyReview } from './operation-plan.mjs';
import { catalogPath, verifyInstalledInputs, verifyWithdrawals } from './operation-sources.mjs';

const zero = '0'.repeat(64);
const limits = worldOperations['galaxy.assets/1'].fields;
const reserved = /(?:^|\/)(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|\/|$)/i;
const identity = stat => [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs,stat.nlink].join(':');
const approvalName = 'approval.json';
const publicName = 'player/requirements.json';

function directory(path) {
  const abs = resolve(path);
  check(lstatSync(abs).isDirectory() && realpathSync.native(abs) === abs,'Use a real directory with unambiguous spelling.');
  return abs;
}

function hashFile(root,path,maximum) {
  check(!reserved.test(path) && !path.includes('\\') && !path.includes('..') && !path.startsWith('/') &&
    path.split('/').every(p => p && !p.endsWith('.') && !p.includes(':')), 'Unsafe file identity.');
  const file = join(root,path);
  const before = lstatSync(file,{ bigint:true });
  check(before.isFile() && before.size > 0 && before.size <= maximum && before.nlink === 1n &&
    realpathSync.native(file) === file, 'A required file has an unexpected size, name or link.');
  const fd = openSync(file,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    check(identity(before) === identity(fstatSync(fd,{bigint:true})), 'File changed while opening.');
    const bytes = Number(before.size);
    const data = Buffer.allocUnsafe(Math.min(bytes,1024*1024));
    const hash = createHash('sha256');
    for (let offset = 0; offset < bytes;) {
      const count = readSync(fd,data,0,Math.min(data.length,bytes-offset),offset);
      check(count > 0, 'A file ended before its reported length.');
      hash.update(data.subarray(0,count));
      offset += count;
    }
    check(identity(before) === identity(fstatSync(fd,{bigint:true})) &&
      identity(before) === identity(lstatSync(file,{bigint:true})) && realpathSync.native(file) === file,
      'A required file changed while being read.');
    return {path,bytes,sha256:hash.digest('hex')};
  } finally { closeSync(fd); }
}

export function inspectMemberFiles(source,paths,proposed = new Map()) {
  const root = directory(source);
  let remaining = 8 * 1024**3;
  check(paths.length > 0 && paths.length <= 1024 && paths.length === new Set(paths).size,
    'Supply between 1 and 1024 distinct virtual names.');
  return paths.slice().sort().map(path => {
    check(typeof path === 'string' && path.length <= 259, 'Unsupported virtual file name.');
    readField(limits.members.element,path+':1:'+zero,'Member');
    const limit = Math.min(remaining,512*1024**2);
    const info = proposed.get(path) ?? hashFile(root,path,limit);
    check(info.path === path && info.bytes > 0 && info.bytes <= limit,'A player file is outside the release budget.');
    remaining -= info.bytes;
    return info;
  });
}

export function verifyApproval(envelope,key) {
  const { review,signature,requirements:approved } = exact(envelope,
    ['review','signature','requirements'],'Release approval');
  verifyReview({review,signature},key);
  const expected = requirements(review);
  if (expected) check(fingerprint(verifyRequirements(approved,key)) === fingerprint(expected),
    'The public player requirements belong to a different release.');
  else check(approved === null,'Unexpected player requirements.');
  return review;
}

function allowed(name) {
  return name === 'dsrc/'+catalogPath ||
    /^dsrc\/sku\.0\/sys\.server\/compiled\/game\/object\/tangible\/outpost\/op_[a-f0-9]{20}\/deco_[a-z][a-z0-9_]{0,34}\.tpf$/.test(name) ||
    /^dsrc\/sku\.0\/sys\.shared\/compiled\/game\/object\/tangible\/outpost\/op_[a-f0-9]{20}\/shared_deco_[a-z][a-z0-9_]{0,34}\.tpf$/.test(name) ||
    /^client\/string\/[a-z]{2}(?:_[a-z]{2})?\/[a-z][a-z0-9_]*\.stf$/.test(name) ||
    /^dsrc\/sku\.0\/sys\.(?:shared|server)\/compiled\/game\/(?:datatables\/(?:[a-z0-9_]+\/)*[a-z0-9_]+\.tab|object\/tangible\/furniture\/outpost\/[a-z0-9_]+\.tpf)$/.test(name);
}

function extraFiles(approval) {
  const files = new Map();
  if (approval.requirements) files.set(publicName,Buffer.from(stable(approval.requirements)));
  files.set(approvalName,Buffer.from(stable(approval)));
  return files;
}

function assertFiles(review) {
  check(Array.isArray(review.files) && review.files.length > 0 && review.files.length <= 513,
    'Unexpected source inventory.');
  const files = new Map();
  for (const row of review.files) {
    check(typeof row.path === 'string' && allowed(row.path) && !files.has(row.path) &&
      Number.isSafeInteger(row.bytes) && row.bytes > 0 && row.bytes <= 48*1024**2 && /^[a-f0-9]{64}$/.test(row.sha256),
      'Unexpected release output.');
    files.set(row.path,row);
  }
  check(files.has('dsrc/'+catalogPath),'An Outpost release needs its signed catalogue.');
  return files;
}

// Check generated sources at their final overlay locations. This does not
// inspect compiled artifacts or treat installed bytes as a live observation.
export function verifyInstalled(review,dsrc,client) {
  const roots = {dsrc:directory(dsrc),client:client ? directory(client) : null};
  const files = assertFiles(review);
  for (const [path,expected] of files) {
    const [role,...parts] = path.split('/');
    check(roots[role],'Supply --client for the installed string files in this release.');
    const info = hashFile(roots[role],parts.join('/'),expected.bytes);
    check(info.bytes === expected.bytes && info.sha256 === expected.sha256,
      'Installed source differs from the approval for '+path+'.');
  }
  return files.size + verifyInstalledInputs(review,roots,files);
}

export function verifyFolder(folder,review,approval,key) {
  const root = directory(folder);
  check(fingerprint(verifyApproval(approval,key)) === fingerprint(review), 'The approval changed.');
  const files = assertFiles(review);
  for (const [path,bytes] of extraFiles(approval))
    files.set(path,{path,bytes:bytes.length,sha256:digest(bytes)});
  const directories = new Set();
  for (const name of files.keys()) {
    let child = name;
    while (child.includes('/')) {
      child = child.slice(0,child.lastIndexOf('/'));
      directories.add(child);
    }
  }
  function visit(base) {
    const dir = opendirSync(join(root,base));
    try {
      for (let entry; (entry = dir.readSync());) {
        const path = base ? base+'/'+entry.name : entry.name;
        if (entry.isDirectory() && directories.delete(path)) {
          directory(join(root,path));
          visit(path);
          continue;
        }
        const expected = files.get(path);
        check(entry.isFile() && expected,'An unexpected file, link or directory is present.');
        const actual = hashFile(root,path,expected.bytes);
        check(actual.bytes === expected.bytes && actual.sha256 === expected.sha256,'Release bytes changed for '+path+'.');
        files.delete(path);
      }
    } finally { dir.closeSync(); }
  }
  visit('');
  check(files.size === 0 && directories.size === 0,'The release is incomplete.');
}

export function writeDirectory(folder,outputs,approval,key) {
  const review = verifyApproval(approval,key);
  const files = assertFiles(review);
  check(files.size === outputs.size,'The release file count changed.');
  for (const [name,data] of outputs) {
    const row = files.get(name);
    check(row?.bytes === data.length && row.sha256 === digest(data),'An output changed after approval.');
  }
  // The approval is written last. Never overwrite, merge into, remove or
  // reuse a failed directory. Verification also checks for unexpected files.
  const root = writeTree(folder,[...outputs,...extraFiles(approval)]);
  verifyFolder(root,review,approval,key);
}

export function writePackSource(folder,rows,masterBytes) {
  check(rows.length > 0 && rows.length <= 62 && rows.length % 2 === 0,'Unexpected template count.');
  const files = rows.map(({path,source})=>{
    const name = 'dsrc/'+path;
    check(allowed(name) && name.includes('/object/tangible/outpost/op_') && name.endsWith('.tpf') &&
      typeof source === 'string' && source.length > 0 && source.length <= 4096,'Unexpected draft template.');
    return [name,Buffer.from(source,'utf8')];
  });
  check(Buffer.isBuffer(masterBytes) && masterBytes.length > 0 && masterBytes.length <= masterLimits.bytes,
    'Unexpected item master draft size.');
  files.push(['dsrc/'+master,masterBytes]);
  const root = writeTree(folder,files);
  return files.map(([path,data])=>{
    const info = hashFile(root,path,data.length);
    check(info.bytes === data.length && info.sha256 === digest(data),'A source draft changed while saving.');
    return info;
  });
}

export function verifyExpanded(review,player,host,dsrc) {
  const result = {playerFilesChecked:0,hostFilesChecked:0,
    ...verifyWithdrawals(review.withdrawn,player,host,dsrc)};
  if (player && review.assets?.members?.length) {
    const expected = review.assets.members;
    const files = inspectMemberFiles(player,expected.map(m=>m.path));
    check(fingerprint(files) === fingerprint(expected),'Expanded player files differ from the approved requirements.');
    result.playerFilesChecked = files.length;
  }
  if (host && review.decorations?.compiledHost?.length) {
    const expected = review.decorations.compiledHost;
    const files = inspectMemberFiles(host,expected.map(m=>m.path));
    check(fingerprint(files) === fingerprint(expected),'Compiled item table, furniture or host registry differs from approval.');
    result.hostFilesChecked = files.length;
  }
  check(!player || result.playerFilesChecked || result.retiredPlayerItemsChecked,
    'The release has no mandatory player files or retired furniture.');
  check(!host || result.hostFilesChecked || result.retiredHostItemsChecked,
    'The release has no compiled decoration files or retired furniture.');
  return result;
}

function writeTree(folder,files) {
  mkdirSync(folder,{mode:0o700});
  const root = directory(folder);
  const made = new Set([root]);
  function create(dir) {
    if (!made.has(dir)) {
      create(dirname(dir));
      mkdirSync(dir,{mode:0o700});
      made.add(dir);
    }
    directory(dir);
  }
  for (const [name,data] of files) {
    const path = join(root,name);
    create(dirname(path));
    const fd = openSync(path,constants.O_CREAT|constants.O_WRONLY|constants.O_EXCL|(constants.O_NOFOLLOW ?? 0),0o600);
    try { writeFileSync(fd,data); fsyncSync(fd); }
    finally { closeSync(fd); }
  }
  return root;
}
