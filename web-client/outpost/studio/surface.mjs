// Physical evidence for creators. This command cannot enable a profile.
import { parseArgs } from 'node:util';
import { adapters, familyOf } from '../../public/outpost/adapters/index.mjs';
import { buildSha256, readBuild } from './surface-files.mjs';

const schema = 'outpost.build-inventory/1';
const help = [
  'Outpost build inventory  •  Read-only review of local Web Client link outputs',
  '',
  '  node outpost/studio/surface.mjs inspect DIR [DIR ...] [--mode auto|solo|multi] [--present draw|canvas] [--json]',
  '',
  'Supply up to four folders containing SwgClient.mjs and SwgClient.wasm.',
  'Mode follows each loader unless specified. Source edition and draw are assumed.',
  'Inspect the stock path, 20 Outpost capabilities and the optional galaxy asset gate.',
  'A build digest identifies the pair. The optional gate has its own status.',
  'A candidate still needs a matching gateway, game data and real play verification.',
  'See docs/outpost/Surface.md for evidence limits and exit codes.'
].join('\n');

// Match lib/native-app.js and the additional archive prerequisite in
// public/native/boot.mjs. Emscripten prefixes the public C names with "_".
const gpu = '_swg_shared_gpu_abi';
const archive = ['_swg_archive_add', '_swg_archive_seal', '_swg_archive_count', '_malloc', '_free'];
const hud = ['_swg_hud_set_v1', '_swg_hud_status_v1'];
const palette = ['_swg_palette_set_v1', '_swg_palette_status_v1'];
const typography = ['_swg_typography_set_v1', '_swg_typography_status_v1'];
const painting = ['_swg_painting_set_v1', '_swg_painting_status_v1'];
const gate = ['_swg_admission_set_v1', '_swg_admission_status_v1'];
const families = {
  presentation: ['_swg_presentation_set_v1', '_swg_presentation_status_v1'],
  resources: ['_swg_resources_set_v1', '_swg_resources_status_v1'],
};
const revisions = { presentation:'_swg_presentation_revision_v1', resources:'_swg_resources_revision_v1' };
const names = [gpu, ...Object.values(revisions), ...archive, ...hud, ...palette, ...painting, ...typography, ...gate, ...Object.values(families).flat()];
// Describe the current closed catalog without staging settings or assuming
// that finding a shared export proves a particular slot in an older binary.
const presets = Object.entries(adapters).sort(([, a], [, b]) => a.slot - b.slot);
const operations = [
  ['web.hud/1', hud, 'Ground HUD widgets'],
  ['web.palette/1', palette, 'Ground and space colors'],
  ['web.accent/1', palette, 'Palette accent', 'Uses the selected palette and its exact version.'],
  ['web.painting/1', painting, 'Gallery painting', 'Requires the reviewed installed gallery texture.'],
  ['web.typography/1', [...hud, ...typography], 'Vitals text size', 'Requires the pinned HUD release to provide vitals.'],
  ...presets.map(([id, adapter]) => {
    const family = familyOf(adapter);
    const dependency = family === 'resources' ? 'Requires matching installed files at native startup.' : undefined;
    return [id, families[family], adapter.title, dependency,
      { family, slot: adapter.slot, target: adapter.target, choices: adapter.choices.map(c => c.label) }];
  }),
];
const scope = 'Static candidates only. Shared exports cannot prove individual presets, installed assets, runtime ABI, profile approval or in-game behavior.';

function checkSymbols(files, required) {
  const { literals } = files.loader ?? {};
  const { exports } = files.wasm ?? {};
  // Null means uninspected. Never label an unreadable file as missing a symbol.
  const missingLoader = literals ? required.filter(name => !literals.includes(name)) : null;
  const missingWasm = exports ? required.map(name => name.slice(1)).filter(name => exports[name] !== 'function') : null;
  const complete = missingLoader?.length === 0 && missingWasm?.length === 0;
  return { complete, requiredLoader: required, requiredWasm: required.map(name => name.slice(1)), missingLoader, missingWasm };
}

