import { adapters, adapterFor, adapterTargets } from './adapters/index.mjs';

// Shared by the static catalog, creator tools and local gateway. No I/O or mutable registry.
const ART = new Set(['dusk', 'amber', 'ice', 'glacier', 'orbit', 'canopy', 'copper', 'dock']);
const RESERVED = new Set(['base', 'prototype', ...Object.getOwnPropertyNames(Object.prototype).map(k => k.toLowerCase())]);
const COLORS = ['AccentDark', 'AccentLight', 'BaseDark', 'BaseLight', 'Highlight', 'TextDark', 'TextLight'];
export const TYPOGRAPHY = 'web.typography/1';
export const VITALS_TEXT = 'ground.self.vitals.text';
const TARGETS = [VITALS_TEXT, 'palette', 'ground.Highlight', 'space.Highlight', 'painting', ...adapterTargets];
const HUD = 'web.hud/1';
const PAINTING = 'web.painting/1';
const PALETTE = 'web.palette/1';
const ACCENT = 'web.accent/1';
export const HUD_FEATURES = Object.freeze({ vitals: 1, 'precision-target': 2, 'radar-compass': 4 });
export const PAINTING_TARGET = 'tatooine-gallery-02';
export const PAINTING_BASE = '708b39f2bbcf5e57dbbc00462cd57e02f6c48fb2fb9624ddc2ec4f678416d6a2';
const PAINTING_BYTES = 174776; // 512 × 512 through 1 × 1, ten BC1 levels without a DDS header.
const MANIFEST_FIELDS = {
  ...Object.fromEntries(Object.keys(adapters).map(id => [id, ['settings']])),
  [HUD]: ['features'],
  [TYPOGRAPHY]: ['target', 'step', 'overflow'],
  [PAINTING]: ['targetId', 'baseSha256', 'bc1'],
  [PALETTE]: ['key', 'label', 'ground', 'space'],
  [ACCENT]: ['scene', 'field', 'color']
};
const CORE = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
export const MAX_LISTINGS = 2048;
const MAX_HISTORY = 256;
const MAX_PINS = 64;

function fail(message) {
  throw new Error(message);
}

function dataKey(value, key) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return typeof key === 'string' && descriptor?.enumerable && Object.hasOwn(descriptor, 'value');
}

function keys(value, name) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    fail(`${name} must be a plain object.`);
  const names = Reflect.ownKeys(value);
  if (!names.every(k => dataKey(value, k))) fail(`${name} must contain only JSON fields.`);
  return names;
}

function fields(value, name, required, optional = []) {
  const names = keys(value, name);
  for (const key of required) {
    if (!Object.hasOwn(value, key)) fail(`${name} is missing ${key}.`);
  }
  if (names.some(k => !required.includes(k) && !optional.includes(k))) fail(`${name} has an unknown field.`);
}

function list(value, name, max, min = 0) {
  if (!Array.isArray(value) || value.length < min || value.length > max)
    fail(`${name} must be a list of ${min} to ${max} entries.`);
  if (Reflect.ownKeys(value).length !== value.length + 1) fail(`${name} must be a JSON array.`);
  for (let i = 0; i < value.length; i++) {
    if (!dataKey(value, String(i))) fail(`${name} has a missing or invalid entry.`);
  }
  return value;
}

function unique(rows, name, key) {
  const seen = new Set();
  for (const row of rows) {
    const id = key(row);
    if (seen.has(id)) fail(`Duplicate ${name} ${id}.`);
    seen.add(id);
  }
}

function portable(value) {
  if (new TextEncoder().encode(JSON.stringify(value)).length > 2 * 1024 * 1024)
    fail('JAFFM Outpost JSON must fit within 2 MiB.');
  return value;
}

