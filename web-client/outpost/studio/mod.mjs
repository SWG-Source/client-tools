import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  HUD_FEATURES, PAINTING_TARGET, TYPOGRAPHY, VITALS_TEXT, assertId, compareVersions, decodePaintingBC1, stable, validateCatalog,
  validateCollectionExport, validateManifest, validateProfile, validateProject, validateRef, validateUpgrade,
  setupPlan, setupSources, validateSetup
} from '../../public/outpost/model.mjs';
import { parseData } from '../../public/outpost/parse.mjs';
import { resolveProfile } from '../../public/outpost/resolve.mjs';
import { adapters, adapterFor, customSetting, familyOf, selection } from '../../public/outpost/adapters/index.mjs';

const bundled = new URL('../../public/outpost/catalog.json', import.meta.url);
const maxBytes = 2 * 1024 * 1024;
const paintingType = 'web.painting/1';
const hudText = {
  vitals: 'Read your current and maximum health and action, plus the percentages remaining.',
  'precision-target': 'See close target distances in tenths of a meter and a percentage for visible target health.',
  'radar-compass': 'See the camera bearing in degrees and compass direction beside the radar range.'
};
const help = `JAFFM Outpost   •   node outpost/studio/mod.mjs COMMAND [--catalog BASE.json]

  presets [CAPABILITY] [--json]
  init adapter ID --capability CAPABILITY --by CREDIT --out FILE [--title TITLE]
              (--preset NAME | --set FIELD=VALUE ...)
  export manifest ADAPTER_PROJECT.json --out FILE [--version VERSION]
  init hud ID --by CREDIT --out FILE [--title TITLE] [--feature NAME]
  init typography ID --by CREDIT --out FILE --hud ID@VERSION [--title TITLE]
              --step larger|largest --overflow stock|step-down
  init collection ID --by CREDIT --out FILE [--title TITLE]
              [--require ID@VERSION] [--optional ID@VERSION] [--choose ID]
  init palette ID --by CREDIT --out FILE [--title TITLE] [--key KEY]
  init accent ID --by CREDIT --out FILE --palette ID@VERSION [--title TITLE]
              [--scene ground|space] [--color RRGGBB]
  next FILE VERSION_OR_REVISION --notes TEXT --out FILE [--version FROM]
              [--feature NAME | --painting STUDIO_PROJECT.json | --preset NAME | --set FIELD=VALUE ...]
  validate FILE
  inspect [FILE] [--project ID | --collection ID]
  resolve FILE [--version VERSION] [--winner TARGET=ID]
  catalog import FILE --out FILE
  catalog client VERSION --notes TEXT [--source HTTPS_SOURCE_PAGE] --out FILE

Ground HUD features (init defaults to vitals)
${Object.keys(HUD_FEATURES).map(name => `  ${name.padEnd(18)} ${hudText[name]}`).join('\n')}

Repeat --feature, --require, --optional, --choose or --winner for multiple entries.
With --optional alone a collection has no required releases. With neither option it starts with Numeric Vitals.
On a new HUD release, --feature selects the entire new list for that release.
Use presets for exact adapter IDs, names and winner targets. Use presets --json for settings.
Use --set once per custom field, including every required value. Do not mix --set and --preset.
On a new adapter release, --preset or --set replaces the setting within the same interface.
Use Export project in Painting Studio for paintings. Console summaries omit artwork.
The default base is the bundled catalog. New files only. No network or installation.
See docs/outpost/Toolbox.md for formats and review steps.`;

function fail(message) {
  throw new Error(message);
}

function read(path) {
  if (typeof path === 'string' && /\.(?:dds|png|jpe?g)$/i.test(path))
    fail('Choose a project JSON file. Use Export project in Painting Studio for artwork.');
  const info = statSync(path);
  if (!info.isFile() || info.size > maxBytes) fail('Choose a regular JSON file up to 2 MiB.');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path));
  const data = parseData(text);
  if (data?.schema === 'outpost.painting-recipe/1')
    fail('Open the recipe with its original image in Painting Studio, build it and choose Export project.');
  return data;
}

