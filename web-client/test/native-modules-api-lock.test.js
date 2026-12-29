import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const NATIVE_DIR = fileURLToPath(new URL('../public/native/', import.meta.url));
const BOOT_PATH = join(NATIVE_DIR, 'boot.mjs');

// Locked public-API snapshot for all 17 helper modules in public/native/*.mjs.
// Keys are strictly sorted (Object.keys(mod).sort()); values record exact JS
// typeof ('function' vs constant 'number' | 'object' | 'string').
const EXPECTED_HELPER_APIS = Object.freeze({
  'multi-host': Object.freeze({ createSessionPool: 'function', sampleActivity: 'function', sharedPayload: 'function', startHost: 'function' }),
  'shared-gl': Object.freeze({ createSharedGl: 'function' }),
  'shared-gl-pool': Object.freeze({ createPool: 'function' }),
  'shared-gl-state': Object.freeze({ createGlState: 'function', invalidateGlState: 'function' }),
  'shared-gl-storage': Object.freeze({ createUploadTracker: 'function' }),
  'stock': Object.freeze({
    filterStockConfig: 'function',
    mapStockRestore: 'function',
    stockLines: 'function',
  }),
  'audio-zones': Object.freeze({
    DEFAULT_PRESET_GAIN: 'number',
    DEFAULT_WET_BUS_CAP: 'number',
    FOOTSTEP_BUS_HEADROOM: 'number',
    createFootstepResolver: 'function',
    mapEfxToWebAudio: 'function',
    normalizeTextureBasename: 'function',
  }),
  'frustum-hiz-cull': Object.freeze({
    BLEND_MODE: 'object',
    CULL_INSIDE: 'number',
    CULL_INTERSECT: 'number',
    CULL_OUTSIDE: 'number',
    HiZPyramid: 'function', // exported ES class constructor
    PLANE_BOTTOM: 'number',
    PLANE_FAR: 'number',
    PLANE_LEFT: 'number',
    PLANE_NAMES: 'object',
    PLANE_NEAR: 'number',
    PLANE_RIGHT: 'number',
    PLANE_TOP: 'number',
    RENDER_PASS: 'object',
    cullSceneBatch: 'function',
    decodeSortKey: 'function',
    estimateSpherePixelDiameter: 'function',
    extractFrustumCorners: 'function',
    extractFrustumPlanes: 'function',
    isTransparentKey: 'function',
    makeSortKey: 'function',
    mat4Create: 'function',
    mat4Invert: 'function',
    mat4LookAtRH: 'function',
    mat4Multiply: 'function',
    mat4OrthoGL: 'function',
    mat4PerspectiveGL: 'function',
    packSortKeysBigUint64: 'function',
    planeSignedDistance: 'function',
    projectAabbToScreenRect: 'function',
    quantizeDepth24: 'function',
    sortDrawBatches: 'function',
    testAabbFrustum: 'function',
    testAabbHiZ: 'function',
    testDistanceCull: 'function',
    testPointFrustum: 'function',
    testSmallObjectCull: 'function',
    testSphereFrustum: 'function',
    testSphereHiZ: 'function',
    transformPoint4: 'function',
  }),
  'opfs-import': Object.freeze({
    attachArchiveCache: 'function',
    importArchives: 'function',
  }),
  haptics: Object.freeze({
    MAX_HAPTIC_DURATION_MS: 'number',
    createHapticsController: 'function',
  }),
  'profile-import': Object.freeze({
    ALLOWED_MAIL_EXTENSIONS: 'object',
    ALLOWED_PROFILE_EXTENSIONS: 'object',
    ALLOWED_ROOT_FILES: 'object',
    CONFLICT_POLICIES: 'object',
    DEFAULT_CONFLICT_POLICY: 'string',
    DEFAULT_MAX_DEPTH: 'number',
    DEFAULT_MAX_FILES: 'number',
    DEFAULT_MAX_FILE_BYTES: 'number',
    DEFAULT_MAX_PATH_LENGTH: 'number',
    DEFAULT_MAX_TOTAL_BYTES: 'number',
    DEFAULT_MOUNT_POINT: 'string',
    FORBIDDEN_FILENAMES: 'object',
    applyProfileImport: 'function',
    copyToOwnedArrayBuffer: 'function',
    normalizeProfilePath: 'function',
    planProfileImport: 'function',
  }),
  'render-graph-slots': Object.freeze({
    FREE_UBO_SLOTS: 'object',
    HARDWARE_LIMITS: 'object',
    MAX_TEXTURE_UNITS: 'number',
    MAX_UBO_BINDINGS: 'number',
    RENDER_GRAPH_PASSES: 'object',
    RENDER_GRAPH_SCHEMA_VERSION: 'string',
    RESERVED_UBO_RANGE: 'object',
    TEXTURE_UNITS: 'object',
    TEXTURE_UNIT_BY_RESOURCE: 'object',
    UBO_BINDINGS: 'object',
    UBO_BINDING_BY_NAME: 'object',
    validatePassBindings: 'function',
  }),
  'render-graph-v3': Object.freeze({
    DEDICATED_UBO_SLOTS: 'object',
    HARDWARE_LIMITS_V3: 'object',
    MAX_TEXTURE_UNITS: 'number',
    MAX_UBO_BINDINGS: 'number',
    MODULE_IDS_V3: 'object',
    RENDER_GRAPH_V3: 'object',
    RENDER_GRAPH_V3_PASSES: 'object',
    RENDER_GRAPH_V3_PASS_BY_ID: 'object',
    RENDER_GRAPH_V3_SCHEMA_VERSION: 'string',
    RENDER_GRAPH_V3_SOURCE_SHA256: 'string',
    RENDER_GRAPH_V3_SUPERSEDES: 'string',
    RENDER_GRAPH_V3_TARGET_API: 'string',
    RENDER_GRAPH_V3_WORKER: 'string',
    RESERVED_IN_PROGRESS_MODULES_V3: 'object',
    RESERVED_UBO_SLOTS: 'object',
    STAGE_DISJOINT_UBO_SLOTS: 'object',
    TEXTURE_UNITS_V3: 'object',
    TEXTURE_UNIT_V3_BY_RESOURCE: 'object',
    UBO_BINDINGS_V3: 'object',
    UBO_BINDINGS_V3_BY_SLOT: 'object',
    UBO_BINDING_V3_BY_NAME: 'object',
    VERIFICATION_TOTALS_V3: 'object',
    VRAM_BUDGETS_V3: 'object',
    VRAM_RESERVED_E5_54_V3: 'object',
    getVramBudgetV3: 'function',
    validateGraphV3: 'function',
  }),
  'render-graph-v4': Object.freeze({
    DEDICATED_UBO_SLOTS: 'object',
    DEDICATED_UBO_SLOTS_V2: 'object',
    DEDICATED_UBO_SLOTS_V4: 'object',
    HARDWARE_LIMITS_V4: 'object',
    MAX_TEXTURE_UNITS: 'number',
    MAX_UBO_BINDINGS: 'number',
    MODULE_IDS_V4: 'object',
    RENDER_GRAPH_V4: 'object',
    RENDER_GRAPH_V4_PASSES: 'object',
    RENDER_GRAPH_V4_PASS_BY_ID: 'object',
    RENDER_GRAPH_V4_SCHEMA_VERSION: 'string',
    RENDER_GRAPH_V4_SOURCE_SHA256: 'string',
    RENDER_GRAPH_V4_SUPERSEDES: 'string',
    RENDER_GRAPH_V4_TARGET_API: 'string',
    RENDER_GRAPH_V4_WORKER: 'string',
    RESERVED_IN_PROGRESS_MODULES_V4: 'object',
    RESERVED_UBO_SLOTS: 'object',
    STAGE_DISJOINT_UBO_SLOTS: 'object',
    TEXTURE_UNITS_V4: 'object',
    TEXTURE_UNIT_V4_BY_RESOURCE: 'object',
    UBO_BINDINGS_V4: 'object',
    UBO_BINDINGS_V4_BY_SLOT: 'object',
    UBO_BINDING_V4_BY_NAME: 'object',
    VERIFICATION_TOTALS_V4: 'object',
    VRAM_BUDGETS_V4: 'object',
    VRAM_IBL_TIER_NOTES_E5_54_V4: 'object',
    getVramBudgetV4: 'function',
    validateGraphV4: 'function',
  }),
  screenshots: Object.freeze({
    SCREENSHOT_MIME_TYPES: 'object',
    createScreenshotExporter: 'function',
    isScreenshotPath: 'function',
    sanitizeDownloadName: 'function',
    screenshotMimeType: 'function',
  }),
  'user-files': Object.freeze({
    DEFAULT_DOWNLOAD_MAX_BYTES: 'number',
    DEFAULT_PREVIEW_MAX_BYTES: 'number',
    DEFAULT_PREVIEW_MAX_CHARS: 'number',
    DEFAULT_REVOKE_DELAY_MS: 'number',
    USER_FILES_MOUNT: 'string',
    USER_FILE_CATEGORIES: 'object',
    USER_FILE_CATEGORY_LABELS: 'object',
    categorizeUserFile: 'function',
    createUserFilesView: 'function',
    downloadUserFile: 'function',
    downloadUserFileBytes: 'function',
    groupUserFiles: 'function',
    isSafeUserFilePath: 'function',
    listUserFiles: 'function',
    mimeTypeForUserFile: 'function',
    normalizeUserFilePath: 'function',
    previewUserFile: 'function',
    readUserFilePreview: 'function',
    sanitizeDownloadName: 'function',
    toAbsoluteUserFilePath: 'function',
    toSafeBytes: 'function',
  }),
  // PERF-REC: frame recorder, imported only with ?perf=1.
  'perf': Object.freeze({
    PERF_BLOCK: 'object',
    PERF_PARTS: 'object',
    browserVersion: 'function',
    createFrameRecorder: 'function',
    frameStats: 'function',
    graphicsOff: 'function',
    localSink: 'function',
    mountSummary: 'function',
    perfBlock: 'function',
    perfParts: 'function',
    pictureOptions: 'function',
    rendererString: 'function',
    summaryText: 'function',
  }),
});

