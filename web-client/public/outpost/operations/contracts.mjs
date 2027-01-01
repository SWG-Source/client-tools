import { addDeclarations } from './extension-hosts.mjs';
import { assertId, validateRef } from '../model.mjs';
import { parseData } from '../parse.mjs';
import { exact, fieldSchema, id, readField, text, token } from './fields.mjs';
import { itemOperations } from './items.mjs';
import { systemOperations } from './systems.mjs';
import { worldOperations } from './world.mjs';

export const projectFormat = 'outpost-definitions/1';
export const maintenanceFormat = 'outpost-maintainers/1';
export const policyFormat = 'outpost-galaxy-policy/1';
export const roles = Object.freeze(['author', 'maintainer', 'operator']);
export const maximumEntries = 128;
const handle = id(64);
const nameType = token(/^[a-z][a-z0-9_-]{0,47}$/, 48, 'Choose a lowercase entry name that starts with a letter.');
const label = text(192);
const versionPattern = '^(?:0|[1-9][0-9]{0,5})[.](?:0|[1-9][0-9]{0,5})[.](?:0|[1-9][0-9]{0,5})$';
const index = Object.freeze({ ...worldOperations, ...itemOperations, ...systemOperations });

// Detect fractions or unsafe integers before loss of precision in JSON.parse.
// Numbers in this protocol are decimal integers. Do not split quoted text.
export function parseDefinition(data) {
  const value = parseData(data);
  const bare = data.replace(/"(?:[^"\\]|\\.)*"/g, '""');
  for (const m of bare.matchAll(/-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/g)) {
    if (!Number.isSafeInteger(Number(m[0])) || String(Number(m[0])) !== m[0])
      throw new Error('Use exact whole numbers without exponents. Keep network IDs as strings.');
  }
  return value;
}

export function boundedArray(rows, min, max, where) {
  if (!Array.isArray(rows) || rows.length < min || rows.length > max || Object.keys(rows).length !== rows.length)
    throw new Error(`${where} needs ${min} to ${max} entries.`);
  return rows;
}

// The interface guide ships with the application. Never accept a project
// supplied guide, validator, role definition or implementation class.
export function contracts(guide) {
  if (guide?.format !== 'outpost.interface-guide/1') throw new Error('A matching installed interface guide is required.');
  const result = new Map();
  for (const { id: capability, design } of guide.interfaces) {
    if (!capability.startsWith('galaxy.')) continue;
    const def = index[capability];
    if (!def || result.has(capability) || !Array.isArray(design.fields))
      throw new Error(`Missing or repeated galaxy interface ${capability}.`);
    const groups = { author: [], maintainer: [], operator: [], live: [] };
    const seen = new Set();
    for (const f of design.fields) {
      if (seen.has(f.name) || !/^[a-z][a-zA-Z0-9]*$/.test(f.name) || ![...roles, 'runtime','observation','player'].includes(f.producer))
        throw new Error('Invalid role in the installed interface guide.');
      seen.add(f.name);
      if (!roles.includes(f.producer)) { groups.live.push(f); continue; }
      const spec = def.fields[f.name];
      if (!Object.hasOwn(def.fields, f.name) || !spec) throw new Error(`No binding for ${capability} ${f.name}.`);
      groups[f.producer].push({ ...f, spec });
    }
    if (roles.reduce((n,k) => n + groups[k].length, 0) !== Object.keys(def.fields).length)
      throw new Error(`Extra or runtime-only field in ${capability}.`);
    for (const write of typeof def.writes === 'function' ? [] : def.writes) {
      if (!Array.isArray(write) || write.length < 2 || write.slice(1).some(name => !Object.hasOwn(def.fields, name)))
        throw new Error(`Incomplete ownership rule for ${capability}.`);
    }
    result.set(capability, Object.freeze({ ...def, groups, capability, operation: design.operation, evidence: design.evidence,
      diagnostic: design.error, remedy: design.remedy, destination: def.destination ?? 'server' }));
  }
  if (result.size !== 44 || result.size !== Object.keys(index).length)
    throw new Error('The installed galaxy definitions and interface guide are from different builds.');
  addDeclarations(result,guide.categories);
  return result;
}

