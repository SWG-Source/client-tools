// Browser and Studio share the same closed catalog. The wire keys are stable,
// independent of chooser order. Native code resolves every widget, cue and
// asset locally. No command, arbitrary translation or path crosses the bridge.
const sourceDistance = 'b7bdf7a2d6e73e58d69a667ad9b63f706dd96bbbc4a8187914fc34646a1e003b';

function freezeValue(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeValue(child);
    Object.freeze(value);
  }
  return value;
}

// Compare bounded JSON shapes without stringifying untrusted input or
// depending on property order. Do not accept a wider operation by accident.
function same(value, expected) {
  if (Object.is(value, expected)) return true;
  if (!value || typeof value !== 'object' || !expected || typeof expected !== 'object') return false;
  if (Array.isArray(expected)) {
    if (!Array.isArray(value) || value.length !== expected.length) return false;
  } else {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
  }
  if (Reflect.ownKeys(value).length !== Reflect.ownKeys(expected).length) return false;
  return Object.keys(expected).every(key => {
    const property = Object.getOwnPropertyDescriptor(value, key);
    return property?.enumerable && Object.hasOwn(property, 'value') && same(property.value, expected[key]);
  });
}

function member(obj, key) {
  const field = obj && Object.getOwnPropertyDescriptor(obj, key);
  if (!field?.enumerable || !Object.hasOwn(field, 'value')) throw new Error('Supply a complete supported setting.');
  return field.value;
}

const closed = properties => ({ type:'object', properties, required:Object.keys(properties), additionalProperties:false });
const range = (minimum, maximum) => ({ type:'integer', minimum, maximum });
const literals = base => Object.fromEntries(Object.entries(base).map(([k,v]) => [k, { const:v }]));
const integer = (name, label, min, max, hint) => ({ name, label, kind:'integer', min, max, hint });
const select = (name, label, entries) => ({ name, label, kind:'choice',
  choices:Object.entries(entries).map(([value, label]) => ({ value, label })) });
