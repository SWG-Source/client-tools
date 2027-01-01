import { adapterFor } from '../adapters/index.mjs';
import { worldOperations } from '../operations/world.mjs';
import { itemOperations } from '../operations/items.mjs';
import { systemOperations } from '../operations/systems.mjs';
import { parseData } from '../parse.mjs';
import { copyViewLink } from './view-link.mjs';

// Only the index and its cross-references survive navigation. The resource is
// fetched on first use. No object is placed in the player's library.
let guide;
const pageSize = 12;
const maxGuideBytes = 2 * 1024 * 1024;
const lanes = new Map([
  ['motion', ['Motion', 'Vehicles and motion']],
  ['geography', ['Geography', 'Geography and worlds']],
  ['personal', ['Personal', 'Personal records']],
  ['social', ['Social', 'Social systems']],
  ['ledger', ['Ledger', 'Transactions and custody']],
]);
const reviewFields = ['owner', 'question', 'fallback', 'evidence'];
const answerFields = ['lane', 'area', 'need', 'decision', 'implementation', 'recovery', 'integration'];
const stages = ['Client','Files','Scripts'];
const operations = { ...worldOperations, ...itemOperations, ...systemOperations };
const editors = {
  'web.painting/1':['tools/painting','Open Painting Studio'],
  'web.hud/1':['hud','Open HUD builder'],
  'web.palette/1':['palette','Edit colors'],
  'web.accent/1':['accent','Create a palette accent'],
  'web.typography/1':['typography','Edit HUD text']
};