// Emit keys directly so even integer-like names sort lexically. Array order is significant.
export function stable(value) {
  const parents = new Set();
  function encode(item) {
    if (item === null || typeof item === 'boolean' || typeof item === 'string' || Number.isFinite(item))
      return JSON.stringify(item);
    if (parents.has(item)) fail('Circular references cannot be saved as JSON.');
    parents.add(item);
    let result;
    if (Array.isArray(item)) {
      list(item, 'JSON array', Number.MAX_SAFE_INTEGER);
      result = '[' + item.map(encode).join(',') + ']';
    } else {
      result = '{' + keys(item, 'JSON data').sort().map(k => JSON.stringify(k) + ':' + encode(item[k])).join(',') + '}';
    }
    parents.delete(item);
    return result;
  }
  return encode(value);
}

export function assertId(id) {
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,45}$/.test(id) || id.includes('--') || id.endsWith('-') || RESERVED.has(id))
    fail('Use a unique ID of up to 46 lowercase letters, digits and single hyphens beginning with a letter. Reserved names are unavailable.');
  return id;
}

function version(value) {
  if (typeof value !== 'string' || !CORE.test(value)) fail('Use an exact release version such as 1.0.0. Each part must be 0–999999.');
}

// Only the client accepts SemVer prereleases and build metadata. Pins use the exact core above.
function clientVersion(value) {
  const invalid = () => fail('Use a valid Web Client version such as 0.7.0-preview.1.');
  if (typeof value !== 'string' || value.length > 128) invalid();
  const [release, build, extra] = value.split('+');
  const dash = release.indexOf('-');
  const core = dash < 0 ? release : release.slice(0, dash);
  const pre = dash < 0 ? [] : release.slice(dash + 1).split('.');
  const identifier = part => /^[0-9A-Za-z-]+$/.test(part);
  if (!CORE.test(core) || extra !== undefined || (build !== undefined && !build.split('.').every(identifier)) ||
      pre.some(part => !identifier(part) || /^0\d+$/.test(part))) invalid();
  return { parts: core.split('.').map(Number), pre };
}

export function compareVersions(a, b) {
  const left = clientVersion(a), right = clientVersion(b);
  for (let i = 0; i < 3; i++) {
    if (left.parts[i] !== right.parts[i]) return Math.sign(left.parts[i] - right.parts[i]);
  }
  const x = left.pre, y = right.pre;
  if (!x.length || !y.length) return Math.sign(y.length - x.length);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    const nx = /^\d+$/.test(x[i]), ny = /^\d+$/.test(y[i]);
    if (nx !== ny) return nx ? -1 : 1;
    if (nx && x[i].length !== y[i].length) return Math.sign(x[i].length - y[i].length);
    return x[i] < y[i] ? -1 : 1;
  }
  return Math.sign(x.length - y.length);
}