export function roleFields(contract, owner, data, entry) {
  if (!roles.includes(owner)) throw new Error('Only static release roles can supply a document.');
  const fields = contract.groups[owner];
  const subject = `${entry} (${owner})`;
  exact(data, fields.map(f => f.name), subject);
  return Object.freeze(Object.fromEntries(fields.map(f =>
    [f.name, readField(f.spec, data[f.name], subject + ' · ' + f.name)])));
}

export function validateDefinition(available, entry, project) {
  exact(entry, ['name','capability','values'], 'Definition');
  const name = readField(nameType, entry.name, 'Definition name');
  const key = `${project}.${name}`;
  const contract = available.get(entry.capability);
  if (!contract) throw new Error(`${key} needs a supported galaxy operation.`);
  const values = roleFields(contract, 'author', entry.values, key);
  return Object.freeze({ name, capability: contract.capability, values });
}

export function validateDefinitions(available, input) {
  exact(input, ['schema','project','version','credit','entries'], 'Project');
  if (input.schema !== projectFormat) throw new Error('Expected an Outpost definition project, version 1.');
  validateRef({ project: input.project, version: input.version });
  const credit = readField(label, input.credit, 'Credit');
  const names = new Set();
  const entries = boundedArray(input.entries, 1, maximumEntries, 'Project').map(entry => {
    const checked = validateDefinition(available, entry, input.project);
    if (names.has(checked.name)) throw new Error('A definition name is repeated within this project.');
    names.add(checked.name);
    return checked;
  });
  return Object.freeze({ schema: projectFormat, project: input.project, version: input.version, credit, entries: Object.freeze(entries) });
}