const EXPECTED_HELPER_NAMES = Object.freeze(Object.keys(EXPECTED_HELPER_APIS).sort());

const ALLOWED_BOOT_DYNAMIC_IMPORTS = Object.freeze([
  "import.meta.url.endsWith('/native-boot.mjs') ? BASE + 'native-stock.mjs' : './stock.mjs'",
  "import.meta.url.endsWith('/native-boot.mjs') ? BASE + 'native-profile-import.mjs' : './profile-import.mjs'",
  "import.meta.url.endsWith('/native-boot.mjs') ? BASE + 'native-user-files.mjs' : './user-files.mjs'",
  "import.meta.url.endsWith('/native-boot.mjs') ? BASE + 'native-perf.mjs' : './perf.mjs'",
  "'../splash.js'",
  'BASE + config.entry + version',
  "BASE + 'native-screenshots.mjs'",
  "import.meta.url.endsWith('/native-boot.mjs') ? BASE + 'native-haptics.mjs' : './haptics.mjs'",
  "import.meta.url.endsWith('/native-boot.mjs') ? BASE + 'native-opfs-import.mjs' : './opfs-import.mjs'",
]);

// Strip JS comments while preserving strings and template literals.
function stripComments(source) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i++;
      while (i < source.length) {
        if (source[i] === '\\' && i + 1 < source.length) {
          out += source[i] + source[i + 1];
          i += 2;
          continue;
        }
        out += source[i];
        if (source[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function extractDynamicImports(source) {
  const specs = [];
  const re = /\bimport\s*\(/g;
  let match;
  while ((match = re.exec(source)) !== null) {
    let i = match.index + match[0].length;
    let depth = 1;
    const start = i;
    while (i < source.length && depth > 0) {
      if (source[i] === '(') depth++;
      else if (source[i] === ')') depth--;
      i++;
    }
    specs.push(source.slice(start, i - 1).trim().replace(/\s+/g, ' '));
  }
  return specs;
}

function snapshotExports(mod) {
  const keys = Object.keys(mod).sort();
  const out = {};
  for (const key of keys) {
    out[key] = typeof mod[key];
  }
  return out;
}

test('public/native helper module set matches the 17 locked modules plus boot.mjs', () => {
  const files = readdirSync(NATIVE_DIR, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.mjs'))
    .map(entry => entry.name)
    .sort();
  const expectedFiles = [...EXPECTED_HELPER_NAMES.map(name => `${name}.mjs`), 'boot.mjs'].sort();
  assert.deepEqual(files, expectedFiles);
});

for (const name of EXPECTED_HELPER_NAMES) {
  test(`public/native/${name}.mjs locks exact sorted exports and types`, async () => {
    const expected = EXPECTED_HELPER_APIS[name];
    const expectedKeys = Object.keys(expected);
    assert.deepEqual(expectedKeys, [...expectedKeys].sort(), `snapshot keys for ${name} must stay sorted`);

    const mod = await import(pathToFileURL(join(NATIVE_DIR, `${name}.mjs`)).href);
    const actual = snapshotExports(mod);

    assert.deepEqual(Object.keys(actual), expectedKeys);
    assert.deepEqual(actual, expected);

    const expectedKinds = Object.fromEntries(
      expectedKeys.map(k => [k, expected[k] === 'function' ? 'function' : 'constant']),
    );
    const actualKinds = Object.fromEntries(
      Object.keys(actual).map(k => [k, actual[k] === 'function' ? 'function' : 'constant']),
    );
    assert.deepEqual(actualKinds, expectedKinds);

    for (const [key, type] of Object.entries(expected)) {
      if (type !== 'function') {
        assert.notEqual(mod[key], undefined, `${name}.${key} constant must not be undefined`);
      }
    }
  });
}

test('public/native/boot.mjs parses cleanly via node --check and stays zero-dep', () => {
  execFileSync(process.execPath, ['--check', BOOT_PATH], { stdio: 'pipe' });

  const stripped = stripComments(readFileSync(BOOT_PATH, 'utf8'));
  assert.doesNotMatch(stripped, /\bimport\s+(?:[\s\S]*?\s+from\s+)?['"]/, 'boot.mjs must not contain static import declarations');
  assert.doesNotMatch(stripped, /\bexport\s+(?:\*|{[\s\S]*?})\s+from\s+['"]/, 'boot.mjs must not contain re-export declarations');
  assert.doesNotMatch(stripped, /\brequire\s*\(/, 'boot.mjs must not call require()');
  assert.doesNotMatch(stripped, /['"`]node:/, 'boot.mjs must not reference node:* built-ins');
  assert.doesNotMatch(stripped, /https?:\/\//, 'boot.mjs must not reference external URLs');

  const dynamicImports = extractDynamicImports(stripped);
  assert.deepEqual(dynamicImports, [...ALLOWED_BOOT_DYNAMIC_IMPORTS]);
});
