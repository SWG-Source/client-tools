// Server bindings are installed by the operator. Neither player input nor a
// project may choose a class name, an object variable or a dispatch method.
import { check, compare, fingerprint } from './content-source.mjs';
import { server } from './pack-source.mjs';
import { isDeclaration } from '../../public/outpost/operations/extension-hosts.mjs';
import { featurePlacement } from './operation-extensions.mjs';

const pathOf = name => server+'script/'+name.replaceAll('.','/')+'.java';
const lib = name => 'library.outpost_'+name;
const system = name => 'outpost.systems.'+name;
const menu = lib('systems_menu');
const world = 'outpost.world.directory';
const participant = system('participant');
const reserved = system('reserved_launch');
const isLaunch = (capability,values) =>
  capability === 'galaxy.reservation/1' && /^launch@[1-8]m$/.test(values.release);
const terminal = 'space.terminal.terminal_space';
const manager = 'systems.instance.instance_manager';
const launcher = 'item.weapon.atmospheric_missile_launcher';
const impact = 'space.combat.combat_ship';
const control = 'space.ship_control_device.ship_control_device';
const pet = 'ai.pet_control_device';
const taming = 'player.skill.taming';

export const stockFiles = [terminal,control,pet,taming,manager,launcher,impact].map(pathOf);

const definitions = new Map();
function add(keys,guide,scripts,variable,caller = scripts[0],extra = []) {
  for (const key of keys.split(' ')) {
    const capability = 'galaxy.'+key+'/1';
    check(!definitions.has(capability),'Duplicate installation recipe.');
    const id = variable?.replace('%',key) ?? null;
    const pin = id?.endsWith('Id') ? id.slice(0,-2)+'Pin' : id ? id+'Pin' : null;
    definitions.set(capability,{ guide:guide+'-api.md',scripts,variable:id,pin,caller,extra });
  }
}
add('structure world terrain atmosphere','World',[world],'outpost.systems.worldId',world,
  [[world,'binding(host, "world",'],[menu,'outpost_rules.seal(']]);
add('rules','World',[lib('rules'),menu],null,lib('rules'),[[menu,'outpost_rules.seal(']]);
add('ship','Travel',[terminal,control],'outpost.travel.ship',lib('travel'),[
  [terminal,'outpost_travel.permitLaunch(',1],[terminal,'outpost_travel.hasShipBinding(',2],
  [control,'outpost_travel.permitLaunch(',2]
]);
add('vehicle','Travel',[pet,taming],'outpost.travel.vehicle',lib('travel'),[
  [pet,'outpost_travel.permitMount(',1],[taming,'outpost_travel.permitMount(',2]
]);
add('trajectory','World',[launcher,impact],'outpost.trajectory',lib('flight'),[
  [launcher,'outpost_flight.arm(',1],[launcher,'outpost_flight.guarded(',1],[launcher,'outpost_flight.launch(',1],[impact,'outpost_flight.consume(',1]
]);
add('grant benefit','Items',['outpost.items.quest_credit'],'outpost.items.%');
add('facility','Items',['outpost.items.storage'],'outpost.items.entry');
add('assembly placement interaction exhibit hireling companion equipment transit activity custody consent',
  'Items',['outpost.items.station'],'outpost.items.entry',lib('items_menu'),[
    ['outpost.items.station','outpost_items_menu.menu('],['outpost.items.station','outpost_items_menu.select('],
    ['outpost.items.station','outpost_items_menu.confirm(']
  ]);
function service(keys,script,key,caller = null,other = [],extra = []) {
  add(keys,'Systems',[system(script),...other],'outpost.systems.'+key+'Id',caller ?? system(script),extra);
}
service('avatar progression ability discovery','field_station','field',participant,[participant],
  [[system('field_station'),'binding(host, "field",'],[participant,'field_station.station(']]);
service('schematic resource','tool_actions','tool');
service('economy','exchange','exchange',null,[participant]);
service('organization','gallery','gallery');
service('dialogue','speaker','dialogue');
service('quest','quest_terminal','quest');
service('faction','quest_terminal','faction');
service('event','event_kiosk','event');
service('encounter','lair','encounter');
service('instance','return_watch','return',lib('systems_combat'),[manager],
  [[manager,'outpost_systems_combat.allowInstanceEntry(',1],[lib('systems_combat'),'rejoin(e.id,']]);
