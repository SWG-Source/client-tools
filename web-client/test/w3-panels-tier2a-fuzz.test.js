import test from 'node:test';
import assert from 'node:assert/strict';

import { mountGalaxyPanel } from '../public/parity-galaxy.js';
import { mountCharacterPanel } from '../public/parity-character.js';
import { mountInteractionPanel } from '../public/parity-interaction.js';

function createMockDom() {
  class MockEl {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.hidden = false;
      this.name = '';
      this.type = '';
      this.id = '';
      this.rows = 0;
      this.min = '';
      this.max = '';
      this.placeholder = '';
      this.dataset = {};
      this.style = {};
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.ownerDocument = doc;
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    removeAttribute(k) { this.attributes.delete(k); }
    appendChild(child) {
      if (child.parentNode && child.parentNode !== this) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    replaceChildren(...nodes) {
      for (const ch of this.children) ch.parentNode = null;
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    get firstChild() { return this.children[0] ?? null; }
    collectText() {
      const parts = [];
      if (this.textContent) parts.push(this.textContent);
      for (const ch of this.children) parts.push(ch.collectText());
      return parts.filter(Boolean).join('\n');
    }
  }

  const doc = {
    createElement(tag) { return new MockEl(tag); },
  };
  const container = new MockEl('div');
  return { doc, container };
}

function createMockRuntime(initial = {}) {
  const subs = new Set();
  let current = initial;
  return {
    getSnapshot() { return current; },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    emit(next) {
      current = next;
      for (const fn of subs) fn(next);
    },
    listenerCount() { return subs.size; },
  };
}

const TOP_LEVEL_FUZZ = [{}, null, undefined, [null], [undefined], [42], 'bad', 123];
const ARRAY_FUZZ = [
  [null],
  [undefined],
  [42],
  ['bad'],
  [[]],
  [{}],
  [null, undefined, 42, 'bad', []],
];
const CONTAINER_FUZZ = ['bad', 123, null, undefined, []];

function fuzzPanel(name, mountFn, buildArraySnap, buildContainerSnap, validSnap, expectedToken) {
  test(`${name}: survives malformed snapshots, array items, containers, and destroy`, () => {
    const { doc, container } = createMockDom();
    const runtime = createMockRuntime({});
    const panel = mountFn(container, runtime, { document: doc });

    for (const payload of TOP_LEVEL_FUZZ) {
      assert.doesNotThrow(() => panel.update(payload), `${name} update(${JSON.stringify(payload)})`);
    }

    for (const arr of ARRAY_FUZZ) {
      assert.doesNotThrow(() => panel.update(buildArraySnap(arr)), `${name} array fuzz ${JSON.stringify(arr)}`);
    }

    for (const bad of CONTAINER_FUZZ) {
      assert.doesNotThrow(() => panel.update(buildContainerSnap(bad)), `${name} container fuzz ${JSON.stringify(bad)}`);
    }

    assert.doesNotThrow(() => panel.update(validSnap));
    const rendered = panel.el.collectText();
    assert.ok(rendered.includes(expectedToken), `${name} should still render valid entry "${expectedToken}"`);

    assert.equal(runtime.listenerCount(), 1);
    panel.destroy();
    assert.equal(runtime.listenerCount(), 0);
    assert.equal(container.children.length, 0);
    assert.doesNotThrow(() => panel.destroy());
    assert.doesNotThrow(() => panel.update(validSnap));
  });
}

fuzzPanel(
  'parity-galaxy',
  mountGalaxyPanel,
  (arr) => ({
    planet: 'tatooine',
    mapLocations: arr,
    planetMapLocations: arr,
    travelPoints: arr,
    missions: { browser: arr, rawIds: arr },
    quests: {
      active: [...arr, { title: 'Broken Quest', tasks: arr }],
      completed: arr,
    },
    group: { members: arr, lootRule: 'master' },
    guilds: arr,
    guildRoster: arr,
    chat: { connected: true, rooms: arr, messages: arr },
    social: { friends: arr, ignored: arr, who: arr },
    gcw: { summary: null, regions: arr, groups: arr },
    support: { tickets: arr, activity: null, article: null },
    holocron: null,
  }),
  (bad) => ({
    loopTimes: bad,
    mapLocations: bad,
    planetMapLocations: bad,
    ticketPurchaseMode: bad,
    travelPoints: bad,
    missions: bad,
    quests: bad,
    group: bad,
    guilds: bad,
    guildRoster: bad,
    chat: bad,
    social: bad,
    gcw: bad,
    support: bad,
    holocron: bad,
  }),
  {
    planet: 'naboo',
    mapLocations: [null, { locationName: 'Theed Starport', x: 10, y: 20 }],
    travelPoints: [undefined, { name: 'Theed', cost: 250, interplanetary: true }],
    missions: { browser: [42, { title: 'Deliver Cargo', payment: 500 }], rawIds: [null, 7] },
    quests: { active: ['bad', { title: 'Naboo Rescue', tasks: [null, { completed: true }] }], completed: [] },
    group: { members: [null, { name: 'Leia', level: 80, isLeader: true }], lootRule: 'freeForAll' },
    guilds: [42, { guildName: 'Alliance', memberTitle: 'Officer' }],
    guildRoster: [],
    chat: {
      connected: true,
      rooms: [null, { id: 1, title: 'General', memberCount: 3 }],
      messages: [undefined, { roomName: 'General', sender: 'Luke', text: 'Hello' }],
    },
    social: { friends: [null, { name: 'Han', online: true }], ignored: [null], who: [undefined] },
    gcw: {
      summary: { planet: 'naboo', rebelPercent: 55, imperialPercent: 45, controller: 'Rebel' },
      regions: [null, { planet: 'naboo', name: 'Lake', x: 1, z: 2, size: 100 }],
      groups: [42, { group: 'core', key: 'alpha', score: 12 }],
    },
    support: { tickets: [null, { ticketId: 9, closed: false, read: false, details: 'Help' }], activity: { newActivity: true, ticketCount: 1 } },
    holocron: { open: true, page: 'basics', highlightCount: 2 },
  },
  'Theed Starport',
);

fuzzPanel(
  'parity-character',
  mountCharacterPanel,
  (arr) => ({
    characters: arr,
    factions: { rebel: 10, imperial: 0, criminal: 0, npc: arr },
    collections: {
      version: 1,
      items: [...arr, { title: 'BadSF', completed: 0, total: 1, serverFirst: 'bad' }],
    },
    equipment: {
      equipped: [...arr, { slot: 'chest', item: null }, { slot: 'head', item: 'bad' }],
    },
    inventory: {
      items: [...arr, { key: 'x', name: 'Broken', parent: 'bag', quantity: null, slots: 'bad' }],
    },
    dataStorage: { items: arr },
    cybernetics: {
      open: true,
      installed: [...arr, { slot: 'arm', name: 'BadCond', condition: 'bad' }],
    },
    buffBuilder: { active: true, components: arr, display: { buffs: arr } },
  }),
  (bad) => ({
    characters: bad,
    sheet: bad,
    money: bad,
    factions: bad,
    collections: bad,
    expertise: bad,
    roadmap: bad,
    biography: bad,
    equipment: bad,
    inventory: bad,
    dataStorage: bad,
    cybernetics: bad,
    imageDesigner: bad,
    buffBuilder: bad,
  }),
  {
    characters: [null, { name: 'Wedge', characterType: 'player' }],
    sheet: { bindPlanet: 'tatooine', bindLoc: 'bad' },
    money: { cash: 100, bank: 200 },
    factions: { rebel: 500, imperial: 0, criminal: 0, npc: [null, { name: 'Pilots', value: 100 }] },
    collections: { version: 2, items: [undefined, { title: 'Pilot Badges', completed: 2, total: 5, isComplete: false, serverFirst: { holderName: 'Wedge' } }] },
    equipment: { equipped: [null, { slot: 'weapon', item: null }, { slot: 'hat', item: { key: 'h1', name: 'Flight Helmet' } }] },
    inventory: { items: [42, { key: 'i1', name: 'Medpack', parent: 'bag', quantity: 3, slots: [] }] },
    dataStorage: { items: ['bad', { name: 'X-Wing Schematic', category: 'schematic' }] },
    cybernetics: { open: true, installed: [null, { slot: 'eye', name: 'Optic Mk1', condition: { valid: true, current: 90, maximum: 100 } }] },
    imageDesigner: { active: false },
    buffBuilder: { active: true, accepted: true, requiredCredits: 500, components: [null, { name: 'Agility', count: 2, expertiseModifier: 1 }], display: { buffs: ['a'] } },
  },
  'Flight Helmet',
);

fuzzPanel(
  'parity-interaction',
  mountInteractionPanel,
  (arr) => ({
    trade: { state: 'negotiating', selfItems: arr, otherItems: arr },
    containers: [...arr, { id: 'c1', items: 'bad' }],
    lootLottery: { items: [...arr, { name: 'BadLoot', entrants: 'bad' }] },
    consent: { pending: arr },
    permissions: { lists: [...arr, { listName: 'admin', current: 'bad', diff: 'bad' }] },
    droid: { stored: false, commands: arr },
    radial: { objectId: 'obj1', entries: arr },
    examine: { objectId: 'ex1', data: { rows: arr } },
    sui: { pages: [...arr, { pageId: 1, title: 'BadSui', subscriptions: 'bad' }] },
  }),
  (bad) => ({
    trade: bad,
    containers: bad,
    lootLottery: bad,
    consent: bad,
    permissions: bad,
    droid: bad,
    radial: bad,
    examine: bad,
    sui: bad,
  }),
  {
    lastEvent: 'trade_open',
    trade: { state: 'negotiating', otherId: 'p2', selfItems: [null, 'it1'], otherItems: [undefined, 'it2'] },
    containers: [null, { id: 'bag1', slot: 'backpack', usedVolume: 2, capacity: 50, items: ['a', 'b'] }],
    lootLottery: { resolved: false, remainingMs: 5000, items: [42, { name: 'Krayt Pearl', entrants: ['p1'] }] },
    consent: { pending: [null, { id: 'req1', question: 'Join group?' }] },
    permissions: { lists: ['bad', { listName: 'entry', current: ['Han'], diff: { added: ['Leia'], removed: [] } }] },
    droid: { stored: false, activeTargetKey: 't1', commands: [null, { name: 'Heal', ready: true }] },
    radial: { objectId: 'door1', targetCategory: 'door', range: 4, catalogCount: 1, entries: [undefined, { id: 1, label: 'Open' }] },
    examine: { objectId: 'rifle1', staticItemName: 'E-11', data: { rows: [null, { key: 'Damage', value: '100' }] } },
    sui: { pages: [null, { pageId: 77, title: 'Vendor Prompt', subscriptions: ['ok'] }] },
  },
  'Krayt Pearl',
);
