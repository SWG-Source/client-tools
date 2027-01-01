// These are operator-reviewed restrictions on native systems. Runtime subjects,
// price, votes and other live observations never come from project data.
import { id, token, integer, oneOf, list } from './fields.mjs';

const revision = integer(1, 2147483647);
const key = token(/^[A-Za-z][A-Za-z0-9_.-]*$/, 96, 'Use the exact installed key, including case.');
const template = token(/^object\/[a-z0-9_/-]+\.iff$/, 240, 'Use an installed server template under object/.');
const network = token(/^[1-9][0-9]{0,18}$/, 19, 'Use a persistent, positive network ID written as decimal text.');
const line = token(/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*:[A-Za-z0-9_.-]+$/, 128, 'Use table:key from an installed string table.');
const window = token(/^[1-9][0-9]{0,9}\/[1-9][0-9]{0,9}$/, 21, 'Use UTC start/end in whole Unix seconds.');
const duration = integer(1000, 2147483647);
const bounds = token(/^[A-Za-z][A-Za-z0-9_.-]*=[0-9]+[.][.][0-9]+$/, 128, 'Use the native resource attribute key followed by = and integer bounds low..high.');
const clockLimit = 2147483647;

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function networkId(value) {
  check(BigInt(value) > 0n && BigInt(value) <= 9223372036854775807n, 'Use an existing positive signed 64-bit network ID.');
}

function wholeSeconds(value) {
  check(value % 1000 === 0, 'The galaxy calendar uses whole seconds. Set the duration in multiples of 1000 ms.');
}

function times(values) {
  const [start, end] = values.window.split('/').map(Number);
  check(start < end && end <= clockLimit, 'Use an increasing UTC window supported by the galaxy calendar.');
  return { start, end };
}

function names(rows) {
  const labels = new Set();
  for (const row of rows) {
    const label = row.split('=')[0];
    check(!labels.has(label), 'Give each slot or attribute one rule.');
    labels.add(label);
  }
}

function ranges(rows, allowNegative = false) {
  names(rows);
  for (const row of rows) {
    const [low, high] = row.split('=')[1].split('..').map(Number);
    check(low >= (allowNegative ? -2147483648 : 0) && low <= high && high <= 2147483647,
      'Use ordered 32-bit bounds within the native attribute range.');
  }
}

function paths(...values) {
  for (const value of values)
    check(!value.includes('//') && !value.includes('..') && !value.endsWith('/'),
      'Use one canonical installed path for each asset.');
}

