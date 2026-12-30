import {
  IFF_FIELDS, IFF_LIMITS, parseIff, exportIff, iffPath, chunkBytes,
  compareIff, findIff, parseHex, readIffField, encodeIffField, replaceIffRange
} from './iff-format.mjs';
import { treIffExtensions } from './tre-format.mjs';

const exportExtensions = new Set([...treIffExtensions, '.prt', '.cef', '.spr', '.snd', '.swt']);

const pageRows = 100;
const pageBytes = 64;
const editLimit = 16384;
const types = {
  u8: 'UInt8', i8: 'Int8', u16: 'UInt16', i16: 'Int16',
  u32: 'UInt32', i32: 'Int32', f32: 'Float32', ascii: 'ASCII + NUL', hex: 'Hex bytes'
};
const format = new Intl.NumberFormat('en-US');
const size = n => format.format(n) + ' B';
const hex = (n, width = 2) => n.toString(16).toUpperCase().padStart(width, '0');
const asHex = data => Array.from(data, byte => hex(byte)).join(' ');
const display = tag => tag.replaceAll('\0', '␀').replaceAll(' ', '␠');
const disabled = condition => condition ? ' disabled' : '';
const pressed = active => `class="chip${active ? ' on' : ''}" aria-pressed="${active}"`;

// Only this tab owns the document, comparison file and inverse edits.
let work = null;

function openDocument(doc, name) {
  work = {
    doc, name, original: doc, reference: null, changes: [], differences: [],
    undo: [], redo: [], selected: doc.nodes.find(n => n.kind === 'chunk')?.id ?? doc.roots[0],
    offset: 0, readOnly: false, mode: 'tree', collapsed: new Set(), page: 0,
    query: '', searchBy: 'tag', matches: []
  };
  revealSelection();
}

function reference() {
  return work.reference?.doc ?? work.original;
}

function selectedDocument() {
  return work.readOnly ? reference() : work.doc;
}

function select(id, offset = 0, readOnly = false) {
  work.searchAfterEdit = false;
  work.readOnly = readOnly;
  work.selected = id;
  work.offset = Math.min(offset, selectedDocument().nodes[id].length);
}

function refreshComparison() {
  work.differences = work.reference ? compareIff(reference(), work.doc) : work.changes;
}

function selectDifferences() {
  work.mode = 'differences';
  work.page = 0;
  const first = work.differences[0];
  if (first) select(first.after ?? first.before, first.firstDifference ?? 0, first.after === null);
  else if (work.readOnly) select(work.doc.roots[0]);
}

function edit(patch, reverse = false) {
  const { id, offset, before, after } = patch;
  work.doc = replaceIffRange(work.doc, id, offset,
    reverse ? after.length : before.length, reverse ? before : after);
  work.exportRequested = false;
  work.changes = compareIff(work.original, work.doc);
  refreshComparison();
  select(id, offset);
  if (work.mode === 'search') {
    // A range edit changes one chunk. All other blocks keep their IDs.
    if (work.searchBy !== 'tag') {
      const found = findIff(work.doc, work.query, work.searchBy, { id });
      const index = work.matches.findIndex(row => row.id >= id);
      const at = index === -1 ? work.matches.length : index;
      work.matches.splice(at, work.matches[at]?.id === id ? 1 : 0, ...found);
      work.searchAfterEdit = reverse ? before.length < after.length : after.length < before.length;
    }
    const next = work.matches.findIndex(row => row.id >= id);
    work.page = Math.floor(Math.max(0, next) / pageRows);
  } else {
    work.matches = [];
    revealSelection();
  }
}

function treeRows() {
  const rows = [];
  let skipTo = 0;
  for (const node of work.doc.nodes) {
    if (node.offset < skipTo) continue;
    rows.push({ id: node.id });
    if (work.collapsed.has(node.id)) skipTo = node.end;
  }
  return rows;
}

function revealSelection() {
  if (work.readOnly) {
    const match = work.differences.find(row => row.before === work.selected);
    select(match?.after ?? work.doc.roots[0], match?.after == null ? 0 : work.offset);
  }
  work.mode = 'tree';
  let node = work.doc.nodes[work.selected];
  while (node.parent !== null) {
    work.collapsed.delete(node.parent);
    node = work.doc.nodes[node.parent];
  }
  work.page = Math.floor(treeRows().findIndex(row => row.id === work.selected) / pageRows);
}

