// The UI and Studio select typed native recipes. The client owns the source
// graph and checks the actual mount winners for every new module. These
// operation values never establish permission to load a path or a new asset.
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

// Walk only the known shape. Reject extra fields, holes and accessors as
// well as wrong scalar types. JSON key order has no effect on the preset.
function same(actual, expected) {
  if (actual === expected) return true;
  if (!actual || !expected || typeof actual !== 'object' || typeof expected !== 'object') return false;
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
  } else {
    const proto = Object.getPrototypeOf(actual);
    if (proto !== Object.prototype && proto !== null) return false;
  }
  if (Reflect.ownKeys(actual).length !== Reflect.ownKeys(expected).length) return false;
  return Object.keys(expected).every(key => {
    const property = Object.getOwnPropertyDescriptor(actual, key);
    return property?.enumerable && Object.hasOwn(property, 'value') && same(property.value, expected[key]);
  });
}

function member(obj, name) {
  const field = obj && Object.getOwnPropertyDescriptor(obj, name);
  if (!field?.enumerable || !Object.hasOwn(field, 'value')) throw new Error('Supply all fields for this resource setting.');
  return field.value;
}

const range = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const integer = (name, label, min, max, hint) => ({ name, label, kind: 'integer', min, max, hint });
const tintPattern = /^(?![0-3].[0-3].[0-3])[0-9A-F]{6}$/;
const rgbSchema = { type: 'string', minLength: 6, maxLength: 6, pattern: tintPattern.source };
const tintField = (label, hint) => ({ name: 'tint', kind: 'rgb', label,
  hint: 'Keep at least one color channel at 64 or above. ' + hint });
const channels = tint => [0, 2, 4].map(i => Number.parseInt(tint.slice(i, i + 2), 16));
const hex = bytes => bytes.map(n => n.toString(16).padStart(2, '0')).join('').toUpperCase();

function starValues(settings) {
  const value = member(settings, 'value');
  if (!Array.isArray(value) || value.length !== 3) throw new Error('Choose an RGB star color.');
  const rgb = [0, 1, 2].map(i => member(value, i));
  if (!rgb.every(n => Number.isInteger(n) && !Object.is(n, -0) && n >= 0 && n <= 255))
    throw new Error('Each star color channel must be an integer from 0 to 255.');
  return { tint: hex(rgb) };
}

// Only these five slots accept adjustable payloads. Fixed inputs are
// canonical settings fields, never editable filenames or loader arguments.
function controls(slot, choices) {
  if (slot === 14) return {
    initial: { tint: '93D8EE', amount: 65 },
    controls: [tintField('Painting tint', 'White mixes in grayscale.'),
      integer('amount', 'Tint mix (%)', 10, 100, 'Mix the selected color into light and dark areas of the first Tatooine painting.')],
    fields: { tint: rgbSchema, amount: range(10, 100) },
    make: ({ tint, amount }) => ({ tint, amount }),
    values: s => ({ tint: member(s, 'tint'), amount: member(s, 'amount') }),
    describe: s => '#' + s.tint + ' · ' + s.amount + '% mix',
  };
  if (slot === 15) return {
    initial: { tint: 'CCBAFF' },
    controls: [tintField('Star color', 'Use the original sky for white stars.')],
    fields: { value: { type: 'array', minItems: 3, maxItems: 3, items: range(0, 255),
      contains: range(64, 255), not: { enum: [[255, 255, 255], ...choices.map(c => c.value.value)] } } },
    make({ tint }) {
      const preset = choices.find(c => hex(c.value.value) === tint);
      if (preset) throw new Error('Use the ' + preset.label + ' preset for that star color.');
      return { value: channels(tint) };
    },
    values: starValues,
    describe: s => '#' + s.tint,
  };
  if (slot === 18) return {
    initial: { softening: 12 },
    controls: [integer('softening', 'Wrist softening (%)', 1, 23,
      'Controls the peak blend toward a neutral wrist during wave2. Relaxed wrist uses 24%.')],
    fields: { clips: { const: choices[0].value.clips }, softening: range(1, 23) },
    make: ({ softening }) => ({ clips: choices[0].value.clips, softening }),
    values: s => ({ softening: member(s, 'softening') }),
    describe: s => s.softening + '% wrist softening',
  };
  if (slot === 19) return {
    initial: { tint: '72EDCA' },
    controls: [tintField('Note tint', 'This scales the existing note colors. White leaves them unchanged.')],
    fields: { color: { ...rgbSchema, not: { const: 'FFFFFF' } }, tier: { const: 'soft' } },
    make: ({ tint }) => ({ color: tint, tier: 'soft' }),
    values: s => ({ tint: member(s, 'color') }),
    describe: s => '#' + s.tint,
  };
  if (slot === 20) return {
    initial: { amplitude: 70 },
    controls: [integer('amplitude', 'Remaining amplitude (%)', 1, 99,
      'Lower values make opening quieter. Use the presets for 25% or 50%.')],
    fields: { sample: { const: 'backpack.scaled' }, amplitude: { ...range(1, 99), not: { enum: [25, 50] } } },
    make({ amplitude }) {
      if (amplitude === 25 || amplitude === 50)
        throw new Error('Use the ' + (amplitude === 25 ? 'Quiet' : 'Softer') + ' preset for that amplitude.');
      return { sample: 'backpack.scaled', amplitude };
    },
    values: s => ({ amplitude: member(s, 'amplitude') }),
    describe: s => s.amplitude + '% amplitude',
  };
  return null;
}

