import { decorationCatalogue, tableOperation } from './table.mjs';
import { id, token, text, integer, oneOf, list, digest } from './fields.mjs';

// Version 1 uses integer centimetres, milliseconds and server UTC seconds.
// Names resolve to reviewed stock resources or operator-built release inputs.
// Author strings never become script names, shell arguments or Java source.
export const shipSlot = /^(?:reactor|engine|shield_[01]|armor_[01]|capacitor|booster|droid_interface|bridge|hangar|targeting_station|cargo_hold|modification_[01]|weapon_(?:0|[1-9][0-9]?))$/;
const scene = token(/^[a-z][a-z0-9_]{0,62}$/);
const symbol = token(/^[a-z][a-z0-9_]{0,95}$/);
const iff = token(/^object\/(?:[a-z0-9_]+\/)+[a-z0-9_]+\.iff$/, 259, 'Use a canonical object template name.');
const cell = token(/^[a-z][a-z0-9_]{0,62}$/);
const zone = token(/^[a-z][a-z0-9_-]{0,63}$/);
const extent = list(integer(-100000000, 100000000), 4, 4, false);
const edge = token(/^[a-z][a-z0-9_]{0,62}:[a-z][a-z0-9_]{0,62}$/, 127, 'Use two cell names separated by a colon.');
const binding = token(/^[a-z][a-z0-9_-]{0,63}:[a-z][a-z0-9_.-]{0,95}$/, 161, 'Use a role followed by a colon and a reviewed identifier.');
const pinned = token(/^[a-z][a-z0-9_-]{0,63}:[0-9a-f]{64}$/, 129, 'Use the resource ID and the digest of its reviewed bytes.');
const phase = token(/^[a-z][a-z0-9_-]{0,63}:[1-9][0-9]{0,9}$/, 76, 'Use a phase ID and a duration in milliseconds, in whole multiples of 1000.');
const accessPoints = list(token(/^[a-z][a-z0-9_-]{0,63}:-?(?:0|[1-9][0-9]{0,7}):-?(?:0|[1-9][0-9]{0,7})$/,
  96, 'Use name:x:z in scene centimetres.'), 1, 64);
const operatorTask = (title, detail, method) => ({ title, detail, method, destination: 'builder' });

function insist(ok, message) {
  if (!ok) throw new Error(message);
}

export function indexed(values, title) {
  const index = new Map();
  for (const encoded of values) {
    const [label, ...rest] = encoded.split(':');
    insist(!index.has(label), `${title} repeats the assignment for ${label}.`);
    index.set(label, rest.join(':'));
  }
  return index;
}

function complete(keys, values, title) {
  const mapped = indexed(values, title);
  insist(keys.length === mapped.size && keys.every(k => mapped.has(k)), `${title} needs exactly one binding per declared name.`);
  return mapped;
}

function bounds([minX, minZ, maxX, maxZ]) {
  const [w,s,e,n] = [minX,minZ,maxX,maxZ].map(n => Math.fround(Math.fround(n)/100));
  insist(w < e && s < n, 'Use increasing limits that remain distinct at game coordinate precision.');
}

// These stock dependencies are release inputs. No project owns a private
// copy of the galaxy's compiled dictionaries or these stock appearances.
// The release still requires one exact post-build digest for each path.
export const sharedInputPaths = Object.freeze([
  'string/en/static_item_n.stf','string/en/static_item_d.stf','misc/object_template_crc_string_table.iff',
  ...decorationCatalogue.map(([, , ,stem]) => 'appearance/'+stem+'.apt')
]);
const commonInputs = new Set(sharedInputPaths);
export const sharedInput = path => commonInputs.has(path);

export function assetMember(row) {
  const [path, size, sha256] = row.split(':');
  const bytes = Number(size);
  insist(Number.isSafeInteger(bytes) && bytes > 0 && bytes <= 512 * 1024 * 1024,
    'A required client file must be between 1 byte and 512 MiB.');
  return { path, bytes, sha256 };
}

export function tokenNames(value) {
  const found = value.match(/%[A-Za-z]{2}|%%/g) ?? [];
  insist(!value.replace(/%[A-Za-z]{2}|%%/g, '').includes('%'), 'A percent sign needs a supported token or a second percent sign.');
  return found;
}

