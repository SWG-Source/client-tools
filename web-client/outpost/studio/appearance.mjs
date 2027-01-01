// Creator-facing study only. This CLI has no activation, registry or packaging API.
import { parseArgs } from 'node:util';
import { describeResource, destination, members } from './appearance-formats.mjs';
import { digest, inputIssue, legacy, limits, openInputs } from './appearance-inputs.mjs';

const help = [
  'Outpost appearance study  •  Read-only inspection of the two Ewok snowball redirects',
  '',
  '  node outpost/studio/appearance.mjs inspect PAIR [--source ROOT_OR_TRE]... [--json]',
  '  node outpost/studio/appearance.mjs plan    PAIR [--source ROOT_OR_TRE]... [--json]',
  '',
  'PAIR is the original EwokHeadSnowballs.zip or a folder containing both APT files.',
  'Supply loose data roots or TREE 0004/0005 archives explicitly for dependency discovery.',
  'Source order labels providers only. Different bytes for the same path stay unresolved.',
  'A plan always stays on hold. See docs/outpost/Appearance.md for checks and limits.'
].join('\n');

function inspectPair(input) {
  const rows = members.map(({ target, path }) => {
    const bytes = input.files.get(path);
    const row = { target, path };
    if (input.issues?.has(path)) return { ...row, status: 'unreadable', issue: input.issues.get(path) };
    if (!bytes) return { ...row, status: 'missing' };
    row.bytes = bytes.length;
    row.sha256 = digest(bytes);
    try {
      const resource = describeResource(path, bytes);
      row.destination = resource.edges[0].path;
      row.status = row.destination !== destination ? 'wrong destination'
        : row.bytes !== legacy.bytes || row.sha256 !== legacy.memberSha256 ? 'different bytes' : 'matched';
    } catch (error) {
      row.status = 'invalid';
      row.issue = error.message;
    }
    return row;
  });
  return {
    kind: input.kind, sha256: input.sha256, extraEntries: input.extra, members: rows,
    matched: !input.extra && rows.every(row => row.status === 'matched')
  };
}

// Explicit sources are observations. They cannot supply search-path priority,
// cache state, preload timing, override authority or proof of stock identity.
async function resource(path, providers) {
  const hits = [];
  let first;
  for (const { info, get } of providers) {
    try {
      const found = await get(path);
      if (!found) continue;
      if (found.marker) hits.push({ source: info.id, marker: found.marker });
      else {
        const { bytes } = found;
        hits.push({ source: info.id, bytes: bytes.length, sha256: digest(bytes) });
        first ??= bytes;
      }
    } catch (error) {
      hits.push({ source: info.id, issue: inputIssue(error) });
    }
  }
  const row = { path, providers: hits };
  if (!hits.length) return { ...row, status: 'missing' };
  const variants = new Set(hits.filter(hit => hit.sha256).map(hit => hit.sha256));
  if (variants.size > 1 || (variants.size && hits.some(hit => hit.marker))) return { ...row, status: 'conflict' };
  if (hits.some(hit => hit.issue)) return { ...row, status: 'unreadable' };
  if (!first) return { ...row, status: 'deleted' };
  try {
    return { ...row, status: 'observed', ...describeResource(path, first) };
  } catch (error) {
    return { ...row, status: 'unresolved', issue: error.message };
  }
}

async function discover(providers) {
  const roots = [...members.map(member => member.path), destination];
  const queue = new Map(roots.map(path => [path, 0]));
  const nodes = new Map(), issues = new Set();
  let count = 0;
  for (const [path, depth] of queue) {
    const node = await resource(path, providers);
    nodes.set(path, node);
    if (node.edges && node.edges.length > limits.edges - count) {
      node.edges.length = limits.edges - count;
      issues.add('Reference limit reached. Some dependencies remain uninspected.');
    }
    for (const edge of node.edges || []) {
      count++;
      if (queue.has(edge.path)) continue;
      if (depth >= limits.depth || queue.size >= limits.resources) {
        issues.add('Depth or resource limit reached. Some dependencies remain uninspected.');
        continue;
      }
      queue.set(edge.path, depth + 1);
    }
  }
  const active = new Set(), done = new Set();
  function visit(path) {
    const node = nodes.get(path);
    if (!node || done.has(path)) return;
    if (active.has(path)) {
      issues.add('Cyclic dependency at ' + path);
      return;
    }
    active.add(path);
    for (const edge of node.edges || []) visit(edge.path);
    active.delete(path);
    done.add(path);
  }
  for (const path of roots) visit(path);
  return { nodes, issues: [...issues] };
}

