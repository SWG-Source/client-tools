// Operator workflow for installed, fixed Outpost interfaces. Every production
// output is new. The commands never install files, switch a server or run code
// from the supplied project, policy, client or server checkout.
import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { readPublicKey, readSigningKey } from '../host/sign.mjs';
import { enroll, signRequirements } from '../admission.mjs';
import { parseDefinition, projectSchema, roleSchema, roles } from '../../public/outpost/operations/contracts.mjs';
import { stable } from '../../public/outpost/model.mjs';
import { check, fingerprint, readBytes } from './content-source.mjs';
import { available, collectProjects, maintenanceForm, maxSignedBytes, operatorForm,
  migrationForm, proposedStrings, resolveRelease, retirementSet, signReview } from './operation-plan.mjs';
import { compileExtensions } from './operation-extensions.mjs';
import { verifyComponents, decisions } from './operation-feature-sources.mjs';
import { bindingCapabilities, connectionNote, declarationId, entryPoint, featureRoute, laneTitles, extensionSchema } from '../../public/outpost/operations/extensions.mjs';
import { installation, placementPlan } from './operation-install.mjs';
import { inspectPairSources, pairedSource } from './operation-pair.mjs';
import { assemble, readerDiff } from './operation-emit.mjs';
import { catalogPath, importPacks, inspectReaders, memberRoot, stringMembers } from './operation-sources.mjs';
import { inspectMemberFiles, verifyApproval, verifyFolder, verifyInstalled, verifyExpanded, writeDirectory, writePackSource } from './operation-files.mjs';

const help = `JAFFM Outpost · Galaxy projects
  node outpost/studio/operations.mjs COMMAND [OPTIONS]

  import-pack --dsrc DIR --client DIR --pack DECLARATION --credit NAME ...
              [--previous SIGNED --public-key PEM] --out NEW_DIRECTORY
                          Bind registered decorations and allocate both English string tables together.
  pin-packs --dsrc DIR --client DIR --pack DECLARATION ... --project FILE ... --bindings FILE
            --policy FILE --public-key PEM [--previous SIGNED] --out NEW_POLICY
                          Fill player file pins for these packs using the projected string tables.
  import-pair --paired DIR --receipt-sha256 SHA256 [--dsrc MERGED_DIR] --out NEW_DIRECTORY
                          Derive a project and an unsigned policy from a prepared ship kit.
  list                    List implemented operations and their destinations.
  describe --id ID        Field owners, schema, writer and required live observation.
  schema                  Author project schema. Add --out NEW_FILE to save.
  extension-schema        Private operator plan schema. Add --out NEW_FILE to save.
  inventory --dsrc DIR    Inspect the installed Java readers and feature paths without running them.
  features [--id MNNN]    List resolved cases or show one decision with its hosts and live check.
  extension-changes INPUTS --extensions PLAN --out NEW_FILE
                          Prepare exact revisions and migration fields for the intended set.
  members --client DIR (--path VIRTUAL_NAME ... | --paths LIST)   Hash unpacked player files.
          [--project FILE ... --bindings FILE --policy FILE --public-key PEM [--previous SIGNED]]
                          Use proposed STF bytes where this plan edits that file.
  validate --project FILE ...                   Check all creator inputs.
  bindings --project FILE ... --out NEW_FILE    Create the maintainer form.
  policy --project FILE ... --bindings FILE --public-key PEM [--previous SIGNED] --out NEW_FILE
  retirement --public-key PEM --previous SIGNED --out NEW_FILE    Prepare a full removal policy.\n  changes INPUTS --out NEW_FILE                 Prepare migration decisions.
  review INPUTS --out NEW_FILE                  Read sources and report an exact review digest.
  authorize INPUTS --expected SHA256 --private-key PEM --out NEW_FILE
  emit INPUTS --signed FILE --out NEW_DIRECTORY
  verify --signed FILE --public-key PEM [--folder EMITTED_DIRECTORY] [--dsrc INSTALLED_DIR] [--client DIR]
         [--player-root EXPANDED_DIR] [--host-files COMPILED_DIR]
         [--paired DIR --receipt-sha256 SHA256] [--native-source SRC]
  placement --signed FILE --public-key PEM --folder EMITTED_DIRECTORY --out NEW_FILE
  enroll --requirements FILE --public-key PEM --galaxy ID --sequence NUMBER --root SHA256
         --ip ADDRESS --port NUMBER [--connection-ip ADDRESS] --out NEW_FILE

INPUTS   --project FILE ... --bindings FILE --policy FILE --public-key PEM
         --dsrc DIR [--client DIR] [--previous SIGNED] [--pack DECLARATION ... --host-files COMPILED_DIR] [--paired DIR --receipt-sha256 SHA256]\n   OR    --retire-all --previous SIGNED --policy FILE --public-key PEM --dsrc DIR [--client DIR]

Optional for review, authorize, emit and extension-changes
         --extensions PRIVATE_PLAN [--native-source PATCHED_SERVER_SRC]
Use the complete extension set when the signed predecessor has active features.
For the native bridges listed in Extensions.md, supply --native-source and verify with --dsrc and --native-source.

Repeat --project, --pack or --path for each input. After the first release, provide
the previous signed file. Use a private, existing parent for new outputs.
Keep all review, policy, enrollment and server data outside public directories.
See docs/outpost/Operations.md for the release and rollback procedure.`;
const inputs = 'project? bindings? policy public-key dsrc client? previous? pack? host-files? paired? receipt-sha256? retire-all?';
const featureInputs = inputs+' extensions? native-source?';
const flags = {
  'import-pack':'dsrc client pack credit previous? public-key? out',
  'pin-packs':'dsrc client pack project bindings policy public-key previous? out',
  'import-pair':'paired receipt-sha256 dsrc? out',
  'extension-schema':'out?', features:'id? out?', list:'out?', describe:'id out?', schema:'out?', inventory:'dsrc out?', members:'client path? paths? project? bindings? policy? public-key? previous? out?',
  validate:'project out?', bindings:'project out', policy:'project bindings public-key previous? out',
  retirement:'public-key previous out', changes:inputs+' out', 'extension-changes':featureInputs+' out',
  review:featureInputs+' out', authorize:featureInputs+' expected private-key out',
  placement:'signed public-key folder out', emit:featureInputs+' signed out', verify:'signed public-key folder? dsrc? native-source? client? player-root? host-files? paired? receipt-sha256? out?',
  enroll:'requirements public-key galaxy sequence root ip port connection-ip? out'
};
const web = resolve(import.meta.dirname,'../..');
const encode = value => Buffer.from(stable(value),'utf8');