service('contest','race_gate','race',null,[participant]);
service('social','ensemble','activity');
service('ballot','civic_terminal','civic');
service('reservation','civic_terminal','civic');

// Sibling classes called directly by Java. Library references are traced from
// each reached source below. An object need not have every sibling attached.
const siblingDependencies = new Map([
  [participant,[system('exchange'),system('field_station')]],
  [reserved,[system('civic_terminal'),terminal]]
]);
const shared = [lib('release'),lib('world'),lib('rules'),lib('systems'),menu];
const ruleScripts = [
  [world,'world',[]],
  [system('field_station'),'field',[participant,lib('systems_community'),system('exchange'),lib('systems_trade')]],
  [system('tool_actions'),'tool',[lib('systems_trade')]]
];

export function ruleSources(inventory) {
  const hashes = new Map(inventory.map(i => [i.path,i.sha256]));
  return ruleScripts.map(([behavior,slot,files]) => {
    const source = hashes.get(pathOf(behavior));
    const deps = [...shared,...files].map(name => {
      const digest = hashes.get(pathOf(name));
      const id = name.startsWith('library.') ? name.slice('library.outpost_'.length) : name.slice(name.lastIndexOf('.')+1);
      return digest ? id+':'+digest : null;
    });
    if (!source || deps.some(d => !d)) return null;
    return {behavior,source,dependencies:deps.sort(),variable:'outpost.rules.'+slot};
  }).filter(Boolean);
}

export function verifyRuleSources(entries,bindings) {
  for (const {capability,values:v} of entries) {
    if (capability !== 'galaxy.rules/1') continue;
    const expected = bindings.find(b => b.behavior === v.behavior);
    check(expected?.source === v.source && fingerprint(expected.dependencies) === fingerprint([...v.dependencies].sort()),
      'Use the installed behavior, source and complete dependency list reported by inventory.');
    check(v.rollback !== 'compatible-reader' || v.behavior === world,
      'Only the read-only directory has a previous-schema reader.');
  }
}

export function installation(capability) {
  const spec = definitions.get(capability);
  if (!spec) return null;
  const { guide,scripts,variable,pin } = spec;
  return {guide,scripts,variable,pin};
}

// This records source evidence only. Deployment and live observations are
// separate decisions. Never infer successful invocation from a method name.
export function traceBinding(def,sources,launch = false) {
  const spec = definitions.get(def.capability);
  check(spec,'Missing installation recipe for '+def.capability+'.');
  const expected = def.capability === 'galaxy.instance/1' ? 'rejoin(e.id,' : def.method+'(';
  const sites = [[spec.caller,expected],...spec.extra];
  if (sources.has(pathOf('library.outpost_extension')))
    sites.push(['script_class_loader','outpostCode.loadOutpost(name, resolve)',1]);
  if (launch) {
    check(def.capability === 'galaxy.reservation/1','Only reservations have a launch route.');
    sites.push([reserved,'extends script.space.terminal.terminal_space',1],
      [reserved,'super.OnAboutToLaunchIntoSpace(',1],[reserved,'super.launch(',1],
      [terminal,'outpost_travel.hasShipBinding(',2],[terminal,'outpost_travel.permitLaunch(',1]);
  }
  // Follow installed Outpost library references, including intermediate helpers.
  // The generated catalogue changes with every release and is signed separately.
  const reached = new Set(['library.'+def.method.split('.')[0],...spec.scripts,...sites.map(([name]) => name)]);
  for (const name of reached) {
    for (const dependency of siblingDependencies.get(name) ?? []) reached.add(dependency);
    const source = sources.get(pathOf(name)) ?? '';
    for (const dependency of source.match(/\boutpost_[a-z]+(?:_[a-z]+)*\b/g) ?? []) {
      if (dependency !== 'outpost_catalogue') reached.add('library.'+dependency);
    }
  }
  if (reached.has('library.outpost_clearance') || reached.has('library.outpost_personal_fit'))
    reached.add('base_class');
  const classes = [...reached].sort(compare);
  const missing = classes.filter(name => !sources.has(pathOf(name)));
  for (const [name,needle,count] of sites) {
    const hits = (sources.get(pathOf(name)) ?? '').split(needle).length-1;
    if (count === undefined ? !hits : hits !== count) missing.push(name+' · '+needle);
  }
  return {classes,missing};
}