function text(value, name, max, multiline = false) {
  if (typeof value !== 'string' || value.length > 2 * max || [...value].length > max ||
      !/[^\s\p{Default_Ignorable_Code_Point}]/u.test(value))
    fail(`${name} must contain 1–${max} characters.`);
  const body = multiline ? value.replace(/\r?\n/g, '') : value;
  if (/[\\<>\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(body))
    fail(`${name} must be plain text without markup, escapes or control characters.`);
}

function httpsLink(url, name) {
  text(url, name, 2048);
  let parsed;
  try { parsed = new URL(url); } catch { fail(name + ' is not a valid URL.'); }
  if (!/^https:\/\/[^/?#@]+(?:[/?#]|$)/i.test(url) || /[\s"]/.test(url) ||
      parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password)
    fail(name + ' must use HTTPS and omit credentials.');
  return parsed;
}

function source(record) {
  if (Object.hasOwn(record, 'source')) httpsLink(record.source, 'Source link');
}

// Delivery describes two public pages and pins the associated client file
// and server kit. It grants no installation or game launch capability.
function checkDelivery(feature) {
  const { delivery } = feature;
  fields(delivery, 'Galaxy delivery', ['galaxy', 'launcher', 'kit', 'client', 'version', 'bytes', 'sha256']);
  if (!/^https:\/\/github\.com\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/(?!\.{1,2}$)(?!.*\.git$)[A-Za-z0-9_.-]{1,100}$/.test(feature.source))
    fail('Use the GitHub repository URL for the server kit, in the form https://github.com/owner/repo.');
  text(delivery.galaxy, 'Galaxy name', 128);
  if (typeof delivery.kit !== 'string' || !/^[0-9a-f]{40}$/.test(delivery.kit))
    fail('Pin the server kit to a full lowercase Git commit ID.');
  const launcher = httpsLink(delivery.launcher, 'Launcher instructions');
  const client = httpsLink(delivery.client, 'Client release page');
  for (const page of [launcher, client]) {
    if (/\/releases\/(?:latest\/)?download\/|\.(?:tre|zip|7z|rar|gz|exe|msi|dmg|pkg)$/i.test(page.pathname))
      fail('Link to the installation and release pages instead of direct downloads.');
  }
  if (client.hostname === 'github.com' && !/^\/[^/]+\/[^/]+\/releases\/tag\/[^/]/.test(client.pathname))
    fail('Choose a specific GitHub release page for the client files.');
  version(delivery.version);
  if (!Number.isSafeInteger(delivery.bytes) || delivery.bytes < 1) fail('Enter the exact client file size in bytes.');
  if (typeof delivery.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(delivery.sha256))
    fail('Use the client file’s SHA-256 in lowercase hexadecimal.');
}

function publishedAt(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value)
    fail('Use a valid UTC publication time including milliseconds.');
}

function ordinal(value, name) {
  if (!Number.isInteger(value) || value < 1 || value > 999999) fail(`${name} must be a whole number from 1 to 999999.`);
}

export function validateRef(ref) {
  fields(ref, 'Release pin', ['project', 'version']);
  assertId(ref.project);
  version(ref.version);
  return ref;
}

function rgb(value, name) {
  if (typeof value !== 'string' || !/^[0-9A-F]{6}$/.test(value)) fail(`${name} needs six uppercase RGB hex digits.`);
}

export function decodePaintingBC1(bc1) {
  if (typeof bc1 !== 'string' || bc1.length !== 4 * Math.ceil(PAINTING_BYTES / 3))
    fail('A painting needs the complete 174776-byte BC1 mip chain.');
  let binary;
  try {
    binary = atob(bc1);
  } catch {
    fail('The painting contains invalid Base64 data.');
  }
  if (binary.length !== PAINTING_BYTES || btoa(binary) !== bc1)
    fail('Use canonical padded Base64 for the complete painting.');

  const bytes = new Uint8Array(PAINTING_BYTES);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  const blocks = new DataView(bytes.buffer);
  for (let offset = 0; offset < bytes.length; offset += 8) {
    // BC1 selector 11 is transparent only in three-color mode. Check both
    // bits of every selector, including padding in the two smallest mips.
    if (blocks.getUint16(offset, true) > blocks.getUint16(offset + 2, true)) continue;
    const selectors = blocks.getUint32(offset + 4, true);
    if (selectors & (selectors >>> 1) & 0x55555555) fail('Every painting block must be opaque.');
  }
  return bytes;
}

function checkPainting(painting) {
  if (painting.targetId !== PAINTING_TARGET) fail('Unsupported painting target.');
  decodePaintingBC1(painting.bc1);
}

// Compact launch payload. Only the manifest carries the reviewed base binding.
export function validatePainting(painting) {
  fields(painting, 'Painting', ['targetId', 'bc1']);
  checkPainting(painting);
  return painting;
}

// The browser and the local gateway independently validate the same small
// launch record. Only two bounded integers may reach the native adapter.
export function typographyArgs(typography, hud) {
  fields(typography, 'Text size', ['target', 'step', 'overflow']);
  if (!Number.isInteger(hud) || !(hud & HUD_FEATURES.vitals) ||
      typography.target !== VITALS_TEXT || !['larger', 'largest'].includes(typography.step) ||
      !['stock', 'step-down'].includes(typography.overflow))
    fail('Choose a supported size and fallback for your own ground health and action numbers.');
  return [typography.step === 'larger' ? 1 : 2, typography.overflow === 'step-down' ? 1 : 0];
}

export function validateManifest(manifest) {
  const capability = Object.getOwnPropertyDescriptor(manifest ?? {}, 'capability')?.value;
  if (typeof capability !== 'string' || !Object.hasOwn(MANIFEST_FIELDS, capability))
    fail('This Web Client does not support that interface. Check the engine interface guide.');
  fields(manifest, 'Manifest', ['id', 'version', 'capability', 'requires', ...MANIFEST_FIELDS[capability]]);
  assertId(manifest.id);
  version(manifest.version);
  const dependencies = keys(manifest.requires, 'Dependencies');
  const adapter = adapterFor(capability);
  if (adapter) {
    if (dependencies.length) fail('An engine preset cannot require other releases.');
    adapter.encode(manifest.settings);
  } else if (capability === HUD) {
    if (dependencies.length) fail('A HUD mod cannot require another release.');
    list(manifest.features, 'HUD features', Object.keys(HUD_FEATURES).length, 1);
    unique(manifest.features, 'HUD feature', feature => {
      if (typeof feature !== 'string' || !Object.hasOwn(HUD_FEATURES, feature))
        fail('Choose HUD features from vitals, precision-target and radar-compass.');
      return feature;
    });
  } else if (capability === TYPOGRAPHY) {
    if (dependencies.length !== 1 || dependencies[0] === manifest.id)
      fail('Text size must pin exactly one separate HUD release with health and action.');
    version(manifest.requires[assertId(dependencies[0])]);
    const { target, step, overflow } = manifest;
    typographyArgs({ target, step, overflow }, HUD_FEATURES.vitals);
  } else if (capability === PAINTING) {
    if (dependencies.length) fail('A painting cannot require another release.');
    if (manifest.baseSha256 !== PAINTING_BASE) fail('The painting needs the reviewed base texture.');
    checkPainting(manifest);
  } else if (capability === PALETTE) {
    if (dependencies.length) fail('A palette cannot require another release.');
    if (typeof manifest.key !== 'string' || !/^[a-z][a-z0-9_]{0,31}$/.test(manifest.key) || RESERVED.has(manifest.key))
      fail('Use a non-reserved palette key of 1–32 lowercase letters, digits and underscores beginning with a letter.');
    text(manifest.label, 'Palette label', 48);
    for (const scene of ['ground', 'space']) {
      fields(manifest[scene], scene, COLORS);
      for (const key of COLORS) rgb(manifest[scene][key], `${scene}.${key}`);
    }
  } else {
    if (dependencies.length !== 1 || dependencies[0] === manifest.id) fail('An accent must require exactly one separate palette.');
    const id = assertId(dependencies[0]);
    version(manifest.requires[id]);
    if (!['ground', 'space'].includes(manifest.scene) || manifest.field !== 'Highlight')
      fail('An accent may change only the ground or space Highlight.');
    rgb(manifest.color, 'Accent');
  }
  return manifest;
}

function listing(item, name, extra, optional) {
  fields(item, name, ['id', 'title', 'by', 'description', 'art', ...extra], optional);
  assertId(item.id);
  text(item.title, 'Title', 128);
  text(item.by, 'Creator credit', 128);
  text(item.description, 'Description', 4096, true);
  if (!ART.has(item.art)) fail('Choose a built-in cover illustration.');
  source(item);
}

function checkProject(project) {
  listing(project, 'Project', ['license', 'releases'], ['source']);
  text(project.license, 'License', 256);
  list(project.releases, 'Releases', MAX_HISTORY, 1);
  unique(project.releases, 'release', release => {
    fields(release, 'Release', ['manifest', 'publishedAt', 'notes']);
    publishedAt(release.publishedAt);
    text(release.notes, 'Release notes', 4096, true);
    const manifest = validateManifest(release.manifest);
    if (manifest.id !== project.id) fail(`The release ID must match ${project.id}.`);
    const first = project.releases[0].manifest;
    if (manifest.capability !== first.capability) fail(`Keep the capability of ${project.id} across releases.`);
    if (manifest.key !== first.key) fail(`Keep the palette key of ${project.id} across releases.`);
    return manifest.version;
  });
}

export function validateProject(project) {
  checkProject(project);
  return portable(project);
}

// Both add-ons pin a leaf. Keep the same rule in catalog intake, the local
// library and the resolver, including when an imported dependency disappears.
export function dependencyIssue(manifest, base) {
  const [[id, pin]] = Object.entries(manifest.requires);
  if (manifest.capability === ACCENT && base?.capability === PALETTE) return '';
  if (manifest.capability === TYPOGRAPHY && base?.capability === HUD && base.features.includes('vitals')) return '';
  const kind = manifest.capability === TYPOGRAPHY ? 'HUD with health and action' : 'palette';
  return `${manifest.id} ${manifest.version} requires ${id} ${pin} (${kind}).`;
}

export const needsBase = manifest => manifest?.capability === ACCENT || manifest?.capability === TYPOGRAPHY;

function projectIndex(projects) {
  const index = new Map(), paletteKeys = new Set();
  for (const project of list(projects, 'Projects', MAX_LISTINGS)) {
    checkProject(project);
    if (index.has(project.id)) fail(`Duplicate project ${project.id}.`);
    const { key } = project.releases[0].manifest;
    if (key && paletteKeys.has(key)) fail(`Palette key ${key} is already in use.`);
    if (key) paletteKeys.add(key);
    index.set(project.id, new Map(project.releases.map(({ manifest }) => [manifest.version, manifest])));
  }
  for (const releases of index.values()) {
    for (const manifest of releases.values()) {
      if (!needsBase(manifest)) continue;
      const [[id, pin]] = Object.entries(manifest.requires);
      const reason = dependencyIssue(manifest, index.get(id)?.get(pin));
      if (reason) fail(reason);
    }
  }
  return index;
}

function checkCollection(collection) {
  listing(collection, 'Collection', ['revisions']);
  list(collection.revisions, 'Revisions', MAX_HISTORY, 1);
  unique(collection.revisions, 'revision', revision => {
    fields(revision, 'Revision', ['revision', 'publishedAt', 'notes', 'required', 'optional']);
    ordinal(revision.revision, 'Revision');
    publishedAt(revision.publishedAt);
    text(revision.notes, 'Revision notes', 4096, true);
    list(revision.required, 'Required releases', MAX_PINS);
    list(revision.optional, 'Optional releases', MAX_PINS);
    const all = [...revision.required, ...revision.optional];
    if (!all.length || all.length > MAX_PINS) fail(`Choose 1–${MAX_PINS} releases per revision.`);
    unique(all, 'project in collection', ref => validateRef(ref).project);
    return revision.revision;
  });
}

// For diagnosing missing pins during import only. Acceptance requires validateCollection.
export function validateCollectionShape(collection) {
  checkCollection(collection);
  return portable(collection);
}

function checkPins(collection, index) {
  for (const revision of collection.revisions) {
    const required = new Map();
    function check(id, pin, mandatory) {
      if (required.has(id) && required.get(id) !== pin)
        fail(`${collection.id} revision ${revision.revision} needs two versions of ${id}.`);
      if (mandatory) required.set(id, pin);
    }
    for (const refs of [revision.required, revision.optional]) {
      for (const { project, version } of refs) {
        const manifest = index.get(project)?.get(version);
        if (!manifest) fail(`${collection.id} revision ${revision.revision} needs missing release ${project} ${version}.`);
        // Test each optional choice against mandatory pins. Players may choose between alternatives.
        const mandatory = refs === revision.required;
        check(project, version, mandatory);
        for (const [id, pin] of Object.entries(manifest.requires)) check(id, pin, mandatory);
      }
    }
  }
}

export function validateCollection(collection, catalog) {
  validateCollectionShape(collection);
  checkPins(collection, projectIndex(catalog?.projects));
  return collection;
}

function checkSelection(selection) {
  ordinal(selection.revision, 'Revision');
  list(selection.choices, 'Optional choices', MAX_PINS);
  unique(selection.choices, 'optional choice', assertId);
}

// A share file can be inspected even if the recipient lacks a referenced project.
export function validateCollectionExportShape(data) {
  fields(data, 'Collection export', ['kind', 'schema', 'collection', 'revision', 'choices']);
  if (data.kind !== 'outpost-collection' || data.schema !== 1) fail('Choose a JAFFM Outpost format 1 collection export.');
  checkCollection(data.collection);
  checkSelection(data);
  const selected = data.collection.revisions.find(row => row.revision === data.revision);
  if (!selected) fail('The collection does not contain the selected revision.');
  const extras = new Set(selected.optional.map(ref => ref.project));
  for (const id of data.choices) {
    if (!extras.has(id)) fail(`${id} is not an optional release in revision ${data.revision}.`);
  }
  return portable(data);
}

export function validateCollectionExport(data, catalog) {
  validateCollectionExportShape(data);
  const index = projectIndex(catalog?.projects);
  checkPins(data.collection, index);
  validateSelectedPins(data.collection.revisions.find(r => r.revision === data.revision),
    data.choices, index);
  return data;
}

// Alternatives may be offered independently. Only the selected set needs to
// agree on one version of each dependency. Target winners remain a player choice.
function validateSelectedPins(revision, choices, index) {
  const pins = new Map();
  function requirePin(id, version, source) {
    const previous = pins.get(id);
    if (previous && previous.version !== version)
      fail(`${previous.source} needs ${id} ${previous.version}, but ${source} needs ${id} ${version}. Change the selected extras before sharing.`);
    pins.set(id, { version, source });
  }
  const optional = new Set(choices);
  for (const { project, version } of [...revision.required, ...revision.optional.filter(row => optional.has(row.project))]) {
    const release = index.get(project)?.get(version);
    if (!release) fail(`Missing release ${project} ${version}.`);
    requirePin(project, version, project);
    for (const [id, number] of Object.entries(release.requires)) requirePin(id, number, project);
  }
}

export function selectionProblem(revision, choices, projects) {
  const index = new Map();
  for (const ref of [...revision.required, ...revision.optional]) {
    const project = projects.get(ref.project);
    if (project) index.set(ref.project, new Map(project.releases.map(r => [r.manifest.version, r.manifest])));
  }
  try { validateSelectedPins(revision, choices, index); }
  catch (error) { return error.message; }
  return '';
}

export function validateProfile(profile) {
  fields(profile, 'Profile', ['id', 'name', 'items', 'collections', 'winners']);
  assertId(profile.id);
  text(profile.name, 'Profile name', 64);
  list(profile.items, 'Independent releases', MAX_PINS);
  unique(profile.items, 'independent project', ref => validateRef(ref).project);
  list(profile.collections, 'Selected collections', MAX_PINS);
  unique(profile.collections, 'selected collection', item => {
    fields(item, 'Collection pin', ['id', 'revision', 'choices']);
    checkSelection(item);
    return assertId(item.id);
  });
  fields(profile.winners, 'Profile winners', [], TARGETS);
  for (const id of Object.values(profile.winners)) assertId(id);
  return profile;
}

// A v2 setup still carries only active release references. Each digest is
// SHA-256 over one canonical manifest, in the same order as the visible pins.
export function validateSetup(data) {
  const modern = data?.schema === 2;
  fields(data, 'Shared setup', ['kind', 'schema', 'name', 'items', 'winners', ...(modern ? ['manifestSha256'] : [])]);
  if (data.kind !== 'outpost-setup' || (!modern && data.schema !== 1)) fail('Use a JAFFM Outpost format 1 or 2 setup.');
  validateProfile({ id: 'shared', name: data.name, items: [], collections: [], winners: data.winners });
  list(data.items, 'Shared releases', modern ? MAX_LISTINGS : MAX_PINS, 1);
  unique(data.items, 'shared project', ref => validateRef(ref).project);
  if (modern) {
    list(data.manifestSha256, 'Manifest digests', data.items.length, data.items.length);
    for (const digest of data.manifestSha256)
      if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) fail('Use a complete SHA-256 digest for every shared release.');
  }
  return portable(data);
}