const asHex = bytes => [...bytes].map(v => v.toString(16).toUpperCase().padStart(2, '0')).join('');
const badgeColors = ['FFD574', '89EAFF'];
const rgbPattern = /^(?![0-7].[0-7].[0-7])[0-9A-F]{6}$/;
const labelPattern = /^[A-Za-zÀ-ÖØ-öø-ÿ]+(?:[ '-][A-Za-zÀ-ÖØ-öø-ÿ]+)*$/;
const anchors = { center:'Center', bottom:'Bottom' };
const frames = { square:'Square brackets', round:'Parentheses', braces:'Braces', bars:'Vertical bars' };

function controls(slot) {
  if ([6, 8, 11].includes(slot)) {
    const style = slot === 6 ? { style:'rgb-shadow' } : slot === 8 ? { family:'radar-rgb' } : { contrast:'rgb-shadow' };
    return {
      initial:{ tint:'9CE6B8' },
      controls:[{ name:'tint', label:slot === 6 ? 'Timer color' : slot === 8 ? 'Radar tint' : 'City tint', kind:'rgb',
        hint:'Six hexadecimal digits. Keep at least one red, green or blue channel at 128 or above.' }],
      fields:{ ...literals(style), tint:{ type:'string', minLength:6, maxLength:6, pattern:rgbPattern.source, not:{ enum:badgeColors } } },
      values:s => ({ tint:member(s, 'tint') }),
      describe:s => '#' + s.tint,
      make({ tint }) {
        if (typeof tint !== 'string' || tint.length !== 6 || !rgbPattern.test(tint))
          throw new Error('Use six uppercase RGB digits and keep at least one channel at 128 or above.');
        if (badgeColors.includes(tint)) throw new Error('Use the matching amber or ice blue preset for that color.');
        return { ...style, tint };
      },
      pack:s => s.tint.match(/../g).map(v => Number.parseInt(v, 16)),
      unpack:b => b.length === 3 && { tint:asHex(b) },
    };
  }
  if (slot === 7) return {
    initial:{ anchor:'center', x:0, y:2 },
    controls:[select('anchor', 'Anchor', anchors), integer('x', 'Horizontal offset', -8, 8, 'Pixels to the right. Use a negative value to move left.'),
      integer('y', 'Vertical offset', -8, 8, 'Pixels down. Use zero or a negative value for Bottom.')],
    fields:{ anchor:{ enum:Object.keys(anchors) }, offset:closed({ x:range(-8, 8), y:range(-8, 8) }) },
    conditions:{
      if:{ properties:{ anchor:{ const:'bottom' } } },
      then:{ properties:{ offset:{ properties:{ y:{ maximum:0 } }, not:{ const:{ x:0, y:-1 } } } } },
      else:{ properties:{ offset:{ not:{ const:{ x:0, y:0 } } } } },
    },
    values:s => ({ anchor:member(s, 'anchor'), x:member(member(s, 'offset'), 'x'), y:member(member(s, 'offset'), 'y') }),
    describe:s => `${anchors[s.anchor]} · X ${s.offset.x}, Y ${s.offset.y} px`,
    make({ anchor, x, y }) {
      if (anchor === 'bottom' && y > 0) throw new Error('A bottom anchor needs a vertical offset at or above the edge. Use −8 through 0.');
      if (x === 0 && y === (anchor === 'bottom' ? -1 : 0)) throw new Error('Choose the matching placement preset for these offsets.');
      return { anchor, offset:{ x, y } };
    },
    pack:s => [s.anchor === 'bottom' ? 1 : 0, s.offset.x + 8, s.offset.y + 8],
    unpack:b => b.length === 3 && { anchor:Object.keys(anchors)[b[0]], x:b[1] - 8, y:b[2] - 8 },
  };
  if (slot === 9) return {
    initial:{ text:'Distancia' },
    controls:[{ name:'text', label:'Distance label', kind:'text', min:1, max:24,
      hint:'Use Latin letters with optional internal spaces, hyphens or apostrophes. The game adds the colon, distance and unit.' }],
    fields:{ text:{ type:'string', minLength:1, maxLength:24, pattern:labelPattern.source, not:{ enum:['Distance', 'Range'] } } },
    values:s => ({ text:member(s, 'text') }),
    describe:s => `Radar label “${s.text}”`,
    make({ text }) {
      if (!labelPattern.test(text)) throw new Error('Use Latin-1 letters and single separators between words.');
      if (text === 'Distance') throw new Error('Remove this setting to keep the original Distance label.');
      if (text === 'Range') throw new Error('Choose the Range preset for this label.');
      return { text };
    },
    // This stock tooltip widens each byte to one Unicode code point.
    pack:s => Array.from(s.text, c => c.charCodeAt(0)),
    unpack:b => b.length >= 1 && b.length <= 24 && { text:String.fromCharCode(...b) },
  };
  if (slot === 10) return {
    initial:{ glyphs:'braces', padding:0 },
    controls:[select('glyphs', 'Shortcut frame', frames), integer('padding', 'Spaces inside each edge', 0, 1,
      'If the framed label is too wide, the original key name stays visible.')],
    fields:{ glyphs:{ enum:Object.keys(frames) }, padding:range(0, 1) },
    conditions:{ not:{ properties:{ glyphs:{ enum:['square','round'] }, padding:{ const:0 } } } },
    values:s => ({ glyphs:member(s, 'glyphs'), padding:member(s, 'padding') }),
    describe:s => frames[s.glyphs] + (s.padding ? ' · spaced' : ' · compact'),
    make({ glyphs, padding }) {
      if (!padding && ['square','round'].includes(glyphs)) throw new Error('Use the matching unspaced frame preset.');
      return { glyphs, padding };
    },
    pack:s => [Object.keys(frames).indexOf(s.glyphs), s.padding],
    unpack:b => b.length === 2 && { glyphs:Object.keys(frames)[b[0]], padding:b[1] },
  };
  if (slot === 12) return {
    initial:{ durationMs:3000 },
    controls:[integer('durationMs', 'Caption duration', 1000, 8000, 'Milliseconds from the latest audible backpack opening.')],
    fields:{ durationMs:{ ...range(1000, 8000), not:{ enum:[2000, 4000] } } },
    values:s => ({ durationMs:member(s, 'durationMs') }),
    describe:s => `Backpack caption · ${s.durationMs} ms`,
    make({ durationMs }) {
      if (durationMs === 2000 || durationMs === 4000) throw new Error('Use the brief or extended preset for that exact duration.');
      return { durationMs };
    },
    pack:s => [s.durationMs & 255, s.durationMs >>> 8],
    unpack:b => b.length === 2 && { durationMs:b[0] + 256 * b[1] },
  };
  throw new Error('Unknown presentation setting.');
}

function customEditor(slot, base) {
  const spec = controls(slot);
  function create(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        ![Object.prototype,null].includes(Object.getPrototypeOf(input)) || Reflect.ownKeys(input).length !== spec.controls.length)
      throw new Error('Use only the displayed fields for this setting.');
    const values = {};
    for (const field of spec.controls) {
      const value = member(input, field.name);
      if (field.kind === 'integer' && (!Number.isSafeInteger(value) || Object.is(value, -0) || value < field.min || value > field.max))
        throw new Error(`${field.label} must be a whole number from ${field.min} to ${field.max}.`);
      if (field.kind === 'choice' && !field.choices.some(entry => entry.value === value))
        throw new Error(`Choose a supported value for ${field.label}.`);
      if (field.kind === 'text' && (typeof value !== 'string' || value.length < field.min || value.length > field.max))
        throw new Error(`${field.label} needs ${field.min}–${field.max} characters.`);
      values[field.name] = value;
    }
    return { ...base, ...spec.make(values) };
  }
  const custom = {
    controls:spec.controls, initial:spec.initial, values:spec.values, describe:spec.describe, create,
    schema:{ title:'Custom', ...closed({ ...literals(base), ...spec.fields }), ...spec.conditions },
    decode(bytes) {
      if (!(bytes instanceof Uint8Array) || bytes.length < 4 || bytes.length > 27 ||
          bytes[0] !== 1 || bytes[1] !== slot || bytes[2] !== 255) throw new Error('Invalid custom presentation record.');
      return create(spec.unpack(bytes.subarray(3)));
    }
  };
  return { custom, pack:spec.pack };
}

function adapter(slot, target, title, description, base, options) {
  const choices = options.map(([, label, fields]) => ({ label, value: { ...base, ...fields } }));
  const { custom, pack } = customEditor(slot, base);
  return freezeValue({
    slot, target, title, description, choices, custom,
    encode(value) {
      const index = choices.findIndex(choice => same(value, choice.value));
      if (index >= 0) return Uint8Array.of(1, slot, options[index][0]);
      const checked = custom.create(custom.values(value));
      if (!same(value, checked)) throw new Error(title + ' contains unknown fields or changed fixed values.');
      return Uint8Array.of(1, slot, 255, ...pack(checked));
    },
  });
}

export const presentationAdapters = Object.freeze({
  'web.readout/1': adapter(6, 'ground.toolbar.cooldown.text',
    'Cooldown seconds', 'Add a seconds suffix and color to visible ground toolbar timers. Enable cooldown text in game options.',
    { view: 'ground.toolbar', role: 'cooldown', field: 'remaining-seconds', formatter: 'whole-seconds-s', when: 'timer-visible' },
    [[1, 'Amber seconds', { style: 'amber-shadow' }], [2, 'Ice blue seconds', { style: 'ice-shadow' }]]),

  'web.layout/1': adapter(7, 'ground.toolbar.cooldown.position',
    'Cooldown placement', 'Keep the timer inside its ground toolbar slot. Tight slots keep the original placement.',
    { slot: 'ground.toolbar.cooldown', extent: { width: 30, height: 16 }, compact: 'single-line' },
    [[1, 'Center in slot', { anchor: 'center', offset: { x: 0, y: 0 } }],
      [2, 'Bottom of slot', { anchor: 'bottom', offset: { x: 0, y: -1 } }]]),

  'web.icons/1': adapter(8, 'ground.radar.minimized.icon',
    'Minimized radar icon', 'Tint the installed radar image in its original minimized window. Contact and alert icons keep their colors.',
    { scene: 'ground', role: 'radar-window', states: ['minimized'], source: 'radar.iconImage', density: 'native-32', label: 'radar-title' },
    [[1, 'Amber radar', { family: 'radar-amber' }], [2, 'Ice blue radar', { family: 'radar-ice' }]]),

  'web.strings/1': adapter(9, 'en.radar.tooltip.distance',
    'Radar distance label', 'Replace the English distance label in a radar contact tooltip. The distance and its units stay unchanged.',
    { locale: 'en', table: 'radar.tooltip', key: 'distance', sourceSha256: sourceDistance, tokens: [] },
    [[1, 'Range', { text: 'Range' }], [2, 'Dist.', { text: 'Dist.' }]]),

  'web.input-hints/1': adapter(10, 'ground.toolbar.slot.bindings',
    'Toolbar shortcuts', 'Frame your current ground toolbar bindings. Long shortcuts keep their original labels.',
    { role: 'ground.toolbar.slots', device: 'native-input-map', fallback: '-' },
    [[1, 'Square brackets', { glyphs: 'square' }], [2, 'Parentheses', { glyphs: 'round' }]]),

  'web.map-style/1': adapter(11, 'planet-map.city',
    'City markers', 'Highlight visible city symbols and names on the planet map. Waypoints and faction markers keep their own colors.',
    { category: 'city', scene: 'planet-map', symbol: 'native-city', textRole: 'city-name' },
    [[1, 'Amber cities', { contrast: 'amber-shadow' }], [2, 'Ice blue cities', { contrast: 'ice-shadow' }]]),

  'web.captions/1': adapter(12, 'ground.toolbar.caption.backpack',
    'Backpack sound caption', 'Show an English caption near the focused ground toolbar when the verified opening sound reaches WebAudio. Muted cues stay silent.',
    { category: 'backpack-open', phrase: 'en.backpack-open', lane: 'ground.toolbar.passive' },
    [[1, 'Brief · 2 seconds', { duration: 'brief' }], [2, 'Extended · 4 seconds', { duration: 'extended' }]]),
});