// A changed reader or its caller must invalidate the old menu receipt. Avoid
// disturbing unaffected projects or folding the catalogue into its own hash.
export function readerPin(readers,def,values) {
  if (def.destination !== 'server') return null;
  if (def.feature) {
    const route = readers.features?.find(row=>row.feature===def.feature);
    check(route?.sourceSha256 && !route.missing.length,'Install the complete signed reader for '+def.feature+'.');
    return route.sourceSha256;
  }
  const launch = isLaunch(def.capability,values);
  const route = readers.methods.find(m => m.capability === def.capability);
  const binding = launch ? readers.launch : route;
  check(route?.method === def.method && route.declared && route.binding && binding?.binding,
    'Install the complete server route for '+def.capability+(launch ? ' including the dedicated launch handler' : '')+'.');
  const classes = new Set(binding.classes);
  if (def.capability === 'galaxy.rules/1') {
    const service = readers.methods.find(m => definitions.get(m.capability)?.scripts[0] === values.behavior && m.capability !== def.capability);
    check(service?.binding,'Install the approved service for this saved-state rule.');
    for (const name of service.classes) classes.add(name);
  }
  const paths = new Set([...classes].map(pathOf));
  const files = readers.inventory.filter(row => paths.has(row.path));
  check(files.length === paths.size,'A server dependency disappeared during inventory.');
  return fingerprint(files);
}

// These library calls are valid but the supplied object scripts cannot invoke
// them for every policy. Do not advertise an unusable host or saved-state pair.
function unavailableRoute(capability,v) {
  const stage = 'trusted-caller-required';
  if (capability === 'galaxy.world/1') {
    if (v.discovery !== 'public') return {stage,reason:'The public directory cannot disclose a hidden region.'};
    if (!v.objects.length) return {stage,reason:'The directory needs an eligible object. A spawn check needs a trusted spawn caller.'};
  }
  if (capability === 'galaxy.ability/1' && !v.modes.includes('pve'))
    return {stage,reason:'The training station accepts only an attackable PvE NPC. A player target needs a separate combat caller.'};
  if (capability === 'galaxy.resource/1' && ['dungeon1','adventure1'].includes(v.world))
    return {stage:'unsupported-survey-scene',reason:'The server survey handler excludes '+v.world+'. Review the deposit and scene.'};
  return null;
}

function supportingRows(rows,behavior) {
  return rows.filter(row => row.destination === 'server' && row.capability !== 'galaxy.rules/1' &&
    !unavailableRoute(row.capability,row.values) &&
    definitions.get(row.capability)?.scripts[0] === behavior);
}

function directoryPlacement(action,v,variables) {
  const target = {role:'directory'};
  const required = [];
  if (action.capability === 'galaxy.structure/1') {
    target.buildingTemplate = v.structure;
    target.cells = v.cells;
  } else {
    target.scene = v.world;
    if (action.capability === 'galaxy.world/1') {
      target.templates = v.objects;
      variables['outpost.world.phase'] = v.phase;
      if (v.spawns.length) action.external = 'Spawn eligibility needs a separate trusted caller.';
    } else {
      variables['outpost.world.deployment'] = v.deployment;
      if (action.capability === 'galaxy.terrain/1') {
        variables['outpost.world.region'] = v.region;
        variables['outpost.world.migration'] = v.migration;
      } else {
        required.push({variable:'outpost.world.region',allowed:v.regions},
          {variable:'outpost.world.epoch',format:'whole-second Unix milliseconds as a decimal string'});
      }
    }
    if (action.capability !== 'galaxy.atmosphere/1')
      required.push({variable:'outpost.world.point',allowed:v.access.map(point => point.split(':')[0])});
  }
  return {...action,target,variables,required,stage:required.length ? 'directory-settings-required' : action.stage};
}