function options(command,args) {
  check(Object.hasOwn(flags,command),'Unknown command. Use --help to see available commands.');
  const names = flags[command].split(' ');
  const {values} = parseArgs({args,options:Object.fromEntries(names.map(n =>
    [n.replace('?',''),{type:n === 'retire-all?' ? 'boolean' : 'string',multiple:true}]))});
  const opt = {};
  for (const raw of names) {
    const name = raw.replace('?',''), items = values[name];
    if (!items && raw.endsWith('?')) continue;
    if (name === 'retire-all') {
      check(items.length === 1 && items[0] === true,'Supply --retire-all once.');
      opt.retire = true;
      continue;
    }
    check(items?.length && items.every(x => x.trim() && !x.includes('\0')), 'Missing --'+name+'.');
    if (['project','path','pack','credit'].includes(name)) {
      const max = name === 'path' ? 1024 : name === 'project' ? 64 : 32;
      check(items.length <= max && (name === 'credit' || new Set(items).size === items.length),
        'Check the number of --'+name+' values and remove any duplicate files.');
      opt[name] = items;
    } else {
      check(items.length === 1,'Supply --'+name+' once.');
      opt[name] = items[0];
    }
  }
  if (names.includes('retire-all?')) {
    check(Boolean(opt.pack) === Boolean(opt['host-files']),
      'Supply the expanded --host-files tree with --pack for source approvals.');
    if (opt.retire) check(opt.previous && !opt.project && !opt.bindings,
      'Use --retire-all only with --previous and without projects or bindings.');
    else check(opt.project && opt.bindings,'Supply --project and --bindings for the complete proposed release.');
  }
  check(Boolean(opt.paired) === Boolean(opt['receipt-sha256']), 'Supply both --paired and --receipt-sha256.');
  check(!opt.retire || (!opt.paired && !opt.pack),'Retirement cannot add a ship or decoration pack.');
  if (command === 'members')
    check(Boolean(opt.path) !== Boolean(opt.paths),'Choose individual --path names or a --paths JSON list.');
  if (command === 'import-pack')
    check(Boolean(opt.previous) === Boolean(opt['public-key']),'Supply both --previous and --public-key for an upgrade.');
  if (command === 'verify') check((!opt.client && !opt.paired && !opt['native-source']) || opt.dsrc,
    'Verify the installed client and ship sources together with --dsrc.');
  return opt;
}

