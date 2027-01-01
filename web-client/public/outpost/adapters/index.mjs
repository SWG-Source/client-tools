// Both sides of the launch boundary use the same preset and field rules.
// Native code receives only a bounded record for the specific operation.
import { presentationAdapters } from './presentation.mjs';
import { resourceAdapters } from './resources.mjs';

export const adapters = Object.freeze({ ...presentationAdapters, ...resourceAdapters });
export const adapterFor = capability =>
  typeof capability === 'string' && Object.hasOwn(adapters, capability) ? adapters[capability] : null;
const ordered = Object.values(adapters).sort((a,b) => a.slot - b.slot);
const targets = new Map(ordered.map(adapter => [adapter.target, adapter]));
export const adapterTargets = Object.freeze([...targets.keys()]);
export const adapterAt = target => targets.get(target) ?? null;
export const familyOf = adapter => adapter.slot < 13 ? 'presentation' : 'resources';

// Form and CLI input starts as text. Convert only explicitly typed controls.
// A manifest is always validated directly, without these conveniences.
export function customSetting(adapter, input) {
  const editor = adapter?.custom;
  if (!editor) throw new Error('This interface accepts a preset only.');
  if (!input || typeof input !== 'object' || Reflect.ownKeys(input).length !== editor.controls.length)
    throw new Error('Supply exactly ' + editor.controls.map(c => c.name).join(', ') + '.');
  const params = {};
  for (const field of editor.controls) {
    const raw = Object.getOwnPropertyDescriptor(input, field.name)?.value;
    if (typeof raw !== 'string') throw new Error(`Supply ${field.name}.`);
    if (field.kind === 'integer') {
      if (!/^(?:0|-?[1-9][0-9]*)$/.test(raw) || !Number.isSafeInteger(Number(raw)))
        throw new Error(`${field.label} needs a whole number from ${field.min} to ${field.max}.`);
      params[field.name] = Number(raw);
    } else if (field.kind === 'rgb') {
      if (!/^[a-fA-F0-9]{6}$/.test(raw)) throw new Error(`${field.label} needs six RGB digits without a leading #.`);
      params[field.name] = raw.toUpperCase();
    } else params[field.name] = raw;
  }
  const value = editor.create(params);
  const setting = decode(adapter, adapter.encode(value));
  if (!setting.custom) throw new Error('Choose the existing preset for those values.');
  return setting.choice;
}

export function adapterSchema() {
  const ids = Object.keys(adapters).sort((a,b) => adapters[a].slot - adapters[b].slot);
  const properties = {
    id:{ $ref:'common.schema.json#/$defs/id' },
    version:{ $ref:'common.schema.json#/$defs/version' },
    capability:{ enum:ids },
    requires:{ type:'object', maxProperties:0 },
    settings:{ type:'object' }
  };
  return {
    $schema:'https://json-schema.org/draft/2020-12/schema',
    $id:'adapters.schema.json', title:'JAFFM Outpost personal engine settings', type:'object',
    properties, additionalProperties:false, required:Object.keys(properties),
    oneOf:ids.map(id => {
      const { title, choices, custom } = adapters[id];
      const oneOf = choices.map(({ label, value }) => ({ title:label, const:value }));
      if (custom) oneOf.push(custom.schema);
      return { title, properties:{ capability:{ const:id }, settings:{ oneOf } } };
    })
  };
}

const recordLimit = 128;
function decode(adapter, bytes) {
  const invalid = () => { throw new Error('This build cannot use that client setting. Choose a supported preset or adjust the fields.'); };
  if (!(bytes instanceof Uint8Array) || bytes.length < 3 || bytes.length > recordLimit ||
      bytes[0] !== 1 || bytes[1] !== adapter.slot) invalid();
  const custom = bytes[2] === 255;
  if (custom ? (!adapter.custom || bytes.length < 4) : bytes.length !== 3) invalid();
  let choice;
  if (custom) {
    const value = adapter.custom.decode(bytes);
    choice = { value, label:adapter.custom.describe(value) };
  } else {
    choice = adapter.choices.find(item => adapter.encode(item.value)[2] === bytes[2]);
    if (!choice) invalid();
  }
  const canonical = adapter.encode(choice.value);
  if (canonical.length !== bytes.length || canonical.some((byte,i) => byte !== bytes[i])) invalid();
  return { adapter, choice, custom, bytes:canonical, key:canonical.join('.') };
}

export function selection(manifest) {
  const adapter = adapterFor(manifest?.capability);
  if (!adapter) return null;
  return decode(adapter, adapter.encode(manifest.settings));
}

export function describeSetting(manifest) {
  const item = selection(manifest);
  return item ? item.adapter.title + ' · ' + item.choice.label : '';
}

// Read a dense JSON array without coercing holes, getters or wrapped bytes.
function elements(rows, min, max) {
  if (!Array.isArray(rows) || rows.length < min || rows.length > max || Reflect.ownKeys(rows).length !== rows.length + 1)
    throw new Error('Invalid client setting list or record size.');
  const values = [];
  for (let i = 0; i < rows.length; ++i) {
    const field = Object.getOwnPropertyDescriptor(rows, i);
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) throw new Error('Expected a dense list of settings.');
    values.push(field.value);
  }
  return values;
}

export function decodeEffects(effects) {
  let previous = 5;
  const result = [];
  for (const row of elements(effects, 1, ordered.length)) {
    const entry = elements(row, 3, recordLimit);
    if (entry.some(n => !Number.isInteger(n) || Object.is(n, -0) || n < 0 || n > 255))
      throw new Error('Invalid native setting record.');
    const [version,slot] = entry;
    const adapter = ordered.find(row => row.slot === slot);
    if (!adapter || slot <= previous || version !== 1) throw new Error('Settings must be unique and in native slot order.');
    const { bytes } = decode(adapter, Uint8Array.from(entry));
    previous = slot;
    result.push({ family: familyOf(adapter), slot, title:adapter.title, bytes });
  }
  return result;
}

export function supportsSettings(context, requests) {
  return requests.every(({ family, bytes }) => family === 'presentation'
    ? context?.supportsPresentation === true && (!(bytes?.length > 3) || context?.supportsPresentationV2 === true)
    : family === 'resources' && context?.supportsResources === true &&
      (!(bytes?.length > 3) || context?.supportsResourcesV2 === true));
}

// Keep identical requests as contributors, stage the native value only once.
// A saved decision must still name a selected release. Never silently pick a
// replacement when a project is removed or a dependency changes.
export function resolveEffects(manifests, winners, result) {
  const selected = [];
  for (const adapter of ordered) {
    const candidates = manifests.filter(m => adapterFor(m.capability) === adapter);
    const { target, title } = adapter;
    const winner = winners[target];
    if (!candidates.length) {
      if (winner) result.issues.push(`Clear the old ${title} choice or restore its source.`);
      continue;
    }
    const groups = new Map();
    for (const row of candidates) {
      const key = adapter.encode(row.settings).join('.');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    const pick = winner ? candidates.find(m => m.id === winner) : groups.size === 1 ? candidates[0] : null;
    if (!pick) {
      result.conflicts.push({ target, options:candidates.map(m => m.id) });
      continue;
    }
    const record = adapter.encode(pick.settings);
    const contributors = groups.get(record.join('.'));
    for (const row of candidates) if (!contributors.includes(row))
      result.providers[row.id].push(`Inactive while ${pick.id} controls ${title}.`);
    selected.push({ target, capability:pick.capability, settings:pick.settings,
      record:[...record], contributors:contributors.map(m => ({ project:m.id, version:m.version })) });
  }
  return selected;
}
