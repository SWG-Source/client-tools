// Closed, signed configuration for individual social owners. Runtime actors, outcomes and consents are never input.
export const layouts = Object.freeze({
  M008: ['consent', 'guild founder hall'],
  M049: ['consent', 'volume seconds'],
  M059: ['consent', 'seconds'],
  M082: ['strings', 'left right seconds'],
  M126: ['social', 'leader track instrument measureSeconds role'],
  M178: ['reservation', 'limit'],
  M214: ['reservation', 'destination'],
  M229: ['organization', 'city clerk permit zone use ends'],
  M231: ['organization', 'guild chapters'],
  M236: ['event', 'guild organizer title'],
  M237: ['reservation', 'limit'],
  M244: ['consent', 'seconds'],
  M275: ['consent', 'chronicler publication ratings'],
  M279: ['consent', 'volume director seconds'],
  M359: ['consent', 'volume pit left right starts ends'],
  M366: ['faction', 'source links seconds'],
  M393: ['organization', 'left right allies periods'],
  M397: ['reservation', 'limit bands'],
  M488: ['consent', 'scene seconds'],
});

const objectId = s => /^[1-9][0-9]{0,18}$/.test(s) && BigInt(s) <= 9223372036854775807n;
const positive = s => /^[1-9][0-9]{0,9}$/.test(s) && Number(s) <= 2147483647;
const volume = s => /^[A-Za-z][A-Za-z0-9_.-]{0,95}$/.test(s);
const category = s => /^gcw_region[A-Za-z0-9_.-]{0,86}$/.test(s);
const shortId = s => /^[a-z][a-z0-9_.-]{0,95}$/.test(s);
const visible = s => s.length <= 1024 && !/[\ud800-\udfff]/.test(s) && !/[\p{C}\p{Zl}\p{Zp}<>\\]/u.test(s) && s.normalize('NFC') === s;