function planMembers(nodes) {
  const replacement = nodes.get(destination);
  const proposed = replacement?.bounds;
  return members.map(({ target, path }) => {
    const apt = nodes.get(path);
    const prior = apt?.edges?.[0]?.path;
    const original = nodes.get(prior);
    const previous = original?.bounds;
    const row = {
      target, observedRedirect: prior ?? null, sameDestination: prior ? prior === destination : null,
      previousLodFlags: original?.lodFlags ?? null, proposedLodFlags: replacement?.lodFlags ?? null
    };
    if (!previous || !proposed) return { ...row, bounds: 'unknown' };
    const same = previous.min.every((x, i) => proposed.min[i] === x && proposed.max[i] === previous.max[i]);
    return { ...row, bounds: same ? 'same box' : 'different box', previous, proposed };
  });
}

async function inspect(command, input, sources) {
  const io = openInputs();
  try {
    const pair = inspectPair(await io.pair(input));
    const providers = [], sourceInfo = [];
    for (const [index, source] of sources.entries()) {
      const id = index + 1;
      try {
        const provider = await io.source(source, id);
        sourceInfo.push(provider.info);
        providers.push(provider);
      } catch (error) {
        sourceInfo.push({ id, issue: inputIssue(error) });
      }
    }
    const { nodes, issues } = providers.length ? await discover(providers) : { nodes: new Map(), issues: [] };
    await io.confirm();
    const resources = [...nodes.values()];
    const blockers = [];
    if (!pair.matched) blockers.push('Supply both unmodified legacy redirects in a dedicated folder or use the original ZIP.');
    if (!providers.length) blockers.push('Supply separate sources for both original snowballs and the trophy dependency tree.');
    if (sourceInfo.some(info => info.issue)) blockers.push('Some requested sources could not be indexed.');
    for (const status of ['missing', 'conflict', 'deleted', 'unreadable', 'unresolved']) {
      const paths = resources.filter(row => row.status === status).map(row => row.path);
      if (paths.length) blockers.push(status + ' resources · ' + paths.join(', '));
    }
    blockers.push(...issues);
    const comparison = planMembers(nodes);
    if (comparison.some(row => row.sameDestination)) blockers.push('A supplied snowball already targets the trophy. Verify the unmodified data separately.');
    if (comparison.some(row => row.bounds === 'different box')) blockers.push('The proposed visual box differs from an observed original. Review size, placement and visibility.');
    if (providers.length && comparison.some(row => row.bounds === 'unknown')) blockers.push('Both original visual boxes and the proposed box are needed for comparison.');
    const report = {
      command, capability: 'web.appearance/1', target: 'props.snowball.pair',
      selection: 'asset.trophy.ewok.unmounted', destination,
      activation: 'held', pair, expectedLegacy: legacy, sources: sourceInfo, resources, limits,
      blockers,
      requiredReview: [
        'Verify creator rights and permission for the intended use.',
        'Confirm both stock redirects, the approved trophy dependency closure and all reverse users against a reviewed generation.',
        'Resolve actual mount precedence, caches and preload timing with a compatible compiled adapter.',
        'Review visual bounds, pivot, crossfade, floors, collision, attachment points, shader choices and gameplay effects before any approval.'
      ]
    };
    if (command === 'plan') report.plan = {
      scope: 'Both redirects together. Destination and dependencies remain read-only.',
      members: comparison
    };
    return report;
  } finally {
    await io.close();
  }
}

