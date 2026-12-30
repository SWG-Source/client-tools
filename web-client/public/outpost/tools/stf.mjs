import {
  STF_LIMITS, createStf, readStf, writeStf, validateStf, editStf,
  diffStf, stringCrc, readExchange, writeExchange
} from './stf-format.mjs';

const pageSize = 24;
const labels = { added: 'Added', changed: 'Changed', removed: 'Removed' };
const tone = { added: 'green', changed: 'yellow', removed: 'red' };
const hex = value => '0x' + value.toString(16).toUpperCase().padStart(8, '0');
const quantity = n => n.toLocaleString('en-US');
const count = n => `${quantity(n)} string${n === 1 ? '' : 's'}`;

function openDocument(table, name) {
  return {
    table, original: table, exported: table, modified: false, name, reference: null, history: [],
    selected: table.entries[0]?.id ?? null, draft: null, query: '', filter: 'all', page: 0
  };
}

// Keep edits intact across JAFFM Outpost route changes without persisting files.
let doc = openDocument(createStf(), 'strings');
const unsaved = () => doc.draft !== null || doc.modified;
function warnOnExit(event) {
  if (unsaved()) {
    event.preventDefault();
    event.returnValue = true;
  }
}

export function renderStf({ link, icon }) {
  return `<nav aria-label="Breadcrumb" class="crumb">${link('tools', 'Creator tools', 'lnk')}
      ${icon('next')} <strong>Strings</strong></nav>
    <section class="opStf">
      <div class="pair stfLead">
        <div class="lead">
          <h1>Strings</h1>
          <p>Write dialog, item names and translations in an SWG string table.</p>
        </div>
        <div class="actions">
          <button type="button" class="btn soft" data-action="new">New table</button>
          <button type="button" class="btn" data-action="open">${icon('box')} Open file</button>
          <input type="file" data-file accept=".stf,.tsv,.json" hidden>
        </div>
      </div>
      <section class="box stfFiles" aria-label="String table files">
        <div class="pair full">
          <div class="row stfName">
            <label class="field">Table name
              <input type="text" data-name maxlength="96" autocomplete="off" spellcheck="false" autocapitalize="none" aria-describedby="stf-name-hint">
              <small class="warn" id="stf-name-hint" data-name-hint role="status" hidden></small>
            </label>
            <span class="mono">.stf</span>
            <small data-summary></small>
          </div>
          <div class="row">
            <button type="button" class="smallbtn soft" data-action="undo">Undo</button>
            <button type="button" class="smallbtn" data-action="compare">Compare file</button>
            <button type="button" class="btn primary" data-action="stf">${icon('download')} Download STF</button>
          </div>
        </div>
        <details>
          <summary>Exchange translations with TSV or JSON</summary>
          <p>Download the full table. Fill in <code>translation</code> for each string you want to change.
            Keep the source columns intact. Blank translations leave the text alone.</p>
          <div class="actions">
            <button type="button" class="smallbtn" data-action="tsv">Download TSV</button>
            <button type="button" class="smallbtn" data-action="json">Download JSON</button>
            <button type="button" class="smallbtn" data-action="translations">Import translations</button>
          </div>
          <p>Use UTF-8 and keep all columns as text. In TSV use <code>\\n</code> for a line break,
            <code>\\t</code> for a tab and <code>\\\\</code> for a literal backslash. Import checks the original
            ID, key, text and source CRC before you accept any translations.</p>
        </details>
      </section>
      <div class="stfNotice small" role="status" aria-live="polite" data-message></div>
      <div class="stfColumns">
        <section class="box stfResults" aria-label="Find strings">
          <div class="pair full">
            <h2>Entries</h2>
            <button type="button" class="smallbtn" data-action="add">+ New string</button>
          </div>
          <div class="row full stfFind">
            <label class="field">Find by ID, key or text
              <input type="search" data-query autocomplete="off" spellcheck="false" maxlength="256">
            </label>
            <label class="field">Show
              <select data-filter>
                <option value="all">All strings</option><option value="diff">Differences</option>
                <option value="added">Added</option><option value="changed">Changed</option>
                <option value="removed">Removed</option>
              </select>
            </label>
          </div>
          <div data-baseline class="stfBaseline full"></div>
          <div class="full stfRows" data-rows></div>
          <div class="pair full stfPages">
            <small aria-live="polite" data-range></small>
            <div class="row">
              <button type="button" class="smallbtn soft" data-action="prev">Previous</button>
              <button type="button" class="smallbtn soft" data-action="next">Next</button>
            </div>
          </div>
        </section>
        <section class="box stfDetail" aria-label="String editor" data-editor></section>
      </div>
      <small class="stfPrivacy">Open an unpacked STF v1 up to 16 MiB or a JAFFM Outpost translation sheet up to 48 MiB.
        Files stay in this tab. Download your work before reloading.
        An STF belongs under <code>string/&lt;locale&gt;/</code> in your project. This editor never installs files.</small>
    </section>`;
}

