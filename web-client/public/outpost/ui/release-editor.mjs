import { assertId } from '../model.mjs';
import { contracts, maximumEntries, operationHint, parseDefinition, projectFormat } from '../operations/contracts.mjs';
import { id, readField } from '../operations/fields.mjs';
import { decorationSchema, tableProfiles } from '../operations/table.mjs';
import { makeDesk, maintenanceDraft, checkBindings, policyDraft, checkPolicy } from '../operations/desk.mjs';

// Sensitive edits belong to this tab only. In particular, never put project
// data, operator values or search terms into the URL or the shared context.
const maxFile = 2 * 1024 * 1024;
const maxProjects = 64;
const encoder = new TextEncoder();
const roleLabels = { maintainer:'Maintainer bindings', operator:'Operator policy' };
const fileName = { maintainer:'bindings', operator:'policy' };
const mirrors = new Map([['galaxyId','galaxy'], ['releaseId','release'], ['sequence','sequence']]);
const label = name => name[0].toUpperCase() + name.slice(1).replace(/[A-Z]/g, c => ' ' + c.toLowerCase());
const count = (n, singular, plural = singular + 's') => `${n} ${n === 1 ? singular : plural}`;
const spelling = value => value === null ? null : Array.isArray(value) ? value.join('\n') : String(value);
let available, work;

function local() {
  return window.isSecureContext && ['http:', 'https:'].includes(location.protocol) &&
    /^(?:localhost|127(?:\.[0-9]{1,3}){3}|\[::1\])$/.test(location.hostname);
}

function warn(event) {
  event.preventDefault();
  event.returnValue = '';
}

function pending() {
  return work?.maintainer.dirty || work?.operator?.dirty;
}

function protect() {
  if (pending()) window.addEventListener('beforeunload', warn);
  else window.removeEventListener('beforeunload', warn);
}

