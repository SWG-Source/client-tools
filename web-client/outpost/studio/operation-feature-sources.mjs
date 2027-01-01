// Installed-source inventory only. Never execute the client, dsrc or native
// checkout when discovering a binding or preparing a release.
import { lstatSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import guide from '../../public/outpost/resources/interfaces.json' with { type:'json' };
import { entryPoint, featureIndex, featureRoute, laneTitles } from '../../public/outpost/operations/extensions.mjs';
import { check, compare, digest, fingerprint, readBytes } from './content-source.mjs';
import { server } from './pack-source.mjs';

export const decisions = featureIndex(guide);
export const scriptFile = name => server+'script/'+name.replaceAll('.','/')+'.java';
const library = name => scriptFile('library.'+name);
const shared = library('outpost_extension');
const excluded = library('outpost_catalogue');
const actions = 'systems.combat.combat_actions';
const designer = 'systems.image_designer.player_image_designer';
const consultation = 'systems.image_designer.image_designer_response';
const combat = 'systems.combat.combat_base';
const factory = 'structure.manufacture.manufacture';
const survey = 'item.survey_tool.survey_tool_script';
const chronicle = 'library.pgc_quests';
const station = 'systems.beast.base_incubator';
const mission = 'systems.missions.dynamic.mission_bounty';
const hunters = ['library.bounty_hunter','systems.missions.dynamic.bounty_probot','systems.missions.dynamic.bounty_probe_droid'];
const incubator = 'library.incubator';
const hatch = 'systems.beast.beast_egg';
const beast = 'library.beast_lib';
const loader = 'script_class_loader';
const baseClass = 'base_class';
const building = 'player.player_building';
export const extraStockFiles = [actions,designer,consultation,combat,factory,survey,chronicle,station,incubator,hatch,beast,loader,mission,baseClass,building,...hunters].map(scriptFile);

const markers = {
  M272:[[chronicle,'getQuestPlayer(obj_id questHolocron)'],[chronicle,'PCG_QUEST_COMPLETE_OBJVAR']],
  M420:[['outpost.motion.flight','outpostFoils(']],
  M431:[['outpost.motion.cannon','outpostCannonFrame('],['outpost.motion.cannon','outpostCannonFired('],
    ['outpost.motion.cannon','outpostCannonSweep('],[baseClass,'native boolean outpostCannonStation(']],
  M432:[['outpost.motion.seeker','outpostSeekerSlot('],['outpost.motion.seeker','outpostSeekerBegin('],
    ['outpost.motion.seeker','outpostSeekerSteer('],['outpost.motion.seeker','outpostSeekerSample('],['outpost.motion.seeker','outpostSeekerRetire(']],
  M433:[['outpost.motion.flight','outpostTurnRate(']],
  M434:[['outpost.personal.wingman','OnObjectMenuSelect('],[baseClass,'native long[] outpostWingPair(']],
  M442:[['outpost.motion.flak','outpostFlakWatch('],['outpost.motion.flak','outpostFlakContact('],
    ['outpost.motion.flak','outpostFlakResolve('],['outpost.motion.flak','outpostFlakRemoved('],
    [baseClass,'native boolean outpostFlakGuard(']],
  M480:[['outpost.world.geography_habitat','inspectHabitat('],[baseClass,'native String[] outpostHabitat(']],
  M059:[[designer,'outpost_social_salon.beginSalon('],[consultation,'outpost_social_salon.observeSalon('],
    [consultation,'outpost_social_salon.finalizeSalon('],[consultation,'outpost_social_salon.endSalon(']],
  M178:[[factory,'hasObjVar(station, "outpost.social.factory.entry")'],[factory,'boolean reserved = factoryQueue(self);'],
    [factory,'if (factoryQueue(station)) return false;'],['outpost.systems.social_board','outpostFactoryGate('],
    ['library.outpost_social_screen','outpost_social_factory.transition(']],
  M109:[[actions,'outpost.personal.ground.of_rally_point_off'],[actions,'outpost.personal.ground.of_rally_point_def'],
    [actions,'outpost_personal_target.rally('],
    [baseClass,'native float outpostGroundHeight(long actor, location where, float tolerance);']],
  M095:[[baseClass,'native boolean outpostFitSingleSlot(long wearer, long item, String slot, int cap);']],
  M186:[['outpost.personal.bazaar','OnQueryAuctions(']],
  M210:[[building,'outpost_personal_room.beforeNative('],[building,'outpost_personal_room.afterNative(']],
  M108:[[combat,'outpost_personal_target.parried(']],
  M133:[[station,'outpost_personal_incubator.reserve('],[station,'outpost_personal_incubator.finished('],
    [station,'outpost_personal_incubator.submitted('],[incubator,'outpost_personal_incubator.resume('],
    [incubator,'outpost_personal_incubator.cleansed(']],
  M134:[[station,'outpost_ledger_incubation.capture('],[station,'outpost_ledger_incubation.advance('],
    [station,'outpost_ledger_incubation.release('],[station,'outpost_ledger_incubation.departed('],
    [incubator,'outpost_ledger_incubation.convert('],[incubator,'outpost_ledger_incubation.created('],
    [beast,'outpost_ledger_incubation.enrolled('],[hatch,'outpost_ledger_incubation.hatch(']],
  M275:[[chronicle,'outpost_social_disclosure.finished(']],
  M148:[...hunters.map(name => [name,'outpost_personal_probe.launch(']),
    [mission,'outpost_personal_probe.active('],[mission,'outpost_personal_probe.notifyLoss('],
    [mission,'outpost_personal_probe.accepted('],[mission,'outpost_personal_probe.received('],
    [mission,'outpost_personal_probe.end('],[mission,'outpost_personal_probe.watch(']],
  M155:[[survey,'"outpostMeasuredAt"']],
  M490:[[survey,'"outpostOrigin"']]
};

const targetFile = 'engine/server/library/serverGame/src/shared/object/CreatureObject.cpp';
const targetSha256 = '523060bb9d31647ac92345135fdcb7412613509cefbc1118896ed0284c015b2d';
const serverRoot = 'engine/server/library/';
const fitInputs = [
  [targetFile,'a4223befbe3c4c559667849f366e6a2d3fa6df2761c2353f7247b715b0e4c927'],
  [serverRoot+'serverGame/src/shared/object/ServerObject.cpp','bf1d91df9cb28967aec54d73c91b40d5ad4bd40f1625fa72b4baecfab7fd91b2'],
  [serverRoot+'serverGame/src/shared/object/TangibleObject.cpp','28a14599e03512b790a988b6e02567839f59b5ded0f04b85f8ab4b6bfc193415'],
  [serverRoot+'serverScript/src/shared/ScriptMethodsContainers.cpp','cfdc33f21c99a2dc4d1ec1eec3dbb436da95284557402f6aa9e8b139c2c7a7c7']
];
const clearanceInput = [serverRoot+'serverScript/src/shared/ScriptMethodsTerrain.cpp',
  '972ade140703b22e4298614192fba876d63b134c8068d1fcbba934022376e4aa'];
// The shared movement, collision, guidance and observation owners link
// together. Review the complete source group and its build file once.
const flightFeatures = ['M420','M431','M432','M433','M434','M442'];
const flightInputs = [
  [serverRoot+'serverGame/src/CMakeLists.txt',
    'b5a3b6b150a4091459d774391cad14bf03364b5e6df531ae6e70cbb7938233cd'],
  [serverRoot+'serverGame/src/shared/controller/AiShipController.cpp',
    '61bf11ca9e9041104c5582b3a6d1d5a245eb4702c7e86d12b1e623ca9d08213d'],
  [serverRoot+'serverGame/src/shared/controller/PlayerShipController.cpp',
    '58ed6f3a28e2ad60dcea1e5203fe4773434a2d669d0ee0002944e3bf110e2877'],
  [serverRoot+'serverGame/src/shared/controller/PlayerShipController.h',
    '023ddca9ce013e688a8bda61d3c0314046ff25f838223aae317ee8a9bcbe4d1c'],
  [serverRoot+'serverGame/src/shared/controller/ShipController.cpp',
    '45dbf1c9f0bddba740b0f0e179f5715b20534de58d075fad3ea74de3469d0127'],
  [serverRoot+'serverGame/src/shared/core/ServerWorld.cpp',
    'bb14c1183cd5d67048de89c4900b05199e9cc67d5915eb7630607507caa934f4'],
  [serverRoot+'serverGame/src/shared/object/CreatureObject.cpp',
    'a4223befbe3c4c559667849f366e6a2d3fa6df2761c2353f7247b715b0e4c927'],
  [serverRoot+'serverGame/src/shared/object/OutpostFlightState.h',
    '438157733b99f82e658d0296be290f0848e60df5ad5bc47925471b07721eafbf'],
  [serverRoot+'serverGame/src/shared/object/ServerObject.cpp',
    'bf1d91df9cb28967aec54d73c91b40d5ad4bd40f1625fa72b4baecfab7fd91b2'],
  [serverRoot+'serverGame/src/shared/object/ShipObject.cpp',
    'cfe5fcaf8851f1376f137c608b860c92391c8e6e9cef42d6bffc345f42021300'],
  [serverRoot+'serverGame/src/shared/object/ShipObject.h',
    '826ed612a8a5c975d349d59c3ededf84a5d7ccd0dc3cb6fcf9f412f831e0083e'],
  [serverRoot+'serverGame/src/shared/object/ShipObject_Components.cpp',
    '17cf55f3a57dc24853cd5a3d219dd805f0977817641ce6685cde9c9d7a85c483'],
  [serverRoot+'serverGame/src/shared/object/TangibleObject.cpp',
    '28a14599e03512b790a988b6e02567839f59b5ded0f04b85f8ab4b6bfc193415'],
  [serverRoot+'serverGame/src/shared/space/Missile.cpp',
    'b86c54740eac00069ec58ebdc6f81cd1c3003505394ec645c64e010c1327d353'],
  [serverRoot+'serverGame/src/shared/space/Missile.h',
    'd72018973799aee1c74bb1ae659581f82d3d6c7ce95dff144b371fb056ac8a55'],
  [serverRoot+'serverGame/src/shared/space/MissileManager.cpp',
    '6e1572302884f8d608b77d28fdf531e11dfc7c42ee17f4875be729ab5d96e224'],
  [serverRoot+'serverGame/src/shared/space/MissileManager.h',
    '5e71159c218b4a56d388f2be43d2fb5f85fb21b4fcd5183965eee2c3058821be'],
  [serverRoot+'serverGame/src/shared/space/OutpostFlightFeed.cpp',
    '243269187dc66fb9e4c092dc4592c71af27b851c42aed716b124a752352036a3'],
  [serverRoot+'serverGame/src/shared/space/OutpostFlightFeed.h',
    '4995ce961c67f483d3c2186876d9921b245a48697fef8193963b98353f657487'],
  [serverRoot+'serverGame/src/shared/space/OutpostRound.h',
    '476a40a1c30c40f81031d28eded9702b16c00771f318a538affc5b815ce138ab'],
  [serverRoot+'serverGame/src/shared/space/ProjectileManager.cpp',
    '83eb488e93844ed6b619181d0f3b321e6db2d0c6efc04c0d99cc596a73c62841'],
  [serverRoot+'serverScript/src/shared/ScriptMethodsShip.cpp',
    '850415887020acfda016de9a67f025e945b9fb5b5f548576cc2c5dd4d21d912c']
];
const flightClient = [
  ['native/patches/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiAllTargetsSpace.cpp',
    '67adfb48cbfc95e891c55aea5f2e2ae83e02d75ff47d53478c21cf0a3c3561de'],
  ['native/source/engine/client/library/clientGame/include/public/clientGame/OutpostCannonCue.h',
    '90f2f4eb201255f5adbf7395a672b3edc66fcfce98b734dde6e27e139f280b81'],
  ['native/source/engine/client/library/clientGame/include/public/clientGame/OutpostMissileFlight.h',
    'c98e1a65c490e64893418e8e18d5be2f4b0b9a08e016cd7b8ee5552c05547e03'],
  ['native/source/engine/client/library/clientGame/src/shared/controller/PlayerShipController.cpp',
    'de5d7404a86319b8ca0dd00f3ac63028b63d837040b5211f00c6021bfa4f322a'],
  ['native/source/engine/client/library/clientGame/src/shared/controller/PlayerShipController.h',
    'e7a019d80b86514cff6bba484758b33aae18b2058aabb1863dd81e85d81cbd76'],
  ['native/source/engine/client/library/clientGame/src/shared/object/Missile.cpp',
    '54db0f4a6b1e0ab8a0dfc0a0a5a924cd53d7faeca2d1e2a4773dc816082a066b'],
  ['native/source/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp',
    '94d01493c59730ecca34e18b47c9940bbe8c1cbec2d60a5a8a200c2d5938080b'],
  ['native/source/engine/client/library/clientGame/src/shared/scene/OutpostCannonCue.h',
    '4460c8db3e1ccc00e00b301614928f5a4e2c48278efab470aa5f1e23d829b32d'],
  ['native/source/engine/client/library/clientGame/src/shared/scene/OutpostMissileFlight.h',
    'e8723d6492765efa69b4c6a0b6ba5c60df6a81c57ea5c73640b93060b7bf4799'],
  ['native/source/engine/shared/library/sharedGame/src/shared/dynamics/ShipDynamicsModel.cpp',
    '020a4306eca20197fbad7e74761e15038c85bd939ba160e0e818983b5cf6b196'],
  ['native/source/engine/shared/library/sharedGame/src/shared/dynamics/ShipDynamicsModel.h',
    'fa56c598a2cb74d24b47b19c15cb062f8d5d6d5eabf40feb0e896fdb851b44c6'],
  ['native/source/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiHudSpace.cpp',
    '7b6850edf1f33240bf4a8900e87ebf1ead6e8997bb1b70d2c1533a1e875ad346']
];
export const requiresFlightSource = id => flightFeatures.includes(id);
const pilotDisplay = id => requiresFlightSource(id) && id !== 'M434';
const nativeInputs = new Map([
  ...flightFeatures.map(id=>[id,flightInputs]),
  ['M178',[
    [serverRoot+'serverGame/src/shared/object/ManufactureInstallationObject.cpp',
      '709abcffba6ebeea7f6e4580369bd4c75a6b1aa596f4b577be0fcbc2e4b09617'],
    [serverRoot+'serverGame/src/shared/object/ManufactureInstallationObject.h',
      '719798d7cbdfcf312eeb222f42bbebda55ad73b079ba835e343994be85f18a97']]],
  ['M059',[[serverRoot+'serverGame/src/shared/controller/PlayerCreatureController.cpp',
    '94ec5790c6a801a4e124faf5902175733ee2d0973d498d9c3e292877f254f683']]],
  ...['M109','M210','M218','M377','M403','M405','M424','M466','M476','M477','M478','M480',
    'M483','M492','M495','M496','M498','M500','clearance'].map(id=>[id,[clearanceInput]])
]);
const clearing = new Set(['galaxy.world/1','galaxy.terrain/1','galaxy.transit/1','galaxy.vehicle/1']);

// Releases prepared before the geometry bridge have no such library. Keep
// verification of their historical approval separate from a new installation.
export function requiredIds(entries,features,readers) {
  const active = new Set(features);
  if (entries.some(e=>clearing.has(e.capability)) && readers?.some(r=>r.path===library('outpost_clearance')))
    active.add('clearance');
  return active;
}

const webRoot = resolve(import.meta.dirname,'../..');
const webSources = [
  'clientGame/include/public/clientGame/OutpostLookout.h',
  'clientGame/src/shared/camera/FreeChaseCamera.cpp',
  'clientGame/src/shared/camera/FreeChaseCamera.h',
  'clientUserInterface/src/shared/core/CuiDataDrivenPageManager.cpp'
].map(path=>'native/source/engine/client/library/'+path);

function source(root, path, maximum) {
  const file = join(root,path);
  check(realpathSync.native(file) === file,'Use the original source without linked folders for '+path+'.');
  const data = readBytes(file,maximum,path);
  return {path,sha256:digest(data),bytes:data.length};
}

// M108 requires both C++ setters. A look-at comparison at redemption would
// allow a switch away and back. Never infer availability from a Java build.
export function requiredComponents(features, nativeSource) {
  const components = {};
  const active = [...features].filter(id=>nativeInputs.has(id));
  if (features.has('M095') || features.has('M108') || active.length) {
    check(nativeSource,'Supply --native-source pointing at the patched server src directory for '+
      [...features].filter(id=>id==='M095'||id==='M108'||nativeInputs.has(id)).join(', ')+'.');
    const root = resolve(nativeSource);
    check(lstatSync(root).isDirectory() && realpathSync.native(root) === root,'Use the native server source directory.');
    if (features.has('M095')) {
      components.M095 = fitInputs.map(([path,sha256]) => {
        const input = source(root,path,8*1024**2);
        check(input.sha256 === sha256,'M095 requires the reviewed equipment bridge and revocation hooks. Reconcile '+path+'.');
        return input;
      });
    }
    if (features.has('M108')) {
      const input = components.M095?.[0] ?? source(root,targetFile,8*1024**2);
      check([targetSha256,fitInputs[0][1]].includes(input.sha256),'M108 requires the reviewed target-change source. Reconcile your native revision first.');
      components.M108 = [input];
    }
    const cached = new Map();
    for (const id of active) components[id]=nativeInputs.get(id).map(([path,pin])=>{
      if (!cached.has(path)) cached.set(path,source(root,path,8*1024**2));
      const input = cached.get(path);
      check(input.sha256===pin,id+' needs the reviewed native bridge in '+path+'.');
      return input;
    });
  } else check(!nativeSource,'This plan has no native server component. Omit --native-source.');
  const displays = [...features].filter(pilotDisplay);
  if (displays.length) {
    const checked = flightClient.map(([path,pin])=>{
      const file = source(webRoot,path,8*1024**2);
      check(file.sha256===pin,'Build the matching pilot client. Reconcile '+path+'.');
      return file;
    });
    for (const id of displays) components[id].push(...checked);
  }
  if (features.has('M453'))
    components.M453 = webSources.map(path => source(webRoot,path,1024**2));
  return components;
}

export function verifyComponents(review, nativeSource) {
  const active = requiredIds(review.entries,review.extensions?.entries.map(row=>row.feature) ?? [],review.readers);
  const actual = requiredComponents(active,nativeSource);
  check(fingerprint(actual) === fingerprint(review.extensions?.components ?? {}),
    'The installed client or native server sources differ from the approved extension build.');
  return new Set(Object.values(actual).flat().map(row=>row.path)).size;
}

export function componentNames(feature) {
  if (nativeInputs.has(feature))
    return nativeInputs.get(feature).concat(pilotDisplay(feature) ? flightClient : []).map(([path])=>path);
  if (feature === 'M095') return fitInputs.map(([path]) => path);
  return feature === 'M108' ? [targetFile] : feature === 'M453' ? webSources.slice() : [];
}

function methodIndex(scripts) {
  const methods = new Map();
  const dependencies = new Map();
  for (const [path, source] of scripts) {
    if (path === excluded) continue;
    const edges = new Set();
    for (const hit of source.matchAll(/\boutpost_[a-z][a-z0-9_]*\b/g)) {
      const dependency = library(hit[0]);
      if (dependency !== excluded && dependency !== path &&
          (scripts.has(dependency) || source.includes(hit[0]+'.') || source.includes('extends '+hit[0])))
        edges.add(dependency);
    }
    // Include direct imports and the installed Outpost listener classes
    // referenced by server attachment calls. Do not treat object keys as code.
    for (const hit of source.matchAll(/\b(?:script\.)?(outpost\.[a-z0-9_]+\.[a-z0-9_]+)\b/g)) {
      const dep = scriptFile(hit[1]);
      if (scripts.has(dep) && dep !== path) edges.add(dep);
    }
    // Object scripts can inherit an unqualified, same-package listener.
    // Record it even if the installed tree has lost the required source.
    if (path.includes('/script/outpost/')) {
      const type = source.match(/\bclass\s+\w+\s+extends\s+([a-z][a-z0-9_]*)\s*(?:\{|implements\b)/)?.[1];
      if (type && type !== 'base_script' && !type.startsWith('outpost_'))
        edges.add(path.slice(0,path.lastIndexOf('/')+1)+type+'.java');
    }
    dependencies.set(path,edges);
    if (!path.includes('/library/outpost_')) continue;
    const cls = path.slice(path.lastIndexOf('/')+1,-5);
    const declarations = [...source.matchAll(/\bpublic\s+static\s+[^(){};]+\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g)];
    for (const [i,decl] of declarations.entries()) {
      const fullName = cls+'.'+decl[1];
      const body = source.slice(decl.index,declarations[i+1]?.index ?? source.length)
        .split(/\b(?:private|protected)\s+static\s+/)[0];
      const guards = [...body.matchAll(/\boutpost_extension\s*\.\s*require\s*\(\s*[a-zA-Z_][\w.]*\s*,\s*"(M\d{3})"\s*\)/g)];
      const entry = {path,features:guards.map(hit=>hit[1])};
      methods.set(fullName,methods.has(fullName) ? null : entry);
    }
  }
  return {methods,dependencies};
}

function ownerCases(source) {
  const start = source.indexOf('private static String owner(');
  if (start < 0) return new Map();
  const cases = new Map();
  let keys = [];
  for (const m of source.slice(start,source.indexOf('default:',start))
    .matchAll(/case\s+"(M\d{3})"\s*:|return\s+"(galaxy\.[a-z0-9-]+\/1)"\s*;/g)) {
    if (m[1]) keys.push(m[1]);
    else {
      for (const key of keys) cases.set(key,m[2]);
      keys = [];
    }
  }
  return cases;
}

// Check the entire bridge even when a release uses only a base operation.
// A single missing native declaration breaks compilation of the library.
export function checkBridgeDeclarations(scripts) {
  const base = scripts.get(scriptFile(baseClass)) ?? '';
  const declarations = new Set(base.replace(/\/\*[\s\S]*?\*\//g,'')
    .split(/\r?\n/).map(s=>s.split('//')[0].trim()));
  const expect = def => check(declarations.has('public static native '+def+';'),
    'Install the matching base_class.java declaration for '+def.split('(')[0].split(' ').at(-1)+'.');
  if (scripts.has(library('outpost_clearance'))) {
    expect('boolean outpostClearAt(location where, float radius)');
    expect('float[] outpostTerrainPoint(float x, float z, float dryMargin)');
    expect('float outpostTerrainHeight(float x, float z)');
    expect('float outpostGroundHeight(long actor, location where, float tolerance)');
  }
  if (scripts.has(library('outpost_geography_habitat')) && scripts.has(scriptFile('outpost.world.geography_habitat')))
    expect('String[] outpostHabitat(float x, float z, float floraRadius)');
  if (scripts.has(scriptFile('outpost.motion.flak')))
    expect('boolean outpostFlakGuard(long defender, long protectedHull, int weapon, int rangeCm)');
  if (scripts.has(scriptFile('outpost.personal.wingman')))
    expect('long[] outpostWingPair(long recipient, long leader, long target, long ticket, int mode, int seconds, int range)');
  if (scripts.has(scriptFile('outpost.motion.cannon')))
    expect('boolean outpostCannonStation(long ship, int weapon)');
  if (scripts.has(library('outpost_personal_fit')))
    expect('boolean outpostFitSingleSlot(long wearer, long item, String slot, int cap)');
}

export function inspectFeatures(scripts, inventory, launch) {
  if (!scripts.has(shared)) return [];
  const owners = ownerCases(scripts.get(shared));
  const {methods,dependencies} = methodIndex(scripts);
  const files = new Map(inventory.map(row=>[row.path,row]));
  const result = [];
  for (const [feature,row] of decisions) {
    const missing = [];
    const paths = new Set([shared,library('outpost_release'),scriptFile(loader)]);
    if (owners.get(feature) !== row.review.owner) missing.push('owner '+row.review.owner);
    for (const name of row.resolution.methods) {
      const method = methods.get(name);
      if (!method?.features.includes(feature)) missing.push(name);
      if (method) paths.add(method.path);
    }
    if (nativeInputs.get(feature)?.some(([path])=>path===clearanceInput[0])) {
      paths.add(scriptFile(baseClass));
      paths.add(library('outpost_clearance'));
    }
    if (['M187','M188','M190','M198','M272','M468'].includes(feature)) {
      const counter = scripts.get(library('outpost_ledger_counter')) ?? '';
      if (!counter.includes('case "'+feature+'"') || !counter.includes('outpost_ledger_payment.respond('))
        missing.push('payment confirmation');
    }
    if (feature === 'M214') {
      if (!launch?.binding) missing.push('dedicated launch terminal');
      for (const name of launch?.classes ?? []) paths.add(scriptFile(name));
    }
    const hosts = featureRoute(feature);
    for (const install of hosts) paths.add(scriptFile(install.script));
    for (const [name,marker] of markers[feature] ?? []) {
      const path = scriptFile(name);
      paths.add(path);
      if (!scripts.get(path)?.includes(marker)) missing.push(name+' event');
    }
    for (const path of paths) {
      if (!files.has(path)) missing.push(path);
      for (const dep of dependencies.get(path) ?? []) paths.add(dep);
    }
    const ordered = [...paths].sort(compare);
    result.push({feature,entryPoint:entryPoint(feature),owner:row.review.owner,guide:laneTitles[row.resolution.lane]+'.md',
      methods:row.resolution.methods,hosts,files:ordered,components:componentNames(feature),missing,
      sourceSha256:missing.length ? null : fingerprint(ordered.map(file=>files.get(file)))});
  }
  return result;
}
