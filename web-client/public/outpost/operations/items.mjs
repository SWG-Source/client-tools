// These are bindings for the matching server library. Selectors are never
// filesystem paths, actor IDs from a request, script names or award commands.
import { id, integer, list, oneOf, token } from './fields.mjs';

const template = token(/^object\/(?:[a-z0-9_]+\/)+[a-z0-9_]+\.iff$/, 259, 'Select a registered server object template.');
const furnishing = token(/^object\/tangible\/(?:[a-z0-9_]+\/)+[a-z0-9_]+\.iff$/, 259, 'Select an installed tangible template.');
const npc = token(/^object\/(?:mobile|creature)\/(?:[a-z0-9_]+\/)*[a-z0-9_]+\.iff$/, 259, 'Use a registered NPC template.');
const appearance = token(/^appearance\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:apt|sat|lod|msh)$/, 259,
  'Use the exact installed appearance reported by the server.');
const stringKey = token(/^[a-z0-9_]+(?:\/[a-z0-9_]+)*:[a-z0-9_]+$/, 192, 'Use an approved table:key without substitutions.');
const symbol = token(/^[a-zA-Z0-9_]+$/, 128, 'Use the exact registered name.');
const slot = token(/^[a-z0-9_]+$/, 128, 'Use a permanent lowercase collection slot.');
const network = token(/^[1-9][0-9]{0,18}$/, 19, 'Use a positive decimal server object ID as a string.');
const marker = token(/^[a-zA-Z0-9_]+@-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?,-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?,-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/, 192,
  'Use the installed arrival marker’s cell@x,y,z in local metres, without spaces or exponents.');
const milliseconds = integer(1, 2147483647);
const one = integer(1, 1);
const zero = integer(0, 0);
const quest = token(/^[a-z0-9_]+(?:\/[a-z0-9_]+)*$/, 192, 'Use the registered quest name without the quest/ prefix.');
const revision = id();
function requireRule(ok, reason) {
  if (!ok) throw new Error(reason);
}
function checkNetwork(value) {
  requireRule(BigInt(value) <= 9223372036854775807n, 'The object ID exceeds the server’s positive signed range.');
}
function checkQuest(value) {
  requireRule(!value.startsWith('quest/'), 'Omit the quest/ prefix from the registered quest name.');
}

