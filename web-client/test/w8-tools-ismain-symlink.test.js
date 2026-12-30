// RT-91 #12: Ensure WASM64 CLI scripts execute main() when invoked via symlinks,
// stay inert when imported, and guard realpathSync against missing/broken argv[1].
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const TOOL = name => join(REPO_ROOT, 'tools', name);

const SCRIPTS = [
  {
    name: 'flywheel-activity.mjs',
    args: ['--help'],
    status: 0,
    stream: 'stdout',
    pattern: /Usage: node tools\/flywheel-activity\.mjs/,
  },
  {
    name: 'check-native-presentation.mjs',
    args: ['--help'],
    status: 2,
    stream: 'stderr',
    pattern: /Expected a JSON array of \[timestamp, screen snapshot\] pairs/,
  },
  {
    name: 'native-bench.mjs',
    args: ['--help'],
    status: 0,
    stream: 'stdout',
    pattern: /Usage: node tools\/native-bench\.mjs/,
  },
  {
    name: 'native-diag.mjs',
    args: ['--help'],
    status: 0,
    stream: 'stdout',
    pattern: /Usage: node tools\/native-diag\.mjs/,
  },
  {
    name: 'native-render-graph-summary.mjs',
    args: ['--help'],
    status: 0,
    stream: 'stdout',
    pattern: /Usage: node tools\/native-render-graph-summary\.mjs/,
  },
];

test('RT-91 #12: all 5 WASM64 CLI scripts run main() when invoked via a symlink', t => {
  const dir = mkdtempSync(join(tmpdir(), 'swg-w8-ismain-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  for (const spec of SCRIPTS) {
    const linkPath = join(dir, `sym-${spec.name}`);
    symlinkSync(TOOL(spec.name), linkPath);

    const res = spawnSync(process.execPath, [linkPath, ...spec.args], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(res.error, undefined, `${spec.name}: spawn error ${res.error}`);
    assert.equal(
      res.status,
      spec.status,
      `${spec.name}: expected exit ${spec.status}, got ${res.status} (stdout=${JSON.stringify(res.stdout)}, stderr=${JSON.stringify(res.stderr)})`,
    );
    assert.match(res[spec.stream], spec.pattern, `${spec.name}: unexpected ${spec.stream}`);
  }
});

test('RT-91 #12: all 5 WASM64 CLI scripts stay inert on import and guard realpathSync', () => {
  for (const spec of SCRIPTS) {
    const toolPath = TOOL(spec.name);
    const src = readFileSync(toolPath, 'utf8');
    assert.match(
      src,
      /import\.meta\.main\s*\?\?\s*\(\(\)\s*=>\s*\{[\s\S]*?try\s*\{\s*return\s+realpathSync\(resolve\(process\.argv\[1\]\)\)\s*===\s*realpathSync\(fileURLToPath\(import\.meta\.url\)\);\s*\}\s*catch\s*\{\s*return\s+false;\s*\}/,
      `${spec.name}: missing import.meta.main / try-catch realpathSync entrypoint guard`,
    );

    const url = pathToFileURL(toolPath).href;
    const imp = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `process.argv[1] = '/nonexistent/broken-symlink.mjs'; await import(${JSON.stringify(url)});`,
      ],
      { encoding: 'utf8', timeout: 10_000 },
    );
    assert.equal(imp.error, undefined, `${spec.name}: import spawn error`);
    assert.equal(imp.status, 0, `${spec.name}: import exited ${imp.status} (${imp.stderr})`);
    assert.equal(imp.stdout, '', `${spec.name}: import wrote to stdout`);
    assert.equal(imp.stderr, '', `${spec.name}: import wrote to stderr`);
  }
});
