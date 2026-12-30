import {
  TABLE_LIMITS as limits, asIntegerColumn, cellValue, checkTableBounds, compareTables,
  editedTableSize, parseType, readDtii, readTab, validateTable, writeDtii, writeTab
} from './table-format.mjs';

const rowsPerPage = 14, columnsPerPage = 8;
const number = n => n.toLocaleString('en-US');
const disabled = condition => condition ? ' disabled' : '';
const short = (text, max = 80) => text.length > max ? text.slice(0, max) + '…' : text;
const heading = (column, i) => column.name || 'Column ' + (i + 1);
const filename = name => String(name).split(/[\\/]/).pop().replace(/\.(tab|iff)$/i, '')
  .replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 80) || 'datatable';
const button = (action, label, off = false, cls = 'smallbtn soft') =>
  `<button type="button" class="${cls}" data-dt="${action}"${disabled(off)}>${label}</button>`;

// Documents are private to this tab. Keep a draft across in-app route changes.
let desk = null;
let loading = 0;
const dirty = () => desk && desk.table !== desk.saved;
function warnOnExit(event) {
  if (dirty()) {
    event.preventDefault();
    event.returnValue = true;
  }
}

function replace(table, name) {
  if (dirty() && !window.confirm('Discard the changes in the current data table?')) return false;
  desk = table ? {
    table, original: table, saved: table, name: filename(name), key: null, comparison: null,
    row: 0, column: 0, query: '', page: 0, undo: [], redo: [], group: '', review: false,
    size: checkTableBounds(table), changeOffset: 0
  } : null;
  loading++;
  window.removeEventListener('beforeunload', warnOnExit);
  if (desk) window.addEventListener('beforeunload', warnOnExit);
  return true;
}

/** Explicit in-memory transfer from another editor. Navigate only if this returns true.
 * @param {Uint8Array|ArrayBuffer} bytes @param {string} name */
export function offerDtii(bytes, name) {
  return replace(readDtii(bytes), name);
}

function snapshot() {
  const { table, key, row, column, size } = desk;
  return { table, key, row, column, size };
}

function edit(table, group = '', size = checkTableBounds(table)) {
  if (!group || desk.group !== group) {
    desk.undo.push(snapshot());
    if (desk.undo.length > 12) desk.undo.shift();
  }
  desk.group = group;
  desk.redo = [];
  desk.size = size;
  desk.table = table;
}

function history(which) {
  const entry = desk[which].pop();
  if (!entry) return;
  desk[which === 'undo' ? 'redo' : 'undo'].push(snapshot());
  Object.assign(desk, entry, { group: '', query: '', page: Math.floor(entry.row / rowsPerPage) });
}

function preservesSource(bytes) {
  // Compiling flattens default values and canonicalizes numbers and aliases.
  // Only clear the source guard if the same editable fields can be reopened.
  if (!desk.original.version || desk.original.version === 'tab') return false;
  try {
    const decoded = readDtii(bytes);
    const { columns, rows } = desk.table;
    return columns.length === decoded.columns.length && rows.length === decoded.rows.length &&
      columns.every(({ name, type, raw }, i) => name === decoded.columns[i].name &&
        type === decoded.columns[i].type && raw === decoded.columns[i].raw) &&
      rows.every((row, r) => row.every((value, c) => value === decoded.rows[r][c]));
  } catch { return false; }
}