export const worldOperations = {
  'galaxy.assets/1': {
    ...operatorTask('Require matching client files', 'Pin every effective client resource, eligible build and source SKU before admission.', 'prepareAssets'),
    fields: {
      galaxyId: id(), releaseId: id(), sequence: integer(1, Number.MAX_SAFE_INTEGER),
      clientBuilds: list(digest(), 1, 16), sku: list(integer(0, 3), 1, 4),
      capabilities: list(token(/^web\.[a-z][a-z-]*\/1$/, 64), 0, 20),
      members: list(token(/^(?:appearance|object|texture|shader|datatables|string|mesh|skeleton|animation|effect|ui|terrain|cockpit|clientdata|misc|sample)\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(?:iff|stf|dds|tga|msh|apt|lod|sat|skt|mgn|ans|sht|prt|pob|trn|flr|cdf|wav):[1-9][0-9]{0,8}:[0-9a-f]{64}$/,
        345, 'Use a canonical asset name, byte length and SHA-256 separated by colons.'), 1, 1024),
      requiredRootSha256: digest(), signature: oneOf('release-ed25519')
    },
    writes: v => v.members.map(row => ['required-member', assetMember(row).path]),
    validate(v) {
      const files = v.members.map(assetMember);
      insist(files.every(f => f.path.length <= 259), 'A virtual file name exceeds the supported length.');
      insist(new Set(files.map(f => f.path)).size === files.length, 'Required files repeat a virtual name.');
      insist(files.reduce((n, f) => n + f.bytes, 0) <= 8 * 1024 ** 3, 'Required files exceed the release limit of 8 GiB.');
    }
  },
  'galaxy.strings/1': {
    ...operatorTask('Add a translated string', 'Reserve a symbolic key and its numeric STF entry together. Keep the substitution sequence intact.', 'prepareStrings'),
    fields: {
      namespace: id(), table: symbol, locale: token(/^[a-z]{2}(?:_[a-z]{2})?$/, 5), key: symbol,
      numericId: integer(1, 4294967294), text: text(2048),
      tokens: list(token(/^%(?:[A-Za-z]{2}|%)$/, 3), 0, 64, false), baseline: oneOfOrHash('new')
    },
    writes: [['string-key', 'table', 'locale', 'key'], ['string-number', 'table', 'locale', 'numericId']],
    validate(v) {
      insist(JSON.stringify(tokenNames(v.text)) === JSON.stringify(v.tokens), 'The translation changes the approved substitution tokens.');
    }
  },
  'galaxy.table/1': tableOperation,
  'galaxy.template/1': {
    ...operatorTask('Register a decorative template', 'Add an inert furniture leaf and matching shared template with a reviewed appearance. The base owns behavior.', 'prepareTemplate'),
    fields: {
      identity: symbol, parent: oneOf('object/tangible/furniture/base/furniture_base.iff'),
      roles: list(oneOf('server', 'shared'), 2, 2), fields: list(oneOf('objectName', 'detailedDescription', 'appearanceFilename'), 3, 3),
      strings: list(symbol, 1, 1), appearance: token(/^appearance\/[a-z0-9_]+\.(?:apt|lod|msh)$/, 200),
      recipes: list(id(), 0, 0)
    },
    writes: [['template', 'identity']],
    validate(v) {
      insist(!v.recipes.length, 'A decorative leaf cannot install behavior. Declare recipes in the assembly contract.');
      insist(v.strings[0] === v.identity, 'Use the same item key in both name and description tables.');
    }
  },
  'galaxy.structure/1': {
    title: 'Bind a walkable interior', detail: 'Check portal connectivity and resolve a reachable exit in an installed structure.',
    method: 'outpost_world.interiorDirections',
    fields: {
      structure: iff, footprint: extent, cells: list(cell, 1, 128), portals: list(edge, 0, 256),
      floors: list(pinned, 1, 128), collision: digest(), access: oneOf('admin', 'permitted'),
      exits: list(cell, 1, 32), migration: list(edge, 0, 128)
    },
    writes: [['interior', 'structure']],
    validate(v) {
      bounds(v.footprint);
      const graph = new Map(v.cells.map(k => [k, new Set()]));
      complete(v.cells, v.floors, 'Floor files');
      for (const key of v.exits) insist(graph.has(key), 'An exit must be in the cell list.');
      for (const [old, next] of indexed(v.migration, 'Old cell map')) {
        insist(!graph.has(old) && graph.has(next), 'Map only retired cells to existing cells.');
      }
      for (const portal of v.portals) {
        const [a,b] = portal.split(':');
        insist(graph.has(a) && graph.has(b) && a !== b && !graph.get(a).has(b), 'Each portal must connect two distinct known cells once.');
        graph.get(a).add(b); graph.get(b).add(a);
      }
      const reachable = new Set(v.exits);
      for (const k of reachable) for (const endpoint of graph.get(k)) reachable.add(endpoint);
      insist(reachable.size === graph.size, 'At least one room has no route to an exit.');
    }
  },
  'galaxy.ship/1': {
    title: 'Check ship boarding', detail: 'Bind the hull, control device, deed, chassis, interior and pilot certification to a single boarding rule.',
    method: 'outpost_world.canBoard',
    fields: {
      hullId: id(), chassisKey: symbol, shipTemplate: iff, deviceTemplate: iff, deedTemplate: iff, certification: symbol,
      fittings: list(token(/^(?:stock|[a-z][a-z0-9_]{0,47}:[a-z][a-z0-9_]{0,95})$/,145,
        'Use stock alone to allow normal refitting. For a fixed build list each slot:descriptor and use empty for a vacant slot.'),1,115),
      interiorId: token(/^datatables\/ship_interiors\/[a-z][a-z0-9_]{0,95}\.iff$/,128), stations: list(token(/^(?:pilot|terminal|operations|turret[1-9][0-9]?):[a-z][a-z0-9_]{0,62}$/, 80,
        'Use a role and cell, for example pilot:bridge. Number each turret starting at 1.'), 1, 32),
      boardingPolicy: oneOf('owner-pilot', 'owner-group')
    },
    writes: [['hull','hullId'], ['chassis','chassisKey'], ['ship-device','deviceTemplate'], ['ship-deed','deedTemplate']],
    validate(v) {
      const stations = indexed(v.stations, 'Crew stations');
      if (v.fittings.includes('stock')) {
        insist(v.fittings.length === 1, 'Choose either stock refits or an exact loadout.');
      } else {
        const equipment = indexed(v.fittings, 'Ship equipment slots');
        insist([...equipment.keys()].every(k => shipSlot.test(k)), 'Use exact server chassis slot names.');
        insist(['engine','reactor'].every(key => equipment.has(key) && equipment.get(key) !== 'empty'),
          'Bind an installed reactor and engine.');
      }
      insist(v.interiorId === 'datatables/ship_interiors/'+v.chassisKey+'.iff', 'Use this chassis’s interior table.');
      // A single-pilot cabin can contain both the pilot chair and ship terminal.
      const turrets = [...stations.keys()].filter(k => k.startsWith('turret'));
      insist(turrets.every((_,i) => stations.has('turret'+(i+1))), 'Number turret stations consecutively from 1.');
      insist(stations.has('pilot') && [...stations.values()].every(name => cell.pattern.test(name)),
        'Reserve a pilot station and use actual cell names. Several roles may share a cabin.');
      insist(new Set([v.shipTemplate, v.deviceTemplate, v.deedTemplate]).size === 3, 'Ship, device and deed must be different templates.');
    }
  },
  'galaxy.world/1': {
    title: 'Define a region', detail: 'Check an object or spawn against the active scene, region and reserved entry points.',
    method: 'outpost_world.contains',
    fields: {
      world: scene, region: zone, frame: oneOf('scene-cm'), bounds: extent,
      objects: list(iff, 0, 128), spawns: list(iff, 0, 128), phase: id(),
      discovery: oneOf('public', 'hidden'), access: accessPoints, migration: id()
    },
    writes: [['region','world','region','phase']],
    validate(v) {
      bounds(v.bounds);
      indexed(v.access, 'World access');
      const [w,s,e,n] = v.bounds;
      for (const point of v.access) {
        const [, x,z] = point.split(':').map(Number);
        const cm = n => Math.fround(Math.fround(n)/100);
        insist(x >= w && x < e && z >= s && z < n && cm(x) >= cm(w) && cm(x) < cm(e) &&
          cm(z) >= cm(s) && cm(z) < cm(n), 'Place each entry point inside the region at native coordinate precision.');
      }
      insist(v.objects.length + v.spawns.length > 0, 'Bind an object or spawn to this region.');
    }
  },
  'galaxy.rules/1': {
    title: 'Bind a saved rule revision', detail: 'Gate state migration on the exact installed behavior and next supported revision.',
    method: 'outpost_world.ruleRevision',
    fields: {
      behavior: oneOf('outpost.world.directory', 'outpost.systems.field_station', 'outpost.systems.tool_actions'),
      source: digest(), dependencies: list(pinned, 0, 64), savedSchema: integer(1, 2147483647),
      migration: token(/^(?:first|[1-9][0-9]{0,9}->[1-9][0-9]{0,9})$/, 22), rollback: oneOf('freeze', 'compatible-reader'), approval: digest()
    },
    writes: [['behavior','behavior']],
    validate(v) {
      indexed(v.dependencies, 'Behavior dependencies');
      insist(v.rollback === 'freeze' || v.behavior === 'outpost.world.directory',
        'Only the read-only directory supports the previous schema.');
      insist(v.migration === (v.savedSchema === 1 ? 'first' : (v.savedSchema - 1) + '->' + v.savedSchema),
        'Supply the exact previous-to-current saved revision.');
    }
  },
  'galaxy.vehicle/1': {
    title: 'Check vehicle seats', detail: 'Reserve one control seat and distinct rider seats. Let the game validate the actual rider and mount.',
    method: 'outpost_world.canRide',
    fields: {
      vehicle: iff, driver: oneOf('owner'), seats: list(symbol, 1, 26), rig: digest(),
      surfaces: list(oneOf('land', 'water'), 1, 2), drive: oneOf('stock-mount'), cargo: oneOf('stock', 'none'),
      recovery: oneOf('stock-dismount')
    },
    writes: [['vehicle','vehicle']],
    validate(v) {
      insist(v.seats.every((s,i) => s === (i ? 'rider'+i : 'driver')),
        'Use driver followed by rider1, rider2 and the remaining numbered rider seats in order.');
    }
  },
  'galaxy.trajectory/1': {
    title: 'Order projectile contacts', detail: 'Use the stock shot and collision result. Accept the first eligible contact within its lifetime.',
    method: 'outpost_world.firstContact',
    fields: {
      profile: id(), model: oneOf('stock-projectile'), guidance: oneOf('direct', 'targeted'),
      forces: oneOf('stock'), collision: oneOf('server-sweep', 'stock-arrival'), contacts: oneOf('earliest-then-id'),
      visibility: oneOf('stock'), lifetime: integer(1, 2147483647)
    },
    writes: [['trajectory','profile']],
    validate(v) {
      insist(v.collision !== 'stock-arrival' || v.guidance === 'targeted',
        'The atmospheric launcher binds a targeted projectile to the server-selected ship.');
    }
  },
  'galaxy.terrain/1': {
    title: 'Bind a terrain revision', detail: 'Coordinate visual tiles, physics, traversal, seam ownership and recovery before a server transfer.',
    method: 'outpost_world.terrainLanding',
    fields: {
      world: scene, region: zone, frame: oneOf('scene-cm'), base: id(), deployment: id(),
      geometry: list(pinned, 1, 256), collision: list(pinned, 1, 256), traversal: list(pinned, 1, 256),
      water: list(pinned, 0, 256), seams: list(pinned, 0, 512), access: accessPoints, migration: id()
    },
    writes: v => [['terrain-region',v.world,v.region],...v.geometry.map(t => ['terrain-tile',v.world,t.split(':')[0]])],
    validate(v) {
      const tiles = [...indexed(v.geometry, 'Visual tiles').keys()];
      complete(tiles, v.collision, 'Collision tiles'); complete(tiles, v.traversal, 'Traversal tiles');
      for (const k of indexed(v.water,'Water tiles').keys()) insist(tiles.includes(k), 'Declare water only for known tiles.');
      insist(v.geometry.length === 1 || v.seams.length, 'Multiple tiles need a shared seam contract.');
      indexed(v.seams, 'Surface seams'); indexed(v.access, 'Recovery points');
      insist(v.base !== v.deployment, 'Choose a different release name for changed terrain.');
    }
  },
  'galaxy.atmosphere/1': {
    title: 'Schedule planetary phases', detail: 'Resolve a phase against the galaxy clock with the same lighting, surface and consumer names throughout the release.',
    method: 'outpost_world.conditions',
    fields: {
      world: scene, regions: list(zone, 1, 64), deployment: id(), dayLength: integer(1000, 2147483000),
      calendar: list(phase, 1, 128), fronts: list(binding, 0, 128), lighting: list(binding, 1, 128),
      overrides: list(binding, 0, 64), surfaces: list(binding, 1, 128), consumers: list(binding, 1, 128), migration: id()
    },
    writes: [['climate','world','regions']],
    validate(v) {
      const phases = indexed(v.calendar, 'Planetary calendar');
      const keys = [...phases.keys()];
      const milliseconds = [...phases.values()].map(Number);
      insist(milliseconds.every(n => n % 1000 === 0) && milliseconds.reduce((a,b) => a+b, 0) === v.dayLength,
        'Use whole-second multiples of 1000 milliseconds. The phase durations must total the day length.');
      complete(keys, v.lighting, 'Lighting'); complete(keys, v.surfaces, 'Surface phases');
      for (const k of indexed(v.fronts, 'Weather fronts').keys()) insist(phases.has(k), 'Assign weather to a declared phase.');
      for (const [,name] of indexed(v.consumers, 'Consumers')) insist(phases.has(name), 'Each service needs a known active phase.');
      for (const [region,name] of indexed(v.overrides, 'Region overrides'))
        insist(v.regions.includes(region) && phases.has(name), 'An override needs a declared region and phase.');
    }
  }
};

function oneOfOrHash(keyword) {
  return token(new RegExp('^(?:' + keyword + '|[0-9a-f]{64})$'), 64);
}