export function checkSocial(feature, bytes, binding) {
  const check = (ok, message) => {
    if (!ok) throw new Error(feature + ' · ' + message);
  };
  check(Object.hasOwn(layouts, feature), 'Select a known social feature.');
  const [owner, fields] = layouts[feature];
  const capability = 'galaxy.' + owner + '/1';
  check(binding?.capability === capability && typeof binding.id === 'string' && binding.id && binding.values,
    'Bind an existing ' + capability + ' entry.');
  check(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= 96 * 1024, 'Supply 1 to 98304 UTF-8 bytes.');
  let body;
  try { body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new Error(feature + ' · Supply valid UTF-8.'); }
  check(body.endsWith('\n') && !/[\r\uFEFF\0]/.test(body), 'Use LF after every setting, including the last. Remove any BOM, CR or NUL.');
  const keys = new Set(['host', ...fields.split(' ')]);
  const values = Object.create(null);
  for (const line of body.slice(0, -1).split('\n')) {
    const eq = line.indexOf('=');
    const name = line.slice(0, eq), value = line.slice(eq + 1);
    check(eq > 0 && keys.delete(name), 'Use one line per setting. Expected host and ' + fields + '.');
    check(value.length && value.trim() === value, 'Supply a value without surrounding spaces for ' + name + '.');
    values[name] = value;
  }
  check(!keys.size, 'Supply the missing settings ' + [...keys].join(', ') + '.');
  const v = values, b = binding.values;
  for (const key of ['host', 'clerk', 'founder', 'hall', 'leader', 'chronicler', 'director', 'organizer',
    ...(feature === 'M393' ? [] : ['left', 'right'])])
    if (key in v) check(objectId(v[key]), 'Use a positive signed 64-bit network ID for ' + key + '.');
  for (const key of ['guild', 'city', 'limit', 'track', 'instrument', 'measureSeconds', 'seconds', 'starts', 'ends',
    ...(feature === 'M393' ? ['left', 'right'] : [])])
    if (key in v) check(positive(v[key]), 'Use a positive signed 32-bit integer for ' + key + '.');
  for (const key of ['volume', 'pit'])
    if (key in v) check(volume(v[key]), 'Use the exact installed trigger volume name for ' + key + '.');
  for (const key of ['title', 'zone', 'use'])
    if (key in v) check(visible(v[key]), 'Use one plain NFC line for ' + key + ' without formatting or supplementary characters.');
  if (feature === 'M008') check(new Set([v.host, v.founder, v.hall]).size === 3, 'Use distinct exhibit, founder and guild hall IDs.');
  if ('left' in v) check(v.left !== v.right, 'The two sides must be distinct.');
  if (feature === 'M082' || feature === 'M359')
    check(v.left !== v.host && v.right !== v.host, 'Keep the owner separate from both participants.');
  if (feature === 'M126') {
    const index = b.roles?.indexOf(v.role) ?? -1;
    check(v.host === b.activity && shortId(v.role) && index >= 0 && b.actions?.[index] === 'music'
      && b.actions.filter(action => action === 'music').length >= 2,
    'Bind the actual stage and choose one music role with another music role for the lead.');
  }
  if (owner === 'reservation') {
    check(Array.isArray(b.resources) && b.resources.length === 1 && b.resources[0] === v.host
      && b.order === 'fifo' && b.capacity === 1 && b.eligibility === 'guild-member',
    'Bind the single-place guild reservation for this exact host.');
    if (feature === 'M214')
      check(/^space_[a-z0-9_]{1,90}$/.test(v.destination), 'Use the exact destination space scene.');
    else check(volume(b.release), 'Choose a dedicated service with its own named volume.');
  }
  if (feature === 'M229') {
    check(Number(v.city) === b.organization, 'Use the signed city organization.');
    check(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(v.permit), 'Use a public permit reference without owner details.');
  }
  if (feature === 'M231') {
    check(Number(v.guild) === b.organization, 'Use the signed guild organization.');
    const names = new Set(), doors = new Set();
    for (const pair of v.chapters.split(',')) {
      const [name, room, extra] = pair.split('@');
      check(extra === undefined && shortId(name) && objectId(room) && !names.has(name)
        && !doors.has(room) && room !== v.host, 'Map each chapter to one distinct facility with chapter@id.');
      names.add(name);
      doors.add(room);
    }
    check(names.size >= 2, 'Define at least two chapters for transfers.');
  }
  if (feature === 'M236') check(v.host === b.objects, 'Use the signed event kiosk as the calendar owner.');
  if (feature === 'M275')
    check(/^[0-9a-f]{64}$/.test(v.publication), 'Pin the reviewed Chronicle text and ordered objectives with SHA-256.');
  if (feature === 'M359') {
    check(v.volume !== v.pit, 'Separate the viewing area from the pit.');
    check(Number(v.starts) < Number(v.ends), 'Close the balcony after its opening time.');
  }
  if (feature === 'M366') {
    const edges = new Map(), seen = new Set();
    check(category(v.source) && v.source !== b.territory, 'Use an installed GCW source distinct from the bound front.');
    for (const link of v.links.split(',')) {
      const [from, to, extra] = link.split('>');
      check(extra === undefined && category(from) && category(to) && from !== to && !seen.has(link),
        'Use distinct directed links between GCW categories with source>destination.');
      seen.add(link);
      if (!edges.has(from)) edges.set(from, []);
      edges.get(from).push(to);
    }
    const reachable = new Set([v.source]);
    for (const from of reachable) for (const next of edges.get(from) ?? []) reachable.add(next);
    check(reachable.has(b.territory) && [...edges.keys()].every(key => reachable.has(key)),
      'The source must reach the signed faction front and every depot in the proposed topology.');
  }
  if (feature === 'M393') {
    check([Number(v.left), Number(v.right)].includes(b.organization), 'One side must be the approved sponsoring organization.');
    const ids = new Set([v.left, v.right]);
    for (const ally of v.allies.split(',')) {
      check(positive(ally) && !ids.has(ally), 'List each eligible allied guild once, excluding the two sides.');
      ids.add(ally);
    }
    let end = 0;
    for (const term of v.periods.split(',')) {
      const [start, stop, extra] = term.split('/');
      check(extra === undefined && positive(start) && positive(stop) && Number(start) >= end && Number(stop) > Number(start),
        'Use increasing non-overlapping treaty periods in UTC start/end seconds.');
      end = Number(stop);
    }
  }
  if ('limit' in v) check(Number(v.limit) <= 256, 'The native service queue supports at most 256 waiting tickets.');
  if (feature === 'M397') check(Number(v.limit) >= 2, 'An arena must have room for both entrants.');
  if (feature === 'M397' || feature === 'M275') {
    const choices = (v.bands ?? v.ratings).split(',');
    check(choices.length <= 50, 'Use at most 50 choices for one native SUI list.');
    let previous = -1;
    for (const item of choices) {
      check((positive(item) || (feature === 'M397' && item === '0')) && Number(item) > previous,
        'Use strictly increasing positive integers. Only arena bands may include zero.');
      previous = Number(item);
    }
  }
  if (feature === 'M488') check(/^[a-z][a-z0-9_]{0,95}$/.test(v.scene) && !v.scene.startsWith('space_'),
    'Choose an installed ground scene.');
  return true;
}