// Keep the participant on the character. No station, item or identity pin is
// assigned to the participant itself. Race confirmations run on the gate.
function companionScript(action,role) {
  action.scripts = action.scripts.filter(name => name !== participant);
  action.companion = {role,scripts:[participant],variables:{}};
}

function systemsPlacement(action,v,variables,launch) {
  switch (action.capability) {
    case 'galaxy.dialogue/1':
      action.target = {role:'speaker-npc',template:v.speaker};
      variables['outpost.systems.node'] = v.entry;
      variables['outpost.systems.dialogueRevision'] = v.revision;
      break;
    case 'galaxy.quest/1':
      action.target = {role:'quest-issuer',template:v.issuer};
      variables['outpost.systems.questRevision'] = v.revision;
      break;
    case 'galaxy.faction/1':
      action.target = {role:'same-quest-issuer',territory:v.territory};
      break;
    case 'galaxy.schematic/1':
      action.target = {role:'manufacturing-schematic',draft:v.schematic,stationTemplate:v.station};
      variables['outpost.systems.recipeRevision'] = v.revision;
      break;
    case 'galaxy.resource/1':
      action.target = {role:'survey-tool',requiresScript:'item.survey_tool.survey_tool_script',
        surveyClass:v.survey,scene:v.world,regions:v.regions,resourceTypeId:v.epoch};
      break;
    case 'galaxy.avatar/1':
    case 'galaxy.progression/1':
      action.target = {role:'persistent-station'};
      companionScript(action,'participating-character');
      break;
    case 'galaxy.ability/1':
      action.target = {role:'unowned-attackable-npc',mode:'pve'};
      companionScript(action,'participating-character');
      if (v.modes.includes('pvp')) action.external = 'Player targets need a separate trusted combat caller.';
      break;
    case 'galaxy.discovery/1':
      action.target = {role:'landmark',networkId:v.destination,scene:v.world,position:v.position};
      companionScript(action,'participating-character');
      break;
    case 'galaxy.economy/1':
      action.target = {role:'listed-item',networkId:v.stock};
      companionScript(action,'seller');
      break;
    case 'galaxy.contest/1':
      action.scripts = [system('race_gate')];
      action.target = {role:'each-race-gate',orderedNetworkIds:v.course,controller:v.course[0]};
      break;
    case 'galaxy.instance/1':
      action.scripts = [system('return_watch')];
      action.target = {role:'all-return-hosts',zone:v.zone,
        requiredHosts:['original-participants','team-one-manager','separate-status-kiosk']};
      action.stockHooks = [manager];
      break;
    case 'galaxy.organization/1':
      action.target = {role:'city-hall-and-each-exhibit',cityId:v.organization};
      break;
    case 'galaxy.event/1':
      action.target = {role:'city-event-kiosk',networkId:v.objects,cityId:v.sponsor,region:v.venue};
      break;
    case 'galaxy.encounter/1':
      action.target = {role:'encounter-creature',networkId:v.spawn,creature:v.actors[0],region:v.zone};
      break;
    case 'galaxy.social/1':
      action.target = {role:'performance-sign',networkId:v.activity};
      break;
    case 'galaxy.ballot/1': {
      const [city,booth] = v.sponsor.split('@');
      action.target = {role:'city-hall-ballot-booth',networkId:booth,cityId:Number(city)};
      break;
    }
    case 'galaxy.reservation/1':
      action.target = {role:launch ? 'guild-launch-terminal' : 'guild-service',
        networkId:v.resources[0],guildId:v.owner,release:v.release};
      break;
    default: throw new Error('Missing systems placement for '+action.capability+'.');
  }
  return {...action,variables};
}

function itemSlot(slot,entry) {
  const key = 'outpost.items.'+slot;
  return {[key]:entry.id,[key+'Pin']:entry.fingerprint};
}

const ownerReset = values => values.states[0] === 'on' && values.transition === 'off' &&
  values.parameters === 'owner-only';