export const systemOperations = {
  'galaxy.avatar/1': {
    title: 'Check a character fitting',
    detail: 'Check one live body, shared template, morph ranges, equipment and profession against a reviewed creation profile. Preserve the saved appearance.',
    method: 'outpost_systems.avatar',
    fields: {
      species: oneOf('human', 'bothan', 'rodian', 'twilek', 'trandoshan', 'moncalamari', 'wookiee', 'zabrak', 'ithorian', 'sullustan'),
      body: token(/^object\/creature\/player\/[a-z0-9_]+\.iff$/, 160, 'Use the installed player body template.'),
      rig: token(/^object\/creature\/player\/shared_[a-z0-9_]+\.iff$/, 160, 'Use the body’s shared template with the reviewed rig.'),
      morphs: list(token(/^\/[A-Za-z0-9_/-]+=-?[0-9]+[.][.]-?[0-9]+$/, 160, 'Use /path=low..high in native integer units.')),
      wearables: list(token(/^[a-z][a-z0-9_]*=object\/[a-z0-9_/-]+\.iff$/, 256, 'Use slot=object/...iff for each optional fitting.'), 0),
      starts: list(key), migration: oneOf('preserve')
    },
    writes: [['avatar', 'species']],
    validate(v) {
      check(v.body.replace('/player/', '/player/shared_') === v.rig, 'Match the shared rig to the server body.');
      ranges(v.morphs, true);
      names(v.wearables);
      paths(...v.wearables, ...v.morphs.map(row => row.split('=')[0]));
    }
  },
  'galaxy.progression/1': {
    title: 'Recognize completed collection goals',
    detail: 'Count distinct, completed character slots and unlock one reviewed collection bit after the prerequisites are met.',
    method: 'outpost_systems.progression',
    fields: {
      track: id(), milestone: id(), scope: oneOf('character'), requires: list(key, 0), events: list(key),
      cap: integer(1, 32), unlock: key
    },
    writes: [['milestone', 'track', 'milestone'], ['collection-slot', 'unlock']],
    validate(v) {
      const slots = [...v.requires, ...v.events, v.unlock];
      check(new Set(slots.map(name => name.toLowerCase())).size === slots.length,
        'Keep the prerequisite, objective and unlock slots distinct.');
      check(v.cap <= v.events.length, 'Set a completion count reachable with the listed objectives.');
    }
  },
  'galaxy.ability/1': {
    title: 'Queue a trained attack',
    detail: 'Use an existing single-target command with its own cost, effects and cooldown. Limit its target modes and reach in metres.',
    method: 'outpost_systems.ability',
    fields: {
      action: key, behavior: oneOf('combat-command'), skill: key, target: oneOf('hostile'),
      range: integer(0, 2147483647), cost: oneOf('engine'), cooldown: key, cue: oneOf('engine'),
      modes: list(oneOf('pve', 'pvp'), 1, 2)
    },
    writes: v => [['action', v.action.toLowerCase()]]
  },
  'galaxy.schematic/1': {
    title: 'Check a manufacturing batch',
    detail: 'Match the crafter, active station, filled resource slots, experimental limits and remaining production count against the reviewed draft.',
    method: 'outpost_systems_trade.inspectBatch',
    fields: {
      schematic: token(/^object\/draft_schematic\/[a-z0-9_/-]+\.iff$/, 240, 'Use the installed draft template.'),
      revision, station: template, skills: list(key),
      inputs: list(token(/^[a-z0-9_/.-]+:[A-Za-z0-9_.-]+=[A-Za-z][A-Za-z0-9_-]*\*[1-9][0-9]{0,9}$/, 192, 'Use table:slot=resourceClass*quantity in draft order.')),
      quality: oneOf('engine'),
      experiments: list(token(/^[a-z0-9_/.-]+:[A-Za-z0-9_.-]+=-?[0-9]+(?:\.[0-9]+)?[.][.]-?[0-9]+(?:\.[0-9]+)?$/, 192, 'Use table:attribute=low..high in the draft’s own units.')),
      output: template, uses: revision
    },
    writes: [['schematic', 'schematic']],
    validate(v) {
      paths(v.schematic, v.station, v.output);
      names(v.inputs);
      names(v.experiments);
      for (const slot of v.inputs)
        check(Number(slot.split('*')[1]) <= 2147483647, 'Keep ingredient counts within the native integer range.');
      for (const rule of v.experiments) {
        const [low, high] = rule.split('=')[1].split('..').map(n => Math.fround(Number(n)));
        check(Number.isFinite(low) && Number.isFinite(high) && low <= high, 'Use ordered finite experimental bounds.');
      }
    }
  },
  'galaxy.resource/1': {
    title: 'Survey an active deposit',
    detail: 'Use the resource type’s network ID as the epoch. Require its current region, density, resource stats and a matching configured survey tool.',
    method: 'outpost_systems_trade.survey',
    fields: {
      world: id(), epoch: network, resource: key, regions: list(key), stats: list(bounds), survey: key,
      extraction: oneOf('engine'), depletion: oneOf('engine')
    },
    writes: [['deposit', 'world', 'epoch', 'resource', 'regions']],
    validate(v) {
      networkId(v.epoch);
      ranges(v.stats);
    }
  },
  'galaxy.economy/1': {
    title: 'Quote an owned item',
    detail: 'Bind one item and buyer to a seller’s expiring credit quote. Both players still confirm the actual transfer through secure trade.',
    method: 'outpost_systems_trade.economy',
    fields: { ledger: oneOf('secure-trade'), stock: network, fee: oneOf('none'), expires: duration, refund: oneOf('no-debit') },
    writes: [['ledger', 'ledger', 'stock'], ['physical-use', 'stock']],
    validate(v) {
      networkId(v.stock);
      wholeSeconds(v.expires);
    }
  },
  'galaxy.organization/1': {
    title: 'Appoint a city hall curator',
    detail: 'Let an existing citizen rotate approved hall-owned furniture in one room. The mayor sets the term and can revoke it there.',
    method: 'outpost_systems_trade.organization',
    fields: { organization: integer(1, 2147483647) },
    writes: [['delegation', 'organization']]
  },
  'galaxy.dialogue/1': {
    title: 'Offer a guarded interview',
    detail: 'Show eligible replies to one localized opening line. Each reply has a corresponding guard and closing line in the same order.',
    method: 'outpost_systems_story.dialogue',
    fields: {
      speaker: template, entry: id(), revision, lines: list(line, 1, 1), replies: list(line, 1, 8),
      guards: list(token(/^(?:always|(?:skill|slot|active|complete)=[A-Za-z][A-Za-z0-9_.-]*)$/, 128, 'Use always or a skill, slot, active or complete predicate followed by = and its key.'), 1, 8, false),
      exits: list(line, 1, 8, false)
    },
    writes: [['dialogue', 'speaker', 'entry']],
    validate(v) {
      paths(v.speaker);
      check(v.replies.length === v.guards.length && v.replies.length === v.exits.length,
        'Give every response exactly one guard and one closing line.');
    }
  },
  'galaxy.quest/1': {
    title: 'Offer a journal mission',
    detail: 'Check the issuer, installed task names and checkpoints. Show the native mission acceptance window and keep settlement in the journal.',
    method: 'outpost_systems_story.quest',
    fields: {
      quest: id(), revision, issuer: template, scope: oneOf('character'),
      objectives: list(key, 1, 16), events: oneOf('engine'), checkpoints: list(key, 1, 16),
      repeat: oneOf('once'), abandon: oneOf('journal'), settlement: oneOf('engine')
    },
    writes: [['quest', 'quest']],
    validate(v) {
      paths(v.issuer);
      check(v.checkpoints.every(name => v.objectives.includes(name)), 'Use only named mission tasks as checkpoints.');
    }
  },
  'galaxy.event/1': {
    title: 'Open a city event kiosk',
    detail: 'Reserve visits on one city kiosk during a UTC window. Pin the physical object, venue, sponsor and capacity for this occurrence.',
    method: 'outpost_systems_story.event',
    fields: {
      event: id(), sponsor: integer(1, 2147483647), venue: key, window,
      phases: oneOf('open-close'), objects: network, capacity: integer(1, 256),
      permissions: oneOf('visit'), cleanup: oneOf('release-admissions'), period: id()
    },
    writes: [['event', 'event', 'period'], ['capacity', 'objects'], ['physical-use', 'objects']],
    validate(v) {
      times(v);
      networkId(v.objects);
    }
  },
  'galaxy.encounter/1': {
    title: 'Warn and return to a lair',
    detail: 'Give an existing encounter actor an opening warning and an exit cue. Return it to its own home after combat if it strays beyond the native leash.',
    method: 'outpost_systems_combat.encounter',
    fields: {
      encounter: id(), zone: key, actors: list(key, 1, 1), cap: integer(1, 1), spawn: network,
      phases: oneOf('warn-return'), behavior: oneOf('native-leash'), leash: oneOf('home'),
      cues: list(line, 2, 2), credit: oneOf('engine')
    },
    writes: [['encounter', 'encounter'], ['encounter-actor', 'spawn']],
    validate(v) { networkId(v.spawn); }
  },
  'galaxy.instance/1': {
    title: 'Check a party member’s return',
    detail: 'Verify the reconnect window, original team, daily lockout and remaining room for a returning player. Admission stays with the instance manager.',
    method: 'outpost_systems_combat.rejoin',
    fields: {
      zone: key, difficulty: oneOf('native'), roster: oneOf('owner-party'), capacity: revision,
      join: oneOf('return-only'), checkpoints: list(oneOf('enter_one'), 1, 1), lockout: oneOf('daily'),
      reconnect: duration, exit: oneOf('exit_one')
    },
    writes: [['instance', 'zone', 'difficulty']],
    validate(v) { wholeSeconds(v.reconnect); }
  },
  'galaxy.faction/1': {
    title: 'Check a GCW service',
    detail: 'Offer the winning side its approved services while the visitor’s actual region, affiliation, standing and rank qualify.',
    method: 'outpost_systems_combat.faction',
    fields: {
      territory: token(/^gcw_region[A-Za-z0-9_.-]*$/, 96, 'Use an installed GCW region.'),
      factions: list(oneOf('imperial', 'rebel'), 2, 2), allegiance: oneOf('on-duty'),
      standing: token(/^-?[0-9]{1,4}[.][.]-?[0-9]{1,4}$/, 12, 'Use low..high in faction standing units.'),
      ranks: list(integer(0, 15), 1, 16), eligibility: oneOf('controlling-side'), window,
      credit: oneOf('engine'), services: list(id())
    },
    writes: [['territory', 'territory']],
    validate(v) {
      times(v);
      const [low, high] = v.standing.split('..').map(Number);
      check(low >= -5000 && low <= high && high <= 5000, 'The native standing range is −5000 through 5000.');
      check(v.ranks.every((rank, i) => !i || rank > v.ranks[i - 1]), 'Put the accepted GCW ranks in increasing order.');
    }
  },
  'galaxy.contest/1': {
    title: 'Time an ordered race',
    detail: 'Register solo entrants at the first physical gate. The course controller records each confirmed visit in order and ranks final times after closing.',
    method: 'outpost_systems_community.contest',
    fields: {
      season: id(), bracket: oneOf('on-foot', 'vehicle'),
      rules: token(/^[a-z][a-z0-9_-]*@[1-9][0-9]{0,9}$/, 96, 'Use the registered ruleset key followed by @ and its positive revision.'),
      roster: oneOf('solo'), consent: oneOf('explicit'), course: list(network, 2, 32), window,
      scoring: oneOf('elapsed-seconds'), tie: oneOf('share-rank'), forfeit: oneOf('withdraw'),
      correction: oneOf('sealed')
    },
    writes: v => [['contest', v.season, v.bracket], ['race-controller', v.course[0]], ...v.course.map(gate => ['physical-use', gate])],
    validate(v) {
      times(v);
      v.course.forEach(networkId);
      check(Number(v.rules.split('@')[1]) <= 2147483647, 'Keep the race revision in the native integer range.');
    }
  },
  'galaxy.discovery/1': {
    title: 'Mark a visited landmark',
    detail: 'Match the installed destination to its exact world coordinates and require a visit. Add a private datapad waypoint and one character collection bit.',
    method: 'outpost_systems_community.discovery',
    fields: {
      location: id(), world: id(), frame: oneOf('world'),
      position: token(/^-?[0-9]+(?:\.[0-9]+)?,-?[0-9]+(?:\.[0-9]+)?,-?[0-9]+(?:\.[0-9]+)?$/, 128, 'Use x,y,z in metres in the world frame.'),
      label: line, category: oneOf('red', 'blue', 'yellow', 'white', 'green', 'orange'),
      visibility: oneOf('visit'), destination: network, award: key
    },
    writes: [['landmark', 'world', 'location'], ['landmark-object', 'destination'], ['physical-use', 'destination'], ['collection-slot', 'award']],
    validate(v) {
      networkId(v.destination);
      check(v.position.split(',').every(n => Number.isFinite(Math.fround(Number(n)))),
        'Each coordinate must fit the engine’s finite position range.');
    }
  },
  'galaxy.social/1': {
    title: 'Coordinate a live performance',
    detail: 'Match named slots to actual performers at one stage. Deliver each scheduled line privately to participants who still qualify.',
    method: 'outpost_systems_community.social',
    fields: {
      activity: network, roles: list(id(), 1, 16), actions: list(oneOf('dance', 'music'), 1, 16, false),
      consent: oneOf('individual'), audience: oneOf('participants'), range: integer(1, 2147483647),
      timing: list(duration), lines: list(line, 1, 32, false), exit: oneOf('individual')
    },
    writes: [['performance', 'activity'], ['physical-use', 'activity']],
    validate(v) {
      networkId(v.activity);
      check(v.roles.length === v.actions.length, 'Assign one performance type to every role in order.');
      check(v.lines.length === v.timing.length, 'Supply one localized line per cue offset.');
      v.timing.forEach(wholeSeconds);
      check(v.timing.every((t, i) => !i || t > v.timing[i - 1]), 'Use increasing millisecond offsets from the start.');
    }
  },
  'galaxy.ballot/1': {
    title: 'Hold a city advisory vote',
    detail: 'Freeze the citizen roll when the mayor opens a poll in the hall. Keep individual votes private and publish aggregate results after closing.',
    method: 'outpost_systems_civic.ballot',
    fields: {
      sponsor: token(/^[1-9][0-9]{0,9}@[1-9][0-9]{0,18}$/, 30, 'Use the city ID followed by @ and the network ID of the booth inside its hall.'),
      decision: line, cycle: id(), revision, electorate: oneOf('opening-citizens'),
      choices: list(line, 2, 16), window, ballot: oneOf('single-final'), tally: integer(1, 256),
      tie: oneOf('no-winner'), outcome: oneOf('advisory'), disclosure: oneOf('aggregate-after-close')
    },
    writes(v) {
      const [city, booth] = v.sponsor.split('@');
      return [['ballot', city, v.decision, v.cycle], ['physical-use', booth]];
    },
    validate(v) {
      const [city, booth] = v.sponsor.split('@');
      check(Number(city) <= 2147483647, 'Use an installed city ID.');
      networkId(booth);
      times(v);
    }
  },
  'galaxy.reservation/1': {
    title: 'Queue one guild service',
    detail: 'Offer one guild place at a time. Use a named service volume or let a dedicated solo launch terminal manage its own radius. Require clear space before reuse.',
    method: 'outpost_systems_civic.reservation',
    fields: {
      owner: integer(1, 2147483647), pool: id(), revision, resources: list(network, 1, 1),
      capacity: integer(1, 1), eligibility: oneOf('guild-member'), window, allocation: oneOf('single-place'),
      order: oneOf('fifo'), offer: duration, recovery: oneOf('keep-deadline'),
      release: token(/^(?:[A-Za-z][A-Za-z0-9_.-]*|launch@[1-8]m)$/, 96,
        'Use an existing volume name or launch@Nm with N from 1 through 8 whole metres on a dedicated guild launch terminal.')
    },
    writes: [['pool', 'owner', 'pool'], ['capacity', 'resources'], ['physical-use', 'resources']],
    validate(v) {
      const { start, end } = times(v);
      networkId(v.resources[0]);
      check(!v.release.toLowerCase().startsWith('outpost_launch_'), 'Keep the generated launch volume name private to the terminal.');
      wholeSeconds(v.offer);
      check(v.offer <= (end - start) * 1000, 'An offer must fit within the service window.');
    }
  }
};