function implementation(id) {
  const preset = adapterFor(id);
  if (preset) return { stage:'Client', editor:['adapters/new/'+id,'Choose a preset'],
    guide:'Client-adapters', name:preset.title, description:preset.description,
    target:preset.target, options:preset.choices.map(c => c.label).join(' · ') };
  if (Object.hasOwn(editors,id)) return { stage:'Client', editor:editors[id], guide:id === 'web.accent/1' ? 'Accents' : 'Interfaces' };
  const def = operations[id];
  if (!def) return null;
  const guide = Object.hasOwn(itemOperations,id) ? 'Items-api' : Object.hasOwn(systemOperations,id) ? 'Systems-api' :
    ['galaxy.ship/1','galaxy.vehicle/1'].includes(id) ? 'Travel-api' :
    id === 'galaxy.table/1' ? 'Table-api' : id === 'galaxy.assets/1' ? 'Required-assets' : def.destination === 'builder' ? 'Operations' : 'World-api';
  return { stage:def.destination === 'builder' ? 'Files' : 'Scripts', guide, name:def.title,
    editor:['definitions/new/'+id,'Add to galaxy project'], description:def.detail, method:def.method };
}
const scopes = ['Personal', 'Shared content', 'Game rules', 'World'];
const listKeys = ['view', 'find', 'topic', 'authority', 'stage', 'problem', 'uses', 'page'];
const designFields = ['operation', 'inputs', 'footprint', 'error', 'remedy', 'evidence', 'example'];
const fieldKeys = ['name', 'type', 'meaning'];
const checkKeys = ['producer', 'guard'];
const producers = new Map([
  ['author', 'Project author'], ['maintainer', 'Maintainer'], ['operator', 'Galaxy operator'],
  ['player', 'Player'], ['runtime', 'Live engine or server'], ['observation', 'Verified observation'],
]);
const fold = text => text.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[’']/g, '');
const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

function indexGuide(data) {
  function requireValue(ok) {
    if (!ok) throw new Error('Invalid interface guide.');
  }
  const plain = text => typeof text === 'string' && text.length <= 4096 &&
    !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(text);
  const strings = (row, fields) => fields.every(name => plain(row?.[name]) && row[name].trim());
  requireValue(data?.format === 'outpost.interface-guide/1' && Array.isArray(data.categories) &&
    Array.isArray(data.interfaces) && data.categories.length === 500 && data.interfaces.length === 64);
  const byId = new Map(), groups = new Map(), topics = new Map(), areas = new Set();
  const contracts = data.interfaces;
  for (const entry of contracts) {
    requireValue(strings(entry, ['id','name','job','area','inputs','compatibility','composition','lifetime','excludes']) &&
      /^(web|galaxy)\.[a-z][a-z0-9-]*\/[1-9][0-9]*$/.test(entry.id) && !byId.has(entry.id) &&
      ['Current','Proposed','Research'].includes(entry.stage) && ['Personal', 'Operator'].includes(entry.authority));
    // Older guides have no operation proposal. An incomplete optional note
    // must not hide the interface, its stage or any of the linked mod types.
    const signature = strings(entry.design, designFields) ? entry.design.inputs.split(', ') : [];
    if (!signature.length || !signature.every(field => /^[^,:\s]+:[^,:\s]+$/.test(field))) entry.design = null;
    const design = entry.design;
    // Keep the original signature authoritative. An older or mismatched
    // annotation must never move a description to another parameter.
    if (design) {
      const fields = design.fields;
      const matched = Array.isArray(fields) && fields.length === signature.length &&
        fields.every((field, i) => strings(field, fieldKeys) && signature[i] === `${field.name}:${field.type}`);
      // Source and check form a pair. Keep the original meanings usable
      // if an older or incomplete edition lacks a complete set of pairs.
      if (!matched) design.fields = null;
      else if (!fields.every(field => strings(field, checkKeys) && producers.has(field.producer) &&
          Object.keys(field).length === fieldKeys.length + checkKeys.length))
        design.fields = fields.map(({ name, type, meaning }) => ({ name, type, meaning }));
    }
    entry.implementation = implementation(entry.id);
    requireValue(entry.implementation);
    entry.stage = entry.implementation.stage;
    if (!strings(entry.usage,['acts','limit','live'])) entry.usage = null;
    entry.types = [];
    entry.search = fold([entry.id, entry.name, entry.implementation.name, entry.implementation.description,
      entry.usage?.acts, entry.usage?.limit, entry.usage?.live,
      entry.implementation.method, entry.implementation.target, entry.implementation.options, entry.area, entry.job, entry.inputs, entry.compatibility,
      entry.composition, entry.lifetime, entry.excludes, design?.example, design?.operation, design?.error,
      design?.inputs, design?.fields?.map(field =>
        [field.meaning, field.producer, producers.get(field.producer), field.guard].join(' ')).join(' ')].join(' '));
    byId.set(entry.id, entry);
  }

  // Keep the original interface classification independent of a decision's
  // additional operator setup, so existing integration filters still work.
  const types = data.categories;
  for (const type of types) {
    requireValue(strings(type, ['id','name','topic','group','example','rule']) &&
      !byId.has(type.id) && scopes.includes(type.scope) && Number.isSafeInteger(type.number) &&
      type.number >= 1 && type.number <= 500 && type.id === 'M' + String(type.number).padStart(3, '0') &&
      Number.isSafeInteger(type.parent) && type.parent >= 1 && type.parent <= 100 &&
      plain(type.gap ?? '') && plain(type.gapArea ?? '') && Array.isArray(type.interfaces) &&
      type.interfaces.length && type.interfaces.length <= contracts.length &&
      new Set(type.interfaces).size === type.interfaces.length);
    type.gap = type.gap ?? '';
    const review = strings(type.review, reviewFields) && type.interfaces.includes(type.review.owner);
    const answer = type.resolution;
    if (answer != null) {
      requireValue(!type.gap && !type.gapArea && review && type.review.owner.startsWith('galaxy.') &&
        strings(answer, answerFields) && lanes.has(answer.lane) && answer.area.length <= 160 &&
        Array.isArray(answer.methods) && answer.methods.length > 0 && answer.methods.length <= 64 &&
        new Set(answer.methods).size === answer.methods.length &&
        answer.methods.every(name => plain(name) && name.length <= 192 &&
          /^outpost_[a-z0-9_]+\.[a-z][a-zA-Z0-9_]*$/.test(name)));
      areas.add(answer.area);
    } else if (!type.gap || !review) type.review = null;
    const parent = String(type.parent);
    if (type.gap && typeof type.gapArea === 'string' && type.gapArea) areas.add(type.gapArea);
    else type.gapArea = '';
    if (!groups.has(type.group)) groups.set(type.group, new Map());
    groups.get(type.group).set(parent, type.topic);
    topics.set(parent, type.topic);
    type.authority = type.scope === 'Personal' ? 'Personal' : 'Operator';
    const required = type.interfaces.map(id => byId.get(id));
    requireValue(required.every(contract => contract?.types));
    type.stage = stages[Math.max(...required.map(contract => stages.indexOf(contract.stage)))];
    if (answer) type.decisionSearch = fold([type.review.question, type.review.fallback, type.review.evidence,
      ...answerFields.map(key => answer[key]), ...answer.methods, lanes.get(answer.lane)[1]].join(' '));
    type.search = fold([type.id, type.name, type.topic, type.group, type.example, type.rule, type.gap, type.gapArea,
      type.decisionSearch || [type.review?.question, type.review?.fallback, type.review?.evidence].join(' '),
      ...required.map(contract => `${contract.id} ${contract.name}`)].join(' '));
    byId.set(type.id, type);
    for (const contract of required) contract.types.push(type);
  }
  types.sort((a,b) => a.number - b.number);
  const decisions = types.filter(row => row.resolution);
  // The preceding edition has the same 500 IDs and no resolutions.
  requireValue(decisions.length === 0 || decisions.length === 86);
  contracts.sort((a,b) => stages.indexOf(a.stage) - stages.indexOf(b.stage) ||
    b.types.length - a.types.length || a.name.localeCompare(b.name, 'en'));
  return {
    format:data.format, interfaces:contracts, categories:types,
    byId, groups, topics, contracts, types, decisions, areas:[...areas].sort(),
    hasGaps:types.some(row => row.gap),
    hasDesign:contracts.some(row => row.design), hasMeanings:contracts.some(row => row.design?.fields),
    hasChecks:contracts.some(row => row.design?.fields?.[0]?.producer),
  };
}

function listRoute(filters = {}) {
  const params = new URLSearchParams();
  for (const key of listKeys) {
    if (filters[key] && !(key === 'page' && filters.page === 1)) params.set(key, filters[key]);
  }
  return 'interfaces' + (params.size ? '?' + params : '');
}

function filtersFromHash() {
  const params = new URLSearchParams(location.hash.split('?')[1]);
  const choice = (key, choices) => choices.includes(params.get(key)) ? params.get(key) : '';
  const topic = params.get('topic');
  const uses = params.get('uses');
  let problem = choice('problem', ['gap', 'clear', 'decision', ...guide.areas,
    ...[...lanes.keys()].map(key => 'lane:' + key)]);
  // A saved "Any open gap" list used to contain these same 86 reviews.
  if (problem === 'gap' && guide.decisions.length && !guide.hasGaps) problem = 'decision';
  if (!guide.decisions.length && (problem === 'decision' || problem.startsWith('lane:')))
    problem = guide.hasGaps ? 'gap' : '';
  return {
    view: choice('view', ['interfaces']),
    find: (params.get('find') || '').slice(0, 100),
    topic: guide.topics.has(topic) || guide.groups.has(topic) ? topic : '',
    authority: choice('authority', ['Operator', ...scopes]),
    stage: choice('stage', stages),
    problem,
    uses: guide.byId.get(uses)?.types ? uses : '',
    page: Math.max(1, Number.parseInt(params.get('page'), 10) || 1),
  };
}

function results(filters) {
  const { authority, topic, stage, problem, uses } = filters;
  const terms = fold(filters.find).trim().split(/\s+/).filter(Boolean);
  const contains = item => terms.every(term => item.search.includes(term));
  const scope = item => !authority || item.authority === authority || item.scope === authority;
  const hasTopic = type => !topic || type.group === topic || String(type.parent) === topic;
  const hasProblem = type => {
    if (!problem) return true;
    if (problem === 'gap') return !!type.gap;
    if (problem === 'decision') return !!type.resolution;
    if (problem === 'clear') return !type.resolution && !type.gap;
    if (problem.startsWith('lane:')) return type.resolution?.lane === problem.slice(5);
    return (type.resolution?.area || type.gapArea) === problem;
  };
  const matchesType = type => hasTopic(type) && hasProblem(type) && scope(type);
  const types = (uses ? guide.byId.get(uses).types : guide.types).filter(type =>
    matchesType(type) && (!stage || type.stage === stage) && contains(type));
  const linked = new Map();
  const contracts = guide.contracts.filter(contract => {
    if ((stage && contract.stage !== stage) || (uses && contract.id !== uses)) return false;
    // Topic, scope and decision must belong to the same linked example.
    if (authority === 'Personal' || authority === 'Operator') {
      if (contract.authority !== authority) return false;
    }
    if (scopes.slice(1).includes(authority) || topic || problem) {
      if (!contract.types.some(matchesType)) return false;
    } else if (!scope(contract)) return false;
    if (contains(contract)) return true;
    // A server method belongs to its reviewed owner. Avoid suggesting it
    // is implemented by every other interface used by the same mod type.
    const answer = contract.types.find(type => type.resolution && type.review.owner === contract.id &&
      matchesType(type) && contains(type) && terms.some(term => type.decisionSearch.includes(term)));
    if (answer) linked.set(contract.id, answer);
    return !!answer;
  });
  return { types, contracts, terms, linked };
}

function stageLabel(stage) {
  return `<span class="ifg-stage ifg-${stage.toLowerCase()}">${stage}</span>`;
}

function crumbs({icon, link, esc}, item) {
  const view = item?.types ? 'interfaces' : '';
  return `<nav class="crumb" aria-label="Breadcrumb">
    ${link('tools', 'Creator tools', 'lnk')}${icon('next')}
    ${item ? `${link(listRoute({ view }), view ? 'Interfaces' : 'Mod types', 'lnk')}${icon('next')}` : ''}
    ${item?.resolution ? `${link(listRoute({ problem:'decision' }), 'Decisions', 'lnk')}${icon('next')}` : ''}
    <strong>${item ? esc(item.id) : 'Interface browser'}</strong>
  </nav>`;
}

function directory(ctx) {
  const { icon, esc } = ctx;
  const f = filtersFromHash();
  const extras = guide.hasChecks ? 'example, operation, field meaning, source, check or stop reason' :
    guide.hasMeanings ? 'example, operation, field meaning or stop reason' :
    guide.hasDesign ? 'example, operation or proposed stop reason' : '';
  const option = (value, label, current) => `<option value="${esc(value)}"${current === value ? ' selected' : ''}>${esc(label)}</option>`;
  const field = (key, label, all, choices) => `<label class="field">${label}
    <select name="${key}">${option('', all, f[key])}${choices.map(([value,name]) => option(value, name, f[key])).join('')}</select>
  </label>`;
  const topics = [...guide.groups].map(([group, children]) =>
    `<optgroup label="${esc(group)}">${option(group, 'All ' + group, f.topic)}
    ${[...children].map(([id, name]) => option(id, name, f.topic)).join('')}</optgroup>`).join('');
  const n = guide.decisions.length;
  const problems = `<label class="field">${n ? 'Decision' : 'Design gaps'}
    <select name="problem">
      ${option('', 'All examples', f.problem)}
      ${n ? option('decision', `Decisions (${n})`, f.problem) : ''}
      ${guide.hasGaps ? option('gap', 'Any open gap', f.problem) : ''}
      ${option('clear', n ? 'No review listed' : 'No gap listed', f.problem)}
      ${n ? `<optgroup label="By extension guide">${[...lanes].map(([key, [,label]]) =>
        option('lane:' + key, label, f.problem)).join('')}</optgroup>` : ''}
      ${guide.areas.length ? `<optgroup label="By area">${guide.areas.map(name =>
        option(name, name, f.problem)).join('')}</optgroup>` : ''}
    </select>
  </label>`;
  return `${crumbs(ctx)}
    <div class="ifg-head">
      <div>
        <h1>Mod interfaces</h1>
        <p>Explore ${guide.types.length} mod types and ${guide.contracts.length} interfaces. File and script changes need a galaxy operator.</p>
        ${n ? `<div class="ifg-shortcuts">
          ${guideAction(ctx, listRoute({ problem:'decision' }), `Browse all ${n} decisions`, 'arrow', 'ifg-decisions-link')}
          ${ctx.link('guides/Extensions', 'Extension guide', 'ifg-ref')}
        </div>` : ''}
      </div>
      <nav class="ifg-totals" aria-label="Browse interfaces by integration">${stages.map(stage => {
        const n = guide.contracts.filter(item => item.stage === stage).length;
        return `<a href="#${esc(listRoute({ view:'interfaces', stage }))}" aria-label="${n} ${stage.toLowerCase()} interfaces">
          <strong>${n}</strong>${stageLabel(stage)}</a>`;
      }).join('')}</nav>
    </div>
    <form class="ifg-filters" role="search" aria-label="Search mod types and interfaces">
      <label class="ifg-search">${icon('search')}
        <input type="search" name="find" maxlength="100" value="${esc(f.find)}" spellcheck="false" autocomplete="off"
          aria-label="${n ? 'Search by mod, interface, ID, question, decision, method or field' : extras ? 'Search by mod, interface, ID, ' + extras : 'Search by mod, interface or ID'}"
          placeholder="${n ? 'Mod, ID or decision' : guide.hasDesign ? 'Mod, ID or operation' : 'Search by mod, interface or ID'}">
      </label>
      <label class="field">Topic<select name="topic"><option value="">All topics</option>${topics}</select></label>
      ${field('authority','Authority','All roles', [['Personal','Personal'],['Operator','Operator · All'],
        ...scopes.slice(1).map(name => [name, name + ' · Operator'])])}
      ${field('stage','Integration','Any integration',stages.map(name => [name,name]))}
      ${problems}
      <button class="btn soft ifg-clear" type="button" data-clear>Reset</button>
    </form>
    <div id="ifg-list">
      <nav class="ifg-views" aria-label="Guide sections"></nav>
      <p class="ifg-hint">${f.view === 'interfaces' ?
        'Counts link to all mod types using an interface. Topic and review filters match linked examples.' :
        n ? 'Search by question, decision or server method. Integration shows the underlying interfaces. Decisions require operator setup and live checks.' :
        'Each mod type shows the integration it needs. An open gap marks work the interfaces don’t cover.'}
        ${extras && f.view === 'interfaces' ? 'Search by ' + extras + '.' : ''}</p>
      <div id="ifg-applied"></div>
      <div class="ifg-summary">
        <h2 id="ifg-count" tabindex="-1"><span role="status" aria-atomic="true"></span></h2>
        <nav class="ifg-pages" aria-label="Result pages"></nav>
      </div>
      <div id="ifg-results"></div>
    </div>`;
}

// The shared link helper takes plain text. Keep icon markup outside labels.
function guideAction({ esc, icon }, path, label, glyph = 'arrow', style = 'ifg-ref') {
  return `<a class="${esc(style)}" href="#${esc(path)}">${esc(label)} ${icon(glyph)}</a>`;
}

function referenceMatch({ esc }, design, terms) {
  if (!design || !terms.length) return '';
  // Pick one relevant snippet for this page only. No second search index.
  let score = 0, snippet = '';
  const improves = value => {
    const text = fold(value);
    let hits = 0;
    for (const term of terms) if (text.includes(term)) hits++;
    if (hits <= score) return false;
    score = hits;
    return true;
  };
  if (improves(design.error)) snippet = `Proposed stop reason <code>${esc(design.error)}</code>`;
  if (improves(design.operation)) snippet = `Proposed operation <code>${esc(design.operation)}</code>`;
  if (improves(design.example)) snippet = `Example · ${esc(design.example)}`;
  for (const field of design.fields ?? []) {
    if (score === terms.length) break;
    const meaning = `${field.name}:${field.type} ${field.meaning}`;
    if (improves(meaning))
      snippet = `Proposed field <code>${esc(field.name)}</code> · ${esc(field.meaning)}`;
    const source = producers.get(field.producer);
    if (source && improves(`${meaning} ${source} ${field.producer} ${field.guard}`))
      snippet = `${esc(source)} · <code>${esc(field.name)}</code> · ${esc(field.guard)}`;
  }
  return snippet ? `<p class="ifg-match">${snippet}</p>` : '';
}

function entryRow(ctx, item, terms, focusDecision, linked) {
  const { esc, icon } = ctx;
  const contract = !!item.types;
  const answer = item.resolution;
  const showAnswer = answer && (focusDecision || terms.length > 0);
  const method = answer?.methods.find(name => terms.some(term => term.length > 2 && fold(name).includes(term)));
  const label = contract ? item.area : showAnswer ? answer.area : item.topic;
  // The same interface can occur in several rows. Back must restore the
  // exact link the reader followed, including on a filtered second page.
  const refs = contract ? reverseLink(ctx, item) :
    item.interfaces.map(id => `<a class="ifg-ref" id="ifg-${esc(item.id)}-${esc(id)}"
      href="#interfaces/${esc(id)}">${esc(guide.byId.get(id).name)}</a>`).join('');
  return `<li class="ifg-row">
    <div>
      <div class="ifg-meta"><code>${esc(item.id)}</code><span>${esc(label)}</span>
        ${answer ? '<span class="ifg-marker">Decision</span>' : ''}</div>
      <h3><a href="#interfaces/${esc(item.id)}">${esc(item.name)} ${icon('next')}</a></h3>
      <p>${esc(contract ? item.usage?.acts ?? item.job : showAnswer ? answer.decision : item.example)}</p>
      ${method ? `<p class="ifg-match">Server method <code>${esc(method)}</code></p>` : ''}
      ${linked ? `<p class="ifg-match">Decision · ${ctx.link('interfaces/' + linked.id, linked.id + ' · ' + linked.name, 'ifg-ref')}</p>` :
        contract ? referenceMatch(ctx, item.design, terms) : ''}
    </div>
    <div class="ifg-who">${stageLabel(item.stage)}<span>${esc(contract ? item.authority : item.scope)}</span>
      ${item.gap ? `<span class="ifg-gap">${icon('warn')} Open gap</span>` : ''}
      ${showAnswer ? `<a class="ifg-ref ifg-extension" href="#extensions/${esc(item.id)}"
        aria-label="Open extension for ${esc(item.id)}">Open extension ${icon('arrow')}</a>` : ''}
    </div>
    <div class="ifg-refs">${refs}</div>
  </li>`;
}

function showResults(ctx, host, filters) {
  const { link, esc, icon } = ctx;
  const { types, contracts, terms, linked } = results(filters);
  const isContract = filters.view === 'interfaces';
  const focusDecision = guide.decisions.length && !!filters.problem &&
    !['gap','clear'].includes(filters.problem);
  const list = isContract ? contracts : types;
  const pages = Math.ceil(list.length / pageSize);
  const page = filters.page = Math.min(filters.page, pages || 1);
  const start = (page - 1) * pageSize;
  const end = Math.min(start + pageSize, list.length);
  const tabs = [['', 'Mod types', types.length], ['interfaces', 'Interfaces', contracts.length]];
  host.querySelector('.ifg-views').innerHTML = tabs.map(([view, label, n]) =>
    `<a href="#${esc(listRoute({ ...filters, page:1, view }))}"${view === filters.view ? ' aria-current="page"' : ''}>
      ${label} <span>${n}</span></a>`).join('');
  const applied = guide.byId.get(filters.uses);
  const context = applied ?
    `<div class="ifg-context">Interface ${link('interfaces/' + applied.id, applied.name, 'ifg-ref')}
      ${guideAction(ctx, listRoute({ ...filters, uses:'', page:1 }), 'Remove filter', 'close', 'lnk')}</div>` : '';
  const chosen = filters.problem.startsWith('lane:') ? lanes.get(filters.problem.slice(5)) : null;
  const area = chosen?.[1] || filters.problem;
  host.querySelector('#ifg-applied').innerHTML = context + (focusDecision && filters.problem !== 'decision' ?
    `<div class="ifg-context"><span>Decisions · ${esc(area)}</span>
      ${chosen ? link('guides/' + chosen[0], 'Read guide', 'ifg-ref') : ''}
      ${guideAction(ctx, listRoute({ ...filters, problem:'decision', page:1 }), 'Clear area', 'close', 'lnk')}</div>` : '');
  const other = tabs[isContract ? 0 : 1];
  const noun = isContract ? 'interface' : focusDecision ? 'decision' : 'mod type';
  const caption = list.length ? `${start + 1}–${end} of ${count(list.length, noun)}` :
    other[2] ? `No matching ${isContract ? 'interfaces' : 'mod types'} · ${count(other[2], isContract ? 'mod type' : 'interface')}` :
    'No matches';
  host.querySelector('#ifg-count span').textContent = caption;
  const prev = `<button type="button" class="smallbtn" data-page="${page - 1}" aria-label="Previous page"
    ${page === 1 ? 'disabled' : ''}>${icon('back')}</button>`;
  const next = `<button type="button" class="smallbtn" data-page="${page + 1}" aria-label="Next page"
    ${page === pages ? 'disabled' : ''}>${icon('arrow')}</button>`;
  host.querySelector('.ifg-pages').innerHTML = pages > 1 ? `${prev}
    <select aria-label="Jump to page" name="page">${Array.from({length:pages}, (_,i) =>
      `<option value="${i+1}"${page === i+1 ? ' selected' : ''}>Page ${i+1} of ${pages}</option>`).join('')}</select>
    ${next}` : '';
  host.querySelector('#ifg-results').innerHTML = list.length ? `
    <ul class="ifg-rows" role="list">${list.slice(start,end).map(item =>
      entryRow(ctx, item, terms, focusDecision, linked.get(item.id))).join('')}</ul>
    ${pages > 1 ? `<nav class="ifg-pages ifg-bottom" aria-label="More results">${prev} Page ${page} of ${pages} ${next}</nav>` : ''}` :
    `<section class="ifg-empty"><p>${other[2] ? `There are matches under ${other[1]}.` : 'Try a shorter search or reset the filters.'}</p>
      <div class="actions">
        ${other[2] === 1 ? link('interfaces/' + (isContract ? types : contracts)[0].id,
          'Open ' + (isContract ? types : contracts)[0].name, 'btn primary') :
          other[2] ? link(listRoute({ ...filters, view:other[0], page:1 }), `See ${other[2]} ${other[1].toLowerCase()}`, 'btn primary') : ''}
        <button class="btn" type="button" data-clear>Reset filters</button>
      </div></section>`;
}

function reverseLink(ctx, item) {
  if (!item.types.length) return '<span class="small">0 linked examples</span>';
  return guideAction(ctx, listRoute({ uses:item.id }), count(item.types.length,'mod type'));
}

const stageAdvice = {
  Client:'This is a personal mod. Your local Web Client build needs the matching native support.',
  Files:'A galaxy operator reviews the required files and generates the release from approved sources.',
  Scripts:'A galaxy operator must install the server reader, bind it to a trusted action and verify it in the game.',
};

function detailHead(ctx, item) {
  const { icon, esc, link } = ctx;
  const contract = !!item.types;
  const title = contract ? item.area : item.group;
  const description = contract ? item.usage?.acts ?? item.job : item.example;
  const answer = item.resolution;
  const editor = answer ? ['extensions/' + item.id, 'Open extension editor'] : item.implementation?.editor;
  const decisions = contract ? item.types.filter(type => type.resolution).length : 0;
  const advice = contract ? stageAdvice[item.stage] : answer ?
    'This decision has a server extension. A galaxy operator must configure it and verify the behavior in play.' : item.gap ?
    'This example has an open design question. Review it before promising this feature.' :
    'Check each linked interface for its supported behavior. The full example still needs implementation and in-game verification.';
  return `${crumbs(ctx, item)}
    <header class="ifg-detail">
      <div class="ifg-overview">
        <div class="ifg-meta"><code>${esc(item.id)}</code>${esc(title)}</div>
        <h1>${esc(item.name)}</h1>
        <p>${esc(description)}</p>
        <div class="actions">
          ${editor ? link(...editor,'btn primary') : ''}
          ${answer ? link('guides/' + lanes.get(answer.lane)[0], lanes.get(answer.lane)[0] + ' guide', 'btn') : ''}
          ${contract && editor?.[0] !== 'guides/Interfaces' ? link('guides/'+item.implementation.guide,'Read the guide','btn') : ''}
          <button type="button" class="btn soft" data-copy>${icon('link')} Copy link</button>
        </div>
      </div>
      <div class="ifg-status">
        <div class="ifg-meta">${stageLabel(item.stage)}
          ${esc(item.authority === 'Personal' ? 'Personal' : 'Galaxy operator')}${item.scope && item.scope !== 'Personal' ? ' · ' + esc(item.scope) : ''}
        </div>
        <p>${advice}</p>
        ${contract ? reverseLink(ctx, item) :
          guideAction(ctx, listRoute({ topic:String(item.parent) }), item.topic)}
        ${decisions ? guideAction(ctx, listRoute({ uses:item.id, problem:'decision' }),
          count(decisions,'linked decision'), 'arrow', 'ifg-ref ifg-decision-count') : ''}
      </div>
    </header>`;
}

function designReference({ esc, icon }, contract) {
  const { design } = contract;
  if (!design) return '';
  // Render one proposal on demand. Keep type annotations as quoted data
  // even when they include brackets, punctuation or an optional marker.
  const rows = design.inputs.split(', ').map((input, i) => {
    const [name, type] = input.split(':');
    const field = design.fields?.[i];
    const source = producers.get(field?.producer);
    const check = source ? `<span class="ifg-check"><strong>${esc(source)}</strong> · ${esc(field.guard)}</span>` : '';
    return `<tr role="row"><th role="rowheader" scope="row"><code>${esc(name)}</code></th>
      <td role="cell"><code>${esc(type)}</code></td>
      ${field ? `<td role="cell" class="ifg-meaning">${esc(field.meaning)}${check}</td>` : ''}</tr>`;
  });
  return `<section class="ifg-design" aria-labelledby="ifg-proposal">
    <header>
      <h2 id="ifg-proposal">Proposed operation <code>${esc(design.operation)}</code></h2>
      <p>${esc(contract.job)} This describes the broader design. Check the editor for the fields supported in this build.</p>
    </header>
    <div class="ifg-design-grid${design.fields ? ' ifg-explained' : ''}">
      <div>
        <h3>Example goal</h3>
        <p>${esc(design.example)}</p>
        <h3>What would change</h3>
        <p>${esc(design.footprint)}</p>
        <div class="ifg-stop">
          <h3>${icon('warn')} Proposed stop reason</h3>
          <code>${esc(design.error)}</code>
          <p>${esc(design.remedy)}</p>
        </div>
        <h3>What to verify in game</h3>
        <p>${esc(design.evidence)}</p>
        <p class="ifg-unverified">This is a live acceptance criterion. No result is recorded here.</p>
      </div>
      <table role="table" aria-labelledby="ifg-inputs">
        <caption id="ifg-inputs">Proposed inputs${design.fields?.[0]?.producer ?
          '<span class="ifg-source-note">Each entry names who supplies the effective value and what must be checked.</span>' : ''}</caption>
        <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Field</th>
          <th role="columnheader" scope="col">Type</th>
          ${design.fields ? '<th role="columnheader" scope="col">Meaning</th>' : ''}</tr></thead>
        <tbody role="rowgroup">${rows.join('')}</tbody>
      </table>
    </div>
  </section>`;
}

function contractDetails(ctx, contract) {
  const { esc, icon, link } = ctx;
  const fields = [
    ['inputs','Inputs'], ['compatibility','Compatibility checks'], ['composition','How changes combine'],
    ['lifetime','Loading and recovery'], ['excludes','Outside this interface'],
  ];
  const build = contract.implementation;
  const gapCount = contract.types.filter(type => type.gap).length;
  return `${detailHead(ctx, contract)}
    ${build.name ? `<aside class="ifg-pilot"><div>
        <h2>${esc(build.name)}</h2>
        <p>${esc(build.description)}</p>
        ${build.method ? `<p>Source entry point · <code>${esc(build.method)}</code></p>` :
          `<p>${esc(build.options)}</p><p>Shared target · <code>${esc(build.target)}</code></p>`}
      </div></aside>` : ''}
    ${contract.id === 'web.typography/1' ? `<aside class="ifg-pilot">
      <div><h2>Ground HUD pilot</h2>
        <p>Choose a HUD release with vitals and set the size of your own ground health and action numbers.
          Applying the change requires a local build with the typography hooks.</p>
      </div>
      ${guideAction(ctx, 'typography', 'Open typography editor', 'arrow', 'btn primary ifg-open-editor')}
    </aside>` : ''}
    ${contract.usage ? `<section class="ifg-now" aria-label="Current scope">
      <div><h3>Limits in this build</h3><p>${esc(contract.usage.limit)}</p></div>
      <div><h3>Check in the game</h3><p>${esc(contract.usage.live)}</p>
        <small>This is a suggested check. No play result is recorded here.</small></div>
    </section>` : ''}
    ${designReference(ctx, contract)}
    <div class="ifg-columns">
      <section>
        <h2>Interface requirements</h2>
        <dl class="ifg-fields">${fields.map(([field, title]) =>
          `<div><dt>${title}</dt><dd>${esc(contract[field])}</dd></div>`).join('')}</dl>
      </section>
      <section>
        <h2>Related mod types</h2>
        ${contract.types.length ? '<p>Compare examples that share this interface to spot possible conflicts.</p>' : ''}
        ${contract.types.length ? `<ul class="ifg-related" role="list">${contract.types.slice(0,6).map(type =>
          `<li><a href="#interfaces/${esc(type.id)}"><code>${esc(type.id)}</code> ${esc(type.name)} ${icon('next')}</a></li>`).join('')}</ul>
          <div class="actions">${link(listRoute({ uses:contract.id }), `Browse all ${contract.types.length}`, 'btn')}
            ${gapCount ? link(listRoute({ uses:contract.id, problem:'gap' }), `${gapCount} with gaps`, 'ifg-ref') : ''}</div>` :
          '<p>No examples reference this interface yet.</p>'}
      </section>
    </div>`;
}

function decisionDetails(ctx, type) {
  const { esc, link } = ctx;
  const { resolution:r, review } = type;
  if (!r) return '';
  const owner = guide.byId.get(review.owner);
  return `<section class="ifg-decision" aria-labelledby="ifg-question">
    <header>
      <div class="ifg-meta">
        <span class="ifg-marker">Decision</span>
        ${guideAction(ctx, listRoute({ problem:r.area }), r.area)}
      </div>
      <h2 id="ifg-question">${esc(review.question)}</h2>
      <p class="ifg-answer">${esc(r.decision)}</p>
    </header>
    <div class="ifg-decision-body">
      <div><h3>Server behavior</h3><p>${esc(r.implementation)}</p></div>
      <div><h3>Safeguards and recovery</h3><p>${esc(r.recovery)}</p></div>
      <div><h3>What the host supplies</h3><p>${esc(r.integration)}</p></div>
      <div class="ifg-live"><h3>Check in the real game</h3><p>${esc(review.evidence)}</p>
        <small>Suggested check · No play result recorded here.</small></div>
    </div>
    <div class="ifg-decision-links">
      <span>Lead interface</span>
      <a id="ifg-review-owner" class="ifg-ref" href="#interfaces/${esc(owner.id)}">
        ${esc(owner.name)} <code>${esc(owner.id)}</code></a>
      ${link('guides/Extensions', 'How extensions work', 'ifg-ref')}
    </div>
    <details class="ifg-methods">
      <summary>${count(r.methods.length, 'server method')} and design notes</summary>
      <ul role="list">${r.methods.map(name => `<li><code>${esc(name)}</code></li>`).join('')}</ul>
      <dl class="ifg-fields">
        <div><dt>Original requirement</dt><dd>${esc(r.need)}</dd></div>
        <div><dt>Original fallback</dt><dd>${esc(review.fallback)}</dd></div>
      </dl>
    </details>
  </section>`;
}

function typeDetails(ctx, type) {
  const { esc, icon, link } = ctx;
  const required = type.interfaces.map(id => guide.byId.get(id));
  return `${detailHead(ctx, type)}
    ${decisionDetails(ctx, type)}
    <div class="ifg-columns">
      <section>
        <h2>Required interfaces</h2>
        <p>Open an interface for its inputs, compatibility checks and limits.</p>
        <ul class="ifg-requirements" role="list">${required.map(entry => `
          <li>
            <div class="ifg-meta"><code>${esc(entry.id)}</code>${stageLabel(entry.stage)}</div>
            <h3><a href="#interfaces/${esc(entry.id)}">${esc(entry.name)} ${icon('next')}</a></h3>
            <p>${esc(entry.usage?.acts ?? entry.job)}</p>
            ${link(listRoute({ uses:entry.id }), `${count(entry.types.length,'mod type')} using this interface`, 'ifg-ref')}
          </li>`).join('')}</ul>
      </section>
      <section>
        <h2>Compatibility</h2>
        <p>${esc(type.rule)}</p>
        ${type.gap ? `<aside class="ifg-warning"><h3>${icon('warn')} Open design gap</h3><p>${esc(type.gap)}</p>
          ${type.review ? `<dl class="ifg-fields">
            <div><dt>Lead interface</dt><dd><a id="ifg-review-owner" href="#interfaces/${esc(type.review.owner)}">${esc(type.review.owner)}</a></dd></div>
            <div><dt>Decide before release</dt><dd>${esc(type.review.question)}</dd></div>
            <div><dt>Proposed fallback</dt><dd>${esc(type.review.fallback)}</dd></div>
            <div><dt>Check in the real game</dt><dd>${esc(type.review.evidence)}</dd></div>
          </dl>` : ''}
          ${type.gapArea ? guideAction(ctx, listRoute({ problem:type.gapArea }), type.gapArea) : ''}</aside>` : ''}
        <h2 class="ifg-subtitle">What could conflict?</h2>
        <dl class="ifg-fields">${required.map(entry =>
          `<div><dt>${esc(entry.name)}</dt><dd>${esc(entry.composition)}</dd></div>`).join('')}</dl>
      </section>
    </div>`;
}

export function renderInterfaces(ctx) {
  const route = ctx.route.slice('interfaces'.length);
  if (!guide) return `<section class="ifg" data-load-guide>${crumbs(ctx)}
    <h1>Mod interfaces</h1><p role="status">Loading the interface guide…</p></section>`;
  const entry = guide.byId.get(route.slice(1));
  const body = !route ? directory(ctx) : entry ? (entry.types ? contractDetails(ctx, entry) : typeDetails(ctx, entry)) :
    `${crumbs(ctx)}<h1>Entry unavailable</h1><p>This edition of the guide has no entry for that ID.</p>
      ${ctx.link('interfaces','Browse mod types')}`;
  return `<section class="ifg">${body}</section>`;
}

async function guideText(response) {
  // Count bytes after content decoding as well as checking the declared size.
  // Stream into the decoder to avoid keeping a second full body in memory.
  const reader = response.body?.getReader();
  if (!reader) throw new Error();
  const decoder = new TextDecoder('utf-8', { fatal:true });
  let text = '', used = 0;
  try {
    if (response.status !== 200) throw new Error();
    if (Number(response.headers.get('content-length')) > maxGuideBytes) throw new RangeError();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      used += value.byteLength;
      if (used > maxGuideBytes) throw new RangeError();
      text += decoder.decode(value, { stream:true });
    }
    return text + decoder.decode();
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

// Browser and extension editor share one read-only index, including the
// original categories/interfaces keys expected by contracts(guide).
// A canceled route never caches a failure or cancels another view's request.
export async function loadInterfaceGuide(signal) {
  const check = () => {
    if (signal?.aborted) throw new DOMException('Guide request canceled.', 'AbortError');
  };
  check();
  if (guide) return guide;
  const response = await fetch('./resources/interfaces.json', {
    mode:'same-origin', credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', signal,
  });
  const text = await guideText(response);
  check();
  guide ??= indexGuide(parseData(text));
  return guide;
}

async function loadGuide(ctx, host, signal) {
  const route = location.hash;
  const current = () => host.isConnected && location.hash === route;
  try {
    await loadInterfaceGuide(signal);
    if (!current()) return;
  } catch (error) {
    if (!current()) return;
    const message = error instanceof RangeError ? 'The interface guide exceeds 2 MiB. Check that your Outpost files are up to date.' :
      'The interface guide couldn’t be loaded. Retry or check that your Outpost files are up to date.';
    host.innerHTML = `${crumbs(ctx)}<h1>Mod interfaces</h1>
      <p role="alert">${message}</p>
      <div class="actions"><button class="btn primary" type="button" data-retry>Retry</button>
      ${ctx.link('guides/Interfaces','Read the author guide')}</div>`;
    const retry = host.querySelector('[data-retry]');
    retry.onclick = () => {
      if (!current()) return;
      ctx.root.focus({ preventScroll:true });
      ctx.render();
    };
    if (document.activeElement === ctx.root) retry.focus({ preventScroll:true });
    return;
  }
  const announce = document.activeElement === ctx.root;
  ctx.render();
  const heading = ctx.root.querySelector('.ifg h1');
  if (announce && heading && document.activeElement === ctx.root) {
    heading.tabIndex = -1;
    heading.focus({ preventScroll:true });
  }
}

export function bindInterfaces(ctx) {
  const host = ctx.root.querySelector('.ifg');
  if (!guide) {
    const request = new AbortController();
    const timer = setTimeout(() => request.abort(), 20000);
    loadGuide(ctx, host, request.signal).finally(() => clearTimeout(timer));
    return () => request.abort();
  }
  const form = host.querySelector('.ifg-filters');
  if (!form) {
    const copy = host.querySelector('[data-copy]');
    if (copy) copy.onclick = () => copyViewLink(ctx, copy, location.origin + location.pathname + '#' + ctx.route);
    return;
  }
  const filters = filtersFromHash();
  const search = form.elements.namedItem('find');
  let debounce, listHash = location.hash;
  function update(page = 1, scroll = false) {
    clearTimeout(debounce);
    // A lazy tool import may leave the old list connected briefly.
    if (!host.isConnected || location.hash !== listHash) return;
    Object.assign(filters, Object.fromEntries(new FormData(form)), { page });
    showResults(ctx, host, filters);
    const path = '#' + listRoute(filters);
    if (location.hash !== path) history.replaceState(history.state, '', path);
    listHash = location.hash;
    if (scroll) {
      const heading = host.querySelector('#ifg-count');
      heading.focus({ preventScroll:true });
      heading.scrollIntoView({ block:'start' });
    }
  }
  search.oninput = () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => update(), 100);
  };
  form.onsubmit = event => {
    event.preventDefault();
    update(1, true);
  };
  host.onchange = event => {
    if (event.target.name === 'page') update(Number(event.target.value), true);
    else if (event.target.matches('select')) update();
  };
  host.onclick = event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-clear')) {
      for (const field of form.querySelectorAll('input,select')) field.value = '';
      filters.uses = '';
      update();
      search.focus();
    } else if (button.hasAttribute('data-page')) update(Number(button.dataset.page), true);
  };
  showResults(ctx, host, filters);
  return () => clearTimeout(debounce);
}
