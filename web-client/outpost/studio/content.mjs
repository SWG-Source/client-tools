// Read-only creator tool. Redirect stdout to retain a declaration or an operator review.
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { stable } from '../../public/outpost/model.mjs';
import { check, inventory, reviewInputs, sourceIndex } from './content-source.mjs';
import { draft, plan } from './content-plan.mjs';

const usage = `node outpost/studio/content.mjs inventory --dsrc DIR [--json]
node outpost/studio/content.mjs draft --dsrc DIR --issuer HEX --project ID --version X.Y.Z --id ID
    (--title ITEM --entitlement ID | --assembly SET | --objective RELIC)
node outpost/studio/content.mjs plan --dsrc DIR --declaration FILE [--declaration FILE ...]
    [--previous FILE ...] [--json]

DIR must contain the selected dsrc sku.0 tree. Draft prints one JSON declaration.
Plan never deploys. Exit 0 means a review is available, 2 means conflicts and 1 means invalid input.`;

function options([command, ...args]) {
  check(['inventory', 'draft', 'plan'].includes(command), usage);
  const keys = ['dsrc'];
  if (command === 'draft') keys.push('issuer', 'project', 'version', 'id', 'title', 'entitlement', 'assembly', 'objective');
  if (command === 'plan') keys.push('declaration', 'previous');
  const spec = Object.fromEntries(keys.map(k => [k, { type: 'string', multiple: true }]));
  spec.json = { type: 'boolean', multiple: true };
  let values;
  try { ({ values } = parseArgs({ args, options: spec, allowPositionals: false, strict: true })); }
  catch { throw new Error('Check option names and values. Run content.mjs --help for usage.'); }
  check((values.json?.length ?? 0) <= 1, 'Use --json at most once.');
  const input = { command, json: !!values.json };
  for (const key of keys) {
    const list = values[key] ?? [];
    const repeated = key === 'declaration' || key === 'previous';
    const optional = ['title', 'entitlement', 'assembly', 'objective', 'previous'].includes(key);
    check((list.length || optional) && list.length <= (repeated ? 32 : 1) &&
      list.every(v => v.length <= 4096 && v.trim() && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(v)),
    `Check --${key}. ${repeated ? 'Use up to 32 nonempty file names.' : 'Provide a single nonempty value.'}`);
    input[key] = repeated ? list : list[0];
  }
  return input;
}

function textReport(result) {
  const lines = [`Mapping SHA-256  ${result.source.mappingSha256}`];
  for (const file of result.source.files) lines.push(`${file.rows} rows  ${file.path}  ${file.sha256}`);
  if (result.schema === 'outpost-content-inventory/1') {
    lines.push('', 'Existing master item candidates');
    for (const item of result.items) {
      lines.push(`${item.key}  ${item.role}${item.objective ? ' ' + item.objective : ''}  master_item.tab line ${item.line}`);
    }
    lines.push('', 'Existing assemblies in table slot order');
    for (const recipe of result.assemblies) {
      const parts = recipe.parts.map((key, i) => key ?? '[unresolved ' + recipe.templates[i] + ']');
      lines.push(`${recipe.key}  combine_item.tab line ${recipe.line}`,
        `  ${parts.join(' + ')}  →  ${recipe.reward}${recipe.rewardResolved ? '' : ' [unresolved]'}`);
    }
    return lines.join('\n');
  }

  lines.unshift(`Shared content review · ${result.status.toUpperCase()} · Deployment disabled`, '');
  lines.push('', 'Publisher releases');
  for (const row of result.packages) {
    lines.push(`${row.issuer}/${row.project}  ${row.version}  ${row.sha256}`);
    lines.push(`  Declared mapping  ${row.mappingSha256}`);
    if (row.previous) lines.push(`  Prior  ${row.previous.version}  ${row.previous.sha256}`);
    if (row.sourceComparisonRequired) lines.push(`  Compare with prior mapping  ${row.previous.mappingSha256}`);
    for (const dep of row.requires) lines.push(`  Needs  ${dep.issuer}/${dep.project}  ${dep.version}  ${dep.sha256}`);
  }
  lines.push('', 'Requested changes');
  for (const change of result.changes) {
    lines.push(`${change.action.toUpperCase()}  ${change.target}`);
    const retained = change.action === 'keep' || change.action === 'compare';
    if (change.before && !retained) lines.push('  - ' + stable(change.before));
    if (change.after) lines.push((retained ? '  = ' : '  + ') + stable(change.after));
    lines.push('  Review  ' + change.contracts.join(', '));
    for (const key of change.writes) lines.push('  Reserves  ' + key);
    if (change.entitlement) lines.push('  Entitlement  ' + change.entitlement);
    for (const item of change.sourceItems) lines.push(`  master_item.tab line ${item.line}  ${item.key}  ${item.template}`);
    const recipe = change.sourceSet;
    if (recipe) lines.push(`  combine_item.tab line ${recipe.line}  ${recipe.key}  ${recipe.templates.join(' + ')}  →  ${recipe.reward}`);
    lines.push('  Requires  ' + change.needs.join(', '));
  }
  if (result.conflicts.length) {
    lines.push('', 'Resolve these conflicts before review');
    for (const issue of result.conflicts) lines.push(`${issue.code}  ${issue.key}  ${issue.message}`);
  }
  lines.push('', 'Operator holds');
  for (const hold of result.holds) lines.push(`${hold.code}  ${hold.message}`);
  lines.push('', 'Plan SHA-256  ' + result.planSha256);
  return lines.join('\n');
}

function main(args) {
  if (args.length === 1 && ['-h', '--help'].includes(args[0])) {
    process.stdout.write(usage + '\n');
    return;
  }
  const input = options(args);
  const { index, declaration, verify } = reviewInputs(sourceIndex, input.dsrc);
  let result;
  switch (input.command) {
    case 'inventory': result = inventory(index); break;
    case 'draft': result = draft(index, input); break;
    case 'plan':
      result = plan(index,
        input.declaration.map((path, i) => declaration(path, `Declaration ${i + 1}`)),
        input.previous.map((path, i) => declaration(path, `Previous release ${i + 1}`)));
      break;
  }
  const output = input.json ? stable(result) :
    input.command === 'draft' ? JSON.stringify(result, null, 2) : textReport(result);
  check(Buffer.byteLength(output) + 1 <= 16 * 1024 * 1024, 'Report exceeds 16 MiB. Reduce the input selection.');
  verify();
  process.stdout.write(output + '\n');
  if (result.status === 'conflict') process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  try { main(args); }
  catch (error) {
    const message = error instanceof Error ? error.message : 'Cannot read shared content.';
    const detail = args.includes('--json') ? JSON.stringify({ schema: 'outpost-content-error/1', message }) : message;
    process.stderr.write(detail + '\n');
    process.exitCode = 1;
  }
}