export function setupSources(catalog, items) {
  const projects = new Map(catalog.projects.map(p => [p.id, p]));
  return items.map(ref => {
    const manifest = projects.get(ref.project)?.releases.find(row => row.manifest.version === ref.version)?.manifest;
    return manifest ? stable(manifest) : null;
  });
}

// A large setup is split into ordinary 64-pin local collections. The caller
// previews the complete plan before the user chooses whether to import them.
export function setupPlan(data, catalog, digests, groupTag) {
  validateSetup(data);
  const { items, name, winners } = data;
  const profile = { id: 'shared', name, items, winners, collections: [] };
  const groups = [];
  if (data.schema === 2) {
    for (const [i, ref] of items.entries()) {
      if (!digests[i]) fail(`Missing release ${ref.project} v${ref.version}.`);
      if (digests[i] !== data.manifestSha256[i])
        fail(`${ref.project} v${ref.version} has different content here. Ask the sender for the exact project file.`);
    }
  }
  if (items.length > MAX_PINS) {
    if (!/^[a-f0-9]{64}$/.test(groupTag)) fail('The shared setup could not be identified.');
    profile.items = [];
    const dates = new Map(catalog.projects.flatMap(p => p.releases.map(r => [p.id + '@' + r.manifest.version, r.publishedAt])));
    for (let start = 0; start < items.length; start += MAX_PINS) {
      const required = items.slice(start, start + MAX_PINS);
      const number = profile.collections.length + 1;
      const id = `shared-${groupTag.slice(0, 32)}-${number}`;
      const publishedAt = required.map(ref => dates.get(ref.project + '@' + ref.version)).sort().at(-1);
      const group = {
        id, title: `Shared setup ${groupTag.slice(0, 6)} · Part ${number}`, art: 'dusk', by: 'Shared setup',
        description: 'Local group of exact release pins from a shared setup.',
        revisions: [{ revision: 1, publishedAt, notes: 'Original shared releases.', required, optional: [] }]
      };
      const existing = catalog.collections.find(c => c.id === id);
      const first = existing?.revisions.find(r => r.revision === 1);
      if (existing && (!first || first.optional.length || stable(first.required) !== stable(required)))
        fail('A different collection already uses a shared group ID. Review your local imports.');
      if (!existing) groups.push(group);
      profile.collections.push({ id, revision: 1, choices: [] });
    }
  }
  const expanded = groups.length ? validateCatalog({ ...catalog, collections: [...catalog.collections, ...groups] }) : catalog;
  return { profile: validateProfile(profile), groups, catalog: expanded };
}