// A template selects possible fixtures. Only the operator can match a live
// object to one of those fixtures, especially for a guest's numeric subject.
function switchPlacement(action,v,rows,variables) {
  const partner = rows.find(row => row.capability === 'galaxy.interaction/1' &&
    row.id !== action.id && row.values.provider === v.provider &&
    row.values.states[0] === v.transition && row.values.transition === v.states[0]);
  const guestReset = ownerReset(v) &&
    rows.some(row => row.capability === 'galaxy.custody/1');
  const target = {role:'household-switch',template:v.provider,from:v.states[0],to:v.transition};
  if (!partner && !guestReset) return {...action,target,variables};
  // Alternatives have no unconditional variables. Taking the union of two
  // primary bindings would replace the first action on the same fixture.
  return {...action,target,stage:'choose-switch-slot',
    primary:{variables},
    reverse:{
      variables:itemSlot('reverse',action),
      oppositeEntry:partner?.id ?? null,
      allowCustodySubject:guestReset
    }};
}

function itemPlacement(action,v,rows,variables) {
  let target;
  switch (action.capability) {
    case 'galaxy.interaction/1':
      return switchPlacement(action,v,rows,variables);
    case 'galaxy.custody/1':
      target = {role:'guest-switch',networkId:v.subject};
      action.optionalReset = rows.some(row => row.capability === 'galaxy.interaction/1' && ownerReset(row.values))
        ? 'match-subject-template' : 'no-owner-off-entry';
      break;
    case 'galaxy.transit/1': {
      // A return trip is another entry. Its origin may also be the other
      // route's destination, with a different incoming ID and fingerprint.
      const {scripts,...entry} = action;
      return {...entry,stage:'bind-both-markers',deployment:v.deployment,
        departure:{networkId:v.origin,scripts,variables},
        arrival:{networkId:v.destination,point:v.arrival,scripts:[],variables:itemSlot('arrival',action)}};
    }
    case 'galaxy.grant/1': target = {role:'character',quest:v.eligibility}; break;
    case 'galaxy.benefit/1': target = {role:'character',quest:v.subject.slice('character:'.length)}; break;
    case 'galaxy.assembly/1':
      target = {role:'first-piece',template:v.slots[0]};
      action.verifyExistingPieces = {templates:v.slots,script:'systems.tcg.tcg_combine_tcg_items_generic',
        requiredStrings:{'tcg.setName':v.recipe,combine:'true'}};
      break;
    case 'galaxy.placement/1': target = {role:'furnishing',template:v.item,cell:v.cell}; break;
    case 'galaxy.exhibit/1': target = {role:'resident-hologram',template:v.display,appearance:v.model}; break;
    case 'galaxy.hireling/1': target = {role:'greeter',networkId:v.contract,templates:v.appearances}; break;
    case 'galaxy.companion/1': target = {role:'familiar-control-device',template:v.device}; break;
    case 'galaxy.equipment/1': target = {role:'wearable',template:v.family}; break;
    case 'galaxy.facility/1':
      target = {role:'storage-unit',template:v.facility,buildingId:v.structure,cell:v.cell};
      break;
    case 'galaxy.activity/1':
      target = {role:'cabinet',template:v.station};
      action.excludedScripts = ['systems.tcg.tcg_video_game','systems.tcg.tcg_video_game_series4'];
      break;
    case 'galaxy.consent/1': target = {role:'dedicated-fixture'}; break;
    default: throw new Error('Missing item placement for '+action.capability+'.');
  }
  return {...action,target,variables};
}