function downloadName() {
  const safe = work.name.replace(/[^a-zA-Z0-9_.-]/g, '_').replace(/^\.+/, '');
  const suffix = safe.slice(safe.lastIndexOf('.'));
  const ext = exportExtensions.has(suffix.toLowerCase()) ? suffix : '.iff';
  return (safe.replace(/\.[^.]*$/, '').slice(0, 96) || 'resource') + '.edited' + ext;
}

function download() {
  const data = exportIff(work.doc);
  parseIff(data); // Recheck the exact copy handed to the browser.
  const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = downloadName();
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}

function welcome(ctx) {
  return `<section class="box iff-welcome">
    <div class="stack">
      <span class="eyebrow">${ctx.icon('layers')} SWG resources</span>
      <h1>IFF editor</h1>
      <p class="intro">Explore a file by form and chunk. Compare two revisions or edit a field in your own resource.</p>
      <button type="button" class="btn primary" data-action="open">${ctx.icon('plus')} Open IFF file</button>
      <small>Or drop one file here · up to 32 MiB</small>
    </div>
    <div class="iff-guide">
      <div>${ctx.icon('search')}<strong>Find a chunk</strong><p>Look up a tag, text string or sequence of bytes.</p></div>
      <div>${ctx.icon('layers')}<strong>Compare revisions</strong><p>Trace changes to a block and its first different byte.</p></div>
      <div>${ctx.icon('pencil')}<strong>Edit a copy</strong><p>Review the exact bytes, undo changes and export a new file.</p></div>
    </div>
  </section>
  <p class="notice">${ctx.icon('lock')} Files stay in this tab. Closing or reloading it clears your work.</p>`;
}

function toolbar(ctx) {
  const { esc, icon } = ctx;
  const dirty = work.changes.length > 0;
  const dtii = work.doc.roots.length === 1 && work.doc.nodes[0].kind === 'form' && work.doc.nodes[0].tag === 'DTII';
  return `<div class="pair full">
    <div class="column">
      <h1>IFF editor</h1>
      <div class="row"><bdi class="iff-name">${esc(work.name)}</bdi>
        <span class="small">${size(work.doc.size)} · ${format.format(work.doc.nodes.length)} blocks</span>
        ${dirty ? `<span class="badge yellow">${format.format(work.changes.length)} edited</span>` : '<span class="badge green">Original</span>'}
      </div>
    </div>
    <div class="actions">
      <button class="smallbtn" data-action="open">Open file</button>
      <button class="smallbtn" data-action="compare">${icon('layers')} Compare file</button>
      <button class="smallbtn soft" data-action="close">Close file</button>
    </div>
  </div>
  <div class="pair full iff-actions">
    <div class="row">
      <button class="smallbtn" data-action="undo"${disabled(!work.undo.length)}>Undo</button>
      <button class="smallbtn" data-action="redo"${disabled(!work.redo.length)}>Redo</button>
      <button class="smallbtn soft" data-action="reset"${disabled(!dirty)}>Reset file</button>
      ${dtii ? '<button class="smallbtn" data-action="table">Open copy in table editor</button>' : ''}
    </div>
    <div class="row">
      ${dirty ? `<span class="mono muted">${esc(downloadName())}</span>` : ''}
      <button class="btn primary" data-action="download"${disabled(!dirty)}>${icon('download')} Export copy</button>
    </div>
  </div>
  ${work.reference ? `<div class="pair full callout"><span>Comparing <bdi class="iff-name">${esc(work.reference.name)}</bdi> → working copy</span>
    <button class="smallbtn soft" data-action="clear-reference">Compare with original</button></div>` : ''}`;
}

function searchForm(esc) {
  const options = [['tag', 'Tag'], ['text', 'ASCII'], ['hex', 'Hex']];
  return `<form class="iff-search" data-form="search">
    <select aria-label="Search by" name="mode">
      ${options.map(([key, label]) => `<option value="${key}" ${work.searchBy === key ? 'selected' : ''}>${label}</option>`).join('')}
    </select>
    <input aria-label="Search working file" name="query" type="search" maxlength="256" placeholder="Search file" value="${esc(work.query)}" required autocomplete="off">
    <button class="smallbtn">Find</button>
  </form>`;
}