function save(path, value) {
  let text = JSON.stringify(value, null, 2) + '\n';
  if (Buffer.byteLength(text) > maxBytes) text = JSON.stringify(value);
  if (Buffer.byteLength(text) > maxBytes) fail('Output exceeds 2 MiB. Reduce the document before saving.');
  try {
    writeFileSync(path, text, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code === 'EEXIST') fail('The output already exists. Choose a new --out file.');
    throw error;
  }
  console.log(`Created ${path}`);
  const projects = value.projects ?? (value.releases ? [value] : []);
  if (projects.some(project => project.releases[0].manifest.capability === paintingType))
    console.log('This file contains artwork. Check permission before sharing it.');
}

// Only the terminal view omits image data. Never use a summary as a saved
// project, candidate catalog or launch payload.
function paintingSummary(bc1) {
  const bytes = decodePaintingBC1(bc1);
  const bc1Sha256 = createHash('sha256').update(bytes).digest('hex');
  return { bc1Bytes: bytes.byteLength, bc1Sha256 };
}

function printSummary(value) {
  console.log(JSON.stringify(value, (_, row) => {
    if (row?.targetId !== PAINTING_TARGET || typeof row.bc1 !== 'string') return row;
    const { bc1, ...metadata } = row;
    return { ...metadata, ...paintingSummary(bc1) };
  }, 2));
}

function pin(input) {
  const [project, version, extra] = input.split('@');
  if (!version || extra !== undefined) fail('Use an exact pin such as numeric-vitals@1.0.0.');
  return validateRef({ project, version });
}

function describeHud(manifest) {
  validateManifest(manifest);
  return manifest.features.map(name => hudText[name]).join(' ');
}