function customEditor(slot, common, choices) {
  const spec = controls(slot, choices);
  if (!spec) return null;
  const properties = { ...Object.fromEntries(Object.entries(common).map(([k, value]) => [k, { const: value }])), ...spec.fields };
  const length = 3 + spec.controls.reduce((n, field) => n + (field.kind === 'rgb' ? 3 : 1), 0);

  function create(input) {
    if (!input || typeof input !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
        Reflect.ownKeys(input).length !== spec.controls.length)
      throw new Error('Supply only the displayed resource controls.');
    const params = {};
    for (const field of spec.controls) {
      const n = member(input, field.name);
      if (field.kind === 'rgb') {
        if (typeof n !== 'string' || n.length !== 6 || !tintPattern.test(n))
          throw new Error('Use six uppercase RGB digits with at least one color channel at 64 or above.');
        if (slot !== 14 && n === 'FFFFFF') throw new Error('Remove this setting to keep the original color.');
      } else {
        if (slot === 18 && n === 24) throw new Error('Use the Relaxed wrist preset for 24% softening.');
        if (!Number.isSafeInteger(n) || n < field.min || n > field.max)
          throw new Error(field.label + ' must be a whole number from ' + field.min + ' to ' + field.max + '.');
      }
      params[field.name] = n;
    }
    return { ...common, ...spec.make(params) };
  }
  function values(settings) {
    const params = spec.values(settings);
    if (!same(settings, create(params))) throw new Error('Keep the fixed resource fields unchanged.');
    return params;
  }
  function decode(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length !== length || bytes[0] !== 1 || bytes[1] !== slot || bytes[2] !== 255)
      throw new Error('Invalid custom resource record.');
    let i = 3;
    const params = {};
    for (const field of spec.controls)
      params[field.name] = field.kind === 'rgb' ? hex([bytes[i++], bytes[i++], bytes[i++]]) : bytes[i++];
    return create(params);
  }
  return { controls: spec.controls, initial: spec.initial, create, values, decode,
    describe: settings => spec.describe(values(settings)),
    schema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false } };
}

function adapter(slot, target, title, description, common, recipes) {
  const choices = recipes.map(([, label, fields]) => ({ label, value: { ...common, ...fields } }));
  const custom = customEditor(slot, common, choices);
  return freeze({
    slot, target, title, description, choices, ...(custom && { custom }),
    encode(value) {
      const index = choices.findIndex(choice => same(value, choice.value));
      if (index >= 0) return Uint8Array.of(1, slot, recipes[index][0]);
      if (!custom) throw new Error(title + ' requires an exact supported preset for ' + target + '.');
      const params = custom.values(value);
      const payload = custom.controls.flatMap(field => field.kind === 'rgb' ? channels(params[field.name]) : [params[field.name]]);
      return Uint8Array.of(1, slot, 255, ...payload);
    },
  });
}

// The offset is relative to the start of the complete stock DDS including
// its 128-byte header. A sub-block mip still occupies one full BC1 block.
function pictureLevels() {
  const levels = [];
  let offset = 128;
  for (let width = 512; width >= 1; width /= 2) {
    const height = Math.max(1, width / 2);
    const bytes = Math.ceil(width / 4) * Math.ceil(height / 4) * 8;
    levels.push({ width, height, offset, bytes });
    offset += bytes;
  }
  return levels;
}

const rig = '7f3eb762eb97b27c2170014be66bfca0c232e35b2f8cdbefea912736fb681cc3';