function renderRow(ctx, row) {
  const { esc } = ctx;
  const compare = work.mode === 'differences';
  const readOnly = compare && row.after === null;
  const doc = readOnly ? reference() : work.doc;
  const id = compare ? row.after ?? row.before : row.id;
  const node = doc.nodes[id];
  const current = compare && work.readOnly
    ? row.before === work.selected : id === work.selected && work.readOnly === readOnly;
  const path = esc(iffPath(doc, id));
  const form = node.kind === 'form';
  const tree = work.mode === 'tree';
  const canFold = tree && node.children.length > 0;
  const open = !work.collapsed.has(id);
  const extra = row.firstDifference ?? row.offset;
  const marker = compare
    ? `<span class="iff-status iff-${row.status}">${row.status}${row.moved && row.status !== 'moved' ? ' + moved' : ''}</span>`
    : extra != null ? `<span class="positive">+${extra}</span>` : `<span class="muted">${size(node.length)}</span>`;
  return `<div class="iff-node${current ? ' iff-active' : ''}">
    ${tree ? `<span class="iff-depth" aria-hidden="true">${'│'.repeat(Math.min(node.depth, 8))}</span>` : ''}
    ${canFold ? `<button class="iff-fold" data-fold="${id}" aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Expand'} ${path}">${open ? '▾' : '▸'}</button>`
      : tree ? '<span class="iff-fold"></span>' : ''}
    <button data-node="${id}" data-offset="${extra ?? 0}" data-readonly="${readOnly}" class="iff-node-main" title="${path}" aria-current="${current}">
      <span class="iff-line">
        <span class="${form ? 'warm' : ''}">${form ? 'FORM ' : ''}${esc(display(node.tag))}${node.occurrence > 1 ? ' [' + node.occurrence + ']' : ''}</span>
        ${marker}
      </span>
      ${tree ? '' : `<span class="iff-result-path">${path}</span>`}
    </button>
  </div>`;
}

function explorer(ctx) {
  const compare = work.mode === 'differences';
  const search = work.mode === 'search';
  const rows = compare ? work.differences : search ? work.matches : treeRows();
  const start = work.page * pageRows;
  const last = Math.min(rows.length, start + pageRows);
  const description = compare
    ? (work.reference ? 'Reference file' : 'Original') + ' → working copy. Repeated tags match in file order.'
    : search ? 'First match in each block of the working copy.' : 'Select a block to inspect its contents.';
  const empty = search ? 'No matching blocks.' : 'The files have identical blocks and bytes.';
  return `<aside class="iff-panel iff-explorer" aria-label="File explorer">
    <div class="iff-controls">
      <div class="filters">
        <button ${pressed(work.mode === 'tree')} data-action="tree">Structure</button>
        <button ${pressed(compare)} data-action="differences">Differences · ${format.format(work.differences.length)}</button>
      </div>
      ${searchForm(ctx.esc)}
      ${search && rows.length ? '<button type="button" class="smallbtn" data-action="next-result">Next search result</button>' : ''}
      <p class="small">${description}</p>
    </div>
    <div class="iff-nodes">
      ${rows.length ? rows.slice(start, last).map(row => renderRow(ctx, row)).join('') : `<p class="small">${empty}</p>`}
    </div>
    ${rows.length ? `<div class="pair iff-pager">
      <span class="small">${start + 1}–${last} of ${format.format(rows.length)}</span>
      ${rows.length > pageRows ? `<div class="row">
        <button class="smallbtn" data-action="previous"${disabled(!start)}>Previous</button>
        <button class="smallbtn" data-action="next"${disabled(last >= rows.length)}>Next</button>
      </div>` : ''}
    </div>` : ''}
  </aside>`;
}

function hexGrid(esc, data, other, start, interactive) {
  if (!data.length) return '<p class="small iff-empty-range">No bytes in this range.</p>';
  let rows = '';
  for (let line = 0; line < data.length; line += 8) {
    const bytes = data.subarray(line, line + 8);
    const cells = Array.from(bytes, (byte, i) => {
      const offset = start + line + i;
      const active = interactive && offset === work.offset;
      const diff = other && other[line + i] !== byte;
      const style = `class="iff-byte${active ? ' iff-current' : ''}${diff ? ' iff-diff' : ''}"`;
      if (!interactive) return `<span ${style}>${hex(byte)}</span>`;
      return `<button ${style} data-go="${offset}" tabindex="${active || (line + i === 0 && work.offset >= start + data.length) ? 0 : -1}"
        aria-label="Offset ${offset}, hex ${hex(byte)}${diff ? ', different' : ''}" aria-pressed="${active}">${hex(byte)}</button>`;
    }).join('');
    const ascii = Array.from(bytes, byte => byte >= 32 && byte < 127 ? String.fromCharCode(byte) : '·').join('');
    rows += `<div class="iff-hex-line"><span class="iff-address">+${hex(start + line, 7)}</span>${cells}<span class="iff-text">${esc(ascii)}</span></div>`;
  }
  return `<div class="iff-hex-scroll"><div class="iff-hex">${rows}</div></div>`;
}

function fieldInspector(ctx, doc, node) {
  const fields = [];
  for (const type of IFF_FIELDS) {
    let field;
    try {
      field = readIffField(doc, node.id, work.offset, type);
    } catch {
      continue; // This type does not fit or a string has no valid terminator.
    }
    const value = type === 'ascii' ? JSON.stringify(field.value)
      : Object.is(field.value, -0) ? '-0' : String(field.value);
    const shown = value.length > 100 ? value.slice(0, 100) + '…' : value;
    const contents = `<span class="small">${types[type]}</span><code>${ctx.esc(shown)}</code>`;
    fields.push(work.readOnly ? `<div class="iff-field">${contents}</div>`
      : `<button class="iff-field" data-edit="${type}" title="Edit ${types[type]}">${contents}${ctx.icon('pencil')}</button>`);
  }
  return `<div class="stack full">
    <div class="pair full">
      <h3>Values at +${work.offset}</h3>
      ${work.readOnly ? '' : `<button class="smallbtn" data-edit="hex">${ctx.icon('pencil')} ${work.offset === node.length ? 'Append bytes' : 'Edit bytes'}</button>`}
    </div>
    ${fields.length ? `<div class="iff-fields">${fields.join('')}</div>
    <p class="small">These are possible readings of the same bytes. Choose the type your format uses. Numbers are little-endian.</p>`
    : '<p class="small">The cursor is at the end of this chunk.</p>'}
  </div>`;
}

function readPage(doc, id, start) {
  const length = doc.nodes[id].length;
  return start >= length ? new Uint8Array() : chunkBytes(doc, id, start, Math.min(length - start, pageBytes));
}

function chunkInspector(ctx, doc, node, difference) {
  const start = Math.floor(work.offset / pageBytes) * pageBytes;
  const data = readPage(doc, node.id, start);
  const partnerId = work.readOnly ? difference?.after : difference?.before;
  const partner = work.readOnly ? work.doc : reference();
  const other = partnerId == null ? null : readPage(partner, partnerId, start);
  const partnerName = work.readOnly ? 'Working copy' : work.reference ? 'Reference' : 'Original';
  const matching = work.mode === 'search' && work.searchBy !== 'tag' &&
    !work.readOnly && work.matches.some(row => row.id === node.id);
  return `<div class="iff-payload">
    <div class="pair full">
      <form data-form="jump" class="row iff-jump">
        <label>Chunk offset <input name="offset" required value="${work.offset}" autocomplete="off" maxlength="12"></label>
        <button class="smallbtn">Go</button>
      </form>
      <div class="row">
        ${matching ? '<button class="smallbtn" data-action="next-match">Next match in chunk</button>' : ''}
        <button class="smallbtn" data-go="${Math.max(0, start - pageBytes)}"${disabled(!start)}>−64</button>
        <button class="smallbtn" data-go="${start + pageBytes}"${disabled(start + pageBytes >= node.length)}>+64</button>
        <button class="smallbtn" data-go="${node.length}"${disabled(work.offset === node.length)}>End</button>
      </div>
    </div>
    <p class="small">File offset <code>0x${hex(node.dataOffset + work.offset, 8)}</code> · Rows use hex offsets from the chunk start.</p>
    ${hexGrid(ctx.esc, data, other, start, true)}
    ${other ? `<div class="pair">
      <span class="small">${partnerName} · ${size(partner.nodes[partnerId].length)} · <span class="warm">Differences underlined</span></span>
      <button class="smallbtn" data-node="${partnerId}" data-readonly="${!work.readOnly}" data-offset="${work.offset}">Inspect ${partnerName.toLowerCase()}</button>
    </div>${hexGrid(ctx.esc, other, data, start, false)}` : ''}
  </div>
  ${fieldInspector(ctx, doc, node)}`;
}

function formInspector(ctx, doc, node) {
  return `<div class="stack full">
    <div class="pair full">
      <h3>${format.format(node.children.length)} direct children</h3>
      ${work.readOnly ? '' : '<button class="smallbtn" data-action="tree">Show in structure</button>'}
    </div>
    <p class="small">The declared length includes the four-byte form type. Only chunk payloads can be edited.</p>
    <div class="iff-children">
      ${node.children.slice(0, 20).map(id => {
        const child = doc.nodes[id];
        return `<button class="iff-line" data-node="${id}" data-readonly="${work.readOnly}">
          <span>${child.kind === 'form' ? 'FORM ' : ''}${ctx.esc(display(child.tag))} [${child.occurrence}]</span>
          <span class="muted">${size(child.length)}</span></button>`;
      }).join('')}
    </div>
    ${node.children.length > 20 ? '<p class="small">Showing the first 20. Use the explorer for all blocks.</p>' : ''}
  </div>`;
}

function inspector(ctx) {
  const doc = selectedDocument();
  const node = doc.nodes[work.selected];
  const difference = work.differences.find(row => (work.readOnly ? row.before : row.after) === node.id);
  const origin = work.readOnly ? (work.reference ? 'Reference' : 'Original') + ' · Read only' : 'Working copy';
  return `<section class="iff-panel iff-inspector stack">
    <div class="pair full">
      <h2 tabindex="-1" data-inspector>${node.kind === 'form' ? 'FORM' : 'Chunk'} <span class="iff-tag">${ctx.esc(display(node.tag))}</span></h2>
      <span class="badge${work.readOnly ? ' gold' : ' green'}">${origin}</span>
    </div>
    <div class="column full">
      <code>${ctx.esc(iffPath(doc, node.id))}</code>
      <div class="row small">
        <span>Header at 0x${hex(node.offset, 8)}</span>
        <span>Declared length ${size(node.length)}</span>
        ${node.parent === null ? '' : `<button class="lnk" data-node="${node.parent}" data-readonly="${work.readOnly}">↑ Parent form</button>`}
      </div>
      ${difference ? `<div class="row small">
        <span class="iff-status iff-${difference.status}">${difference.status}${difference.moved && difference.status !== 'moved' ? ' + moved' : ''}</span>
        ${difference.firstDifference === null ? '' : `<button class="lnk" data-go="${difference.firstDifference}">First difference at +${difference.firstDifference}</button>`}
      </div>` : ''}
    </div>
    ${node.kind === 'form' ? formInspector(ctx, doc, node) : chunkInspector(ctx, doc, node, difference)}
  </section>`;
}

function content(ctx) {
  return `<nav class="crumb" aria-label="Breadcrumb">${ctx.link('tools', 'Tools', 'lnk')}${ctx.icon('next')}<strong>IFF editor</strong></nav>
    <input type="file" data-file="open" hidden><input type="file" data-file="compare" hidden>
    <p class="callout error full" role="alert" data-error hidden tabindex="-1"></p>
    <div class="stack">
      ${work ? `${toolbar(ctx)}
        <div class="iff-workspace">
          ${explorer(ctx)}
          ${inspector(ctx)}
        </div>
        <p class="small">Use resources you have permission to edit. Edits stay in this tab until you export a copy. The editor checks IFF structure only. It cannot check game-specific field rules or update embedded counts and offsets.</p>
        <dialog class="iff-dialog" aria-labelledby="iff-edit-title"></dialog>` : welcome(ctx)}
    </div>`;
}

export function renderIff(ctx) {
  return `<section class="iff-tool" data-iff>${content(ctx)}</section>`;
}

function editDialog(ctx, dialog, type, redraw) {
  if (work.readOnly) throw new Error('Select a working chunk to edit.');
  const { doc, selected: id, offset } = work;
  const node = doc.nodes[id];
  const raw = type === 'hex';
  const available = node.length - offset;
  const field = raw ? { length: Math.min(1, available) } : readIffField(doc, id, offset, type);
  const value = raw ? asHex(chunkBytes(doc, id, offset, field.length))
    : Object.is(field.value, -0) ? '-0' : String(field.value);
  dialog.innerHTML = `<form class="stack" autocomplete="off">
    <h2 id="iff-edit-title">Edit ${types[type]}</h2>
    <code>${ctx.esc(iffPath(doc, id))} · +${offset}</code>
    ${raw ? `<label class="field">Bytes to replace
      <input type="number" name="amount" required min="0" max="${Math.min(available, editLimit)}" value="${field.length}">
      <small>Use zero to insert. Leave the replacement empty to delete a range.</small>
    </label>` : ''}
    <label class="field">Replacement ${raw ? 'hex bytes' : 'value'}
      ${raw ? '<textarea rows="3" name="replacement" spellcheck="false" maxlength="65536"></textarea>'
        : '<input name="replacement" spellcheck="false" maxlength="16384">'}
    </label>
    ${raw ? '<button type="button" class="smallbtn" data-load>Copy current range to editor</button>' : ''}
    <div class="iff-preview">
      <span class="small">Current bytes</span><code data-before></code>
      <span class="small">Replacement bytes</span><code data-after></code>
    </div>
    <p class="small" data-summary aria-live="polite"></p>
    <p class="callout attn" data-warning hidden>Changing the payload length updates the chunk and enclosing FORM lengths. Check embedded counts and offsets yourself.</p>
    <div class="row">
      <button class="btn primary" data-apply disabled>Apply edit</button>
      <button type="button" class="btn soft" data-cancel>Cancel</button>
    </div>
  </form>`;
  const form = dialog.querySelector('form');
  const input = form.elements.namedItem('replacement');
  const amount = form.elements.namedItem('amount');
  const summary = form.querySelector('[data-summary]');
  const save = form.querySelector('[data-apply]');
  const warning = form.querySelector('[data-warning]');
  const original = form.querySelector('[data-before]');
  const updated = form.querySelector('[data-after]');
  input.value = value;

  function current() {
    const length = raw ? amount.valueAsNumber : field.length;
    if (!Number.isSafeInteger(length) || length < 0 || (raw && length > Math.min(available, editLimit))) {
      throw new Error(`Replace between 0 and ${Math.min(available, editLimit)} bytes here.`);
    }
    return chunkBytes(doc, id, offset, length);
  }

  function preview() {
    save.disabled = true;
    warning.hidden = true;
    original.textContent = updated.textContent = '—';
    try {
      const before = current();
      original.textContent = asHex(before) || 'Empty';
      const after = raw ? parseHex(input.value) : encodeIffField(type, input.value);
      if (raw && after.length > editLimit) throw new Error('Limit each hex edit to 16,384 bytes.');
      const delta = after.length - before.length;
      if (doc.size + delta > IFF_LIMITS.maxBytes) throw new Error('The resulting file exceeds 32 MiB.');
      updated.textContent = asHex(after) || 'Empty';
      if (!delta && before.every((byte, index) => byte === after[index])) {
        summary.textContent = 'The bytes are unchanged.';
        return;
      }
      warning.hidden = !delta;
      summary.textContent = `${size(before.length)} → ${size(after.length)} · New chunk length ${size(node.length + delta)}`;
      if (type === 'f32') summary.textContent += ' · Stored value ' + new DataView(after.buffer).getFloat32(0, true);
      save.disabled = false;
      return { id, offset, before, after };
    } catch (error) {
      summary.textContent = error.message;
    }
  }

  form.addEventListener('input', preview);
  form.querySelector('[data-cancel]').addEventListener('click', () => dialog.close());
  form.querySelector('[data-load]')?.addEventListener('click', () => {
    if (!amount.reportValidity()) return;
    input.value = asHex(current());
    preview();
    input.focus();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const patch = preview();
    if (!patch) return;
    try {
      edit(patch);
      work.undo.push(patch);
      if (work.undo.length > 100) work.undo.shift();
      work.redo = [];
      dialog.close();
      redraw('selection');
      ctx.notify('Edit applied to the working copy.');
    } catch (error) {
      summary.textContent = error.message;
    }
  });
  preview();
  dialog.showModal();
  input.select();
}

function warnOnExit(event) {
  event.preventDefault();
  event.returnValue = true;
}

function guardChanges() {
  window.removeEventListener('beforeunload', warnOnExit);
  if (work?.changes.length && !work.exportRequested) window.addEventListener('beforeunload', warnOnExit);
}

function discardAllowed() {
  return !work?.changes.length || window.confirm('Discard this working copy and its edit history? The original file will stay unchanged.');
}

export function bindIff(ctx) {
  const root = ctx.root.querySelector('[data-iff]');
  if (!root || root.dataset.bound) return;
  root.dataset.bound = 'true';
  const find = selector => root.querySelector(selector);
  const error = reason => {
    const target = find('[data-error]');
    target.textContent = reason.message || 'Could not read this file.';
    target.hidden = false;
    target.focus();
  };

  function redraw(focus, keepScroll = false) {
    const listTop = keepScroll ? find('.iff-nodes')?.scrollTop : 0;
    const byteLeft = keepScroll ? find('.iff-hex-scroll')?.scrollLeft : 0;
    if (focus === 'byte') {
      // Leave the hierarchy and search input intact on every arrow key.
      find('.iff-inspector').outerHTML = inspector(ctx);
      find('[data-error]').hidden = true;
    } else {
      root.innerHTML = content(ctx);
      guardChanges();
    }
    const list = find('.iff-nodes');
    if (list) list.scrollTop = listTop || 0;
    if (byteLeft && find('.iff-hex-scroll')) find('.iff-hex-scroll').scrollLeft = byteLeft;
    if (focus === 'selection') {
      const selected = find('.iff-active');
      if (selected && list) list.scrollTop = selected.offsetTop - list.clientHeight / 3;
      find('[data-inspector]')?.focus();
    } else if (focus === 'byte') {
      (find('.iff-current') || find('[name="offset"]'))?.focus();
    } else if (focus) {
      find(focus)?.focus();
    }
  }

  async function load(file, compare) {
    if (!file || root.inert) return;
    root.inert = true;
    root.setAttribute('aria-busy', 'true');
    try {
      if (file.size > IFF_LIMITS.maxBytes) throw new Error('Choose a file of 32 MiB or less.');
      const doc = parseIff(await file.arrayBuffer());
      if (!root.isConnected) return;
      const name = file.name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_');
      if (compare) {
        work.reference = { doc, name };
        refreshComparison();
        selectDifferences();
      } else {
        if (!discardAllowed()) return;
        openDocument(doc, name);
      }
      root.inert = false;
      redraw('selection');
    } catch (reason) {
      root.inert = false;
      error(reason);
    } finally {
      root.inert = false;
      root.removeAttribute('aria-busy');
    }
  }

  function jump(offset) {
    const node = selectedDocument().nodes[work.selected];
    if (!Number.isInteger(offset) || offset < 0 || offset > node.length) {
      throw new Error(`Enter a chunk offset from 0 to ${node.length} in decimal or 0x-prefixed hex.`);
    }
    work.offset = offset;
    work.searchAfterEdit = false;
    redraw('byte', true);
  }

  async function action(key) {
    switch (key) {
      case 'open':
      case 'compare':
        find(`[data-file="${key}"]`).click();
        return;
      case 'close':
        if (!discardAllowed()) return;
        work = null;
        redraw('[data-action="open"]');
        return;
      case 'download':
        if (!work.changes.length) return;
        download();
        work.exportRequested = true;
        guardChanges();
        ctx.notify('Export requested. Check your browser downloads.');
        return;
      case 'table': {
        const snapshot = work.doc;
        const { offerDtii } = await import('./table.mjs');
        if (root.isConnected && snapshot === work?.doc && offerDtii(exportIff(snapshot), work.name)) ctx.go('tools/table');
        return;
      }
      case 'reset':
        if (!discardAllowed()) return;
        work.doc = work.original;
        work.undo = [];
        work.redo = [];
        work.changes = [];
        work.query = '';
        work.matches = [];
        refreshComparison();
        if (work.readOnly) select(work.doc.roots[0]);
        else select(work.selected);
        revealSelection();
        redraw('selection');
        return;
      case 'undo':
      case 'redo': {
        const stack = work[key];
        if (!stack.length) return;
        const patch = stack.at(-1);
        edit(patch, key === 'undo');
        work[key === 'undo' ? 'redo' : 'undo'].push(stack.pop());
        redraw('selection');
        return;
      }
      case 'tree':
        revealSelection();
        work.collapsed.delete(work.selected);
        redraw('selection');
        return;
      case 'clear-reference':
      case 'differences':
        if (key === 'clear-reference') {
          work.reference = null;
          refreshComparison();
        }
        selectDifferences();
        redraw('[data-action="differences"]');
        return;
      case 'previous':
      case 'next':
        work.page += key === 'next' ? 1 : -1;
        redraw('[data-node]');
        return;
      case 'next-result': {
        if (!work.matches.length) return;
        const id = work.selected;
        const node = work.doc.nodes[id];
        // A deletion can bring the following match to the exact edit offset.
        const offset = work.offset + (work.searchAfterEdit ? 0 : 1);
        const more = node?.kind === 'chunk' && work.searchBy !== 'tag' && offset < node.length
          ? findIff(work.doc, work.query, work.searchBy, { id, offset })[0] : null;
        const match = more || work.matches.find(row => row.id > id) || work.matches[0];
        select(match.id, match.offset ?? 0);
        work.page = Math.floor(work.matches.findIndex(row => row.id === match.id) / pageRows);
        redraw('selection');
        return;
      }
      case 'next-match': {
        const id = work.selected;
        const offset = Math.min(work.offset + 1, work.doc.nodes[id].length);
        const [next] = findIff(work.doc, work.query, work.searchBy, { id, offset });
        if (next) jump(next.offset);
        else {
          const first = work.matches.find(row => row.id === id);
          ctx.notify(first.offset === work.offset ? 'Only one match in this chunk.' : 'Back to the first match in this chunk.');
          jump(first.offset);
        }
        return;
      }
    }
  }

  root.addEventListener('change', event => {
    const input = event.target;
    if (!input.matches('[data-file]')) return;
    const file = input.files[0];
    input.value = '';
    load(file, input.dataset.file === 'compare');
  });

  root.addEventListener('dragover', event => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = work ? 'none' : 'copy';
  });

  root.addEventListener('drop', event => {
    if (work && event.target.matches('input, textarea')) return;
    event.preventDefault();
    if (work || root.inert) return;
    const files = event.dataTransfer?.files;
    if (files?.length === 1) load(files[0], false);
    else error(new Error('Drop one local IFF file at a time.'));
  });

  root.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button || button.disabled || !root.contains(button)) return;
    const info = button.dataset;
    try {
      find('[data-error]').hidden = true;
      if (info.action) await action(info.action);
      else if (info.go !== undefined) jump(Number(info.go));
      else if (info.edit) editDialog(ctx, find('dialog'), info.edit, redraw);
      else if (info.fold !== undefined) {
        const id = Number(info.fold);
        if (work.collapsed.has(id)) work.collapsed.delete(id);
        else {
          work.collapsed.add(id);
          const node = work.doc.nodes[id];
          const selected = work.doc.nodes[work.selected];
          if (selected.offset > node.offset && selected.offset < node.end) select(id);
        }
        redraw(`[data-fold="${id}"]`, true);
      } else if (info.node !== undefined) {
        select(Number(info.node), Number(info.offset || 0), info.readonly === 'true');
        if (work.readOnly && work.mode !== 'differences') {
          work.mode = 'differences';
          const index = work.differences.findIndex(row => row.before === work.selected);
          work.page = Math.max(0, Math.floor(index / pageRows));
        } else if (work.mode === 'tree') revealSelection();
        redraw('selection', true);
      }
    } catch (reason) {
      error(reason);
    }
  });

  root.addEventListener('submit', event => {
    const form = event.target;
    if (!form.dataset.form) return;
    event.preventDefault();
    const values = new FormData(form);
    try {
      if (form.dataset.form === 'jump') {
        const value = values.get('offset').trim();
        jump(/^(?:[0-9]+|0x[0-9a-f]+)$/i.test(value) ? Number(value) : NaN);
      } else if (form.dataset.form === 'search') {
        const query = values.get('query');
        const mode = values.get('mode');
        const matches = findIff(work.doc, query, mode);
        Object.assign(work, { mode: 'search', query, searchBy: mode, matches, page: 0 });
        if (matches.length) select(matches[0].id, matches[0].offset ?? 0);
        redraw(matches.length ? '[data-node]' : '[name="query"]');
      }
    } catch (reason) {
      error(reason);
    }
  });

  root.addEventListener('keydown', event => {
    if (!event.target.matches('button.iff-byte') || event.altKey || event.ctrlKey || event.metaKey) return;
    const movement = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -8, ArrowDown: 8 };
    if (!Object.hasOwn(movement, event.key)) return;
    event.preventDefault();
    const length = selectedDocument().nodes[work.selected].length;
    jump(Math.max(0, Math.min(length - 1, Number(event.target.dataset.go) + movement[event.key])));
  });
}