// The guide describes a wider design. Use the installed writer's units and
// input shapes in the editor and schemas, without changing any release data.
const sceneExtent = 'West, south, east, north in whole scene centimetres. Use x for west/east and z for south/north. Keep both spans positive at game precision.';
const accessPoint = 'Each point is name:x:z in whole scene centimetres. Use a unique name for each point.';
const calendarWindow = 'Write start/end as two positive UTC Unix times in whole seconds. Include the start, exclude the end and keep start < end ≤ 2147483647.';
const networkId = 'Use the persistent positive server object ID as decimal text, up to 9223372036854775807.';
const wholeSeconds = 'Enter milliseconds in positive multiples of 1000. The server clock advances in whole seconds.';
const tilePin = 'Pair each tile name with the SHA-256 of its reviewed bytes as tile:sha256.';
const guidance = {
  'galaxy.assets/1': {
    galaxyId:'Match the locally enrolled galaxy ID.', releaseId:'Use the approved release name.',
    sequence:'Use this release’s operator sequence.',
    clientBuilds:'Use build SHA-256 values from the client inventory. All required file sets must share an eligible build.',
    sku:'List required SKU indices from 0 through 3.',
    capabilities:'List supported web interface IDs. A requirement checks client support without selecting a personal setting.',
    members:'Use path:bytes:sha256 for each unique virtual path of up to 259 characters. Count expanded bytes. Limit each file to 512 MiB and the complete set to 8 GiB.',
    requiredRootSha256:'Pin the digest of the sorted required file inventory.',
    signature:'Use release-ed25519. The release signer produces the separate requirements signature.'
  },
  'galaxy.strings/1': {
    namespace:'Use the project ID that owns this table entry.', table:'Enter the table name without the folder or .stf extension.',
    locale:'Use a lowercase two-letter language code and an optional underscore plus two-letter region.',
    key:'Keep this symbolic key stable across translations.', text:'Enter the translation on one line. Preserve substitutions in source order.',
    numericId:'Keep an existing numeric ID. Allocate the next available ID for a new key.',
    tokens:'List each percent sign followed by two letters or a second percent sign, including repeats, in source order.',
    baseline:'Use the original STF file SHA-256 or new for an absent table.'
  },
  'galaxy.table/1': {
    schema:'Use path#column. Bind the exact vendor series for a TCG price or item/master_item/master_item#name for a pack insert.',
    key:'For an update, copy the first-column value of the existing row. For a pack insert, keep the generated item_op_ key.',
    operation:'Use update for an existing supported row. Only a new decoration from a reviewed pack uses insert.',
    fields:'For updates, enter lowercase column=value assignments without keys or hashes. A decoration insert takes only archetype= followed by its exact TCG key.',
    before:'Hash the complete original .tab file with SHA-256, including its line endings.',
    references:'Use pack=sha256 of the canonical reviewed declaration for inserts. For incubators or TCG vendors use beasts=sha256 or master_item=sha256 of the original linked sheet. Other layouts take an empty list.',
    roles:'Supply one role. Hair uses shared. The other layouts, including decoration packs, use server.'
  },
  'galaxy.template/1': {
    identity:'Use the item key shared by both string tables.', parent:'Keep the reviewed furniture base.',
    roles:'Provide both server and shared templates.', fields:'Include objectName, detailedDescription and appearanceFilename exactly once.',
    strings:'Enter the item key shared by the name and description tables.',
    appearance:'Use a file directly under appearance/ with a lowercase name and .apt, .lod or .msh extension.',
    recipes:'An inert decorative template takes an empty list.'
  },
  'galaxy.structure/1': {
    structure:'Identify the installed building template.', footprint:sceneExtent,
    cells:'Use the exact room names from the installed building.',
    portals:'Use cell:cell for each undirected connection. Name both rooms in Cells and list each connection once.',
    floors:'Enter cell:sha256 once for every cell using the reviewed floor file digest.',
    collision:'Pin the approved collision data SHA-256.', access:'Choose the required building permission for directions.',
    exits:'Name existing exit cells. Every declared room needs a route to an exit.',
    migration:'Map a retired room to a current room as oldCell:newCell. A mapping alone moves nothing.'
  },
  'galaxy.ship/1': {
    hullId:'Bind the chassis, ship, device and deed to the registered hull.',
    chassisKey:'Copy the exact name from datatables/ship/shiptype.iff.',
    shipTemplate:'Use the server player ship template.', deviceTemplate:'Use the separate ship control device template.',
    deedTemplate:'Use the separate deed template for this hull.',
    certification:'Check the pilot certification against the shared hull and installed scripts.',
    fittings:'Use stock alone for native refits. For an exact loadout list each slot:component once, with engine and reactor installed. Use empty after the colon for a vacant slot.',
    interiorId:'Use datatables/ship_interiors/ followed by the exact chassis key and .iff.',
    stations:'Enter role:cell with a distinct active interior row for each role. Include pilot. Other roles are terminal, operations and consecutive turrets starting at turret1. Roles may share a cabin.',
    boardingPolicy:'Use owner-pilot for the owner alone or owner-group for eligible group members. The server checks the actual roster.'
  },
  'galaxy.world/1': {
    world:'Choose the deployed scene.', region:'Bind a named region in this scene and phase.',
    frame:'Use scene-cm for the horizontal scene coordinates.', bounds:sceneExtent + ' West and south are inclusive. East and north are exclusive.',
    objects:'List exterior object templates. Include at least one object or spawn across the two lists.',
    spawns:'List the permitted spawn templates separately from ordinary objects.',
    phase:'Bind the active region phase. Regions in the same world and phase may touch but cannot overlap.',
    discovery:'Only public regions can appear in public directions.', access:accessPoint + ' Keep each point inside these bounds.',
    migration:'Use the approved region migration identifier.'
  },
  'galaxy.rules/1': {
    behavior:'Choose the installed directory, field station or tool actions host reported by inventory.',
    source:'Copy the installed host source SHA-256 from the operations inventory.',
    dependencies:'Copy the complete name:sha256 dependency list for that host from the same inventory.',
    savedSchema:'Use the positive target revision of the saved state. The server supplies the actual stored revision separately.',
    migration:'Use first for revision 1. For a later revision write previous->current using the adjacent revision numbers.',
    rollback:'Use freeze for stateful hosts. Only the read-only world directory supports compatible-reader.',
    approval:'Supply the SHA-256 digest of the reviewed saved-state procedure. Release signing is separate.'
  },
  'galaxy.vehicle/1': {
    controller:'The server checks the actual control device.', driver:'Require the owner at the controls.',
    seats:'Enter driver first, followed by rider1, rider2 and the remaining numbered seats in order.',
    rig:'Pin the reviewed vehicle rig SHA-256.', surfaces:'Select the native land or water modes supported by the mount.'
  },
  'galaxy.trajectory/1': {
    profile:'Use the approved projectile profile ID.',
    origin:'The server supplies the actual launch origin.', clock:'The server compares flight and elapsed time in milliseconds.',
    model:'Use the installed stock projectile.', guidance:'The atmospheric launcher requires targeted guidance.',
    collision:'Use stock-arrival for a confirmed targeted arrival. A server-sweep needs actual timed contacts from the engine.',
    contacts:'Order confirmed contacts by time, then object ID.', lifetime:'Enter a positive lifetime in milliseconds. A contact at or beyond this limit is too late.'
  },
  'galaxy.terrain/1': {
    world:'Use the target scene name.', region:'Identify the terrain region within the scene.',
    frame:'Use scene-cm for access and recovery coordinates.', base:'Identify the existing terrain revision.',
    deployment:'Give the changed deployment a different ID from the base.',
    geometry:tilePin, collision:tilePin + ' Cover every geometry tile.', traversal:tilePin + ' Cover every geometry tile.',
    water:tilePin + ' Use only declared geometry tiles with water data.',
    seams:'Use seam:sha256 for each shared boundary. Multiple tiles require seam data. Neighbours must agree on deployment and digest.',
    access:accessPoint + ' The server resolves the landing height.', migration:'Use the approved terrain migration identifier.'
  },
  'galaxy.atmosphere/1': {
    world:'Use the deployed planetary scene.', regions:'List the named regions served by this calendar.',
    deployment:'Identify the installed calendar deployment.', migration:'Use the approved schedule migration ID.',
    epoch:'The server reads the first phase start as Unix milliseconds, nonnegative and divisible by 1000.',
    dayLength:'Use the sum of all phase durations in milliseconds, in whole seconds.',
    calendar:'Order phase:milliseconds entries through the day. Use each phase once with a positive multiple of 1000.',
    fronts:'Use phase:front for each optional weather front. Choose declared phases only.',
    lighting:'Use phase:lighting once for each phase in the operator’s calendar.',
    overrides:'Use region:phase with declared regions and phases.', surfaces:'Use phase:surface once per calendar phase.',
    consumers:'Use service:phase for each service that opens during a particular phase.'
  },
  'galaxy.grant/1': {
    entitlementId:'Use the title collection slot itself as the permanent entitlement key.',
    event:'The server reads the completed quest on the qualifying character.', reward:'Match the existing title slot to the entitlement ID.',
    destination:'The server identifies the eligible character and checks the existing slot before writing.'
  },
  'galaxy.placement/1': {
    cell:'Name the actual cell in the player house.', rotations:'List distinct permitted yaw angles in whole degrees.',
    transform:'The owner selects a listed yaw. The item stays at its current position in the same cell.',
    clearance:'Use only a fixture whose footprint stays safe at every listed yaw.'
  },
  'galaxy.interaction/1': {
    action:'Choose a stable ID for this direction of the switch.',
    states:'Choose the starting power state.', transition:'Choose the opposite power state. Define the reverse action separately.',
    cooldown:'Enter the delay before reuse in milliseconds. Zero allows immediate reuse.'
  },
  'galaxy.assembly/1': {
    recipe:'Name the installed four-piece collection recipe.', revision:'Use the approved recipe revision ID.',
    slots:'Use four distinct server templates in the order of the installed collection recipe.',
    products:'Name the single non-title collection bit to set. The four pieces stay intact.'
  },
  'galaxy.exhibit/1': {
    display:'Select the installed display actor template.', model:'Use its installed appearance path.',
    transform:'Keep the original location and orientation.', variants:'Choose at least two supported native hologram quality levels.'
  },
  'galaxy.hireling/1': {
    contract:networkId, appearances:'List the NPC templates permitted for the existing venue greeter.',
    venue:'The server verifies the actual actor and location when the visitor asks for a greeting.',
    greeting:'Use the greeting’s installed table:key without substitutions.'
  },
  'galaxy.companion/1': {
    device:'Use the active familiar’s control device template.', rig:'Use the familiar’s installed appearance path.'
  },
  'galaxy.equipment/1': {
    slots:'Enter the single native equipment slot that must be empty.', skills:'List the skills required to wear the item.'
  },
  'galaxy.benefit/1': {
    source:'The server checks the qualifying character’s quest state.',
    subject:'Use character: followed by the registered quest name without the quest/ prefix.',
    amount:'Match the installed single effect’s positive integer magnitude.',
    duration:'Match the installed buff duration in milliseconds, in positive multiples of 1000.',
    cooldown:'Use zero additional cooldown.'
  },
  'galaxy.transit/1': {
    route:'Identify this one-way route between two markers in the same room.',
    origin:networkId, destination:networkId + ' Select a different marker in the same room.',
    arrival:'Copy the installed marker as cell@x,y,z in local metres. Keep the cell name and decimal coordinates together without spaces or exponents.',
    deployment:'Use the approved release sequence for both markers.'
  },
  'galaxy.facility/1': {
    structure:networkId, cell:'Use the exact room name in the building.',
    capacity:'Limit incoming items in native container volume units.',
    schedule:'Use two UTC timestamps in YYYY-MM-DDTHH:mm:ssZ format, separated by a slash. Include the opening time and exclude the later closing time.',
    contents:'List the tangible templates allowed for deposits.'
  },
  'galaxy.activity/1': {
    station:'Choose the installed Galactic Tiles cabinet template.', duration:'Set the single-player session limit in positive milliseconds.'
  },
  'galaxy.custody/1': {
    policy:'Identify the one-use switch policy.', revision:'Pin the approved switch policy revision ID.',
    subject:networkId, term:'Set the lifetime of one guest activation in positive milliseconds.',
    owner:'The server checks the fixture owner.', holder:'The server checks the named guest at use.'
  },
  'galaxy.consent/1': {
    policy:'Identify the private preview policy.', revision:'Pin the approved preview policy revision ID.',
    requester:'The server checks the requesting player.', participants:'The server checks the owner and guest in the room.',
    validity:'Set the private effect offer lifetime in positive milliseconds.',
    scope:'The invited player can accept or decline this one offer.', offer:'The server creates the private offer for the current room.'
  },
  'galaxy.avatar/1': {
    rig:'Use the shared_ counterpart of the selected player body.',
    morphs:'List each installed /path=low..high once. Use native signed integer bounds.',
    wearables:'Pair each optional fitting as slot=object/...iff. Use a slot only once.',
    starts:'List accepted starting profession keys.'
  },
  'galaxy.progression/1': {
    track:'Name the progression track.', milestone:'Choose a stable milestone ID within that track.',
    requires:'List prerequisite collection slots.', events:'List distinct character slots that count toward this milestone.',
    cap:'Use a completion count no greater than the number of objective slots.',
    unlock:'Use one distinct collection bit. Keep prerequisites, objectives and unlock names separate even when case differs.'
  },
  'galaxy.ability/1': {
    action:'Use the installed single-target combat command key.', skill:'Use the required installed skill.',
    range:'Set the maximum reach in whole metres within the command’s own range.',
    cooldown:'Enter the exact installed cooldown group key. Timing stays with the command.'
  },
  'galaxy.schematic/1': {
    revision:'Use the reviewed draft revision.', uses:'Set the maximum remaining production count.', station:'Use the manufacturing station’s server template.',
    inputs:'Enter table:slot=resourceClass*quantity in draft order. Each slot takes one rule and a positive quantity up to 2147483647.',
    experiments:'Use table:attribute=low..high once per attribute. Keep the limits ordered and finite in the draft’s own units.'
  },
  'galaxy.resource/1': {
    world:'Use the scene where this resource deposit is active.',
    epoch:'Use the current resource type’s network ID as decimal text up to 9223372036854775807. The ID identifies the deposit generation.',
    resource:'Use the installed resource class key.', regions:'List the eligible resource region keys.',
    stats:'Enter attribute=low..high once per native attribute, with ordered whole numbers from 0 to 2147483647.',
    survey:'Use the installed survey class of the configured tool.'
  },
  'galaxy.economy/1': {
    listing:'Use the actual listing in the sale handler.', parties:'The server checks the seller and buyer at confirmation.',
    currency:'Confirm the credit denomination.', revision:'Check the current server-issued quote revision.',
    stock:networkId, expires:'Set the lifetime of the credit quote. ' + wholeSeconds,
    price:'The parties confirm the price in credits through secure trade.'
  },
  'galaxy.organization/1': {
    organization:'Use the installed city ID.', term:'The server checks the absolute UTC expiry in whole Unix seconds.',
    zone:'Select a hall cell by its installed name.', role:'Select the curator role.', facility:'Select the registered city hall.',
    permissions:'The supported permission is arrange-exhibit.', succession:'Use revoke when the appointment ends.'
  },
  'galaxy.dialogue/1': {
    revision:'Match the conversation revision installed on the speaker.',
    entry:'Use the stable conversation key.', lines:'Use one installed table:key for the opening line.',
    replies:'List the localized replies in display order as table:key.',
    guards:'Match one guard per reply in order. Use always or a skill, slot, active or complete predicate followed by = and its key.',
    exits:'Supply one closing table:key for each reply in the same order.'
  },
  'galaxy.quest/1': {
    quest:'Use the registered mission key.', revision:'Match the quest revision installed on the issuer.',
    objectives:'List installed journal task names.', checkpoints:'Choose only task names declared in Objectives.'
  },
  'galaxy.event/1': {
    event:'Name the city event.', capacity:'Limit the current admissions at this kiosk.',
    sponsor:'Use the sponsoring city’s positive integer ID.', venue:'Use the installed venue key.',
    window:calendarWindow, objects:networkId + ' Bind one city kiosk.', period:'Use a distinct occurrence ID for the event.'
  },
  'galaxy.encounter/1': {
    encounter:'Use a stable ID for the encounter.',
    spawn:networkId, actors:'Use the installed key for one encounter actor.',
    cues:'Enter the warning first and the exit cue second as two distinct table:key lines.'
  },
  'galaxy.instance/1': {
    capacity:'Match the installed instance’s maximum player count.',
    reconnect:'Set the time allowed for the original party member to return. ' + wholeSeconds
  },
  'galaxy.faction/1': {
    services:'List the services available to qualifying members of the controlling side.',
    factions:'Include imperial and rebel once each.', standing:'Use low..high in native standing units between −5000 and 5000.',
    ranks:'Enter accepted GCW ranks in increasing order.', window:calendarWindow
  },
  'galaxy.contest/1': {
    season:'Use the race season ID for this bracket.',
    rules:'Use ruleset@revision. The revision is a positive whole number up to 2147483647.',
    course:'List distinct positive gate network IDs as decimal text up to 9223372036854775807 in visit order. The first gate owns the race.',
    window:calendarWindow, scoring:'Rank finishers by elapsed whole seconds.'
  },
  'galaxy.discovery/1': {
    location:'Name this landmark in its world.', world:'Use the installed scene name.',
    position:'Use x,y,z in world metres. Keep all three decimal coordinates on one line without spaces or exponents.',
    category:'Choose the native waypoint color.', destination:networkId + ' Use the exact installed landmark.',
    award:'Use the approved collection slot key for the visit.'
  },
  'galaxy.social/1': {
    activity:networkId + ' Use the installed stage.', roles:'Name the performance slots in order.',
    actions:'Match one dance or music action to each role in order.', range:'Set the maximum distance to the stage in whole metres.',
    timing:'Use strictly increasing offsets from the start, one per localized line. ' + wholeSeconds,
    lines:'Enter one localized table:key for each cue offset, in the same order.'
  },
  'galaxy.ballot/1': {
    cycle:'Identify this ballot cycle.', revision:'Pin the approved ballot revision.', tally:'Set the minimum number of votes needed for quorum.',
    window:calendarWindow, choices:'List the localized ballot options as distinct table:key references.',
    decision:'Use the localized table:key for the question.'
  },
  'galaxy.reservation/1': {
    pool:'Identify the service pool within the guild.', revision:'Pin the approved service revision.',
    owner:'Use the guild ID.', resources:networkId + ' Bind one dedicated service object.', window:calendarWindow,
    offer:'Keep the offer within the service window. ' + wholeSeconds,
    release:'Use an existing service volume or launch@Nm on a dedicated launch terminal, with N from 1 through 8 whole metres.'
  },
};

