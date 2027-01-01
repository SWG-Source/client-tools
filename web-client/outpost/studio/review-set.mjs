// A read-only front end to the existing decoration and gameplay planners.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { stable } from '../../public/outpost/model.mjs';
import { check } from './content-source.mjs';
import { reviewSet } from './review-set-plan.mjs';

const usage = [
  'Outpost set review  •  local source only',
  '',
  'node outpost/studio/review-set.mjs --dsrc DIR --declaration FILE [--declaration FILE ...]',
  '    [--previous FILE ...] [--previous-dsrc DIR] [--json]',
  '',
  'Use complete outpost-pack/1 or outpost-content/1 declarations and a dsrc tree containing sku.0.',
  'Review up to 32 projects and 256 combined entries per side. No source files or installs are produced.',
  'Exit 0 means held for operator review, 2 means conflicts and 1 means invalid input.'
].join('\n');

function options(args) {
  const file = { type: 'string', multiple: true };
  const spec = { dsrc: file, declaration: file, previous: file, 'previous-dsrc': file, json: { type: 'boolean', multiple: true } };
  let values;
  try { ({ values } = parseArgs({ args, options: spec, strict: true, allowPositionals: false })); }
  catch { throw Error('Check option names and values. Use --help for usage.'); }
  check((values.json?.length ?? 0) <= 1, 'Use --json at most once.');
  function paths(key, min, max) {
    const list = values[key] ?? [];
    check(list.length >= min && list.length <= max && list.every(path =>
      path.length <= 4096 && path.trim() && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(path)),
    'Check the number and spelling of --' + key + ' paths. Use --help for usage.');
    return list;
  }
  return {
    dsrc: paths('dsrc', 1, 1)[0], declaration: paths('declaration', 1, 32),
    previous: paths('previous', 0, 32), previousDsrc: paths('previous-dsrc', 0, 1)[0], json: !!values.json
  };
}

function textReport(result) {
  const short = value => value.replace(/[a-f0-9]{64}(?=\/)/g, hex => hex.slice(0, 10));
  const lines = [
    'Outpost set  •  ' + (result.status === 'held' ? 'held for operator review' : 'conflicts require review'),
    'Source only. No deployment, item grant or changes to your files.',
    result.priorPlans.length || result.unresolvedHistory.length
      ? 'Comparing with supplied prior declarations.'
      : 'No prior declarations supplied. Existing ownership remains unknown.'
  ];
  for (const plan of result.plans) {
    const counts = new Map();
    for (const { action } of plan.changes) counts.set(action, (counts.get(action) ?? 0) + 1);
    const summary = [...counts].map(([name, n]) => n + ' ' + name).join(' · ');
    lines.push('', (plan.schema === 'outpost-pack-plan/1' ? 'Decorations' : 'Gameplay') + '  •  ' + summary);
    for (const row of plan.packages) {
      const prior = row.previous ? row.previous.version + ' → ' : '';
      const id = row.issuer + '/' + row.project;
      const note = row.sourceComparisonRequired ? '  •  compare source revisions' :
        result.missingHistory.includes(id) ? '  •  no prior supplied' : '';
      lines.push('  ' + short(id) + '  ' + prior + row.version + note);
    }
  }
  if (result.conflicts.length) {
    lines.push('', result.conflicts.length + (result.conflicts.length === 1 ? ' conflict' : ' conflicts'));
    for (const row of result.conflicts.slice(0, 8)) {
      const route = row.via.length ? row.via.join(' → ') : row.key;
      lines.push('  ' + row.side + ' · ' + row.code + ' · ' + short(route), '    ' + short(row.message));
    }
    if (result.conflicts.length > 8) lines.push('  Use --json for the remaining conflicts.');
  }
  lines.push('', 'Operator holds  •  ' + [...new Set(result.holds.map(row => row.code))].join(' · '));
  if (result.holds.some(row => row.code === 'PREVIOUS_SOURCE'))
    lines.push('  Prior mappings unresolved for ' + result.unresolvedHistory.reduce((n, g) => n + g.packages.length, 0) +
      ' project(s). Declared names still reserve ownership. Supply the matching --previous-dsrc.');
  lines.push('Review SHA-256  ' + result.reviewSha256, 'Use --json for full pins, changes, ownership and required checks.');
  return lines.join('\n');
}

function main(args) {
  if (!args.length || (args.length === 1 && ['--help', '-h'].includes(args[0]))) {
    process.stdout.write(usage + '\n');
    return;
  }
  const input = options(args);
  const result = reviewSet(input);
  const json = stable(result);
  check(Buffer.byteLength(json) + 1 <= 16 * 1024 * 1024, 'Review exceeds 16 MiB. Reduce the set.');
  process.stdout.write((input.json ? json : textReport(result)) + '\n');
  if (result.status === 'conflict') process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  try { main(args); }
  catch (error) {
    const message = error.code ? 'Cannot inspect the selected files. Check paths and permissions.' : error.message;
    const detail = args.includes('--json') ? JSON.stringify({ schema: 'outpost-review-set-error/1', message }) : message;
    process.stderr.write(detail + '\n');
    process.exitCode = 1;
  }
}