export const itemOperations = {
  'galaxy.grant/1': {
    title: 'Recognize a completed quest with a title',
    detail: 'Use one permanent title bit on the qualifying character. The server rechecks the recorded completion, prerequisites and slot before writing.',
    method: 'outpost_items.grant',
    fields: {
      entitlementId: slot, eligibility: quest, scope: oneOf('character'), limit: one,
      consume: oneOf('keep'), reward: slot, fallback: oneOf('read-existing-slot')
    },
    writes: [['entitlement', 'entitlementId'], ['collection-slot', 'reward']],
    validate(v) {
      checkQuest(v.eligibility);
      requireRule(v.entitlementId === v.reward, 'Use the title slot itself as the permanent entitlement key.');
    }
  },
  'galaxy.placement/1': {
    title: 'Turn an installed furnishing in place',
    detail: 'The homeowner selects a reviewed yaw for a rotationally symmetric fixture. Its room, footprint and item count stay fixed.',
    method: 'outpost_items_house.placement',
    fields: {
      item: furnishing, parent: oneOf('player-house'), cell: symbol, clearance: oneOf('rotation-invariant'),
      rotations: list(integer(0, 359), 2, 360), cost: one, packing: oneOf('native-single-item')
    },
    writes: [['furnishing-yaw', 'item', 'cell']]
  },
  'galaxy.interaction/1': {
    title: 'Switch a household fixture',
    detail: 'One owner-only action changes the native on condition in one direction. Bind the reverse action separately.',
    method: 'outpost_items_house.interaction',
    fields: {
      provider: furnishing, action: id(), verb: oneOf('set-power'), label: stringKey,
      states: list(oneOf('off', 'on'), 1, 1), parameters: oneOf('owner-only'),
      transition: oneOf('on', 'off'), cooldown: integer(0, 2147483647)
    },
    writes: [['radial', 'provider', 'action'], ['power-from', 'provider', 'states']],
    validate(v) {
      requireRule(v.states[0] !== v.transition, 'Choose the other power state as the destination.');
    }
  },
  'galaxy.assembly/1': {
    title: 'Recognize a complete four-piece collection',
    detail: 'Check all four native recipe positions against distinct eligible inventory items. Set one character collection bit and leave the pieces intact.',
    method: 'outpost_items.assembly',
    fields: {
      recipe: id(), revision, slots: list(template, 4, 4), states: oneOf('uncombined'),
      consumption: oneOf('keep-all'), products: list(slot, 1, 1), recovery: oneOf('read-existing-slot')
    },
    writes: [['assembly', 'recipe'], ['assembly-slot', 'slots'], ['collection-slot', 'products']]
  },
  'galaxy.exhibit/1': {
    title: 'Change a static hologram’s projection',
    detail: 'An owner can change the native hologram quality of a dedicated, invulnerable display actor already installed in the room.',
    method: 'outpost_items_house.exhibit',
    fields: {
      display: npc, slot: oneOf('projection'), source: oneOf('resident-hologram'), model: appearance,
      transform: oneOf('fixed-origin'), variants: list(oneOf('quality1', 'quality2', 'quality3', 'quality4'), 2, 4),
      audience: oneOf('native-visibility'), attachments: zero
    },
    writes: [['display', 'display', 'slot']]
  },
  'galaxy.hireling/1': {
    title: 'Use an existing venue greeter',
    detail: 'Reserve one installed actor by server ID and show an approved localized greeting to the visitor who asks for it.',
    method: 'outpost_items_house.hireling',
    fields: {
      contract: network, role: oneOf('greeter'), appearances: list(npc), staffing: one,
      greeting: stringKey, trade: oneOf('disabled')
    },
    writes: [['staff', 'contract'], ['physical-use', 'contract']],
    validate(v) { checkNetwork(v.contract); }
  },
  'galaxy.companion/1': {
    title: 'Call an active familiar to heel',
    detail: 'Ask an already active familiar to follow its registered controller using the native pet command. Calling and storage remain with the game.',
    method: 'outpost_items.companion',
    fields: {
      device: template, species: symbol, rig: appearance, role: oneOf('familiar'), limit: one,
      activities: list(oneOf('follow'), 1, 1), lifecycle: oneOf('native'), attachments: oneOf('none')
    },
    writes: [['familiar', 'device']]
  },
  'galaxy.equipment/1': {
    title: 'Wear a compatible item in an empty slot',
    detail: 'Match the body, skills and biological link, then equip one wearable with no available sockets from direct inventory.',
    method: 'outpost_items.equipment',
    fields: {
      family: token(/^object\/tangible\/wearables\/(?:[a-z0-9_]+\/)*[a-z0-9_]+\.iff$/, 259, 'Choose a registered wearable.'),
      bodies: list(token(/^object\/creature\/player\/[a-z0-9_]+\.iff$/, 259, 'Choose a playable body template.')),
      slots: list(symbol, 1, 1), skills: list(symbol, 0, 32), channels: oneOf('native'),
      layer: oneOf('equipment'), sockets: oneOf('none'), removal: oneOf('native')
    },
    writes: [['wearable', 'family']]
  },
  'galaxy.benefit/1': {
    title: 'Apply an existing single-effect quest benefit',
    detail: 'Bind one qualifying quest to a visible, removable personal buff. Its effect, group, magnitude, duration and removal rules must match the installed data.',
    method: 'outpost_items.benefit',
    fields: {
      subject: token(/^character:[a-z0-9_]+(?:\/[a-z0-9_]+)*$/, 202, 'Use character: followed by a registered quest name.'),
      stat: token(/^[a-z0-9_]+:[a-zA-Z0-9_]+$/, 192, 'Use a native buff name and its single effect key, separated by a colon.'),
      amount: integer(1, 16777216), stackGroup: symbol, stack: oneOf('exclusive'),
      duration: milliseconds, cost: zero, cooldown: zero, dispel: oneOf('player-and-death')
    },
    writes: [['benefit-group', 'stackGroup'], ['quest-benefit', 'subject']],
    validate(v) {
      checkQuest(v.subject.slice('character:'.length));
      requireRule(v.duration % 1000 === 0, 'Select a native duration in whole seconds expressed as milliseconds.');
    }
  },
  'galaxy.transit/1': {
    title: 'Move between two surveyed points in one room',
    detail: 'A homeowner may move to a visible, unoccupied marker in the same cell. Both installed endpoints must belong to this deployment.',
    method: 'outpost_items_house.transit',
    fields: {
      route: id(), origin: network, destination: network, arrival: marker,
      fallback: oneOf('retain-origin'), travelers: oneOf('owner'), fare: oneOf('free'),
      capacity: one, mode: oneOf('same-cell'), cooldown: zero, deployment: integer(1, Number.MAX_SAFE_INTEGER)
    },
    writes: [['route', 'origin', 'route'], ['physical-use', 'origin'], ['arrival', 'destination']],
    validate(v) {
      checkNetwork(v.origin);
      checkNetwork(v.destination);
      requireRule(v.origin !== v.destination, 'Use two distinct installed markers.');
      for (const value of v.arrival.split('@')[1].split(',')) {
        const n = Math.fround(Number(value));
        requireRule(Number.isFinite(n) && (n !== 0 || !/[1-9]/.test(value)), 'A marker coordinate is outside the game’s representable range.');
      }
    }
  },
  'galaxy.facility/1': {
    title: 'Control deposits into an owner’s storage unit',
    detail: 'Restrict incoming items by type, room, access window and native container space. Existing withdrawal and recovery paths stay open.',
    method: 'outpost_items_house.facility',
    fields: {
      facility: furnishing, structure: network, cell: symbol, access: list(oneOf('owner'), 1, 1),
      capacity: integer(1, 2147483647),
      schedule: token(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/, 41,
        'Use two whole-second UTC timestamps separated by a slash.'),
      contents: list(furnishing), modifiers: oneOf('none'), retirement: oneOf('allow-withdrawal')
    },
    writes: [['storage', 'structure', 'cell', 'facility']],
    validate(v) {
      checkNetwork(v.structure);
      const stamps = v.schedule.split('/');
      const times = stamps.map(Date.parse);
      requireRule(times.every((t, i) => Number.isFinite(t) && new Date(t).toISOString() === stamps[i].replace('Z', '.000Z')) &&
        times[0] < times[1], 'Provide a real UTC opening time and a later exclusive closing time.');
    }
  },
  'galaxy.activity/1': {
    title: 'Offer a private Galactic Tiles session',
    detail: 'Reserve one cabinet seat and open the native Mahjong interface. Client scores stay local and cannot issue rewards.',
    method: 'outpost_items_sessions.activity',
    fields: {
      station: furnishing, activity: oneOf('mahjong'), duration: milliseconds, participants: one,
      fee: oneOf('free'), exit: oneOf('leave-or-expire'), scoring: oneOf('local-only'), reward: oneOf('none')
    },
    writes: [['cabinet', 'station']]
  },
  'galaxy.custody/1': {
    title: 'Lend one use of a household switch',
    detail: 'The owner offers a named guest one temporary activation of a dedicated fixture. The owner can revoke the right without transferring the object.',
    method: 'outpost_items_sessions.custody',
    fields: {
      policy: id(), revision, subject: network, rights: list(oneOf('activate'), 1, 1),
      transfer: oneOf('none'), term: milliseconds, recall: oneOf('owner'), recovery: oneOf('revoke-on-unload')
    },
    writes: [['custody', 'policy'], ['guest-switch', 'subject'], ['physical-use', 'subject']],
    validate(v) { checkNetwork(v.subject); }
  },
  'galaxy.consent/1': {
    title: 'Ask one guest to preview a private stage effect',
    detail: 'The invited player can decline or accept a single private Dazzle cue in the current room. The answer applies only to this offer.',
    method: 'outpost_items_sessions.consent',
    fields: {
      policy: id(), revision, purpose: oneOf('private-dazzle'), audience: oneOf('participant-only'),
      context: oneOf('same-room'), validity: milliseconds, withdrawal: oneOf('until-playback')
    },
    writes: [['consent', 'policy']]
  }
};