export function operationHint(def, field) {
  if (def.feature==='M109') {
    const tips = {
      action:'Choose the offensive or defensive Officer rally command. Only the chosen command receives this rule.',
      range:'Use 1–100 metres, within the stock command limit. The private targeting radius may reduce this further.',
      cooldown:'Both rally commands share the installed cooldown. The native command owns its duration.'
    };
    if (Object.hasOwn(tips,field.name)) return tips[field.name];
  }
  const spec = field.spec?.kind === 'list' ? field.spec.element : field.spec;
  return guidance[def.family ?? def.capability]?.[field.name] || spec?.hint || '';
}

function fieldDescription(def, field) {
  const note = operationHint(def, field);
  if (note) return note;
  const { spec } = field;
  const item = spec.kind === 'list' ? spec.element : spec;
  if (item.kind === 'choice') {
    if (item.choices.length === 1)
      return spec.kind === 'list' ? `Use one array entry, ${item.choices[0]}.` : `Use the fixed value ${item.choices[0]}.`;
    return (spec.kind === 'list' ? 'Select entries from ' : 'Choose one of ') + item.choices.join(', ') + '.';
  }
  if (item.kind === 'integer' && item.min === item.max) return `Use the fixed integer ${item.min}.`;
  return `${field.name} for ${def.method}.`;
}

