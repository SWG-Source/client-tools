// lib/display-props.js accepts a screen only when the installed effect is the original file, by its hash. The tests carry
// no game file: this loads the same source with the hash of a made-up effect in place of the original one.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

export const ownEffect = Buffer.from('a made-up effect for the tests');
const source = new URL('../../lib/display-props.js', import.meta.url).href;
const original = /(\['a_emis_full',')[0-9a-f]{64}'/;
const hook = registerHooks({
  load(url, context, next) {
    if (url !== source + '?own-effect') return next(url, context);
    const code = readFileSync(new URL(source), 'utf8');
    if (!original.test(code)) throw Error('display-props.js has no hash of a_emis_full');
    return { format: 'module', shortCircuit: true,
      source: code.replace(original, `$1${createHash('sha256').update(ownEffect).digest('hex')}'`) };
  },
});
export const { displayProp } = await import(source + '?own-effect');
hook.deregister();
