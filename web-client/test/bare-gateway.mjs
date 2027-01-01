// A copy of the gateway in a folder of its own, for tests that start it as a program: whether a built game
// (native-app) or a runtime folder lies beside the real one makes no difference, and nothing is written there.
import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
export function bareGateway() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'swg-bare-gateway-')));
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['server.js', 'package.json', 'lib', 'public']) cpSync(join(ROOT, name), join(dir, name), { recursive: true });
  // Packages are linked, not copied; a gateway that needs none has no such folder.
  if (existsSync(join(ROOT, 'node_modules'))) symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(dir, 'node_modules'), 'junction');
  return join(dir, 'server.js');
}