export function validateCatalog(catalog) {
  fields(catalog, 'Catalog', ['schema', 'sequence', 'publishedAt', 'client', 'projects', 'collections', 'features'], ['previews']);
  if (catalog.schema !== 1) fail('Unsupported JAFFM Outpost catalog schema.');
  ordinal(catalog.sequence, 'Catalog sequence');
  publishedAt(catalog.publishedAt);
  fields(catalog.client, 'Web Client', ['version', 'notes'], ['source']);
  clientVersion(catalog.client.version);
  text(catalog.client.notes, 'Client notes', 4096, true);
  source(catalog.client);
  const index = projectIndex(catalog.projects);
  list(catalog.collections, 'Collections', MAX_LISTINGS);
  unique(catalog.collections, 'collection', collection => {
    checkCollection(collection);
    checkPins(collection, index);
    return collection.id;
  });
  list(catalog.features, 'Features', MAX_LISTINGS);
  unique(catalog.features, 'feature', feature => {
    listing(feature, 'Feature', ['source', 'requirement'], ['delivery', 'publishedAt']);
    if (Object.hasOwn(feature, 'publishedAt')) publishedAt(feature.publishedAt);
    text(feature.requirement, 'Galaxy requirement', 1024, true);
    if (Object.hasOwn(feature, 'delivery')) checkDelivery(feature);
    return feature.id;
  });
  // Previews describe work in progress. They never enter the release or pin index.
  if (Object.hasOwn(catalog, 'previews')) {
    list(catalog.previews, 'Previews', 32);
    const active = new Set(index.keys());
    for (const group of [catalog.collections, catalog.features]) {
      for (const item of group) active.add(item.id);
    }
    unique(catalog.previews, 'preview', preview => {
      listing(preview, 'Preview', ['format', 'approximateGB'], ['publishedAt']);
      if (Object.hasOwn(preview, 'publishedAt')) publishedAt(preview.publishedAt);
      if (active.has(preview.id)) fail(`Remove the preview for ${preview.id} when publishing its listing.`);
      if (preview.format !== 'tre') fail('A preview must describe TRE archives.');
      if (!Number.isInteger(preview.approximateGB) || preview.approximateGB < 1 || preview.approximateGB > 100000)
        fail('Preview size must be a whole number from 1 to 100000 GB.');
      return preview.id;
    });
  }
  return portable(catalog);
}