function download(kind) {
  const options = { key: desk.key };
  const bytes = kind === 'tab' ? writeTab(desk.table, options) : writeDtii(desk.table, options);
  const name = filename(desk.name) + '.edited.' + kind;
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  try {
    anchor.click();
    if (kind === 'tab' || preservesSource(bytes)) desk.saved = desk.table;
    desk.group = '';
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  return name;
}

function introduction() {
  return `<div class="dtLanding">
    <section class="box dtOpen">
      <span class="eyebrow">SWG • DataTable</span>
      <h2>Open a table</h2>
      <p>Choose a tab-delimited source file or a compiled DTII table. Files stay in this browser tab.</p>
      <div class="actions">${button('open', 'Open .tab or .iff', false, 'btn primary')}
        ${button('paste', 'Paste source', false, 'btn')}</div>
      <small>Single-byte text · Up to 8 MiB</small>
    </section>
    <section class="box">
      <span class="eyebrow">From scratch</span>
      <h2>Define your columns</h2>
      <p>Choose a name, type and default for each field. Add your rows, check for duplicate keys and compile a local copy.</p>
      ${button('new', 'New table', false, 'btn')}
    </section>
  </div>`;
}

const guide = `<details class="box dtGuide">
  <summary>Column types and file rules</summary>
  <div class="dtGuideGrid">
    <div class="column"><strong>Values</strong>
      <p><code>i</code> signed integer · <code>f</code> 32-bit float · <code>s</code> string · <code>b</code> 0 or 1.
      A leading zero means octal for integers. Use <code>0x</code> for hexadecimal.</p>
      <p><code>c</code> comments stay in the source. <code>h</code> converts a source name to its normalized CRC.
      <code>p</code> takes packed <code>name|type|value|</code> groups.</p></div>
    <div class="column"><strong>Defaults and keys</strong>
      <p>Brackets set the value used by a blank field. Use <code>i[0]</code> for zero,
      <code>s[required]</code> for mandatory text or <code>i[unique]</code> for distinct integers.
      The comparison key is an additional local check.</p>
      <p><code>e(label=value)[label]</code> maps names to integers.
      <code>v(flag=position)[NONE]</code> uses bit positions 1–32. Enter flag names separated by commas.</p></div>
    <div class="column"><strong>File boundaries</strong>
      <p>Source uses Latin-1 bytes, column names on line one, types on line two and one record per line.
      Use plain text and keep fields free of tabs and newlines.</p>
      <p>Compiled files use DTII 0001. External <code>z</code> lookups need native tools.
      Downloads never change an installation, profile or server.</p></div>
  </div>
</details>`;

export function renderTable({ link, icon }) {
  return `<nav aria-label="Breadcrumb" class="crumb">${link('studio', 'Studio', 'lnk')}
      ${icon('next')} <strong>Data tables</strong></nav>
    <section class="opTable">
      <div class="pair dtLead">
        <div class="lead"><h1>Data tables</h1>
          <p>Edit SWG spreadsheets and inspect the values stored in compiled tables.</p></div>
        <div class="actions" data-file-actions${desk ? '' : ' hidden'}>
          ${button('new', 'New table')}${button('paste', 'Paste source')}
          ${button('open', icon('box') + ' Open file', false, 'btn')}
          ${button('close', 'Close')}
        </div>
      </div>
      <input type="file" data-file accept=".tab,.iff" hidden>
      <div data-paste class="box" hidden>
        <label class="field">Paste a complete .tab file
          <textarea rows="6" class="mono" spellcheck="false" autocomplete="off" maxlength="${limits.bytes}"></textarea>
        </label>
        <small>Include names and types on the first two lines. Use literal tabs between fields.</small>
        <div class="row">${button('use-paste', 'Open pasted table', false, 'smallbtn primary')}${button('cancel', 'Cancel')}</div>
      </div>
      <div data-alert role="alert" class="warn wrap"></div>
      <div data-desk>${desk ? '' : introduction()}</div>
      ${guide}
    </section>`;
}

function editor(esc) {
  const { table, name, review } = desk;
  const { columns, rows, version, notes = [] } = table;
  const origin = version === 'tab' ? 'TAB source' : version ? 'DTII ' + version : 'New table';
  return `<div class="stack">
    <section class="box dtFile" aria-label="Local document">
      <div class="pair full">
        <div class="row">
          <label class="field">Download name
            <input data-name value="${esc(name)}" maxlength="80" autocomplete="off" autocapitalize="off" spellcheck="false">
          </label>
          <span class="badge">${origin}</span>
          <small>${number(rows.length)} rows · ${columns.length} columns</small>
        </div>
        <div class="row">${button('undo', 'Undo', !desk.undo.length)}${button('redo', 'Redo', !desk.redo.length)}
          ${button('tab', 'Download .tab', true, 'btn')}${button('iff', 'Compile .iff', true, 'btn primary')}</div>
      </div>
      <div data-summary class="small" role="status"></div>
      ${notes.length ? `<div class="column">${notes.map(note => `<small>${esc(note)}</small>`).join('')}</div>` : ''}
    </section>
    <section class="box dtSheet" aria-label="Spreadsheet">
      <div class="pair full">
        <div class="row"><h2>Columns</h2>
          ${button('add-column', 'Add column', columns.length >= limits.columns, 'smallbtn')}</div>
        <div class="row">
          <label class="dtSelector">Edit column <select class="selector" data-column></select></label>
          <label class="dtSelector">Match rows by <select class="selector" data-key></select></label>
        </div>
      </div>
      <div class="dtSchema full">
        <label class="field">Name<input data-field="name" maxlength="${limits.name}" placeholder="Column name"
          autocomplete="off" autocapitalize="off" spellcheck="false"></label>
        <label class="field">Type and default<input data-field="type" maxlength="${limits.type}" list="dtTypes"
          autocomplete="off" autocapitalize="off" class="mono" spellcheck="false"></label>
        <datalist id="dtTypes">${['i','i[unique]','f','s','s[required]','b','h','p','c']
          .map(type => `<option value="${type}"></option>`).join('')}</datalist>
        <div class="row">${button('left', 'Move left')}${button('right', 'Move right')}${button('remove-column', 'Remove column')}</div>
      </div>
      <div class="row full">
        <small data-hint class="wrap"></small>${button('integer', 'Convert to integer')}
      </div>
      <div class="pair dtRule full">
        <div class="row"><h2>Rows</h2>
          ${button('add-row', 'Add row', rows.length >= limits.rows, 'smallbtn')}</div>
        <form data-find class="row" autocomplete="off">
          <label class="field"><input type="search" aria-label="Search row values" placeholder="Find a value"
            maxlength="100" spellcheck="false" value="${esc(desk.query)}"></label>
          <button class="smallbtn" type="submit">Find</button>${button('all', 'Show all', !desk.query)}
        </form>
      </div>
      <div data-grid class="full"></div>
      <div class="row full dtRowActions"><strong data-selected></strong>
        ${button('duplicate', 'Duplicate')}${button('up', 'Move up')}${button('down', 'Move down')}
        ${button('remove-row', 'Remove row')}
        <form class="row" data-go${rows.length ? '' : ' hidden'}>
          <label class="field"><input type="number" placeholder="Row" aria-label="Go to row number"
            min="1" max="${rows.length}" step="1" required></label>
          <button class="smallbtn" type="submit">Go to row</button>
        </form>
      </div>
      <small data-preview class="wrap"></small>
    </section>
    <section class="box dtReport">
      <div class="pair full">
        <h2>Review</h2>
        <div class="row">${button('original', 'Use original', !desk.comparison)}${button('compare', 'Compare file', false, 'smallbtn')}</div>
      </div>
      <div data-issues class="full"></div>
      <details data-review class="full"${review ? ' open' : ''}>
        <summary>Changes from ${desk.comparison ? esc(desk.comparison.name) : 'the original'}</summary>
        <div data-changes></div>
      </details>
    </section>
  </div>`;
}

function selectorHTML(esc) {
  return desk.table.columns.map((column, c) =>
    `<option value="${c}">${c + 1} · ${esc(short(heading(column, c), 36))}</option>`).join('');
}

function hint(column) {
  if (column.raw === 'crc') return 'These are signed CRCs. Keep them for IFF or convert the column to i to export numbers in .tab.';
  if (column.raw === 'external') return 'These are stored numbers. Conversion removes the external lookup and its default.';
  try {
    const type = parseType(column.type);
    if (type.kind === 'c') return 'Comment column. Only the .tab download includes these values.';
    if (type.kind === 'z') return 'External lookup. Use the referenced table and native tools.';
    const constraint = type.unique ? 'Required and unique' : type.required ? 'Required' :
      type.fallback ? 'Blank uses ' + short(type.fallback) : 'Blank uses an empty string';
    const labels = type.labels.size ? ' · ' + short([...type.labels.keys()].join(', '), 140) : '';
    return constraint + labels;
  } catch (error) { return error.message; }
}

function grid(esc, matching) {
  const { table, page, column, query } = desk;
  const from = page * rowsPerPage, to = Math.min(from + rowsPerPage, matching.length);
  const first = Math.floor(column / columnsPerPage) * columnsPerPage;
  const columns = table.columns.slice(first, first + columnsPerPage);
  const head = columns.map((col, i) => {
    const c = first + i;
    return `<th scope="col"><button type="button" data-head="${c}" aria-pressed="${column === c}">
      <span>${esc(heading(col, c))}</span><code>${esc(col.type)}</code></button></th>`;
  }).join('');
  const body = matching.slice(from, to).map(r => `<tr data-line="${r}">
    <th scope="row"><button type="button" data-row="${r}" aria-label="Select row ${r + 1}">${r + 1}</button></th>
    ${columns.map((col, i) => {
      const c = first + i;
      return `<td><input type="text" data-cell="${c}" data-index="${r}" aria-label="Row ${r + 1}, column ${c + 1}"
        maxlength="${limits.cell}" autocomplete="off" autocapitalize="off" spellcheck="false"
        value="${esc(table.rows[r][c])}"></td>`;
    }).join('')}</tr>`).join('');
  return `<div class="dtViewport" role="region" aria-label="Editable table" tabindex="0">
    <table><thead><tr><th scope="col">Row</th>${head}</tr></thead><tbody>${body}</tbody></table>
    ${body ? '' : `<p class="dtEmpty">${query ? 'No matching rows. Try another value.' : 'Add a row to enter your first record.'}</p>`}
    </div>
    <div class="pair dtPager">
      <div class="row">${button('prev', 'Previous rows', !page)}
        <small>${matching.length ? number(from + 1) + '–' + number(to) + ' of ' : ''}${number(matching.length)}${query ? ' matches' : ' rows'}</small>
        ${button('next', 'Next rows', to >= matching.length)}</div>
      ${table.columns.length <= columnsPerPage ? '' : `<div class="row">
        ${button('before', 'Previous columns', first === 0)}
        <small>${first + 1}–${first + columns.length} of ${table.columns.length}</small>
        ${button('after', 'Next columns', first + columns.length >= table.columns.length)}</div>`}
    </div>`;
}

function rowAction(action) {
  const { table, row } = desk;
  const rows = table.rows.slice();
  let target = row;
  if (action === 'add-row') {
    target = rows.length;
    rows.push(table.columns.map(() => ''));
  } else if (action === 'duplicate') {
    target++;
    rows.splice(target, 0, rows[row].slice());
  } else if (action === 'remove-row') {
    rows.splice(row, 1);
    target = Math.max(0, Math.min(row, rows.length - 1));
  } else {
    target += action === 'up' ? -1 : 1;
    [rows[row], rows[target]] = [rows[target], rows[row]];
  }
  edit({ ...table, rows });
  Object.assign(desk, { row: target, query: '', page: Math.floor(target / rowsPerPage) });
}

function columnAction(action) {
  const { table, column, key } = desk;
  if (action === 'integer') {
    const message = table.columns[column].raw === 'external'
      ? 'Keep the signed numbers and remove the external lookup and its default?'
      : 'Keep the signed CRCs and change this column to integer storage in the source?';
    if (window.confirm(message)) edit(asIntegerColumn(table, column));
    return;
  }
  const target = action === 'add-column' ? table.columns.length :
    action === 'remove-column' ? Math.min(column, table.columns.length - 2) : column + (action === 'left' ? -1 : 1);
  function change(list, value) {
    const copy = list.slice();
    if (action === 'add-column') copy.push(value);
    else if (action === 'remove-column') copy.splice(column, 1);
    else [copy[target], copy[column]] = [copy[column], copy[target]];
    return copy;
  }
  const columns = change(table.columns, { name: '', type: 's' });
  const rows = table.rows.map(row => change(row, ''));
  edit({ ...table, columns, rows });
  const nextKey = key === null ? -1 : columns.indexOf(table.columns[key]);
  desk.key = nextKey < 0 ? null : nextKey;
  desk.column = target;
}

function location(item, esc) {
  const { row, column } = item;
  const label = [
    row === undefined ? '' : 'Row ' + (row + 1),
    column === undefined ? '' : short(heading(desk.table.columns[column], column), 36)
  ].filter(Boolean).join(' · ');
  return label ? `<button type="button" class="dtJump" data-jump data-r="${row ?? ''}" data-c="${column ?? ''}">${esc(label)}</button>` : '';
}

function showChanges(esc) {
  let report;
  try {
    const compare = () => compareTables(desk.comparison?.table ?? desk.original, desk.table,
      { key: desk.key, offset: desk.changeOffset });
    report = compare();
    if (desk.changeOffset && !report.changes.length) {
      desk.changeOffset = Math.floor(Math.max(report.count - 1, 0) / limits.changes) * limits.changes;
      if (report.count) report = compare();
    }
  } catch (error) {
    return `<p class="warn">${esc(error.message)}</p>`;
  }
  if (!report.count) return '<p>No differences in the names, types or source fields.</p>';
  const start = desk.changeOffset;
  const last = Math.floor((report.count - 1) / limits.changes) * limits.changes;
  const pager = (to, label) => `<button type="button" class="smallbtn soft" data-changes-to="${to}"${disabled(to < 0 || to > last || to === start)}>${label}</button>`;
  const description = report.count > report.changes.length ?
    `Showing ${number(start + 1)}–${number(start + report.changes.length)} of ${number(report.count)} changes.` :
    `${report.count} change${report.count === 1 ? '' : 's'}.`;
  const value = text => text === null ? '—' : text === '' ? '(empty)' : esc(String(text));
  return `<p tabindex="-1" data-changes-summary>${description} Columns match by name. Rows match by ${desk.key === null ? 'position' : 'stored key'}.</p>
    ${last ? `<div class="row dtPager" role="group" aria-label="Change pages">
      ${pager(0, 'First')}${pager(start - limits.changes, 'Previous')}
      ${pager(start + limits.changes, 'Next')}${pager(last, 'Last')}</div>` : ''}
    <ol class="dtList">${report.changes.map(change => `<li>
      <span>${change.kind} ${location(change, esc)}</span>
      <div class="dtValues"><code>${value(change.from)}</code><span aria-label="to">→</span><code>${value(change.to)}</code></div>
    </li>`).join('')}</ol>`;
}

export function bindTable(ctx) {
  const host = ctx.root.querySelector('.opTable');
  if (!host) return;
  const { esc } = ctx;
  const find = selector => host.querySelector(selector);
  const all = selector => host.querySelectorAll(selector);
  const action = id => find(`[data-dt="${id}"]`);
  const alert = message => { find('[data-alert]').textContent = message; };
  const cell = (r, c) => find(`[data-index="${r}"][data-cell="${c}"]`);
  const field = name => find(`[data-field="${name}"]`);
  let matching = [], timer, fileTarget;

  function preview() {
    const { table, column, row } = desk;
    const label = find('[data-preview]');
    label.hidden = !matching.length;
    if (label.hidden) return;
    try {
      const col = table.columns[column], spec = parseType(col.type);
      const value = cellValue(spec, table.rows[row][column], col.raw);
      const stored = typeof value === 'string' ? JSON.stringify(short(value, 128)) :
        Object.is(value, -0) ? '-0' : String(value);
      label.textContent = spec.kind === 'c' ? 'Source comment. This field is omitted from IFF.' :
        short(heading(col, column)) + ' · Stored ' + spec.storage + ' · ' + stored;
    } catch (error) { label.textContent = error.message; }
  }

  function refreshSelectors() {
    const options = selectorHTML(esc);
    find('[data-key]').innerHTML = '<option value="">Row position</option>' + options;
    find('[data-key]').value = desk.key ?? '';
    find('[data-column]').innerHTML = options;
    find('[data-column]').value = desk.column;
  }

  function select() {
    const { row, column, table } = desk, col = table.columns[column];
    field('name').value = col.name;
    field('type').value = col.type;
    field('type').disabled = !!col.raw;
    find('[data-column]').value = column;
    action('integer').hidden = !col.raw;
    find('[data-hint]').textContent = hint(col);
    action('left').disabled = column === 0;
    action('right').disabled = column === table.columns.length - 1;
    action('remove-column').disabled = table.columns.length === 1;
    const selected = !!matching.length;
    find('[data-selected]').textContent = selected ? 'Row ' + number(row + 1) : 'No row selected';
    action('up').disabled = !selected || !row;
    action('down').disabled = !selected || row === table.rows.length - 1;
    action('duplicate').disabled = !selected || table.rows.length === limits.rows;
    action('remove-row').disabled = !selected;
    for (const el of all('[data-head]')) el.setAttribute('aria-pressed', String(+el.dataset.head === column));
    for (const el of all('[data-row]')) el.setAttribute('aria-pressed', String(+el.dataset.row === row));
    preview();
  }

  function audit() {
    clearTimeout(timer);
    if (!host.isConnected || !desk || !find('[data-summary]')) return;
    const result = validateTable(desk.table, { key: desk.key });
    action('tab').disabled = !result.tabReady;
    action('iff').disabled = !result.iffReady;
    const info = [
      result.tabReady ? '.tab · ' + number(result.tabBytes) + ' B' : '.tab blocked',
      result.iffReady ? '.iff · ' + number(result.iffBytes) + ' B' : '.iff blocked',
      result.comments ? 'Comment columns omitted from IFF · ' + result.comments : '',
      dirty() ? 'Source changes in this tab' : ''
    ].filter(Boolean).join('   /   ');
    const issueCount = result.count + (result.truncated ? '+' : '') + (result.count === 1 ? ' issue' : ' issues');
    find('[data-summary]').innerHTML = `${result.count ? button('issues', issueCount, false, 'dtJump') :
      '<span class="positive">Ready to export</span>'} <span>${info}</span>`;
    find('[data-issues]').innerHTML = result.count ? `<ol class="dtList">${result.issues.map(issue =>
      `<li><span>${location(issue, esc)} ${issue.target === 'both' ? '' : `<span class="badge">.${issue.target}</span>`}</span>
        <span>${esc(issue.message)}</span></li>`).join('')}</ol>` :
      '<p class="positive">Names, types, defaults and row values passed the local checks.</p>';
    for (const el of all('[aria-invalid]')) el.removeAttribute('aria-invalid');
    for (const issue of result.issues) {
      if (issue.column === undefined) continue;
      const target = issue.row === undefined ? find(`[data-head="${issue.column}"]`) : cell(issue.row, issue.column);
      target?.setAttribute('aria-invalid', 'true');
    }
    if (desk.review) find('[data-changes]').innerHTML = showChanges(esc);
  }

  function paint() {
    clearTimeout(timer);
    find('[data-file-actions]').hidden = !desk;
    find('[data-desk]').innerHTML = desk ? editor(esc) : introduction();
    if (!desk) return;
    refreshGrid();
  }

  function refreshGrid() {
    const query = desk.query.toLowerCase();
    matching = [];
    desk.table.rows.forEach((row, index) => {
      if (!query || row.some(value => value.toLowerCase().includes(query))) matching.push(index);
    });
    desk.page = Math.max(0, Math.min(desk.page, Math.ceil(matching.length / rowsPerPage) - 1));
    const first = desk.page * rowsPerPage;
    if (!matching.slice(first, first + rowsPerPage).includes(desk.row)) desk.row = matching[first] ?? 0;
    find('[data-grid]').innerHTML = grid(esc, matching);
    refreshSelectors();
    select();
    audit();
  }

  function hidePaste() {
    find('[data-paste]').hidden = true;
    find('textarea').value = '';
  }

  function goTo(target) {
    if (target.dataset.c !== '') desk.column = +target.dataset.c;
    const row = target.dataset.r === '' ? null : +target.dataset.r;
    if (row !== null) {
      desk.query = '';
      desk.row = row;
      desk.page = Math.floor(row / rowsPerPage);
    }
    paint();
    const focus = row === null ? field('name') : cell(row, desk.column);
    focus?.focus();
  }

  async function openFile(file, destination) {
    if (!file) return;
    const request = ++loading;
    if (file.size > limits.bytes) throw new Error('Choose a table of 8 MiB or less.');
    if (!/\.(tab|iff)$/i.test(file.name)) throw new Error('Choose a .tab or .iff file.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!host.isConnected || request !== loading) return;
    const table = /\.iff$/i.test(file.name) ? readDtii(bytes) : readTab(bytes);
    if (destination === 'compare' && desk) {
      desk.changeOffset = 0;
      desk.comparison = { table, name: filename(file.name) + file.name.slice(-4) };
      desk.review = true;
    } else if (!replace(table, file.name)) return;
    alert('');
    hidePaste();
    paint();
    if (destination === 'compare') find('[data-review]')?.scrollIntoView({ block: 'nearest' });
  }

  function editInput(input) {
    const { table, column } = desk;
    let previous;
    try {
      if (input.hasAttribute('data-cell')) {
        const r = +input.dataset.index, c = +input.dataset.cell;
        previous = table.rows[r][c];
        const size = editedTableSize(desk.size, previous, input.value, limits.cell);
        const group = 'cell-' + r + '-' + c;
        if (desk.group === group) {
          // This row was detached from the undo snapshot on the first key.
          table.rows[r][c] = input.value;
          desk.size = size;
        } else {
          const rows = table.rows.slice();
          rows[r] = rows[r].slice();
          rows[r][c] = input.value;
          edit({ ...table, rows }, group, size);
        }
      } else {
        const columns = table.columns.slice(), key = input.dataset.field;
        previous = columns[column][key];
        columns[column] = { ...columns[column], [key]: input.value };
        const size = editedTableSize(desk.size, previous, input.value, limits[key]);
        edit({ ...table, columns }, key + '-' + column, size);
        const head = find(`[data-head="${column}"]`);
        head.querySelector('span').textContent = heading(columns[column], column);
        head.querySelector('code').textContent = columns[column].type;
        find('[data-hint]').textContent = hint(columns[column]);
        refreshSelectors();
      }
    } catch (error) {
      input.value = previous;
      throw error;
    }
    action('undo').disabled = false;
    action('redo').disabled = true;
    preview();
    clearTimeout(timer);
    timer = setTimeout(audit, 160);
  }

  host.addEventListener('focusin', event => {
    if (event.target.matches('[data-cell]')) {
      desk.row = +event.target.dataset.index;
      desk.column = +event.target.dataset.cell;
      select();
    }
  });
  host.addEventListener('focusout', event => {
    if (!desk) return;
    desk.group = '';
    if (!desk.query || !event.target.matches('[data-cell]')) return;
    const row = +event.target.dataset.index, query = desk.query.toLowerCase();
    if (desk.table.rows[row]?.some(value => value.toLowerCase().includes(query))) return;
    const activeDesk = desk;
    // Let the browser complete a move to the next cell before refreshing the
    // filtered rows. Keep focus, caret and horizontal scroll when possible.
    requestAnimationFrame(() => {
      if (!host.isConnected || desk !== activeDesk || desk.query.toLowerCase() !== query || !matching.includes(row)) return;
      const gridBox = find('[data-grid]');
      const focused = document.activeElement;
      const inGrid = gridBox.contains(focused);
      const caret = focused?.selectionStart;
      const left = gridBox.querySelector('.dtViewport')?.scrollLeft ?? 0;
      refreshGrid();
      gridBox.querySelector('.dtViewport').scrollLeft = left;
      if (!inGrid) return;
      const next = cell(desk.row, desk.column) || find('[data-find] input');
      next.focus({ preventScroll: true });
      if (caret != null && next.hasAttribute('data-cell')) next.setSelectionRange(caret, caret);
    });
  });
  host.addEventListener('paste', event => {
    const input = event.target;
    if (!input.matches('[data-field],[data-cell],[data-paste] textarea')) return;
    const text = event.clipboardData?.getData('text/plain');
    if (!text) return;
    if ((input.tagName === 'INPUT' && /[\t\n\r]/.test(text)) ||
        input.value.length + text.length - (input.selectionEnd - input.selectionStart) > input.maxLength) {
      event.preventDefault();
      alert('Paste one field within its length limit, or use Paste source for a complete table.');
    }
  });
  host.addEventListener('input', event => {
    const input = event.target;
    if (!desk) return;
    if (input.matches('[data-name]')) desk.name = input.value;
    if (input.matches('[data-cell],[data-field]')) {
      try { alert(''); editInput(input); }
      catch (error) { alert(error.message); }
    }
  });
  host.addEventListener('submit', event => {
    if (event.target.matches('[data-go]')) {
      event.preventDefault();
      desk.row = event.target.querySelector('input').valueAsNumber - 1;
      desk.query = '';
      desk.page = Math.floor(desk.row / rowsPerPage);
      paint();
      cell(desk.row, desk.column)?.focus();
      return;
    }
    if (!event.target.matches('[data-find]')) return;
    event.preventDefault();
    desk.query = event.target.querySelector('input').value;
    desk.page = 0;
    paint();
    find('[data-find] input').focus();
  });
  host.addEventListener('toggle', event => {
    if (!event.target.matches('[data-review]') || !event.target.isConnected) return;
    desk.review = event.target.open;
    if (desk.review) find('[data-changes]').innerHTML = showChanges(esc);
  }, true);
  host.addEventListener('change', event => {
    const input = event.target;
    if (input.matches('[data-file]')) {
      const file = input.files[0];
      input.value = '';
      openFile(file, fileTarget).catch(error => alert(error.message));
    } else if (input.matches('[data-column]')) {
      desk.column = +input.value;
      paint();
      field('name').focus();
    } else if (input.matches('[data-key]')) {
      desk.key = input.value === '' ? null : +input.value;
      desk.changeOffset = 0;
      audit();
    }
  });
  host.addEventListener('click', event => {
    const target = event.target.closest('button');
    if (!target || target.disabled) return;
    alert('');
    try {
      if (target.hasAttribute('data-changes-to')) {
        desk.changeOffset = Number(target.dataset.changesTo);
        find('[data-changes]').innerHTML = showChanges(esc);
        find('[data-changes-summary]')?.focus();
        return;
      }
      if (target.hasAttribute('data-jump')) return goTo(target);
      if (target.hasAttribute('data-head')) {
        desk.column = +target.dataset.head;
        select();
        field('name').focus();
        return;
      }
      if (target.hasAttribute('data-row')) {
        desk.row = +target.dataset.row;
        select();
        return;
      }
      const id = target.dataset.dt;
      if (!id) return;
      switch (id) {
        case 'open': case 'compare':
          fileTarget = id;
          find('[data-file]').click();
          return;
        case 'paste':
          find('[data-paste]').hidden = false;
          find('textarea').focus();
          return;
        case 'cancel': hidePaste(); return;
        case 'use-paste':
          if (!replace(readTab(find('textarea').value), 'datatable')) return;
          desk.saved = null;
          hidePaste();
          break;
        case 'new':
          if (!replace({ columns: [{ name: '', type: 's' }], rows: [] }, 'datatable')) return;
          desk.original = { columns: [], rows: [] };
          hidePaste();
          break;
        case 'close':
          if (!replace(null)) return;
          hidePaste();
          break;
        case 'original': desk.comparison = null; desk.changeOffset = 0; desk.review = true; break;
        case 'undo': case 'redo': history(id); break;
        case 'tab': case 'iff':
          ctx.notify('Download requested for ' + download(id));
          if (id === 'iff' && dirty()) alert('The compiled file cannot preserve all editable fields. Download the .tab source to keep your edits.');
          audit();
          return;
        case 'issues': find('[data-issues]').scrollIntoView({ block: 'nearest' }); return;
        case 'all': desk.query = ''; desk.page = 0; break;
        case 'prev': desk.page--; break;
        case 'next': desk.page++; break;
        case 'before': desk.column -= columnsPerPage; break;
        case 'after': desk.column = Math.min(desk.column + columnsPerPage, desk.table.columns.length - 1); break;
        case 'left': case 'right': case 'remove-column': case 'add-column': case 'integer':
          columnAction(id);
          break;
        case 'up': case 'down': case 'add-row': case 'remove-row': case 'duplicate':
          rowAction(id);
          break;
        default: return;
      }
      paint();
      if (id === 'new' || id === 'add-column') field('name').focus();
      if (id === 'add-row' || id === 'duplicate') cell(desk.row, desk.column)?.focus();
    } catch (error) { alert(error.message); }
  });
  paint();
}
