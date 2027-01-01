// Opt-in smoke test. Use a character specifically approved for live login.
// Never send chat, request mail, move, create a character or log player data.
import { dockerTarget } from './lib/deployment.js';
import { exchange } from './lib/exchange.js';
import { World } from './lib/world.js';

const [, , username, fullName] = process.argv;
if (!username || !fullName) throw new Error('Supply the local account and exact character name: node check-world.js <account> <character>');
const target = await dockerTarget();
const credentials = { username };
try {
  const roster = await exchange(target, credentials);
  const matches = roster.characters.filter(c => c.name === fullName);
  if (matches.length !== 1) throw new Error('Character selection must be unambiguous.');
  const ticket = await exchange(target, credentials, { selection: matches[0] });
  let timer;
  let ready = false;
  const world = new World(ticket, event => {
    if (event.type === 'state') {
      console.log('World state', event.phase, event.scene || '');
      if (event.phase === 'ready' && !ready) {
        ready = true;
        timer = setTimeout(() => world.action({ kind: 'leave' }), 3000);
      }
    }
    if (event.type === 'objects') console.log('Scene objects', event.count);
  }, reason => {
    clearTimeout(timer);
    console.log('Session ended', reason);
    if (!ready || reason !== 'loggedOut') process.exitCode = 1;
  });
  world.start(target);
} catch (error) {
  console.error('World check failed', error.code || 'selection');
  process.exitCode = 1;
}