// Each format can carry additional settings. Report which minimum routes
// appear possible. Specific combinations still need all of their own hooks.
function profiles(base, capabilities) {
  const candidates = capabilities.filter(row => row.status === 'candidate');
  const route = (id, accepts) => {
    const minimum = candidates.filter(accepts).map(row => row.id);
    return { id, status: minimum.length ? 'candidate' : 'incomplete', minimum };
  };
  return {
    stock: { status: base ? 'candidate' : 'incomplete', hasDescriptor: false },
    formats: [
      route('web.profile/1', row => ['web.hud/1', 'web.palette/1', 'web.painting/1'].includes(row.id)),
      route('web.profile.vitals/1', row => row.id === 'web.typography/1'),
      route('web.profile.adapters/1', row => Boolean(row.family)),
    ],
  };
}

async function inspect(input, number, target) {
  const files = await readBuild(input, names);
  const { loader, wasm } = files;
  const issues = [files.issue, loader?.issue, wasm?.issue].filter(Boolean);
  const loaderMode = loader?.literals ? (loader.literals.includes(gpu) ? 'multi' : 'solo') : null;
  const mode = target.mode === 'auto' ? loaderMode : target.mode;
  const gpuKind = wasm?.exports?.[gpu.slice(1)];
  const wasmMode = gpuKind === 'function' ? 'multi' : gpuKind === 'missing' ? 'solo' : null;
  if (wasm?.sharedMemory64 === false)
    issues.push('The gateway cannot confirm the shared Memory64 import. Use the threaded 64-bit build.');
  if (loaderMode && loaderMode !== mode)
    issues.push('The loader does not match the requested mode. Select the corresponding output directory.');
  if (wasm?.exports && !wasmMode)
    issues.push('The shared GPU marker in Wasm has the wrong export kind. Relink the client.');
  if (wasmMode && loaderMode && wasmMode !== loaderMode)
    issues.push('The loader and Wasm disagree about shared GPU mode. Use files from one link.');
  if (mode === 'multi' && target.present !== 'draw')
    issues.push('Multi requires the draw display. Choose draw and enable shared GPU at the gateway.');
  const archiveAdapter = checkSymbols(files, archive);
  if (loader?.literals && wasm?.exports && !archiveAdapter.complete)
    issues.push('The archive adapter is incomplete. Every profile needs its three functions and both allocation functions.');
  const base = !issues.length && wasm?.sharedMemory64 === true && mode && mode === loaderMode &&
    mode === wasmMode && archiveAdapter.complete;
  const capabilities = operations.map(([id, required, title, dependency, detail]) => {
    const symbols = checkSymbols(files, required);
    const status = base && symbols.complete ? 'candidate' : 'incomplete';
    const extended = detail?.family && checkSymbols(files,[revisions[detail.family]]);
    return { id, title, status, ...detail, ...(dependency && { dependency }), symbols,
      ...(extended && { extension: { symbols:extended,
        status:base && symbols.complete && extended.complete ? 'candidate' : 'incomplete' } }) };
  });
  const status = capabilities.every(row => row.status === 'candidate') ? 'candidate' : 'incomplete';
  // A galaxy may require this gate independently of any personal profile.
  const symbols = checkSymbols(files, gate);
  const admission = { id: 'galaxy.assets/1', status: base && symbols.complete ? 'candidate' : 'incomplete', symbols };
  return { input: number, status, mode, loaderMode, wasmMode, buildSha256: buildSha256(files, loaderMode, wasmMode),
    loader, wasm, issues, archiveAdapter, admission, profiles: profiles(base, capabilities), capabilities };
}

function evidence(lines, symbols) {
  if (symbols.missingLoader?.length) lines.push('    Missing loader text  ' + symbols.missingLoader.join(', '));
  if (symbols.missingWasm?.length) lines.push('    Missing Wasm functions  ' + symbols.missingWasm.join(', '));
}