export const resourceAdapters = freeze({
  'web.appearance/1': adapter(13, 'props.snowball.pair',
    'Snowball icons', 'Show the installed unmounted Ewok trophy in both snowball inventory icons and their drag views. Item names and world objects stay unchanged.',
    { target: 'props.snowball.pair' },
    [[1, 'Unmounted Ewok trophy', { selection: 'asset.trophy.ewok.unmounted' }]]),

  'web.texture/1': adapter(14, 'gallery.tatooine.01',
    'Tatooine landscape', 'Recolor the first Tatooine painting across all ten image levels. The frame and the second Gallery painting keep their own textures.',
    {
      slot: 'gallery.tatooine.01',
      base: 'a2871b41311a25193e29ee2b750fd8a737f2d787f65535f95bccdeac3c26b19b',
      bytes: 87528, codec: 'dds-bc1', colorSpace: 'stock-rgb565', role: 'diffuse',
      dimensions: { width: 512, height: 256 }, alpha: 'opaque', mips: pictureLevels(),
    },
    [[1, 'Amber daylight', { digest: 'd96b5fd52f90db66bd82a0cbc443e73bb446a53146b469530a19b79c9b5f6442' }],
     [2, 'Blue twilight', { digest: 'b2185ed4307da4659f18be3ca8766f96cf4e30cbe9d34d4cf06a1c83ec8f0d72' }]]),

  'web.material/1': adapter(15, 'sky.stars.main',
    'Starlight tint', 'Tint the star field when the sky fades it in. Each star keeps its native brightness variation and the sky keeps its day and night fade.',
    { use: 'sky.stars.main', parameter: 'main.rgb', originalSha256: '5ae7e6a42304dc6e4176210b83c43024f99a0bce9a870c3b6d2c95fc8ebfb74c', images: [] },
    [[1, 'Ice blue', { value: [184, 215, 255] }], [2, 'Warm gold', { value: [255, 218, 168] }]]),

  'web.static-mesh/1': adapter(16, 'lifeday.ornament.09',
    'Life Day ornament detail', 'Use the lighter far mesh at middle distance for Life Day ornament 09. The close view, collision and interaction surface stay stock.',
    {
      group: 'lifeday.ornament.09',
      bounds: { min: [-0.19757401943206787, 0, -0.19757398962974548], max: [0.19757398962974548, 0.46824562549591064, 0.19757400453090668] },
      materials: ['ornament.09.aesc22'], attachments: [],
    },
    [[1, 'Lighter middle distance', { levels: ['ornament.09.l0', 'ornament.09.l2', 'ornament.09.l2'] }]]),

  'web.skin/1': adapter(17, 'imperial.cap.m',
    'Imperial cap detail', 'Keep the close mesh for one more detail level on the standard male Imperial cap. Preserve its head binding, dye channels and other equipment.',
    {
      appearance: 'imperial.cap.m', skeleton: rig, bindPose: 'all-b.stock.head',
      weights: { joint: 'head', weight: 1 }, customization: 'imperial.cap.stock', attachments: [],
    },
    [[1, 'Detailed second level', { levels: ['cap.m.l0', 'cap.m.l0', 'cap.m.l2', 'cap.m.l3'] }]]),

  'web.emote/1': adapter(18, 'human.m.wave2',
    'Gentle greeting', 'Soften the wrist movement in your untargeted wave2 greeting on the standard Human male rig. The stock clip keeps its timing, events and transitions.',
    {
      emote: 'human.m.wave2', rig, timing: { frames: 73, rate: 30 }, loop: 'stock',
      transitions: 'stock', events: 'stock',
    },
    [[1, 'Relaxed wrist', { clips: ['wave2.stock.wrist-soft'] }]]),

  'web.effects/1': adapter(19, 'performance.flourish',
    'Musician flourishes', 'Soften the decorative notes on musician flourishes at all three intensity levels. The original particle count, timing and music stay intact.',
    { emitter: 'performance.flourish' },
    [[1, 'Lavender notes', { color: 'lavender', tier: 'soft' }],
     [2, 'Golden notes', { color: 'gold', tier: 'soft' }]]),

  'web.sound/1': adapter(20, 'backpack_open',
    'Backpack opening', 'Soften the verified opening sound for default inventory containers. Keep the original timing, mute behavior and interface volume controls.',
    { cue: 'backpack_open', locale: 'und', codec: 'wav-pcm16le', frames: 11755, channels: 1, rate: 22050 },
    [[1, 'Softer · half amplitude', { sample: 'backpack.half', peak: -13.216806, loudness: 'soft' }],
     [2, 'Quiet · quarter amplitude', { sample: 'backpack.quarter', peak: -19.238620, loudness: 'quiet' }]]),
});