function validateTableName(name) {
  if (!/^[a-zA-Z0-9_+-][a-zA-Z0-9_.+-]{0,95}$/.test(name) || name.endsWith('.') ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name))
    throw new Error('Use a table name of 1–96 letters, digits, underscores, plus signs, hyphens or internal dots.');
}

function download(name, format, table) {
  validateTableName(name);
  const type = { stf: 'application/octet-stream', tsv: 'text/tab-separated-values;charset=utf-8', json: 'application/json' }[format];
  const data = format === 'stf' ? writeStf(table) : writeExchange(table, format);
  const url = URL.createObjectURL(new Blob([data], { type }));
  const anchor = document.createElement('a');
  anchor.download = name + '.' + format;
  anchor.href = url;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function decodeFile(file, base) {
  const format = file.name.split('.').at(-1).toLowerCase();
  if (format === 'stf' && !base) {
    if (file.size > STF_LIMITS.binaryBytes) throw new Error('Choose an STF up to 16 MiB.');
    return readStf(await file.arrayBuffer());
  }
  if (!['tsv', 'json'].includes(format))
    throw new Error(base ? 'Choose a TSV or JSON translation sheet.' : 'Choose an STF, TSV or JSON file.');
  if (file.size > STF_LIMITS.exchangeBytes) throw new Error('Choose a translation sheet up to 48 MiB.');
  const bytes = await file.arrayBuffer();
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error('Save the translation sheet as UTF-8 and open it again.'); }
  return readExchange(text, format, base);
}