// CLI names are drawn from the installed menu. The manifest stores the whole
// setting, so opening an older release never depends on its display label.
function presetName(label) {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function presetMenu(capability) {
  const adapter = adapterFor(capability);
  if (!adapter) fail('Choose a supported client adapter. Run presets for the exact interface IDs.');
  const used = new Set();
  const presets = adapter.choices.map(({ label, value }) => {
    const name = presetName(label);
    if (!name || used.has(name)) fail(`${capability} needs unique preset names in this build.`);
    used.add(name);
    return { name, label, settings: value };
  });
  const { title, description, target, custom } = adapter;
  return { capability, title, description, target, family: familyOf(adapter), presets,
    ...(custom && { custom: { controls: custom.controls, initial: custom.initial } }) };
}

function listPresets(capability, json) {
  const ids = capability === undefined ? Object.keys(adapters).sort((a, b) => adapters[a].slot - adapters[b].slot) : [capability];
  const menu = ids.map(presetMenu);
  if (json) return printSummary(menu);
  for (const item of menu) {
    console.log(`${item.capability}   ${item.title}   (${item.family})`);
    console.log(`  ${item.description}`);
    console.log(`  Target   ${item.target}`);
    for (const preset of item.presets) console.log(`  --preset ${preset.name}   ${preset.label}`);
    if (item.custom) {
      console.log('  Custom fields · include each once');
      for (const field of item.custom.controls) {
        const range = field.kind === 'choice' ? field.choices.map(row => row.value).join('|') :
          field.kind === 'rgb' ? 'RRGGBB' : field.kind === 'integer' ? `${field.min}..${field.max}` :
            `TEXT (${field.min}..${field.max} characters)`;
        console.log(`    --set ${field.name}=${range}   ${field.label}   ${field.hint ?? ''}`.trimEnd());
      }
    }
  }
}

function namedPreset(capability, name) {
  const menu = presetMenu(capability);
  const preset = menu.presets.find(choice => choice.name === name);
  if (!preset) fail(`For ${capability}, choose --preset ${menu.presets.map(choice => choice.name).join(' or ')}.`);
  return preset;
}

function settingFor(capability, options) {
  if (!options.set) return namedPreset(capability, options.preset).settings;
  const adapter = adapterFor(capability);
  if (!adapter?.custom) fail('Choose an interface with custom fields. Run presets for the supported choices.');
  const fields = Object.create(null);
  for (const pair of options.set) {
    const [name, value, extra] = pair.split('=');
    if (!value || extra !== undefined || Object.hasOwn(fields, name) ||
        !adapter.custom.controls.some(field => field.name === name))
      fail(`Use --set FIELD=VALUE once for each of ${adapter.custom.controls.map(field => field.name).join(', ')}.`);
    fields[name] = value;
  }
  return customSetting(adapter, fields).value;
}

function init(kind, id, options) {
  assertId(id);
  const title = options.title ?? id.split('-').map(word => word[0].toUpperCase() + word.slice(1)).join(' ');
  const listing = { id, title, by: options.by };
  const publishedAt = new Date().toISOString();
  if (kind === 'collection') {
    const required = (options.require ?? (options.optional ? [] : ['numeric-vitals@1.0.0'])).map(pin);
    const optional = (options.optional ?? []).map(pin);
    const collection = {
      ...listing, description: `A selection of Web Client mods for ${title}.`, art: 'dusk',
      revisions: [{ revision: 1, publishedAt, notes: 'First selection.', required, optional }]
    };
    return { kind: 'outpost-collection', schema: 1, collection, revision: 1, choices: options.choose ?? [] };
  }
  const project = { ...listing, license: 'Ask the creator for permission before redistributing.' };
  const manifest = { id, version: '1.0.0' };
  if (kind === 'adapter') {
    const { capability } = options;
    const settings = settingFor(capability, options);
    const adapter = adapterFor(capability);
    Object.assign(manifest, { capability, requires: {}, settings });
    project.description = adapter.description;
    project.art = familyOf(adapter) === 'presentation' ? 'dock' : 'orbit';
  } else if (kind === 'hud') {
    Object.assign(manifest, { capability: 'web.hud/1', requires: {}, features: options.feature ?? ['vitals'] });
    project.description = describeHud(manifest);
    project.art = 'dock';
  } else if (kind === 'typography') {
    const { project: base, version } = pin(options.hud);
    project.description = `Enlarge your ground health and action numbers using ${base} ${version}.`;
    project.art = 'amber';
    Object.assign(manifest, {
      capability: TYPOGRAPHY, requires: { [base]: version }, target: VITALS_TEXT,
      step: options.step, overflow: options.overflow
    });
  } else if (kind === 'accent') {
    const { project: base, version } = pin(options.palette);
    const scene = options.scene ?? 'ground';
    project.description = `A custom ${scene} highlight for ${base} ${version}.`;
    project.art = 'amber';
    Object.assign(manifest, {
      capability: 'web.accent/1', requires: { [base]: version },
      scene, field: 'Highlight', color: options.color ?? 'F8E477'
    });
  } else {
    project.description = 'Peacock blue with apricot highlights on the ground and cool mint in space.';
    project.art = 'glacier';
    Object.assign(manifest, {
      capability: 'web.palette/1', requires: {}, key: options.key ?? id.replaceAll('-', '_'), label: title,
      ground: {
        AccentDark: '215B67', AccentLight: '8FD4D0', BaseDark: '10272F', BaseLight: '2F4A55',
        Highlight: 'FFBD89', TextDark: '081A20', TextLight: 'FFF6E4'
      },
      space: {
        AccentDark: '384879', AccentLight: 'ACBCFF', BaseDark: '10172C', BaseLight: '293755',
        Highlight: '90FFCF', TextDark: '070F23', TextLight: 'F4F7FF'
      }
    });
  }
  const notes = kind === 'adapter' ? 'Initial setting · ' + selection(manifest).choice.label : 'First release.';
  project.releases = [{ manifest, publishedAt, notes }];
  return project;
}

function selectedRevision(data) {
  return data.collection.revisions.find(row => row.revision === data.revision);
}

function selectedRelease(project, version) {
  if (version === undefined && project.releases.length === 1) return project.releases[0];
  const release = project.releases.find(row => row.manifest.version === version);
  if (!release) fail('Choose an exact release in this project with --version X.Y.Z.');
  return release;
}

// Private art stays with the explicitly chosen release. The library merges
// that release into its own history without re-exporting earlier artwork.
function paintingUpdate(project, release, path) {
  if (!path) fail('For an updated painting, use --painting with a new Painting Studio project export.');
  const artwork = validateProject(read(path));
  if (artwork.releases.length !== 1 || artwork.releases[0].manifest.capability !== paintingType)
    fail('Choose a single painting release from Export project in Painting Studio.');
  if (artwork.by !== project.by || artwork.license !== project.license ||
      (artwork.source && artwork.source !== project.source))
    fail('The new painting must keep the same artist, terms and source.');
  release.manifest.bc1 = artwork.releases[0].manifest.bc1;
  return { ...project, releases: [release] };
}

function next(data, number, options, catalog) {
  const publishedAt = new Date().toISOString();
  const notes = options.notes;
  if (options.feature && data.releases?.[0].manifest.capability !== 'web.hud/1')
    fail('Use --feature only with a HUD project.');
  if (options.painting !== undefined && data.releases?.[0].manifest.capability !== paintingType)
    fail('Use --painting only to update a painting project.');
  if ((options.preset !== undefined || options.set) && !adapterFor(data.releases?.[0].manifest.capability))
    fail('Use --preset or --set only to update a client adapter project.');
  if (data.releases) {
    const { manifest } = selectedRelease(data, options.version);
    const project = catalog.projects.find(row => row.id === data.id);
    if (project.releases.some(row => compareVersions(number, row.manifest.version) <= 0))
      fail('Choose a project version above every existing release.');
    const release = { manifest: { ...manifest, version: number }, publishedAt, notes };
    if (options.preset !== undefined || options.set) release.manifest.settings = settingFor(manifest.capability, options);
    if (manifest.capability === paintingType) return paintingUpdate(project, release, options.painting);
    let description = project.description;
    if (options.feature) {
      release.manifest.features = options.feature;
      // Refresh generated copy only. Keep a creator's own description intact.
      if (description === describeHud(manifest)) description = describeHud(release.manifest);
    }
    return { ...project, description, releases: [...project.releases, release] };
  }
  if (!data.collection || options.version !== undefined) fail('Choose a project or a collection export. Only projects take --version.');
  const collection = catalog.collections.find(row => row.id === data.collection.id);
  const revision = Number(number);
  if (!/^[1-9]\d{0,5}$/.test(number) || collection.revisions.some(row => row.revision >= revision))
    fail('Choose a whole revision number above every existing revision, up to 999999.');
  const revisions = [...collection.revisions, { ...selectedRevision(data), revision, publishedAt, notes }];
  return { ...data, collection: { ...collection, revisions }, revision };
}

// Studio exports can contain either a single new record or a complete history.
// Match records by their exact pin. An omitted old record stays in the catalog.
function merge(base, data) {
  const project = !!data.releases;
  const listing = project ? data : data.collection;
  const group = project ? 'projects' : 'collections';
  const history = project ? 'releases' : 'revisions';
  const key = row => project ? row.manifest.version : row.revision;
  const previous = base[group].find(item => item.id === listing.id);
  if (previous && ['by', 'license', 'source'].some(field => previous[field] !== listing[field]))
    fail(`Keep the credit, license and source of ${listing.id}. Use a new ID for a separate project.`);
  const old = new Map(previous?.[history].map(row => [key(row), row]));
  const latest = project && previous ? [...old.keys()].sort(compareVersions).at(-1) : undefined;
  const additions = [];
  for (const row of listing[history]) {
    const number = key(row);
    if (old.has(number)) {
      if (stable(row) !== stable(old.get(number)))
        fail(`${listing.id} at ${number} is immutable. Create a new version or revision with next.`);
    } else {
      additions.push(row);
    }
  }
  // A historical export can carry an older title or description. Keep the
  // current listing when reviewing it without adding any releases.
  if (!additions.length) return { catalog: base, additions: [] };
  const entries = [...base[group]];
  const historical = latest && additions.every(row => compareVersions(key(row), latest) < 0);
  if (previous) entries[entries.indexOf(previous)] = { ...(historical ? previous : listing), [history]: [...old.values(), ...additions] };
  else entries.push(listing);
  const catalog = candidate(base, { [group]: entries });
  return { catalog, additions: additions.map(key) };
}

function candidate(base, changes) {
  const proposed = { ...base, ...changes, sequence: base.sequence + 1, publishedAt: new Date().toISOString() };
  return validateUpgrade(base, proposed);
}

function checkedDocument(data, base) {
  if (data?.projects) return { kind: 'catalog', catalog: validateCatalog(data) };
  if (data?.kind === 'outpost-setup') {
    validateSetup(data);
    const hash = text => text && createHash('sha256').update(text).digest('hex');
    const digests = setupSources(base, data.items).map(hash);
    if (data.schema === 1) console.warn('Legacy setup. Only IDs and versions can be compared.');
    return { kind: 'setup', ...setupPlan(data, base, digests, hash(stable(data.items))) };
  }
  if (data?.items) return { kind: 'profile', profile: validateProfile(data), catalog: base };
  if (data?.capability) return { kind: 'manifest', manifest: validateManifest(data), catalog: base };
  if (data?.releases) {
    validateProject(data);
  } else if (data?.kind === 'outpost-collection') {
    validateCollectionExport(data, base);
  } else {
    fail('Choose a project, collection export, shared setup, profile, manifest or unsigned catalog.');
  }
  return { kind: data.releases ? 'project' : 'collection', ...merge(base, data) };
}

function resolve(data, doc, options) {
  if (options.version !== undefined && doc.kind !== 'project') fail('Only a project takes --version.');
  if (doc.kind === 'setup' && options.winner) fail('Shared setups use their saved winners. Choose a profile to try alternatives.');
  const profile = doc.profile ?? { id: 'review', name: 'Review', items: [], collections: [], winners: {} };
  if (doc.kind === 'project') {
    const { manifest } = selectedRelease(data, options.version);
    profile.items.push({ project: data.id, version: manifest.version });
  } else if (doc.kind === 'collection') {
    profile.collections.push({ id: data.collection.id, revision: data.revision, choices: data.choices });
  } else if (!doc.profile) {
    fail('Resolve a project, collection export, shared setup or profile.');
  }
  const winners = new Map();
  for (const input of options.winner ?? []) {
    const [target, id, extra] = input.split('=');
    if (!id || extra !== undefined || winners.has(target)) fail('Use one --winner TARGET=ID per target.');
    winners.set(target, id);
  }
  const result = resolveProfile(doc.catalog, { ...profile, winners: { ...profile.winners, ...Object.fromEntries(winners) } });
  // The browser exports an exact selection. Each dependency must be present
  // and every pin in the file must contribute to the result.
  if (doc.kind === 'setup' && !result.issues.length && !result.conflicts.length) {
    if (result.items.length !== data.items.length) fail('The setup is missing an exact dependency pin.');
    if (result.active.length !== data.items.length) fail('The setup includes inactive releases.');
  }
  return result;
}

function inspect(data, doc, options) {
  const { project, collection } = options;
  if (project !== undefined || collection !== undefined) {
    if (doc.kind !== 'catalog' || (project !== undefined && collection !== undefined))
      fail('Select one --project or --collection from a catalog.');
    const entries = project !== undefined ? data.projects : data.collections;
    const match = entries.find(row => row.id === (project ?? collection));
    if (!match) fail('That ID is absent from the catalog.');
    printSummary(match);
  } else if (doc.kind === 'catalog') {
    console.log(`Catalog ${data.sequence}   ${data.publishedAt}\nWeb Client ${data.client.version}   ${data.client.notes}`);
    if (data.client.source) console.log(`Source      ${data.client.source}`);
    for (const row of data.projects)
      console.log(`Project     ${row.id}   ${row.releases.map(r => r.manifest.version).join(', ')}   ${row.title} • ${row.by}`);
    for (const row of data.collections)
      console.log(`Collection  ${row.id}   ${row.revisions.map(r => r.revision).join(', ')}   ${row.title} • ${row.by}`);
    for (const row of data.features) console.log(`Reference   ${row.id}   ${row.title} • ${row.by}`);
  } else {
    printSummary(data);
  }
}

function explainRelease(manifest) {
  console.log(`${manifest.id}@${manifest.version}   ${manifest.capability}`);
  const setting = selection(manifest);
  if (setting) {
    const { adapter, choice } = setting;
    const form = setting.custom ? 'Custom ' + JSON.stringify(adapter.custom.values(choice.value)) :
      '--preset ' + presetName(choice.label);
    console.log(`  ${adapter.title}   ${choice.label}   ${form}`);
    console.log(`  ${adapter.target}   ${familyOf(adapter)}`);
  } else if (manifest.capability === 'web.hud/1') {
    for (const feature of manifest.features) console.log(`  ${feature}   ${hudText[feature]}`);
  } else if (manifest.capability === paintingType) {
    const { bc1Bytes, bc1Sha256 } = paintingSummary(manifest.bc1);
    console.log(`  ${manifest.targetId}   ${bc1Bytes} opaque BC1 bytes for every matching frame`);
    console.log(`  BC1 SHA-256   ${bc1Sha256}`);
  } else if (manifest.capability === TYPOGRAPHY) {
    const [[project, version]] = Object.entries(manifest.requires);
    console.log(`  ${manifest.target}   ${manifest.step} (${manifest.overflow}) on ${project}@${version}`);
  } else if (manifest.capability === 'web.accent/1') {
    const [[project, version]] = Object.entries(manifest.requires);
    console.log(`  ${manifest.scene}.Highlight   ${manifest.color} on ${project}@${version}`);
  } else {
    console.log(`  ${manifest.label}   ${manifest.key} for ground and space`);
  }
}

function main([first, ...args]) {
  if (!first || ['--help', '-h', 'help'].includes(first)) return console.log(help);
  const command = ['catalog', 'init', 'export'].includes(first) ? `${first} ${args.shift()}` : first;
  if (command === 'init painting')
    fail('Build your artwork in Painting Studio, choose Export project, then run validate on that JSON file.');
  const commands = {
    presets: ['json'],
    'init adapter': ['by', 'title', 'out', 'capability', 'preset', 'set'],
    'export manifest': ['out', 'version'],
    'init typography': ['by', 'title', 'out', 'hud', 'step', 'overflow'],
    'init hud': ['by', 'title', 'out', 'feature'],
    'init palette': ['by', 'title', 'out', 'key'],
    'init accent': ['by', 'title', 'out', 'palette', 'scene', 'color'],
    'init collection': ['by', 'title', 'out', 'require', 'optional', 'choose'],
    'catalog client': ['notes', 'source', 'out'],
    'catalog import': ['out'],
    next: ['notes', 'out', 'version', 'feature', 'painting', 'preset', 'set'],
    inspect: ['project', 'collection'],
    validate: [],
    resolve: ['version', 'winner']
  };
  if (!Object.hasOwn(commands, command)) fail(help);
  const names = commands[command];
  const options = {};
  for (const name of command === 'presets' ? names : [...names, 'catalog'])
    options[name] = { type: name === 'json' ? 'boolean' : 'string', multiple: ['feature', 'require', 'optional', 'choose', 'winner', 'set'].includes(name) };
  const { values, positionals, tokens } = parseArgs({ args, options, allowPositionals: true, tokens: true });
  const seen = new Set();
  for (const token of tokens) {
    if (token.kind !== 'option' || options[token.name].multiple) continue;
    if (seen.has(token.name)) fail(`Use --${token.name} only once.`);
    seen.add(token.name);
  }
  for (const required of ['by', 'notes', 'out', 'palette', 'hud', 'step', 'overflow'])
    if (names.includes(required) && !values[required]) fail(`Supply --${required} for ${command}.`);
  if (command === 'presets') {
    if (positionals.length > 1) fail('Use presets with at most one interface ID.');
    return listPresets(positionals[0], values.json);
  }
  if (values.preset !== undefined && values.set) fail('Choose a named preset or provide custom fields. Do not combine them.');
  if (command === 'init adapter' && (!values.capability || (!values.preset && !values.set)))
    fail('Supply --capability and either --preset or the full set of --set fields. Run presets for the supported choices.');
  const expected = command === 'next' ? 2 : 1;
  if (positionals.length !== expected && !(command === 'inspect' && !positionals.length)) fail(help);
  const [input, number] = positionals;
  const base = validateCatalog(read(values.catalog ?? bundled));
  if (command.startsWith('init ')) {
    const entries = command === 'init collection' ? base.collections : base.projects;
    if (entries.some(row => row.id === input))
      fail('That ID is in use. Choose another ID or use next with the original file.');
    const draft = init(command.slice(5), input, values);
    checkedDocument(draft, base);
    return save(values.out, draft);
  }
  if (command === 'catalog client') {
    if (compareVersions(input, base.client.version) <= 0) fail(`Choose a newer Web Client version than ${base.client.version}.`);
    const client = { version: input, notes: values.notes };
    if (values.source !== undefined) client.source = values.source;
    const catalog = candidate(base, { client });
    if (client.source) {
      const path = decodeURIComponent(new URL(client.source).pathname);
      if (/\/releases\/download\/|\.(?:exe|msi|pkg|dmg|dll|wasm|zip|7z|tar|gz)$/i.test(path))
        fail('Link to a source page. Direct downloads do not belong in a Web Client notice.');
    }
    return save(values.out, catalog);
  }
  const data = input === undefined ? base : read(input);
  const doc = checkedDocument(data, base);
  if (command === 'export manifest') {
    if (doc.kind !== 'project' || !adapterFor(data.releases[0].manifest.capability))
      fail('Choose a client adapter project for manifest export.');
    const { manifest } = selectedRelease(data, values.version);
    return save(values.out, validateManifest(manifest));
  }
  if (command === 'inspect') return inspect(data, doc, values);
  if (command === 'resolve') {
    const result = resolve(data, doc, values);
    printSummary(result);
    if (result.issues.length || result.conflicts.length) process.exitCode = 2;
    return;
  }
  if (command === 'validate') {
    if (doc.kind === 'catalog' && values.catalog !== undefined) validateUpgrade(base, data);
    if (doc.kind === 'setup') {
      const result = resolve(data, doc, values);
      if (result.issues.length) fail(result.issues[0]);
      if (result.conflicts.length) fail(`The setup needs a winner for ${result.conflicts[0].target}.`);
    }
    if (doc.kind === 'manifest')
      console.log('Manifest format valid. Validate the containing project against the intended catalog to check dependencies.');
    else if (doc.kind === 'profile')
      console.log('Profile format valid. Run resolve against the intended catalog to check pins and conflicts.');
    else console.log(`Valid JAFFM Outpost ${doc.kind}.`);
    if (doc.manifest) explainRelease(doc.manifest);
    if (doc.kind === 'project') for (const { manifest } of data.releases) explainRelease(manifest);
    return;
  }
  if (command === 'next') {
    const draft = next(data, number, values, doc.catalog);
    checkedDocument(draft, base);
    return save(values.out, draft);
  }
  if (!doc.additions) fail('Import a project or a JAFFM Outpost collection export.');
  if (!doc.additions.length) fail('No new release or revision to import.');
  save(values.out, doc.catalog);
  console.log(`Added ${doc.kind} ${data.id ?? data.collection.id} at ${doc.additions.join(', ')}. Unsigned candidate only.`);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(`JAFFM Outpost   ${error.message}`);
  process.exitCode = 1;
}