export function roleSchema(def, role) {
  if (!roles.includes(role)) throw new Error('Unknown release role.');
  const fields = def.groups[role];
  return { type:'object', additionalProperties:false, required:fields.map(f => f.name),
    description:fields.length ? `${def.capability} · ${role} inputs for ${def.method}.` :
      `${def.capability} takes an empty object for the ${role} role.`,
    properties: Object.fromEntries(fields.map(f => [f.name, { ...fieldSchema(f.spec), title:f.name,
      description: fieldDescription(def, f) }])) };
}

export function projectSchema(available) {
  return {
    '$schema': 'https://json-schema.org/draft/2020-12/schema', '$id':'definitions.schema.json',
    title: 'Outpost galaxy definitions', type: 'object', additionalProperties: false,
    description: 'Creator proposals only. Maintainer bindings, operator policy and live server facts stay outside this document.',
    required: ['schema','project','version','credit','entries'],
    properties: {
      schema: { const: projectFormat }, project: { type: 'string', description:'Stable project ID shared by all revisions.',
        pattern:'^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$', maxLength:46,
        not: { enum:['base','prototype',...Object.getOwnPropertyNames(Object.prototype).map(k => k.toLowerCase()).filter(k => /^[a-z]/.test(k))] } },
      version: { type:'string', pattern:versionPattern, description:'Three dot-separated integers, each 0 through 999999.' },
      credit:{ ...fieldSchema(label), description:'One public credit line, up to 192 UTF-8 bytes.' },
      entries: { type:'array', description:'Give each entry a unique name. Companion documents address it by project ID and entry name.',
        minItems:1, maxItems:maximumEntries, items: { oneOf:[...available.values()].map(def => ({
        title: def.title, description:def.detail, type:'object', additionalProperties:false, required:['name','capability','values'],
        properties: { name: { ...fieldSchema(nameType), description:'Stable name within this project.' },
          capability: { const:def.capability, description:(def.feature ? 'Feature declaration ' : def.destination === 'builder' ? 'Source writer ' : 'Server operation ') + def.method },
          values:roleSchema(def,'author') }
      })) } }
    }
  };
}