// This is the sole request. Only the bundled type catalogue is read.
async function loadGuide(signal) {
  const res = await fetch('./resources/interfaces.json', {
    signal, mode:'same-origin', redirect:'error', credentials:'omit', referrerPolicy:'no-referrer'
  });
  const reader = res.body?.getReader();
  if (!reader) throw new Error();
  let total = 0, source = '';
  const decoder = new TextDecoder('utf-8', { fatal:true });
  try {
    if (res.status !== 200 || Number(res.headers.get('content-length')) > maxFile) throw new Error();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((total += value.byteLength) > maxFile) throw new Error();
      source += decoder.decode(value, { stream:true });
    }
    return contracts(parseDefinition(source + decoder.decode()));
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function readLocal(file) {
  if (!file.size || file.size > maxFile) throw new Error('Choose a nonempty JSON file of up to 2 MiB.');
  let source;
  try { source = new TextDecoder('utf-8', { fatal:true }).decode(await file.arrayBuffer()); }
  catch { throw new Error('Cannot read this file as UTF-8. Select the original JSON export.'); }
  return parseDefinition(source);
}

async function projects(files) {
  if (!files.length || files.length > maxProjects || files.reduce((n, f) => n + f.size, 0) > 8 * 1024 * 1024)
    throw new Error('Select 1–64 creator projects together, up to 8 MiB in total.');
  const documents = [];
  for (const file of files) {
    try {
      const doc = await readLocal(file);
      if (doc?.schema !== projectFormat)
        throw new Error('Select creator projects only. Open bindings and unsigned policy separately.');
      documents.push(doc);
    } catch (error) { throw new Error(`${file.name} · ${error.message}`); }
  }
  const set = await makeDesk(available, documents);
  return { set, role:'maintainer', maintainer:makeSheet(set, 'maintainer', maintenanceDraft(set)), operator:null };
}

function constant(spec) {
  if (spec.kind === 'list' && spec.min === 1 && spec.max === 1) return constant(spec.element);
  if (spec.kind === 'integer' && spec.min === spec.max) return String(spec.min);
  if (spec.kind === 'choice' && spec.choices.length === 1) return spec.choices[0];
  return null;
}

function scalar(spec, raw) {
  if (spec.kind === 'integer' && /^(?:0|-?[1-9][0-9]*)$/.test(raw)) return Number(raw);
  if (spec.kind === 'boolean' && ['true','false'].includes(raw)) return raw === 'true';
  return raw;
}

// Retain incomplete text separately from the typed document. Only an
// explicit empty-list choice can turn an unfilled null into [].
function assign(cell, raw) {
  const { spec, name, title, target } = cell;
  cell.raw = raw;
  cell.error = '';
  target[name] = null;
  if (raw === null) return;
  try {
    if (spec.kind === 'galaxy') target[name] = assertId(raw);
    else if (spec.kind === 'list') {
      const lines = raw === '' ? [] : raw.split('\n');
      if (lines.length > spec.max || lines.length < spec.min)
        throw new Error(`${title} needs ${spec.min === spec.max ? count(spec.min, 'value') : spec.min + '–' + spec.max + ' values'}.`);
      const seen = new Map();
      const list = lines.map((line, i) => {
        const where = `${title}, line ${i + 1}`;
        if (!line) throw new Error(where + ' is blank. Remove it or enter a value.');
        const value = readField(spec.element, scalar(spec.element, line), where);
        if (spec.unique && seen.has(value)) throw new Error(`${where} repeats line ${seen.get(value)}. Keep one copy.`);
        seen.set(value, i + 1);
        return value;
      });
      target[name] = readField(spec, list, title);
    } else target[name] = readField(spec, scalar(spec, raw), title);
    if (cell.accept && !cell.accept(raw)) {
      target[name] = null;
      cell.error = cell.hint;
    }
  } catch (error) { cell.error = error.message; }
}

// The creator selected the operation. Keep an incompatible import visible
// for correction and never silently substitute a new layout or digest.
function tableBinding(cell, operation) {
  const insert = operation === 'insert';
  const master = tableProfiles[decorationSchema];
  if (cell.name === 'schema') {
    cell.accept = value => tableProfiles[value]?.operation === operation;
    cell.hint = insert ? `Bind ${decorationSchema} for this decoration pack.` :
      'Choose the existing sheet for this update. Use the exact vendor series for a TCG price.';
  } else if (cell.name === 'references') {
    cell.accept = value => value.startsWith(master.reference + '=') === insert;
    cell.requireValue = insert;
    cell.hint = insert ? 'Use pack= followed by the canonical SHA-256 of the reviewed decoration pack declaration.' :
      'Pin the original linked sheet with beasts=sha256 for incubators or master_item=sha256 for TCG vendors. Choose an empty list for other updates.';
  } else if (insert && cell.name === 'roles') {
    cell.accept = value => value === master.role;
    cell.hint = `Use ${master.role} for this master item insert.`;
  } else if (insert && cell.name === 'before') {
    cell.hint = `Use the SHA-256 of the full original ${master.name}.tab including its line endings.`;
  }
}

function field(target, field, contract, mirror = '', operation) {
  const { name, spec } = field;
  const fixed = constant(spec);
  const cell = { target, name, spec, mirror, fixed:fixed !== null, title:field.title || label(name),
    hint:contract ? operationHint(contract, field) : field.hint };
  if (operation) tableBinding(cell, operation);
  assign(cell, spelling(target[name]) ?? fixed);
  return cell;
}

function mirrorIdentity(sheet) {
  for (const cell of sheet.mirrored) assign(cell, spelling(sheet.doc[cell.mirror]));
}

function makeSheet(set, role, doc) {
  const sheet = { role, doc, rows:[], mirrored:[], active:0, dirty:false, query:'' };
  if (role === 'operator') {
    const galaxy = field(doc, { name:'galaxy', title:'Galaxy ID', spec:{ kind:'galaxy' },
      hint:'Use the enrolled galaxy ID. Start with a lowercase letter. Use up to 46 lowercase letters, digits and single hyphens.' });
    if (doc.previousSha256 && doc.galaxy) galaxy.fixed = true;
    const release = field(doc, { name:'release', title:'Release ID', spec:id(64),
      hint:'Choose a new release name for this galaxy. All required client file sets use this ID.' });
    sheet.rows.push({ title:'Release details', cells:[galaxy, release] });
  }
  for (const [key, item] of set.entries) {
    const { contract, entry } = item;
    const operation = entry.capability === 'galaxy.table/1' && entry.values.operation;
    const cells = contract.groups[role].map(f => {
      const fromHeader = role === 'operator' && entry.capability === 'galaxy.assets/1' && mirrors.get(f.name);
      const cell = field(doc.entries[key], f, contract, fromHeader, operation);
      if (fromHeader) sheet.mirrored.push(cell);
      return cell;
    });
    sheet.rows.push({ key, ...item, cells, title:contract.title });
  }
  mirrorIdentity(sheet);
  const first = sheet.rows.findIndex(row => row.cells.some(missing));
  sheet.active = Math.max(0, first);
  return sheet;
}

const missing = cell => cell.target[cell.name] === null;
const editable = row => row.cells.filter(cell => !cell.fixed && !cell.mirror);
function progress(rows) {
  const cells = rows.flatMap(editable);
  const left = cells.filter(missing).length;
  return { total:cells.length, done:cells.length - left, left };
}

const currentSheet = () => work[work.role];
const locked = sheet => sheet.role === 'maintainer' && !!work.operator;
const controlID = cell => 'rled-value-' + cell.name;

function guidance(spec) {
  switch (spec.kind) {
    case 'id': return `Start with a lowercase letter. Use up to ${spec.max} lowercase letters, digits, dots, underscores or hyphens.`;
    case 'integer': return `Whole numbers from ${spec.min} to ${spec.max}.`;
    case 'token': case 'text': return `Up to ${spec.max} UTF-8 bytes.`;
    case 'list': {
      const range = spec.min === spec.max ? String(spec.min) : `${spec.min}–${spec.max}`;
      const rows = spec.max === 1 ? 'One value.' : `${range} values, one per line.${spec.unique ? ' No repeats.' : ''}`;
      return rows + ' ' + guidance(spec.element);
    }
    default: return '';
  }
}

function valueView({ esc }, value) {
  if (value === null) return '<span class="rled-muted">Awaiting input</span>';
  if (Array.isArray(value) && !value.length) return '<code>[]</code>';
  return `<code>${esc(spelling(value))}</code>`;
}

function inputView(ctx, cell, index, readonly) {
  const { esc } = ctx;
  const { spec, title, hint, raw } = cell;
  if (cell.fixed || cell.mirror || readonly) {
    const note = cell.mirror ? 'From release details' : cell.fixed ? 'Fixed' : 'Bound';
    return `<div class="rled-input rled-fixed"><div><strong>${esc(title)}</strong><small>${note}</small></div>
      ${valueView(ctx, cell.target[cell.name])}${hint ? `<small>${esc(hint)}</small>` : ''}</div>`;
  }
  const key = controlID(cell);
  const list = spec.kind === 'list';
  const item = list ? spec.element : spec;
  const choices = item.kind === 'boolean' ? ['true', 'false'] :
    item.choices?.filter(option => !cell.accept || cell.accept(option) || raw === option);
  const empty = list && spec.min === 0 && !cell.requireValue;
  const attrs = `id="${key}" data-cell="${index}" aria-describedby="${key}-help ${key}-note" autocomplete="off"
    autocapitalize="off" autocorrect="off" spellcheck="false" ${cell.error ? 'aria-invalid="true"' : ''}
    ${empty ? '' : 'required'}`;
  let input, extras = '';
  if (list && spec.max > 1) {
    input = `<textarea ${attrs} rows="${Math.max(3, Math.min(8, raw?.split('\n').length || spec.min))}" maxlength="${maxFile}">\n${esc(raw)}</textarea>`;
    if (choices) extras = choices.map(option => `<button type="button" class="smallbtn" data-add="${index}" data-option="${esc(option)}"
      aria-label="Add ${esc(option)} to ${esc(title)}">+ ${esc(option)}</button>`).join('');
  } else if (choices) {
    input = `<select ${attrs}><option value="">Choose…</option>${choices.map(option =>
      `<option value="${esc(option)}"${option === raw ? ' selected' : ''}>${esc(option)}</option>`).join('')}</select>`;
  } else {
    input = `<input type="text" ${attrs} value="${esc(raw)}" maxlength="${maxFile}"
      ${item.kind === 'integer' && item.min >= 0 ? 'inputmode="numeric"' : ''}>`;
  }
  if (empty) extras += `<button type="button" class="smallbtn" data-empty="${index}" aria-pressed="${raw === ''}"
    aria-label="Use an empty list for ${esc(title)}">Use empty list</button>`;
  const help = [hint, guidance(spec)].filter(Boolean).join(' ') || 'Choose one of the listed values.';
  return `<div class="field rled-input">
    <label for="${key}">${esc(title)}</label>
    <small id="${key}-help">${esc(help)}</small>
    ${input}
    <div class="rled-tail">${extras}<small id="${key}-note" class="${cell.error ? 'rled-bad' : ''}">${esc(cellNote(cell))}</small></div>
  </div>`;
}

function cellNote(cell) {
  if (cell.error) return cell.error;
  if (cell.raw === '') return 'Empty list selected';
  if (cell.raw === null) return cell.spec.kind === 'list' && !cell.spec.min && !cell.requireValue ? 'Enter a value or choose an empty list.' : '';
  if (cell.name === 'window') {
    const [start, end] = cell.raw.split('/').map(Number);
    if (start >= end || end > 2147483647) return 'The end must be later than the start, up to 2147483647 UTC Unix seconds.';
    const utc = n => new Date(n * 1000).toISOString().replace('T',' ').replace('.000Z','');
    return `UTC · Opens ${utc(start)} · Closes ${utc(end)}`;
  }
  if (cell.spec.kind === 'list' && cell.spec.max > 1) return `${cell.raw.split('\n').length} / ${cell.spec.max} lines`;
  return '';
}

function dataView(ctx, name, values) {
  const rows = Object.entries(values);
  if (!rows.length) return '';
  return `<details class="rled-record"><summary>${name} · ${rows.length}</summary>
    <dl>${rows.map(([k,v]) => `<dt>${ctx.esc(label(k))}</dt><dd>${valueView(ctx,v)}</dd>`).join('')}</dl></details>`;
}

function policyHistory({ esc, link }, doc) {
  const history = doc.previousSha256 ? `<strong>Upgrade · Sequence ${doc.sequence}</strong>
    <p>The CLI supplied the previous review and ${count(Object.keys(doc.changes).length, 'migration record')}. Use the CLI to review history and resolve migrations.</p>` :
    '<strong>First release · Sequence 1</strong><p>For an existing galaxy release, open a policy generated by the CLI with the previous approval.</p>';
  return `<div class="rled-inset">${history}
      <details><summary>Document fingerprints</summary><dl>
      <dt>Bindings</dt><dd><code>${esc(doc.bindingsSha256)}</code></dd>
      ${doc.previousSha256 ? `<dt>Previous review</dt><dd><code>${esc(doc.previousSha256)}</code></dd>` : ''}
      </dl></details></div>
    <p>History and source checks stay with the ${link('guides/Operations', 'release commands', 'rled-link')}.</p>`;
}

function entryGuide(contract) {
  if (contract.feature) return 'Extensions';
  if (contract.capability === 'galaxy.table/1') return 'Table-api';
  if (contract.capability === 'galaxy.assets/1') return 'Required-assets';
  if (['galaxy.ship/1','galaxy.vehicle/1'].includes(contract.capability)) return 'Travel-api';
  if (contract.destination === 'builder') return 'Operations';
  if (contract.method.startsWith('outpost_systems')) return 'Systems-api';
  if (contract.method.startsWith('outpost_items')) return 'Items-api';
  return 'World-api';
}

function editor(ctx, sheet) {
  const { esc, link } = ctx;
  const row = sheet.rows[sheet.active];
  const readonly = locked(sheet);
  const titleBar = row.entry ? `<div class="rled-bar"><code>${esc(row.key)}</code>
    ${link('interfaces/' + row.entry.capability, row.entry.capability, 'rled-link')}</div>` : '<span class="eyebrow">Unsigned policy</span>';
  const context = row.entry ? `<p>${esc(row.contract.detail)}</p>
    <p class="rled-method">${row.contract.feature ? 'Feature declaration' : row.contract.destination === 'builder' ? 'Source writer' : 'Server operation'} · <code>${esc(row.contract.method)}</code>
      · ${link('guides/' + entryGuide(row.contract), 'Implementation guide', 'rled-link')}</p>
    ${dataView(ctx, 'Creator values', row.entry.values)}
    ${sheet.role === 'operator' ? dataView(ctx, 'Maintainer values', work.maintainer.doc.entries[row.key]) : ''}` :
    policyHistory(ctx, sheet.doc);
  return `<section class="rled-editor" aria-labelledby="rled-title">
    ${titleBar}<h2 id="rled-title" tabindex="-1">${esc(row.title)}</h2>
    ${context}
    <div class="rled-fields">
      ${row.cells.length ? row.cells.map((cell, index) => inputView(ctx, cell, index, readonly)).join('') :
        `<p>No ${sheet.role} values for this entry. Its empty object stays in the document.</p>`}
    </div>
    <div class="rled-actions">
      ${sheet.active > 0 ? '<button type="button" class="btn soft" data-step="-1">Previous</button>' : ''}
      ${sheet.active + 1 < sheet.rows.length ? '<button type="button" class="btn soft" data-step="1">Next entry</button>' : ''}
      <button type="button" class="btn" data-do="remaining" ${progress(sheet.rows).left ? '' : 'hidden'}>Next unfinished field</button>
      ${sheet.role === 'maintainer' ? '<button type="button" class="btn" data-role="operator">Continue to policy</button>' :
        '<button type="button" class="btn" data-do="export">Check and download policy</button>'}
    </div>
  </section>`;
}

function projectSummary({ esc }) {
  const { projects, entries, projectsSha256 } = work.set;
  return `<details class="rled-projects">
    <summary>${count(projects.length, 'project')} · ${count(entries.size, 'entry', 'entries')}</summary>
    <p>Project set SHA-256</p><code>${esc(projectsSha256)}</code>
    <ul>${projects.map(project => `<li><strong>${esc(project.project)} · ${esc(project.version)}</strong>
      <span>${esc(project.credit)}</span><code>${esc(project.sha256)}</code></li>`).join('')}</ul>
  </details>`;
}

function status(sheet) {
  if (!sheet) return 'Choose a policy';
  const { done, total } = progress(sheet.rows);
  return (total ? `${done} of ${total} fields` : 'No fields to enter') + (sheet.dirty ? ' · Unsaved' : '');
}

function rowStatus(row) {
  const { done, total } = progress([row]);
  if (row.cells.some(cell => cell.error)) return 'Check';
  if (!total) return row.cells.length ? 'Fixed' : 'No input';
  return done === total ? 'Filled' : `${done}/${total}`;
}

function navigation({ esc }, sheet) {
  return `<nav class="rled-list" aria-label="Release entries">
    <label for="rled-find">Find an entry</label>
    <input type="search" id="rled-find" autocomplete="off" spellcheck="false" value="${esc(sheet.query)}">
    <p class="rled-muted" data-none hidden>No matches. Clear the search to show all entries.</p>
    <ol>${sheet.rows.map((row, i) => `<li><button type="button" data-row="${i}" ${sheet.active === i ? 'aria-current="true"' : ''}>
      <span>${esc(row.key || row.title)}</span><small>${rowStatus(row)}</small>
      ${row.key ? `<small>${esc(row.title)}</small>` : ''}</button></li>`).join('')}
    </ol>
  </nav>`;
}

function policyStart({ link }) {
  return `<section class="rled-start" aria-labelledby="rled-title">
    <h2 id="rled-title" tabindex="-1">Choose a starting point</h2>
    <p>Keep a copy of the exact bindings used for this release. Changing them requires a fresh policy.</p>
    <div class="rled-paths">
      <div><h3>First release</h3><p>Start a new galaxy at sequence 1 with no previous review.</p>
        <button type="button" class="btn" data-do="first">Start first policy</button></div>
      <div><h3>Upgrade or resume</h3><p>Open an unsigned CLI template, a saved policy or the Razor Crest <code>policy.draft.json</code>.</p>
        <button type="button" class="btn primary" data-pick="operator">Open policy</button></div>
    </div>
    <p>For upgrades, generate the template with <code>--previous</code> using the ${link('guides/Operations', 'release commands', 'rled-link')}.</p>
  </section>`;
}

function workspace(ctx) {
  if (!work) return `<section class="rled-start" aria-labelledby="rled-title">
    <span class="eyebrow">Start with the creator files</span>
    <h2 id="rled-title" tabindex="-1">Choose the projects for one release</h2>
    <p>Select all creator JSON files together. For an imported ship kit, start with <code>project.json</code>.</p>
    <div class="rled-actions">
      <button type="button" class="btn primary" data-pick="projects">Choose projects</button>
      ${ctx.link('definitions','Create a project','btn soft')}
    </div>
    <small>1–${maxProjects} projects · ${maximumEntries} entries total · 2 MiB per file · 8 MiB combined</small>
  </section>`;
  const sheet = currentSheet();
  const intro = `<div class="rled-bar rled-files">${projectSummary(ctx)}
    <div class="rled-actions"><button type="button" class="smallbtn" data-pick="projects">Change projects</button>
      <button type="button" class="smallbtn" data-do="clear">Clear workspace</button></div>
  </div>
  <nav class="rled-stages" aria-label="Release documents">${Object.entries(roleLabels).map(([role, title]) =>
    `<button type="button" data-role="${role}" aria-pressed="${role === work.role}">${title}
      <small data-summary="${role}">${status(work[role])}</small></button>`).join('')}
  </nav>`;
  if (!sheet) return intro + policyStart(ctx);
  const file = fileName[sheet.role];
  return `${intro}
    <div class="rled-actions rled-tools">
      <button type="button" class="btn soft" data-pick="${sheet.role}">Open ${file}</button>
      <button type="button" class="btn" data-do="draft" ${locked(sheet) ? 'hidden' : ''}>Save draft</button>
      <button type="button" class="btn primary" data-do="export">Download ${file}</button>
      ${sheet.role === 'operator' ? ctx.link('extensions','Configure extensions','btn soft') : ''}
    </div>
    ${locked(sheet) ? `<div class="rled-bar rled-inset"><span>The policy depends on these exact bindings. Editing clears the policy.</span>
      <button type="button" class="smallbtn" data-do="unlock">Edit bindings</button></div>` :
      `<p class="rled-muted">Fixed values come from the installed operation. Save a draft to keep unfinished fields. Download checks the ${file} document.</p>`}
    <div class="rled-work">${navigation(ctx, sheet)}${editor(ctx, sheet)}</div>`;
}

// Private tab-local handoff. Revalidate a snapshot before the operator
// editor uses it. Uncommitted cells or a partial draft cannot become policy.
export function openReleaseSnapshot() {
  if (!local() || !work?.operator) return null;
  for (const sheet of [work.maintainer,work.operator]) {
    if (sheet.rows.some(row => row.cells.some(cell => cell.error || missing(cell))))
      throw new Error('Finish all required fields in the release editor first.');
  }
  return {set:work.set,bindings:structuredClone(work.maintainer.doc),policy:structuredClone(work.operator.doc)};
}

export function renderReleaseEditor(ctx) {
  const guide = ctx.link('guides/Release-editor', 'Read the guide', 'btn soft');
  if (!local()) return `<section class="rled"><h1>Release editor</h1>
    <p>Open Outpost on this computer using localhost or a numeric loopback address in a secure browser context. Private files stay on that computer.</p>${guide}</section>`;
  return `<section class="rled" aria-label="Local release editor">
    <div class="rled-bar"><div><span class="eyebrow">Local only · Unsigned</span><h1>Release editor</h1></div>${guide}</div>
    <p>Prepare bindings and unsigned policy for CLI review. Edits stay in this tab. Download a copy before leaving and keep signing keys outside the editor.</p>
    <div class="rled-error" id="rled-error" role="alert" tabindex="-1"></div>
    <p class="rled-status" role="status" tabindex="-1"></p>
    <fieldset class="rled-body" aria-label="Private release documents">
      <input hidden data-file="projects" type="file" multiple accept=".json,application/json">
      <input hidden data-file="maintainer" type="file" accept=".json,application/json">
      <input hidden data-file="operator" type="file" accept=".json,application/json">
      <div class="rled-page"></div>
    </fieldset>
  </section>`;
}

export function bindReleaseEditor(ctx) {
  if (!local()) return;
  const root = ctx.root.querySelector('.rled');
  const find = selector => root.querySelector(selector);
  const body = find('.rled-body'), page = find('.rled-page');
  const error = find('.rled-error'), notice = find('.rled-status');
  const visit = history.state?.outpostEntry, hash = location.hash;
  const current = () => root.isConnected && hash === location.hash && visit === history.state?.outpostEntry;
  let guide, timer, busy = false;

  function clear() {
    if (error.parentElement !== root) root.insertBefore(error, notice);
    error.textContent = notice.textContent = '';
    const old = find('[data-reported]');
    if (old) {
      old.removeAttribute('data-reported');
      old.removeAttribute('aria-invalid');
      old.setAttribute('aria-describedby', old.getAttribute('aria-describedby').replace('rled-error ', ''));
    }
  }

  function fail(reason, control) {
    clear();
    error.textContent = reason;
    if (control) {
      control.closest('.field').append(error);
      if (!control.hasAttribute('aria-invalid')) control.dataset.reported = '';
      control.setAttribute('aria-invalid','true');
      if (control.hasAttribute('data-reported'))
        control.setAttribute('aria-describedby','rled-error ' + control.getAttribute('aria-describedby'));
    }
    (control || error).focus();
  }

  function filter() {
    const sheet = work && currentSheet();
    if (!sheet) return;
    const query = sheet.query?.trim().toLowerCase() || '';
    let visible = 0;
    for (const button of page.querySelectorAll('[data-row]')) {
      const row = sheet.rows[Number(button.dataset.row)];
      const text = [row.key, row.title, row.entry?.capability, row.contract?.method].join(' ').toLowerCase();
      button.parentElement.hidden = !text.includes(query);
      if (!button.parentElement.hidden) visible++;
    }
    find('[data-none]').hidden = visible > 0;
  }

  function draw(focus = true) {
    clear();
    page.innerHTML = workspace(ctx);
    filter();
    const active = find('[data-row][aria-current]');
    if (active) {
      const list = active.closest('ol');
      const row = active.getBoundingClientRect(), viewport = list.getBoundingClientRect();
      if (row.bottom > viewport.bottom) list.scrollTop = row.bottom - viewport.bottom + 6;
    }
    if (focus) find(focus === 'stage' ? '[data-role][aria-pressed="true"]' : '#rled-title')?.focus();
  }

  function refresh(sheet) {
    protect();
    find(`[data-summary="${sheet.role}"]`).textContent = status(sheet);
    find('[data-do="remaining"]').hidden = !progress(sheet.rows).left;
    const index = sheet.active;
    find(`[data-row="${index}"] small`).textContent = rowStatus(sheet.rows[index]);
  }

  function locate(sheet, i, cell) {
    sheet.active = i;
    sheet.query = '';
    work.role = sheet.role;
    draw(false);
    const row = sheet.rows[i];
    const action = cell.error || `Enter ${cell.title.toLowerCase()}.`;
    fail(`${row.key || row.title} · ${action}`, find('#' + controlID(cell)));
  }

  function blocked(sheet, draft = false, advance = false) {
    for (let n = 0; n < sheet.rows.length; n++) {
      const i = advance ? (sheet.active + n + 1) % sheet.rows.length : n;
      const cell = editable(sheet.rows[i]).find(c => c.error || (!draft && missing(c)));
      if (!cell) continue;
      locate(sheet, i, cell);
      return true;
    }
    return false;
  }

  // Async work returns a synchronous commit. Navigation or a failed check
  // leaves the previous documents and any in-progress text untouched.
  async function run(message, prepare, recovery = fail) {
    if (!current() || busy) return;
    clear();
    notice.textContent = message;
    busy = body.disabled = true;
    body.setAttribute('aria-busy','true');
    let commit;
    try { commit = await prepare(); }
    catch (cause) { commit = () => recovery(cause.message); }
    finally {
      busy = body.disabled = false;
      body.removeAttribute('aria-busy');
      notice.textContent = '';
    }
    if (current()) commit?.();
  }

  function start() {
    if (available) return draw(false);
    const retry = !!find('[data-do="retry"]');
    guide = new AbortController();
    timer = setTimeout(() => guide.abort(), 20000);
    run('Loading installed definitions…', async () => {
      try {
        const loaded = await loadGuide(guide.signal);
        return () => { available = loaded; draw(retry); };
      } finally { clearTimeout(timer); }
    }, () => {
      page.innerHTML = '<button type="button" data-do="retry" class="btn">Try again</button>';
      fail('Could not load the installed types. Check your local Outpost build and try again.');
    });
  }

  function confirmChange(message, unsaved) {
    return window.confirm(message + (unsaved ? ' Unsaved edits will be lost. Cancel to download a copy first.' : ''));
  }

  function replace(next) {
    if (work && !confirmChange('Clear the current projects, bindings and policy from this tab?', pending())) return;
    work = next;
    protect();
    draw(next ? 'stage' : true);
    if (next) notice.textContent = 'Projects loaded. Complete the maintainer values here or open the matching bindings file.';
  }

  function bindings(data) {
    const sheet = makeSheet(work.set, 'maintainer', maintenanceDraft(work.set, data));
    return () => {
      if ((work.maintainer.dirty || work.operator) && !confirmChange('Replace the bindings and clear any open policy?', pending())) return;
      work.maintainer = sheet;
      work.operator = null;
      work.role = 'maintainer';
      protect();
      draw('stage');
      notice.textContent = 'Bindings opened. Complete any unfinished fields before continuing to policy.';
    };
  }

  async function policy(data) {
    const doc = await policyDraft(work.set, work.maintainer.doc, data);
    const conflict = [...work.set.entries].some(([key,{ entry }]) => entry.capability === 'galaxy.assets/1' &&
      [...mirrors].some(([name, header]) => doc.entries[key][name] !== null && doc.entries[key][name] !== doc[header]));
    const sheet = makeSheet(work.set, 'operator', doc);
    return () => {
      if (conflict && !confirmChange('Required file identifiers differ from the policy header. Replace them with the header values, including any blanks?', false)) return;
      if (work.operator?.dirty && !confirmChange('Replace the current policy?', true)) return;
      sheet.dirty = conflict;
      work.operator = sheet;
      work.role = 'operator';
      protect();
      draw(data ? 'stage' : true);
      if (data) notice.textContent = `Unsigned policy opened for sequence ${doc.sequence}.`;
    };
  }

  function open(input) {
    const files = Array.from(input.files || []);
    input.value = '';
    if (!files.length) return;
    run('Reading local files…', async () => {
      if (input.dataset.file === 'projects') {
        const next = await projects(files);
        return () => replace(next);
      }
      const data = await readLocal(files[0]);
      if (!current()) return;
      return input.dataset.file === 'maintainer' ? bindings(data) : policy(data);
    }, reason => fail(reason + ' The current workspace was kept.'));
  }

  function download(sheet, draft) {
    if (blocked(sheet, draft)) return;
    const role = sheet.role;
    const name = fileName[role] + (draft ? '.draft.json' : '.json');
    run('Checking the document…', async () => {
      const { set, maintainer } = work;
      const checked = role === 'maintainer' ?
        (draft ? maintenanceDraft(set, sheet.doc) : checkBindings(set, sheet.doc)) :
        await (draft ? policyDraft(set, maintainer.doc, sheet.doc) : checkPolicy(set, maintainer.doc, sheet.doc));
      if (encoder.encode(JSON.stringify(checked)).length > maxFile)
        throw new Error('This document exceeds 2 MiB. Reduce the number of entries and prepare fresh bindings.');
      return () => {
        try { ctx.save(name, checked); }
        catch { return fail('The browser could not start the download. Check its download settings. Your edits remain here.'); }
        sheet.dirty = false;
        refresh(sheet);
        notice.textContent = `Download requested for ${name}. ` + (draft ?
          'Reopen this draft with the same inputs to finish the review.' :
          role === 'maintainer' ? 'Confirm the file saved, then use these exact bindings to prepare the policy.' :
            'Confirm the file saved. Continue with CLI source, history and migration checks.');
        notice.focus();
      };
    }, reason => {
      const row = sheet.rows.findIndex(r => r.key && reason.includes(r.key + ' '));
      if (row >= 0) {
        sheet.active = row;
        sheet.query = '';
        draw(false);
      }
      fail(reason);
    });
  }

  function switchTo(role) {
    if (role === 'operator') {
      if (blocked(work.maintainer)) return;
      try { checkBindings(work.set, work.maintainer.doc); }
      catch (cause) { return fail(cause.message); }
    }
    work.role = role;
    draw('stage');
  }

  function edit(sheet, i, raw) {
    if (locked(sheet)) return;
    const cell = sheet.rows[sheet.active].cells[i];
    if (cell.fixed || cell.mirror || cell.raw === raw) return;
    clear();
    assign(cell, raw);
    if (sheet.role === 'operator' && sheet.active === 0) mirrorIdentity(sheet);
    sheet.dirty = true;
    refresh(sheet);
    const key = '#' + controlID(cell);
    const input = find(key);
    if (cell.error) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    const note = find(key + '-note');
    note.classList.toggle('rled-bad', !!cell.error);
    note.textContent = cellNote(cell);
    find(`[data-empty="${i}"]`)?.setAttribute('aria-pressed', String(raw === ''));
  }

  function listButton(sheet, button) {
    const { add, option, empty } = button.dataset;
    const index = Number(add ?? empty);
    const cell = sheet.rows[sheet.active].cells[index];
    const input = find('#' + controlID(cell));
    let raw;
    if (empty !== undefined) {
      if (cell.raw && !confirmChange('Clear the entered values and use an empty list?', false)) return;
      raw = cell.raw === '' ? null : '';
    } else {
      const rows = cell.raw ? cell.raw.split('\n') : [];
      if (rows.at(-1) === '') rows.pop();
      if (cell.spec.unique && rows.includes(option)) return fail('This option is already in the list.', input);
      if (rows.length >= cell.spec.max) return fail('The list is full. Remove a line before adding another.', input);
      raw = [...rows, option].join('\n');
    }
    input.value = raw ?? '';
    edit(sheet, index, raw);
    input.focus();
  }

  function act(event) {
    const button = event.target.closest('button');
    if (!button || busy || !current()) return;
    const { pick, role, row, step, add, empty, do:action } = button.dataset;
    if (action === 'retry') return start();
    if (pick) return find(`[data-file="${pick}"]`).click();
    if (!work) return;
    if (action === 'clear') return replace(null);
    if (role) return switchTo(role);
    if (action === 'first') return run('Preparing a first policy…', () => policy());
    const sheet = currentSheet();
    if (action === 'unlock') {
      if (!confirmChange('Clear the open policy to edit bindings? Create or reopen a matching policy after your changes.', work.operator.dirty)) return;
      work.operator = null;
      protect();
      return draw('stage');
    }
    if (action === 'remaining') return blocked(sheet, false, true);
    if (action === 'draft' || action === 'export') return download(sheet, action === 'draft');
    if (add !== undefined || empty !== undefined) return listButton(sheet, button);
    if (row !== undefined || step !== undefined) {
      sheet.active = row === undefined ? sheet.active + Number(step) : Number(row);
      if (step) sheet.query = '';
      draw();
    }
  }

  body.addEventListener('click', act);
  body.addEventListener('change', event => {
    if (current() && !busy && event.target.dataset.file) open(event.target);
  });
  body.addEventListener('input', event => {
    if (!current() || busy || !work) return;
    const input = event.target, sheet = currentSheet();
    if (input.id === 'rled-find') {
      sheet.query = input.value;
      filter();
    } else if (input.dataset.cell !== undefined) edit(sheet, Number(input.dataset.cell), input.value || null);
  });
  start();
  return () => { clearTimeout(timer); guide?.abort(); };
}