function read(file,label,limit = maxSignedBytes) {
  const contents = readBytes(resolve(file),limit,label);
  return parseDefinition(new TextDecoder('utf-8',{fatal:true}).decode(contents));
}

function projects(opt) {
  let left = 8 * 1024 * 1024;
  return opt.project.map((file,i) => {
    const data = readBytes(resolve(file),Math.min(left,maxSignedBytes),'Project '+(i+1));
    left -= data.length;
    return parseDefinition(new TextDecoder('utf-8',{fatal:true}).decode(data));
  });
}

function declarations(opt) {
  return (opt.pack ?? []).map((file,i) => {
    const row = read(file,'Pack declaration '+(i+1),128*1024);
    check(encode(row).length <= 65536,'Keep each decoration declaration within 64 KiB.');
    return row;
  });
}

function outside(name,opt) {
  const path = resolve(name);
  const parent = dirname(path);
  check(parent !== path && realpathSync.native(parent) === parent && lstatSync(parent).isDirectory(),
    'Choose a new destination in an existing directory without links.');
  for (const base of [web,opt.dsrc,opt.client,opt.folder,opt.paired,opt['player-root'],opt['host-files'],opt['native-source']].filter(Boolean)) {
    const part = relative(realpathSync.native(base),path);
    check(isAbsolute(part) || part === '..' || part.startsWith('..'+sep),'Keep new release outputs outside the input trees.');
  }
  return path;
}