function claims(contract, values) {
  if (typeof contract.writes === 'function') return contract.writes(values);
  return contract.writes.flatMap(([space,...names]) => {
    let keys = [[space]];
    for (const name of names) {
      const v = values[name];
      if (!Array.isArray(v)) { for (const key of keys) key.push(v); continue; }
      if (keys.length > 1) throw new Error('A write cannot expand a product of two lists.');
      keys = v.map(item => [...keys[0], item]);
    }
    return keys;
  });
}

export function expand(contract, entry, maintainer, operator) {
  const values = Object.freeze({
    ...roleFields(contract, 'author', entry.values, entry.name),
    ...roleFields(contract, 'maintainer', maintainer, entry.name),
    ...roleFields(contract, 'operator', operator, entry.name)
  });
  contract.validate?.(values);
  const writes = boundedArray(claims(contract, values), contract.feature ? 0 : 1, 4096, 'Write scopes').map(parts => {
    const [space,...keys] = boundedArray(parts, 2, 12, 'Write identity');
    if (typeof space !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(space))
      throw new Error('Invalid write namespace.');
    // Compare components, never joined unescaped paths. A number and its
    // decimal spelling represent the same server identity.
    return Object.freeze([space,...keys.map(v => {
      if (Number.isSafeInteger(v)) return String(v);
      if (typeof v !== 'string' || !v.length || v.length > 512 || /[^\x20-\x7e]/.test(v))
        throw new Error(`Invalid ${space} target.`);
      return v.toLowerCase();
    })]);
  });
  return Object.freeze({ values, writes:Object.freeze(writes) });
}

export function releaseIdentity(value) {
  assertId(value.galaxy);
  readField(handle, value.release, 'Release name');
  return { galaxy:value.galaxy, release:value.release };
}