// Later revisions may omit old members. Previously published revisions and
// releases must remain available with their original credits and exact content.
export function validateUpgrade(previous, next) {
  validateCatalog(previous);
  validateCatalog(next);
  if (next.sequence === previous.sequence && stable(next) === stable(previous)) return next;
  if (next.sequence <= previous.sequence || next.publishedAt < previous.publishedAt)
    fail('Catalog changes require a higher sequence and a current publication time.');
  if (compareVersions(next.client.version, previous.client.version) < 0) fail('The catalog would roll back the Web Client.');
  for (const group of ['projects', 'collections', 'features']) {
    const listings = new Map(next[group].map(item => [item.id, item]));
    for (const old of previous[group]) {
      const item = listings.get(old.id);
      if (!item || item.by !== old.by || item.source !== old.source || item.license !== old.license)
        fail(`The catalog removed or reassigned ${old.id}.`);
      if (group === 'features') {
        const before = old.delivery, after = item.delivery;
        if (!before) continue;
        if (!after || before.galaxy !== after.galaxy) fail('A published galaxy delivery cannot be removed or reassigned.');
        const change = compareVersions(after.version, before.version);
        if (change < 0 || (change === 0 && stable(before) !== stable(after)))
          fail('Publish changes to the server kit or client files under a newer delivery version.');
        continue;
      }
      const releases = group === 'projects';
      const history = releases ? 'releases' : 'revisions';
      const pin = row => releases ? row.manifest.version : row.revision;
      const records = new Map(item[history].map(row => [pin(row), row]));
      for (const row of old[history]) {
        const replacement = records.get(pin(row));
        if (!replacement || stable(row) !== stable(replacement))
          fail(`The catalog removed or changed ${old.id} at ${pin(row)}.`);
        records.delete(pin(row));
      }
      if (!releases) {
        const latest = Math.max(...old.revisions.map(pin));
        for (const revision of records.keys()) {
          if (revision <= latest) fail(`New revisions of ${old.id} must follow revision ${latest}.`);
        }
      }
    }
  }
  return next;
}