// Only a verified signed review can supply object identity and field values.
// No code here attaches scripts, edits a player or writes a live object.
export function placementPlan(review) {
  const bindings = ruleSources(review.readers);
  verifyRuleSources(review.entries,bindings);
  const rows = review.entries.map(({id,capability,values:v,method,destination,fingerprint:pin}) => {
    const entry = {id,capability,method,fingerprint:pin};
    if (isDeclaration(capability))
      return {...entry,guide:'Extensions.md',stage:'extension-owned',scripts:[],variables:{},
        instruction:'Use the linked extension placement. A declaration never installs an action.'};
    if (destination === 'builder') return {...entry,guide:'Operations.md',stage:'release-files'};
    const {guide,scripts,variable,pin:key} = installation(capability);
    const action = {...entry,guide,stage:'operator-binding',scripts};
    const blocked = unavailableRoute(capability,v);
    if (blocked) return {...entry,guide,...blocked};
    if (capability === 'galaxy.rules/1') {
      const slot = bindings.find(b => b.behavior === v.behavior);
      // An unknown stored revision is never silently promoted to the current one.
      const services = supportingRows(review.entries,v.behavior).map(e => e.id);
      if (!services.length) return {...entry,guide,stage:'matching-service-required',services,behavior:v.behavior};
      return {...action,stage:'pair-with-service',
        scripts:[v.behavior],libraries:scripts,services,behavior:v.behavior,variable:slot.variable,
        stamp:[id,pin,v.source,v.approval,null,...slot.dependencies],savedRevisionIndex:4,
        currentSchema:v.savedSchema,transition:v.migration,rollback:v.rollback};
    }
    const variables = {[variable]:id,[key]:pin};
    // The same event operation can define an observation window in space
    // or a city service on the ground. Never put a city kiosk on a comet.
    if (capability === 'galaxy.reservation/1' && review.extensions?.entries.some(e=>
        ['M178','M237','M397'].includes(e.feature) && e.binding === id))
      return {...action,stage:'extension-owned',scripts:[],variables:{},
        instruction:'Use the dedicated service for this reservation. Keep the ordinary civic terminal off this host.'};
    if (capability === 'galaxy.event/1' && review.extensions?.entries.some(e=>e.feature === 'M494' && e.binding === id))
      return {...action,stage:'extension-owned',scripts:[],variables:{},
        target:{role:'space-comet',networkId:v.objects},window:v.window};
    if (scripts[0]?.startsWith('outpost.items.')) return itemPlacement(action,v,review.entries,variables);
    if (scripts[0] === world) return directoryPlacement(action,v,variables);
    if (capability === 'galaxy.faction/1') {
      const quests = review.entries.filter(e => e.capability === 'galaxy.quest/1').map(e => e.id);
      if (!quests.length) return {...entry,guide,stage:'quest-binding-or-native-caller-required',quests};
      action.stage = 'pair-with-quest';
      action.quests = quests;
      action.choose = {variable:'outpost.systems.service',allowed:v.services};
    }
    const launch = isLaunch(capability,v) || review.extensions?.entries.some(e=>e.feature === 'M214' && e.binding === id);
    if (launch) {
      check([reserved,terminal,system('civic_terminal')].every(c => review.readers.some(r => r.path === pathOf(c))),
        'Install the dedicated reservation terminal before using its launch volume.');
      action.scripts = [...scripts,reserved];
      action.exclusive = 'Dedicated terminal only. Remove any second stock launch handler before activation.';
    }
    if (capability === 'galaxy.trajectory/1' && v.collision !== 'stock-arrival')
      return {...entry,guide,stage:'native-contact-caller-required'};
    // Stock integration classes stay on their native hosts. Never attach the
    // impact, launch or taming handler to an object just to store a pin.
    if (capability === 'galaxy.trajectory/1')
      return {...action,scripts:[],stockHooks:scripts,target:{role:'atmospheric-missile-launcher'},variables};
    if (capability === 'galaxy.ship/1')
      return {...action,scripts:[],stockHooks:scripts,target:{role:'packed-hull-or-control-device',
        hullTemplate:v.shipTemplate,deviceTemplate:v.deviceTemplate},variables};
    if (capability === 'galaxy.vehicle/1')
      return {...action,scripts:[],stockHooks:scripts,target:{role:'vehicle-or-control-device',
        vehicleTemplate:v.vehicle},variables};
    return systemsPlacement(action,v,variables,launch);
  });
  return {
    schema:'outpost-placement-plan/1',galaxy:review.galaxy,release:review.release,sequence:review.sequence,
    rootSha256:review.rootSha256,stage:'uninstalled',
    scope:review.extensions ? 'Apply core and extension placements together. The host, prerequisites and live checks are separate for each feature.' :
      'Core bindings only. Follow each installation guide for the target, permissions, matching scripts and companion settings.',
    entries:rows,...featurePlacement(review)
  };
}