export function bindStf({ root, esc }) {
  const work = root.querySelector('.opStf');
  const get = name => work.querySelector(`[data-${name}]`);
  const button = name => work.querySelector(`[data-action="${name}"]`);
  const editor = get('editor');
  const rows = get('rows');
  const fileInput = get('file');
  let mode, index, matches;

  function note(message = '', error = false) {
    const status = get('message');
    status.textContent = message;
    status.classList.toggle('warn', error);
    if (error) status.scrollIntoView({ block: 'nearest' });
  }

  function updateStatus() {
    const label = doc.draft ? 'Edit pending' : unsaved() ? 'Download to keep changes' : 'STF v1';
    get('summary').textContent = `${count(doc.table.entries.length)} · ${label}`;
    button('undo').disabled = !doc.history.length || !!doc.draft;
    button('translations').disabled = !doc.table.entries.length;
    if (unsaved()) window.addEventListener('beforeunload', warnOnExit);
    else window.removeEventListener('beforeunload', warnOnExit);
  }

  function showPage() {
    const start = doc.page * pageSize;
    const end = Math.min(matches.length, start + pageSize);
    rows.innerHTML = matches.slice(start, end).map(({ id, current, prior, kind }) => {
      const entry = current ?? prior;
      const preview = entry.text.slice(0, 115).replace(/\s+/g, ' ');
      return `<button type="button" class="stfResult" data-select="${id}" aria-pressed="${id === doc.selected}">
        <span class="mono">#${id}</span>
        <span class="stfLabel"><b>${esc(entry.key)}</b>
          <small dir="auto">${esc(preview || 'Empty string')}</small></span>
        ${kind ? `<span class="badge ${tone[kind]}">${labels[kind]}</span>` : ''}
      </button>`;
    }).join('') || `<div class="stfEmpty"><strong>${index.size ? 'No matching strings' : 'Your table is empty'}</strong>
      <p>${index.size ? 'Try a different search or show all strings.' : 'Add the first key here or open an STF, TSV or JSON file.'}</p></div>`;
    rows.scrollTop = 0;
    get('range').textContent = matches.length ? `${quantity(start + 1)}–${quantity(end)} of ${quantity(matches.length)}` : '0 matches';
    button('prev').disabled = !doc.page;
    button('next').disabled = end >= matches.length;
  }

  function filterRows(revealSelected = false) {
    const needle = doc.query.toLowerCase();
    matches = [...index.values()].filter(({ id, kind, current, prior }) => {
      if (doc.filter === 'diff' ? !kind : doc.filter !== 'all' && kind !== doc.filter) return false;
      if (!needle || String(id).includes(needle)) return true;
      const contains = row => row && (row.key.toLowerCase().includes(needle) || row.text.toLowerCase().includes(needle));
      return contains(current) || (current !== prior && contains(prior));
    });
    if (revealSelected) {
      const position = matches.findIndex(row => row.id === doc.selected);
      if (position >= 0) doc.page = Math.floor(position / pageSize);
    }
    doc.page = Math.min(doc.page, Math.max(0, Math.ceil(matches.length / pageSize) - 1));
    showPage();
    const selected = revealSelected && rows.querySelector('[aria-pressed="true"]');
    if (selected) {
      const delta = selected.getBoundingClientRect().bottom - rows.getBoundingClientRect().bottom;
      if (delta > 0) rows.scrollTop = delta;
    }
  }

  function showEditor() {
    const { current, prior, kind } = index.get(doc.selected) ?? {};
    const removed = !current && !!prior;
    const sourceName = doc.reference ? esc(doc.reference.name) : 'Original';
    const compare = !!(prior && (kind || doc.reference));
    const paired = !!(prior && current && prior.key === current.key);
    const source = paired ? stringCrc(prior.text) : null;
    editor.innerHTML = `<div class="pair full">
        <h2>${removed ? 'Removed string' : current ? 'Edit string' : 'New string'}</h2>
        ${doc.selected !== null ? `<span class="mono">ID ${doc.selected}</span>` : ''}
      </div>
      ${compare ? `<div class="stfBefore full">
        <div class="pair"><strong>${sourceName}</strong><span class="mono">${esc(prior.key)}</span></div>
        <div class="stfSource" dir="auto"></div>
        <div class="pair">
          <span class="mono">Source CRC ${hex(prior.sourceCrc)}</span>
          ${kind ? `<button type="button" class="smallbtn soft" data-action="restore">${removed ? 'Restore string' : 'Use this entry'}</button>` : ''}
        </div></div>` : ''}
      ${removed ? '<p>This ID is absent from the working table. Restore it to edit the entry.</p>' : `
        <form class="stack full" data-edit autocomplete="off" novalidate>
          <label class="field">Key
            <input type="text" data-key maxlength="${STF_LIMITS.keyBytes}" spellcheck="false" autocapitalize="none">
          </label>
          <small data-lookup class="mono"></small>
          <label class="field">Text
            <textarea data-text dir="auto" rows="7" maxlength="${STF_LIMITS.textUnits}"></textarea>
          </label>
          <div class="pair full"><small data-units></small>
            <span class="mono">Source CRC ${hex(current?.sourceCrc ?? 0xffffffff)}</span>
          </div>
          ${current?.text.includes('\r') ? '<small>Editing this text will use LF line breaks. Key-only edits preserve the original line breaks.</small>' : ''}
          ${compare && paired && current.sourceCrc !== source ? `
            <label class="stfStamp">
              <input type="checkbox" data-stamp>
              <span>Mark as a translation of ${sourceName} <code>${hex(source)}</code></span>
            </label>` : ''}
          ${compare && paired && current.sourceCrc === source && prior.text ? '<small class="positive">The source CRC matches the reference text.</small>' : ''}
          ${prior && current && !paired ? '<small class="warn">The keys differ for this ID. Check references before replacing the entry.</small>' : ''}
          <div class="actions full">
            <button type="submit" class="btn primary" data-apply>${current ? 'Apply edit' : 'Add string'}</button>
            <button type="button" class="smallbtn soft" data-action="discard">Discard edit</button>
            ${current ? '<button type="button" class="smallbtn soft right stfRemove" data-action="delete">Remove</button>' : ''}
          </div>
        </form>`}
      <details>
        <summary>Keys and source checksums</summary>
        <p>Start a new key with a lowercase letter. Continue with lowercase letters, digits,
          underscores or plus signs. Renaming may break existing references.</p>
        <p>The source CRC identifies the text used for a translation. Ordinary edits preserve it.
          A new string has no translation source. Compare a source file to mark a translation explicitly.</p>
      </details>`;
    if (compare) editor.querySelector('.stfSource').textContent = prior.text || 'Empty string';
    if (removed) { updateLookup(); return; }

    const key = get('key'), text = get('text'), stamp = get('stamp');
    const original = current?.text ?? '';
    const normalized = original.replace(/\r\n?/g, '\n');
    key.value = doc.draft?.key ?? current?.key ?? '';
    text.value = doc.draft?.text ?? original;
    if (stamp) stamp.checked = doc.draft?.stamp ?? false;
    function changed() {
      const value = text.value === normalized ? original : text.value;
      if (stamp) {
        stamp.disabled = key.value !== prior.key;
        if (stamp.disabled) stamp.checked = false;
      }
      const mark = !!stamp?.checked;
      doc.draft = key.value !== (current?.key ?? '') || value !== original || mark
        ? { key: key.value, text: value, stamp: mark } : null;
      updateLookup();
      get('units').textContent = `${quantity(value.length)} UTF-16 units`;
      get('apply').disabled = !!current && !doc.draft;
      button('discard').disabled = !doc.draft;
      updateStatus();
    }
    const form = get('edit');
    form.addEventListener('input', changed);
    form.addEventListener('keydown', event => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        form.requestSubmit();
      }
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      try {
        changed();
        if (!doc.draft) throw new Error(current ? 'Edit the key or text first.' : 'Enter a key first.');
        const next = editStf(doc.table, {
          id: current?.id, key: doc.draft.key, text: doc.draft.text,
          sourceCrc: doc.draft.stamp ? source : undefined
        });
        commit(next, current?.id ?? next.entries.at(-1).id, current ? 'Edit applied.' : 'String added.');
      } catch (error) { note(error.message, true); }
    });
    changed();
  }

  function refresh(message = '', selectDifference = false) {
    const baseline = doc.reference?.table ?? doc.original;
    const difference = diffStf(baseline, doc.table);
    const { changes, nextIdChanged } = difference;
    // The comparison may describe a different file from the last export.
    // Keep the in-memory modified flag independent of the comparison badges.
    if (doc.exported === doc.table) doc.modified = false;
    else {
      const saved = doc.exported === baseline ? difference : diffStf(doc.exported, doc.table);
      doc.modified = saved.nextIdChanged || saved.changes.length > 0;
    }
    if (selectDifference) {
      if (changes.length) doc.filter = 'diff';
      doc.selected = changes[0]?.id ?? doc.table.entries[0]?.id ?? null;
    }
    index = new Map(doc.table.entries.map(current => [current.id, { id: current.id, current, prior: current }]));
    for (const { id, before, after, kind } of changes)
      index.set(id, { id, prior: before, current: after, kind });
    if (doc.selected !== null && !index.has(doc.selected)) doc.selected = doc.table.entries[0]?.id ?? null;
    get('name').value = doc.name;
    get('query').value = doc.query;
    get('filter').value = doc.filter;
    get('baseline').innerHTML = `<small><strong>${count(changes.length)}</strong> ${changes.length === 1 ? 'differs' : 'differ'} from
      ${doc.reference ? esc(doc.reference.name) : 'the original table'}.
      ${nextIdChanged ? `Next ID ${baseline.nextId} → ${doc.table.nextId}.` : ''}</small>
      ${doc.reference ? '<button type="button" class="lnk" data-action="close">End comparison</button>' : ''}`;
    filterRows(true);
    showEditor();
    updateStatus();
    note(message);
  }

  function commit(table, selected, message, previousView) {
    doc.history.push({ table: doc.table, selected: doc.selected, previousView });
    if (doc.history.length > 12) doc.history.shift();
    doc.table = table;
    doc.selected = selected;
    doc.draft = null;
    refresh(message);
  }

  function select(id) {
    doc.selected = id;
    for (const item of rows.querySelectorAll('[data-select]'))
      item.setAttribute('aria-pressed', String(Number(item.dataset.select) === id));
    showEditor();
    note();
    const field = id === null ? get('key') : get('text') ?? button('restore');
    field?.focus({ preventScroll: true });
    editor.scrollIntoView({ block: 'nearest' });
  }

  function clearFilter() {
    doc.query = '';
    doc.filter = 'all';
    doc.page = 0;
  }

  function updateLookup() {
    const key = get('key')?.value;
    const input = get('name');
    let error = '';
    try { validateTableName(doc.name); }
    catch (e) { error = e.message; }
    input.setAttribute('aria-invalid', String(!!error));
    input.setCustomValidity(error);
    get('name-hint').textContent = error;
    get('name-hint').hidden = !error;
    if (key === undefined) return;
    const label = get('lookup');
    label.classList.toggle('warn', !!error);
    if (error) label.textContent = 'Correct the table name to see the reference.';
    else if (!key) label.textContent = 'Choose a unique lowercase key.';
    else if (/^\d/.test(key)) {
      // StringId parses any token starting with a digit as a numeric index.
      label.textContent = doc.selected !== null
        ? `Numeric key prefix. Reference this ID as @${doc.name}:${doc.selected}.`
        : 'Start a new key with a lowercase letter.';
    } else label.textContent = `@${doc.name}:${key}`;
  }

  get('query').oninput = event => {
    doc.query = event.target.value;
    doc.page = 0;
    filterRows();
  };
  get('filter').onchange = event => {
    doc.filter = event.target.value;
    doc.page = 0;
    filterRows();
  };
  get('name').oninput = event => {
    doc.name = event.target.value;
    updateLookup();
  };

  work.addEventListener('click', event => {
    const target = event.target.closest('button');
    if (!target) return;
    const action = target.dataset.action;
    if (!action && !target.hasAttribute('data-select')) return;
    try {
      if (action === 'discard') {
        doc.draft = null;
        select(doc.selected);
        return;
      }
      if (action === 'prev' || action === 'next') {
        doc.page += action === 'next' ? 1 : -1;
        showPage();
        return;
      }
      if (doc.draft) throw new Error('Apply or discard the current edit first.');
      if (target.hasAttribute('data-select')) return select(Number(target.dataset.select));
      if (action === 'add') return select(null);
      if (action === 'new') {
        if (unsaved() && !window.confirm('Discard the current table and start over?')) return;
        doc = openDocument(createStf(), 'strings');
        refresh();
        get('name').select();
      } else if (['open', 'compare', 'translations'].includes(action)) {
        mode = action;
        fileInput.accept = mode === 'translations' ? '.tsv,.json' : '.stf,.tsv,.json';
        fileInput.click();
      } else if (action === 'close') {
        doc.reference = null;
        clearFilter();
        refresh();
      } else if (['stf', 'json', 'tsv'].includes(action)) {
        download(doc.name, action, doc.table);
        doc.exported = doc.table;
        doc.modified = false;
        updateStatus();
        note(`Download requested for ${doc.name}.${action}. Check your downloads before closing this tab.`);
      } else if (action === 'undo') {
        const prior = doc.history.pop();
        if (prior) {
          doc.table = prior.table;
          doc.selected = prior.selected;
          if (prior.previousView) Object.assign(doc, prior.previousView);
          refresh('Last change undone.');
        }
      } else if (action === 'delete') {
        if (!window.confirm(`Remove ID ${doc.selected} from the working table?`)) return;
        const entries = doc.table.entries.filter(row => row.id !== doc.selected);
        // Legacy counters can lag behind the highest allocated number. Keep
        // the high-water mark even when that entry is no longer in the table.
        const nextId = doc.table.entries.reduce((next, row) =>
          Math.max(next, Math.min(0xffffffff, row.id + 1)), doc.table.nextId);
        commit({ ...doc.table, entries, nextId }, doc.selected, 'String removed. Undo brings it back.');
      } else if (action === 'restore') {
        const { prior, current } = index.get(doc.selected);
        const entries = current
          ? doc.table.entries.map(row => row.id === prior.id ? prior : row)
          : [...doc.table.entries, prior];
        const nextId = current || !doc.reference ? doc.table.nextId : Math.max(doc.table.nextId, Math.min(0xffffffff, prior.id + 1));
        commit(validateStf({ ...doc.table, nextId, entries }), prior.id, 'Entry copied into the working table.');
      }
    } catch (error) { note(error.message, true); }
  });

  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    work.inert = true;
    try {
      const table = await decodeFile(file, mode === 'translations' ? doc.table : undefined);
      if (!work.isConnected) return;
      if (mode === 'open') {
        if (unsaved() && !window.confirm('Replace the current table and discard its changes?')) return;
        const name = file.name.replace(/\.(stf|tsv|json)$/i, '');
        doc = openDocument(table, name);
        refresh(`Opened ${file.name}. Changes stay in this tab until you download a copy.`);
      } else if (mode === 'compare') {
        doc.reference = { table, name: file.name };
        clearFilter();
        refresh('The comparison file is read-only. Labels describe the working table relative to that file.', true);
      } else {
        const { changes } = diffStf(doc.table, table);
        if (!changes.length) return note('The sheet has no new translations.');
        if (!window.confirm(`Apply translations to ${count(changes.length)} in this tab? You can undo the entire import.`)) return;
        const { reference, query, filter, page } = doc;
        doc.reference = { table: doc.table, name: 'Source before import' };
        clearFilter();
        doc.filter = 'diff';
        commit(table, changes[0].id, `Updated ${count(changes.length)}. Review the differences before downloading.`,
          { reference, query, filter, page });
      }
    } catch (error) { note(error.message, true); }
    finally { work.inert = false; }
  };
  refresh();
}