function writeNew(file,bytes) {
  const fd = openSync(file,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|(constants.O_NOFOLLOW ?? 0),0o600);
  try {
    writeFileSync(fd,bytes);
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

function output(opt,document,compact = false) {
  const text = compact ? encode(document) : Buffer.from(JSON.stringify(document,null,2)+'\n');
  if (!opt.out) return process.stdout.write(text);
  if (compact) check(text.length <= maxSignedBytes,'Document too large. Split the release into smaller projects.');
  writeNew(outside(opt.out,opt),text);
  console.log('Saved',basename(opt.out),'·',text.length,'bytes');
}

function describe(def) {
  check(def,'Unknown interface. Run list for exact capability IDs.');
  const {capability,title,detail,method,destination,diagnostic,remedy,evidence} = def;
  return {capability,title,detail,destination,method,diagnostic,remedy,evidence,installation:def.feature ?
      {guide:'Extensions.md',feature:def.feature,family:def.family,stage:'extension-owned'} : installation(capability),
    fields:Object.fromEntries(roles.map(role => [role,roleSchema(def,role)])),
    live:def.groups.live };
}

function releaseInputs(opt) {
  const key = readPublicKey(opt['public-key']);
  const previous = opt.previous && verifyApproval(read(opt.previous,'Previous signed release'),key);
  if (opt.retire) return {key,previous,retire:true,maintenance:maintenanceForm(retirementSet(previous)),
    policy:read(opt.policy,'Retirement policy'),documents:[],dsrc:opt.dsrc,client:opt.client};
  return { key, previous, maintenance:read(opt.bindings,'Maintainer bindings'), policy:read(opt.policy,'Operator policy'),
    documents:projects(opt),dsrc:opt.dsrc,client:opt.client };
}

async function rebuild(opt,expected) {
  const supply = releaseInputs(opt);
  const plan = await assemble({...supply,extensions:opt.extensions && read(opt.extensions,'Private extension plan'),
    nativeSource:opt['native-source'],packs:declarations(opt),host:opt['host-files'],paired:opt.paired,receipt:opt['receipt-sha256']});
  if (expected) check(fingerprint(plan.review) === expected,
    'Source, release inputs or approval have changed. Review the new plan before proceeding.');
  return { ...plan,key:supply.key };
}

function pinPackFiles(opt) {
  const supply = releaseInputs(opt);
  const {documents,maintenance,policy,previous} = supply;
  const packs = declarations(opt);
  const authors = new Map(documents.map(p=>[p.project,p.credit]));
  const {files:drafts} = importPacks(opt.dsrc,opt.client,packs,packs.map(p=>authors.get(p.project)),previous);
  const projected = stringMembers(opt.client,proposedStrings(supply));
  for (const {project} of packs) {
    const label = 'pack-'+project;
    const doc = documents.find(d=>d.project === project);
    check(doc && fingerprint(doc) === fingerprint(drafts.get(label+'.project.json')),
      'Retain the imported project for '+project+' without local changes.');
    const id = project+'.files';
    const values = policy.entries[id];
    const members = inspectMemberFiles(opt.client,drafts.get(label+'.paths.json'),projected);
    const pins = {galaxyId:policy.galaxy,releaseId:policy.release,sequence:policy.sequence,
      members:members.map(m=>[m.path,m.bytes,m.sha256].join(':')),requiredRootSha256:memberRoot(members)};
    for (const [name,pin] of Object.entries(pins)) {
      check(values[name] === null || stable(values[name]) === stable(pin),
        'Review the previous '+name+' for '+id+'. Clear the field to null to replace it.');
      values[name] = pin;
    }
  }
  const generated = drafts.get('policy.draft.json');
  for (const [id,entry] of Object.entries(generated.entries)) {
    check(stable(maintenance.entries[id]) === stable(drafts.get('bindings.json').entries[id]),
      'Retain the source bindings for '+id+'.');
    if (!id.endsWith('.files')) check(stable(policy.entries[id]) === stable(entry),
      'Retain the template, item and string assignments for '+id+'.');
  }
  return policy;
}

function enrollment(opt) {
  for (const field of ['port','sequence'])
    check(/^[1-9][0-9]*$/.test(opt[field]) && Number.isSafeInteger(Number(opt[field])),'Use an exact positive --'+field+'.');
  const key = readPublicKey(opt['public-key']);
  return enroll(read(opt.requirements,'Signed player requirements'),key,{
    galaxy:opt.galaxy,sequence:Number(opt.sequence),rootSha256:opt.root,ip:opt.ip,
    port:Number(opt.port),connectionIp:opt['connection-ip'] ?? null
  });
}

async function main([command,...args]) {
  if (command === undefined || command === '--help' || command === 'help') return console.log(help);
  const opt = options(command,args);
  if (command === 'pin-packs') return output(opt,pinPackFiles(opt));
  if (command === 'import-pack') {
    const folder = outside(opt.out,opt);
    const previous = opt.previous && verifyApproval(read(opt.previous,'Previous signed release'),
      readPublicKey(opt['public-key']));
    const {files:drafts,masterBytes} = importPacks(opt.dsrc,opt.client,declarations(opt),opt.credit,previous);
    mkdirSync(folder,{mode:0o700});
    const inventory = drafts.get('inventory.json');
    inventory.compile = writePackSource(resolve(folder,'build-source'),inventory.compile,masterBytes);
    for (const [name,doc] of drafts) {
      check(/^[a-z][a-z0-9.-]+\.json$/.test(name) && !name.includes('..'),'Unexpected output name.');
      writeNew(resolve(folder,name),Buffer.from(JSON.stringify(doc,null,2)+'\n'));
    }
    console.log('Wrote unsigned projects, bindings, template and master sources, file lists and inventory to',basename(folder));
    return;
  }
  if (command === 'import-pair') {
    const { importPair } = await import('./operation-kit.mjs');
    const folder = outside(opt.out,opt);
    const files = await importPair(opt.paired,opt['receipt-sha256']);
    if (opt.dsrc) {
      const inventory = inspectPairSources(files,resolve(opt.paired),opt['receipt-sha256'],opt.dsrc);
      files.set('host-source.json',Buffer.from(JSON.stringify(inventory,null,2)+'\n'));
    }
    mkdirSync(folder,{mode:0o700});
    for (const [path,bytes] of files) writeNew(resolve(folder,path),bytes);
    console.log('Created a ship project and unsigned drafts. Review the operator choices in',basename(folder));
    return;
  }
  if (command === 'extension-schema') return output(opt,extensionSchema(decisions));
  if (command === 'schema') return output(opt,projectSchema(available));
  if (command === 'list') return output(opt,[...available.values()].map(({capability,title,method,destination}) =>
    ({ capability,title,method,destination })));
  if (command === 'describe') return output(opt,describe(available.get(opt.id)));
  if (command === 'features') {
    if (opt.id) {
      const row = decisions.get(opt.id);
      check(row,'Unknown extension. Choose a case from features.');
      return output(opt,{...row,guide:laneTitles[row.resolution.lane]+'.md',entryPoint:entryPoint(row.id),
        declaration:declarationId(row.id),bindings:bindingCapabilities(row),connectionNote:connectionNote(row.id),
        hosts:featureRoute(row.id),gameplay:'unverified'});
    }
    return output(opt,[...decisions.values()].map(row=>{
      const {id,name,review,resolution}=row;
      return {id,name,entryPoint:entryPoint(id),owner:review.owner,declaration:declarationId(id),
        bindings:bindingCapabilities(row),connectionNote:connectionNote(id),lane:resolution.lane,methods:resolution.methods.length};
    }));
  }
  if (command === 'inventory') {
    const result = inspectReaders(available,opt.dsrc);
    if (result.methods.some(m => !m.declared || !m.binding) || result.features.some(f=>f.missing.length))
      process.exitCode = 2;
    return output(opt,result);
  }
  if (command === 'members') {
    const paths = opt.paths ? read(opt.paths,'Required player file list',512*1024) : opt.path;
    check(Array.isArray(paths) && paths.every(p=>typeof p === 'string'),'Use a JSON array of virtual file names.');
    let projected;
    if (opt.project || opt.bindings || opt.policy || opt['public-key'] || opt.previous) {
      check(opt.project && opt.bindings && opt.policy && opt['public-key'],
        'Supply all projects, bindings, draft policy and public key to calculate the proposed string files.');
      projected = stringMembers(opt.client,proposedStrings(releaseInputs(opt)));
      check(projected.size,'Select a project that supplies localized text.');
    }
    const members = inspectMemberFiles(opt.client,paths,projected);
    return output(opt,{members:members.map(m => [m.path,m.bytes,m.sha256].join(':')),requiredRootSha256:memberRoot(members)});
  }
  if (['bindings','policy','validate'].includes(command)) {
    const set = collectProjects(projects(opt));
    if (command === 'bindings') return output(opt,maintenanceForm(set));
    if (command === 'validate') return output(opt,{projects:set.projects,definitions:set.entries.size,stage:'author'});
    const key = readPublicKey(opt['public-key']);
    const previous = opt.previous && verifyApproval(read(opt.previous,'Previous signed release'),key);
    return output(opt,operatorForm(set,read(opt.bindings,'Maintainer bindings'),previous));
  }
  if (command === 'retirement') {
    const previous = verifyApproval(read(opt.previous,'Previous signed release'),readPublicKey(opt['public-key']));
    const set = retirementSet(previous);
    const policy = operatorForm(set,maintenanceForm(set),previous);
    policy.changes = Object.fromEntries(previous.entries.map(row =>
      [row.id,{before:row.fingerprint,migration:null,rollback:null}]));
    return output(opt,policy);
  }
  if (command === 'enroll') return output(opt,enrollment(opt),true);
  if (command === 'verify' || command === 'placement') {
    const key = readPublicKey(opt['public-key']);
    const approval = read(opt.signed,'Approval');
    const review = verifyApproval(approval,key);
    if (opt.folder) verifyFolder(opt.folder,review,approval,key);
    let installedFilesChecked = 0, componentFilesChecked = 0;
    if (opt.dsrc) {
      const pair = await pairedSource(review,opt.paired,opt['receipt-sha256'],opt.dsrc);
      check(fingerprint(pair) === fingerprint(review.pair ?? null),
        'The installed ship kit or its Java sources differ from the reviewed host package.');
      componentFilesChecked = verifyComponents(review,opt['native-source']);
      const installed = inspectReaders(available,opt.dsrc);
      const drift = readerDiff(review.readers,installed.inventory);
      check(!drift.length,'The installed server readers differ from approval. Review '+drift.map(r => r.path).join(', ')+'.');
      installedFilesChecked = installed.inventory.filter(row => row.path !== catalogPath).length
        + verifyInstalled(review,opt.dsrc,opt.client);
    }
    if (command === 'placement') return output(opt,placementPlan(review));
    const expanded = verifyExpanded(review,opt['player-root'],opt['host-files'],opt.dsrc);
    return output(opt,{galaxy:review.galaxy,sequence:review.sequence,rootSha256:review.rootSha256,...expanded,
      reviewSha256:fingerprint(review),sourceFilesChecked:opt.folder ? review.files.length : 0,
      installedFilesChecked,componentFilesChecked,extensions:review.extensions?.entries.length ?? 0,withdrawn:review.withdrawn ?? null,
      pairedReceipt:review.pair?.receiptSha256 ?? null,
      pairedSourcesChecked:Boolean(review.pair && opt.dsrc),
      stage:opt.dsrc ? 'verified-installed-sources' : opt.folder ? 'verified-source-files' :
        opt['player-root'] || opt['host-files'] ? 'verified-expanded-files' : 'verified-signature'});
  }
  if (command === 'changes' || command === 'extension-changes') {
    const args = releaseInputs(opt);
    const set = args.retire ? retirementSet(args.previous) : collectProjects(args.documents);
    const readers = inspectReaders(available,args.dsrc);
    if (command === 'extension-changes') {
      const program = resolveRelease(set,args.maintenance,args.policy,args.previous,readers);
      const draft = opt.extensions && read(opt.extensions,'Private extension plan');
      return output(opt,compileExtensions(program,readers,draft,args.previous,opt['native-source'],true));
    }
    return output(opt,migrationForm(set,args.maintenance,args.policy,args.previous,readers));
  }
  if (command === 'review') {
    const { review } = await rebuild(opt);
    const sha = fingerprint(review);
    await rebuild(opt,sha);
    output(opt,review,true);
    console.log('Review SHA-256',sha);
    console.log('Release root',review.rootSha256);
    if (review.extensions) console.log('Extensions',review.extensions.entries.length,'· changes',review.extensions.migrations.length);
    if (review.readerChanges.length) console.log('Changed server sources',review.readerChanges.length);
    if (opt.retire) console.log('All entries retired',review.migrations.length);
    console.log('Operations',review.entries.length,'· source files',review.files.length,'· sequence',review.sequence);
    return;
  }
  if (command === 'authorize') {
    check(/^[a-f0-9]{64}$/.test(opt.expected),'Provide the exact review SHA-256.');
    const { review,key } = await rebuild(opt,opt.expected);
    const privateKey = readSigningKey(opt['private-key']);
    const envelope = signReview(review,privateKey,opt.expected);
    const approval = {...envelope,requirements:signRequirements(review,privateKey)};
    verifyApproval(approval,key);
    await rebuild(opt,opt.expected);
    return output(opt,approval,true);
  }
  const key = readPublicKey(opt['public-key']);
  const approval = read(opt.signed,'Approval');
  const review = verifyApproval(approval,key);
  const pin = fingerprint(review);
  const { outputs } = await rebuild(opt,pin);
  await rebuild(opt,pin);
  const folder = outside(opt.out,opt);
  writeDirectory(folder,outputs,approval,key);
  console.log('Verified source release',review.galaxy,review.sequence,review.rootSha256);
}

try { await main(process.argv.slice(2)); }
catch (error) {
  if (error.code === 'EEXIST') console.error('Use a new destination. Existing files are never replaced.');
  else if (error.code?.startsWith('E')) console.error('Cannot access a release file or its parent directory.',error.code);
  else console.error(error.message);
  process.exitCode = 1;
}