function render(report) {
  const { pair, resources, sources, plan } = report;
  const lines = [
    'Ewok snowballs  •  ' + (pair.matched ? 'Original pair matched' : 'Pair not matched') + '  •  Activation held',
    report.target + ' → ' + report.selection, report.destination, ''
  ];
  if (pair.sha256) lines.push('ZIP SHA-256  ' + pair.sha256);
  for (const row of pair.members) {
    lines.push(row.path + '  ·  ' + row.status);
    if (row.sha256) lines.push('  ' + row.bytes + ' bytes  ' + row.sha256);
    if (row.issue || row.status === 'wrong destination') lines.push('  ' + (row.issue || row.destination));
  }
  if (pair.extraEntries) lines.push('The pair folder also contains unrelated entries.');
  if (sources.length) lines.push('', 'Supplied data  •  Source numbers follow the command line');
  for (const row of sources) lines.push('  #' + row.id + '  ' + (row.issue || row.kind));
  for (const row of resources) {
    lines.push(row.path + '  ·  ' + row.status);
    for (const hit of row.providers) {
      lines.push('  #' + hit.source + '  ' + (hit.issue || hit.marker || (hit.bytes + ' bytes  ' + hit.sha256)));
    }
    if (row.issue) lines.push('  ' + row.issue);
    if (row.bounds) lines.push('  Box size  ' + row.bounds.size.map(n => n.toPrecision(5)).join(' × '));
    if (row.lodFlags) {
      const { usePivotPoint, disableLodCrossFade } = row.lodFlags;
      const crossfade = disableLodCrossFade === null ? 'not encoded' : disableLodCrossFade ? 'set' : 'clear';
      lines.push('  DTLA ' + row.version + '  ·  pivot ' + (usePivotPoint ? 'set' : 'clear') +
        '  ·  disable crossfade flag ' + crossfade);
    }
    if (row.type === 'DDS') lines.push('  ' + row.format + '  ' + row.width + ' × ' + row.height + '  ' + row.mipLevels + ' mip levels');
    for (const edge of row.edges || []) {
      const range = edge.role === 'detail' ? ' ' + edge.id + ' [' + edge.near + ', ' + edge.far + ']' : '';
      lines.push('  ' + edge.role + range + ' → ' + edge.path);
    }
    for (const reason of row.holds || []) lines.push('  Review  ' + reason);
  }
  if (plan) {
    lines.push('', 'Held plan  •  ' + plan.scope);
    for (const row of plan.members)
      lines.push('  ' + row.target + '  ·  ' + (row.observedRedirect || 'original unknown') + '  ·  ' + row.bounds);
  }
  lines.push('', 'Before activation');
  for (const reason of [...report.blockers, ...report.requiredReview]) lines.push('  • ' + reason);
  return lines.join('\n');
}

const args = process.argv.slice(2);
try {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    source: { type: 'string', multiple: true, default: [] },
    json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }
  } });
  if (values.help || !args.length) console.log(help);
  else {
    const [command, input] = positionals;
    if (positionals.length !== 2 || !['inspect', 'plan'].includes(command) || !input ||
        values.source.length > limits.sources || values.source.some(path => !path)) {
      throw new TypeError('Invalid arguments');
    }
    const report = await inspect(command, input, values.source);
    console.log(values.json ? JSON.stringify(report, null, 2) : render(report));
    if (!report.pair.matched || report.sources.some(row => row.issue)) process.exitCode = 1;
    else if (command === 'plan') process.exitCode = 2;
  }
} catch (error) {
  const issue = error instanceof TypeError || error.code?.startsWith('ERR_PARSE_ARGS')
    ? 'Use inspect or plan, a pair path and up to 16 sources. See --help.'
    : inputIssue(error);
  const failure = { activation: 'held', issue };
  if (args.includes('--json')) console.log(JSON.stringify(failure));
  else console.error('Appearance inspection stopped. ' + issue);
  process.exitCode = 1;
}