function render(report) {
  const lines = ['Outpost build inventory  •  Source edition  ·  ' + report.target.present];
  for (const build of report.builds) {
    const { input, status, mode, loaderMode, wasmMode, loader, wasm } = build;
    lines.push('', '#' + input + '  ' + status + '  ·  ' + (mode ?? 'mode unknown'));
    for (const [label, file] of [['SwgClient.mjs', loader], ['SwgClient.wasm', wasm]]) {
      if (file?.sha256) lines.push('  ' + label + '  ' + file.bytes + ' bytes  ·  SHA-256 ' + file.sha256);
    }
    if (build.buildSha256) lines.push('  Client build SHA-256  ' + build.buildSha256);
    const width = wasm?.sharedMemory64 === true ? 'detected' : wasm?.sharedMemory64 === false ? 'unconfirmed' : 'unknown';
    lines.push('  Shared Memory64  ' + width + '  ·  Loader mode  ' + (loaderMode ?? 'unknown') +
      '  ·  Wasm mode  ' + (wasmMode ?? 'unknown'));
    if (loader?.scannedBytes < loader?.bytes) lines.push('  Loader scan limited to ' + loader.scannedBytes + ' bytes.');
    for (const issue of build.issues) lines.push('  • ' + issue);
    lines.push('  Archive adapter  ' + (build.archiveAdapter.complete ? 'present' : 'unconfirmed'));
    evidence(lines, build.archiveAdapter);
    lines.push('  Optional ' + build.admission.id + '  ·  Native file check  ' + build.admission.status);
    evidence(lines, build.admission.symbols);
    lines.push('  Stock launch  ' + build.profiles.stock.status + '  ·  No Outpost descriptor');
    for (const route of build.profiles.formats)
      lines.push('  ' + route.id + '  ' + route.status);
    let family;
    for (const row of build.capabilities) {
      if (row.family && row.family !== family) {
        family = row.family;
        lines.push('', '  ' + family + '  ·  ' + row.symbols.requiredLoader.join('  '));
        if (row.dependency) lines.push('    ' + row.dependency);
        evidence(lines, row.symbols);
        lines.push('    Custom record support  '+row.extension.status);
        evidence(lines,row.extension.symbols);
      }
      lines.push('  ' + row.id.padEnd(22) + row.status + '  ·  ' + row.title +
        (row.family ? '  ·  Slot ' + row.slot + '  ·  ' + row.target : row.dependency ? '  ·  ' + row.dependency : ''));
      if (!row.family) evidence(lines, row.symbols);
    }
  }
  lines.push('', report.scope);
  return lines.join('\n');
}

const args = process.argv.slice(2);
try {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    mode: { type: 'string', multiple: true }, present: { type: 'string', multiple: true },
    json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }
  } });
  if (values.help || !args.length) console.log(help);
  else {
    const [command, ...inputs] = positionals;
    const mode = values.mode?.[0] ?? 'auto', present = values.present?.[0] ?? 'draw';
    if (command !== 'inspect' || !inputs.length || inputs.length > 4 || inputs.some(path => !path) ||
        values.mode?.length > 1 || values.present?.length > 1 ||
        !['solo', 'multi', 'auto'].includes(mode) || !['draw', 'canvas'].includes(present)) {
      throw new TypeError('Invalid inventory options');
    }
    const target = { edition: 'source', mode, present };
    const builds = [];
    for (const input of inputs) builds.push(await inspect(input, builds.length + 1, target));
    const report = { schema, scope, target, builds };
    console.log(values.json ? JSON.stringify(report, null, 2) : render(report));
    if (builds.some(build => build.status !== 'candidate')) process.exitCode = 2;
  }
} catch (error) {
  const issue = error instanceof TypeError || error.code?.startsWith('ERR_PARSE_ARGS')
    ? 'Use inspect with one to four build directories and valid options. See --help.'
    : 'Cannot complete the inventory. Check the build files and Node version.';
  if (args.includes('--json')) console.log(JSON.stringify({ schema, issue }));
  else console.error(issue);
  process.exitCode = 1;
}
