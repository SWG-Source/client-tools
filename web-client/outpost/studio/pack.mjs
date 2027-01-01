// Read-only decoration pack authoring. Only stdout carries source text.
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stable } from '../../public/outpost/model.mjs';
import { check, reviewInputs } from './content-source.mjs';
import { loadPackSource } from './pack-source.mjs';
import { draft, plan } from './pack-plan.mjs';
import { emit } from './pack-emit.mjs';

const usage = [
  'Outpost decoration packs  •  source review only',
  '',
  'node outpost/studio/pack.mjs inventory --dsrc DIR [--json]',
  'node outpost/studio/pack.mjs draft --dsrc DIR --issuer HEX --project ID --version X.Y.Z --items FILE',
  'node outpost/studio/pack.mjs plan --dsrc DIR --declaration FILE [--declaration FILE ...] [--previous FILE ...] [--json]',
  'node outpost/studio/pack.mjs emit --dsrc DIR --declaration FILE [--declaration FILE ...] [--previous FILE ...]',
  '',
  'DIR contains sku.0. Supply a UTF-8 JSON array of items with id, archetype, name and description.',
  'Use an exact master key from inventory for each archetype. Draft and emit always print JSON.',
  'No checkout writes, binary assets, grants or deployment. See docs/outpost/Packs.md.'
].join('\n');

function options([command, ...args]) {
  check(['inventory', 'draft', 'plan', 'emit'].includes(command), usage);
  const keys = ['dsrc'];
  if (command === 'draft') keys.push('issuer', 'project', 'version', 'items');
  if (command === 'plan' || command === 'emit') keys.push('declaration', 'previous');
  const spec = Object.fromEntries(keys.map(key => [key, { type: 'string', multiple: true }]));
  spec.json = { type: 'boolean', multiple: true };
  let values;
  try { ({ values } = parseArgs({ args, options: spec, allowPositionals: false, strict: true })); }
  catch { throw Error('Check option names and values. Run pack.mjs --help for usage.'); }
  check((values.json?.length ?? 0) <= 1, 'Use --json at most once.');
  const input = { command, json: !!values.json };
  for (const key of keys) {
    const list = values[key] ?? [];
    const repeat = key === 'declaration' || key === 'previous';
    check(list.length >= (key === 'previous' ? 0 : 1) && list.length <= (repeat ? 32 : 1) &&
      list.every(value => value.length && value.length <= 4096 && !/[\p{Cc}\p{Cs}]/u.test(value)),
      'Check the number and length of --' + key + ' values.');
    input[key] = repeat ? list : list[0];
  }
  return input;
}

function textReport(report) {
  const lines = ['Source mapping  ' + report.source.mappingSha256];
  if (report.archetypes) {
    lines.push(report.archetypes.length + ' decoration archetypes');
    for (const row of report.archetypes)
      lines.push('  ' + row.key + '  ·  master line ' + row.line + '  ·  ' + row.appearance);
    for (const row of report.rejected) lines.push('Excluded  ' + row.key + '  ·  ' + row.message);
    for (const row of report.baseIssues) lines.push('Source hold  ' + row.path + '  ·  ' + row.message);
  } else {
    lines.push(report.changes.length + ' items  ·  ' + report.status + '  ·  deployment disabled');
    for (const row of report.packages) {
      lines.push('  ' + row.issuer + '/' + row.project + '@' + row.version + '  ' + row.sha256);
      if (row.sourceComparisonRequired) lines.push('  Compare mappings  ' + row.previous.mappingSha256 + ' → ' + row.mappingSha256);
    }
    for (const row of report.changes) {
      lines.push(row.action + '  ' + row.key + '  ·  ' + (row.after || row.before).name);
      if (row.needs.length) lines.push('  Review  ' + row.needs.join(', '));
      if (row.archetype) lines.push('  ' + row.serverPath, '  ' + row.sharedPath, '  ' + row.archetype.appearance);
    }
    for (const row of report.conflicts) lines.push('Conflict  ' + row.code + '  ' + row.key + '  ·  ' + row.message);
    for (const row of report.holds) lines.push('Review  ' + row.code + '  ·  ' + row.message);
    lines.push('Plan SHA-256  ' + report.planSha256);
  }
  return lines.join('\n');
}

function main(args) {
  if (!args.length || (args.length === 1 && ['-h', '--help'].includes(args[0]))) {
    process.stdout.write(usage + '\n');
    return;
  }
  const input = options(args);
  const { index, declaration, verify } = reviewInputs(loadPackSource, input.dsrc);
  let result;
  if (input.command === 'inventory') result = index.inventory;
  else if (input.command === 'draft') result = draft(index, input, declaration(input.items, 'Items'));
  else {
    const read = (files, label) => files.map((file, i) => declaration(file, label + ' ' + (i + 1)));
    const review = plan(index, read(input.declaration, 'Declaration'), read(input.previous, 'Previous release'));
    result = input.command === 'emit' ? emit(index, review) : review;
  }
  const machine = input.json || input.command === 'emit' || input.command === 'draft';
  const output = machine ? stable(result) : textReport(result);
  check(Buffer.byteLength(output) + 1 <= (input.command === 'draft' ? 65536 : 16 * 1024 * 1024),
    'Report exceeds the size limit. Reduce the batch.');
  verify();
  process.stdout.write(output + '\n');
  if (result.status === 'conflict') process.exitCode = 2;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  try { main(args); }
  catch (error) {
    const message = error.code ? 'Cannot inspect the selected files or target directories.' : error.message;
    const machine = args.includes('--json') || ['draft', 'emit'].includes(args[0]);
    process.stderr.write((machine ? JSON.stringify({ schema: 'outpost-pack-error/1', message }) : message) + '\n');
    process.exitCode = 1;
  }
}
