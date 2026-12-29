import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkForbiddenTokens,
  checkForkRemote,
  checkNodeVersion,
  checkOriginRemote,
  checkOwnFiles,
  checkSyntax,
  checkTrackedSecretsAndTres,
  findTrackedViolations,
  parseOwnEntries,
  runDoctor,
} from '../tools/flywheel-doctor.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const doctorScript = join(repoRoot, 'tools', 'flywheel-doctor.mjs');
const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

const VALID_ORIGIN = 'https://github.com/Cekis/swg-web-client.git';
const VALID_FORK = 'https://github.com/Akilleez-QA/swg-web-client.git';

function writeRel(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function createHealthyFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'swg-doctor-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const git = (...args) => execFileSync('git', ['-C', root, ...args], {
    stdio: 'pipe',
    encoding: 'utf8',
    env: CPU_ENV,
  });

  writeRel(root, 'lib/native-app.js', `
const OWN = new Map([
  ['native-audio-zones.mjs', ['native/audio-zones.mjs', 'text/javascript']],
  ['native-boot.mjs', ['native/boot.mjs', 'text/javascript']],
  ['native-haptics.mjs', ['native/haptics.mjs', 'text/javascript']],
  ['native-screenshots.mjs', ['native/screenshots.mjs', 'text/javascript']],
  ['native.css', ['native/native.css', 'text/css']],
]);
export { OWN };
`);
  writeRel(root, 'public/native/audio-zones.mjs', 'export function initAudioZones() { return true; }\n');
  writeRel(root, 'public/native/boot.mjs', 'export function boot() { return { ok: true }; }\n');
  writeRel(root, 'public/native/haptics.mjs', 'export function createHaptics() { return {}; }\n');
  writeRel(root, 'public/native/screenshots.mjs', 'export function createScreenshots() { return {}; }\n');
  writeRel(
    root,
    'public/native/native.css',
    '#stage { position: relative; width: 100%; height: 100vh; min-height: 0; }\n' +
    '#draw, #draw[hidden] { display: none; }\n',
  );
  writeRel(root, 'tools/helper.mjs', 'export const ok = true;\n');
  writeRel(root, 'docs/.env.example', 'EXAMPLE=1\n');
  writeRel(root, 'docs/id_rsa.pub', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAItest\n');

  git('init', '-q', '-b', 'work-branch');
  git('config', 'user.name', 'Test User');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  git('add', '-A');
  git('-c', 'core.hooksPath=disabled', 'commit', '-q', '-m', 'init fixture');
  git('remote', 'add', 'origin', VALID_ORIGIN);
  git('remote', 'set-url', '--push', 'origin', 'no_push');
  git('remote', 'add', 'fork', VALID_FORK);

  return { root, git };
}

test('checkNodeVersion accepts >= 24 and rejects older or invalid versions', () => {
  assert.equal(checkNodeVersion('24.0.0').ok, true);
  assert.equal(checkNodeVersion('v26.13.1').ok, true);
  assert.equal(checkNodeVersion('23.11.0').ok, false);
  assert.equal(checkNodeVersion('22.14.0').ok, false);
  assert.equal(checkNodeVersion('').ok, false);
  assert.equal(checkNodeVersion('invalid').ok, false);
});

test('healthy synthetic repo passes all checks and CLI exits 0 with human and JSON output', async t => {
  const { root } = createHealthyFixture(t);
  const report = await runDoctor(root);
  assert.equal(report.ok, true);
  assert.equal(report.passCount, 7);
  assert.equal(report.totalCount, 7);
  for (const [name, result] of Object.entries(report.checks)) {
    assert.equal(result.ok, true, `expected ${name} to pass: ${result.detail}`);
  }

  const cliText = spawnSync(process.execPath, [doctorScript, '--root', root], { encoding: 'utf8', env: CPU_ENV });
  assert.equal(cliText.status, 0, cliText.stderr || cliText.stdout);
  assert.match(cliText.stdout, /^flywheel:doctor: PASS \(7\/7 checks,/);
  assert.match(cliText.stdout, /\[PASS\] origin: no_push/);
  assert.match(cliText.stdout, /\[PASS\] fork: Akilleez-QA\/swg-web-client/);

  const cliJson = spawnSync(process.execPath, [doctorScript, '--root', root, '--json'], { encoding: 'utf8', env: CPU_ENV });
  assert.equal(cliJson.status, 0, cliJson.stderr || cliJson.stdout);
  const parsed = JSON.parse(cliJson.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.checks.ownFiles.present, 5);
  assert.equal(parsed.checks.syntax.checked, 6);
  assert.equal(parsed.checks.syntax.failed, 0);
});

test('origin and fork remote checks catch unlocked, mismatched, missing, and secondary push URLs without leaking URLs', t => {
  const { root, git } = createHealthyFixture(t);

  git('remote', 'set-url', '--push', 'origin', 'https://example.invalid/secret-upstream.git');
  const badOrigin = checkOriginRemote(root);
  assert.equal(badOrigin.ok, false);
  assert.equal(badOrigin.state, 'other');
  assert.doesNotMatch(JSON.stringify(badOrigin), /example\.invalid|secret-upstream/);

  git('remote', 'set-url', '--push', 'origin', 'no_push');
  git('remote', 'set-url', '--add', '--push', 'origin', 'https://example.invalid/second.git');
  assert.equal(checkOriginRemote(root).ok, false);
  assert.equal(checkOriginRemote(root).state, 'multiple');

  git('remote', 'set-url', '--push', 'fork', 'git@github.com:Akilleez-QA/swg-web-client.git');
  assert.equal(checkForkRemote(root).ok, true);

  git('remote', 'set-url', '--push', 'fork', 'https://example.invalid/other/fork.git');
  const badFork = checkForkRemote(root);
  assert.equal(badFork.ok, false);
  assert.equal(badFork.state, 'other');
  assert.doesNotMatch(JSON.stringify(badFork), /example\.invalid|other\/fork/);

  git('remote', 'remove', 'origin');
  git('remote', 'remove', 'fork');
  assert.equal(checkOriginRemote(root).state, 'missing');
  assert.equal(checkForkRemote(root).state, 'missing');
});

test('parseOwnEntries and checkOwnFiles detect missing files, symlinks, and unparseable maps', t => {
  const { root } = createHealthyFixture(t);

  assert.equal(parseOwnEntries('const nope = 1;'), null);
  assert.equal(checkOwnFiles(root).ok, true);

  rmSync(join(root, 'public', 'native', 'haptics.mjs'));
  const missingRes = checkOwnFiles(root);
  assert.equal(missingRes.ok, false);
  assert.deepEqual(missingRes.missing, ['native/haptics.mjs']);

  writeRel(root, 'outside.mjs', 'export {};\n');
  symlinkSync(join(root, 'outside.mjs'), join(root, 'public', 'native', 'haptics.mjs'));
  const symlinkRes = checkOwnFiles(root);
  assert.equal(symlinkRes.ok, false);
  assert.equal(symlinkRes.invalid.length, 1);
  assert.equal(symlinkRes.invalid[0].reason, 'symlink');
});

test('checkForbiddenTokens flags boot.mjs and native.css contract violations', t => {
  const { root } = createHealthyFixture(t);

  writeRel(root, 'public/native/boot.mjs', 'el.hidden = false;\ncanvas.getContext("2d");\n');
  writeRel(root, 'public/native/native.css', '#stage { height: calc(100vh - 2em); z-index: 1; }\n#stage::before {}\n');

  const res = checkForbiddenTokens(root);
  assert.equal(res.ok, false);
  assert.deepEqual(res.violations, [
    { file: 'public/native/boot.mjs', token: 'hidden = false' },
    { file: 'public/native/boot.mjs', token: 'getContext(' },
    { file: 'public/native/native.css', token: 'calc(100vh - 2em)' },
    { file: 'public/native/native.css', token: 'z-index' },
    { file: 'public/native/native.css', token: '::before' },
  ]);

  rmSync(join(root, 'public', 'native', 'native.css'));
  const missing = checkForbiddenTokens(root);
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missing, ['public/native/native.css']);
});

test('checkTrackedSecretsAndTres flags tracked archives, env files, keys, and local configs', t => {
  const { root, git } = createHealthyFixture(t);

  const syntheticViolations = findTrackedViolations([
    'data/custom.tre',
    'sku0_client.toc',
    '.env',
    '.env.production',
    '.env.example',
    'certs/server.pem',
    'id_ed25519',
    'id_ed25519.pub',
    'game-folders.json',
    'docs/README.md',
  ]);
  assert.deepEqual(syntheticViolations.map(v => v.file), [
    'data/custom.tre',
    'sku0_client.toc',
    '.env',
    '.env.production',
    'certs/server.pem',
    'id_ed25519',
    'game-folders.json',
  ]);

  writeRel(root, 'secret.tre', 'EERT5000');
  writeRel(root, '.env.local', 'API_KEY=nope\n');
  git('add', 'secret.tre', '.env.local');
  const res = checkTrackedSecretsAndTres(root);
  assert.equal(res.ok, false);
  assert.deepEqual(res.violations.map(v => v.file), ['.env.local', 'secret.tre']);
});

test('checkSyntax reports failing files in tools/*.mjs, lib/*.js, and public/native/*.mjs', async t => {
  const { root } = createHealthyFixture(t);

  writeRel(root, 'tools/broken.mjs', 'export function ( {\n');
  writeRel(root, 'lib/bad.js', 'const = 1;\n');
  const res = await checkSyntax(root);
  assert.equal(res.ok, false);
  assert.equal(res.failed, 2);
  assert.deepEqual(res.failures.map(f => f.file), ['lib/bad.js', 'tools/broken.mjs']);

  const cli = spawnSync(process.execPath, [doctorScript, '--root', root, '--json'], { encoding: 'utf8', env: CPU_ENV });
  assert.equal(cli.status, 1);
  const parsed = JSON.parse(cli.stdout);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.checks.syntax.ok, false);
});

test('CLI rejects unknown arguments and missing --root value', () => {
  const unknown = spawnSync(process.execPath, [doctorScript, '--bogus'], { encoding: 'utf8', env: CPU_ENV });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown argument: --bogus/);

  const missingVal = spawnSync(process.execPath, [doctorScript, '--root'], { encoding: 'utf8', env: CPU_ENV });
  assert.equal(missingVal.status, 1);
  assert.match(missingVal.stderr, /Missing value for --root/);
});

test('doctor accepts a direct fork checkout only while all destinations are safe', async t => {
  const { root, git } = createHealthyFixture(t);
  git('remote', 'remove', 'origin');
  const report = await runDoctor(root);
  assert.equal(report.ok, true);
  assert.equal(report.checks.origin.state, 'absent');
  git('remote', 'add', 'other', 'https://example.invalid/unexpected');
  assert.equal(checkOriginRemote(root).ok, false);
  git('remote', 'remove', 'other');
  git('remote', 'set-url', '--push', 'fork', 'no_push');
  assert.equal(checkOriginRemote(root).ok, false);
});
