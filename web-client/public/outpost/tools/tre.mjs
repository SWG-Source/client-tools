import {
  compareTre, createTre, creatorPath, lookupTre, pathCrc, planTre, readTreIndex, treExtensions, treLimits
} from './tre-format.mjs';

const pageSize = 36;
const reportLimit = 10000;
const number = n => n.toLocaleString('en-US');
const code = n => '0x' + n.toString(16).padStart(8, '0').toUpperCase();
const codec = method => method === 2 ? 'zlib' : 'Stored';
const labels = {
  a: 'Only A', b: 'Only B', shared: 'Equal size', size: 'Size differs',
  checksum: 'Checksum agrees', checksumDiff: 'Checksum differs', marker: 'Marker'
};

function bytes(n) {
  if (n < 1024) return n + ' B';
  const exponent = Math.min(Math.floor(Math.log2(n) / 10), 3);
  return (n / (1024 ** exponent)).toFixed(1) + [' B', ' KiB', ' MiB', ' GiB'][exponent];
}

function sourceCard({ icon }, side) {
  const main = side === 'A';
  return `<section class="treSource box" data-slot="${side}">
    <div class="pair full">
      <span class="eyebrow">${icon('box')} ${main ? 'Archive A' : 'Archive B · optional'}</span>
      <button class="lnk small" type="button" data-clear hidden>Remove</button>
    </div>
    <div data-info class="column full"></div>
    <div class="actions full">
      <button type="button" class="btn ${main ? 'primary' : 'soft'}" data-open aria-label="Choose archive ${side}">Choose file</button>
      <input type="file" data-picker accept=".tre,.toc" hidden>
      <span class="small" data-progress role="status"></span>
    </div>
    <p class="warn wrap" role="alert" data-error hidden></p>
  </section>`;
}

export function renderTre(ctx) {
  const { icon, link } = ctx;
  return `<nav class="crumb" aria-label="Breadcrumb">${link('tools', 'Tools', 'lnk')}
    ${icon('next')} <strong>TRE archives</strong></nav>
    <section class="treBench">
      <div class="lead">
        <h1>TRE archives</h1>
        <p>Find the game path for your work, check clashes between two indexes or package your own files. Everything stays on this device.</p>
      </div>
      <div class="tabs treModes" role="group" aria-label="Archive tool">
        <button type="button" class="chip on" data-mode="inspect" aria-pressed="true">Inspect &amp; compare</button>
        <button type="button" class="chip" data-mode="build" aria-pressed="false">Build a TRE</button>
      </div>
      <div class="stack" data-view="inspect">
        <div class="two full">${sourceCard(ctx, 'A')}${sourceCard(ctx, 'B')}</div>
        <div class="treHelp small full">
          <strong>Index only</strong>
          <span>Open a TREE 0004 or 0005 file. For TREE 0006, choose its .toc index. The explorer never extracts assets.</span>
        </div>
        <section class="box" data-results hidden aria-label="Index entries">
          <div class="pair full">
            <h2>Virtual paths</h2>
            <button class="smallbtn soft" type="button" data-report disabled>Save matching metadata</button>
          </div>
          <p class="treSummary" data-summary></p>
          <div class="treSearch full">
            <label class="field">Search by path, .extension, member archive or CRC
              <input type="search" maxlength="511" autocomplete="off" spellcheck="false" data-query placeholder="Search these indexes">
            </label>
            <label class="field">Show
              <select data-filter>
                <option value="all">All paths</option>
                <option value="overlap" data-both>Shared paths</option>
                <option value="a" data-both>Only A</option><option value="b" data-both>Only B</option>
                <option value="size" data-both>Different sizes</option>
                <option value="checksumDiff" data-both>Different checksums</option>
                <option value="checksum" data-both>Matching checksums</option>
                <option value="marker">Deletion or unavailable</option>
                <option value="crc">Path CRC issues</option>
              </select>
            </label>
            <button class="smallbtn soft" type="button" data-reset>Reset</button>
          </div>
          <div class="pair full">
            <span class="small" role="status" data-count></span>
            <div class="row">
              <button type="button" class="smallbtn" data-back>Previous</button>
              <button type="button" class="smallbtn" data-next>Next</button>
            </div>
          </div>
          <div class="treRows full" data-rows></div>
          <p class="small" data-export-note></p>
        </section>
      </div>
      <div class="split" data-view="build" hidden>
        <section class="box">
          <span class="eyebrow">Source files</span>
          <h2>Choose your work</h2>
          <p>Add loose files you made or have permission to package. Set the path the client should look up for each one. The writer uses lowercase names and forward slashes.</p>
          <div class="row">
            <button type="button" class="btn" data-add>Add files</button>
            <button type="button" class="btn soft" data-folder-add hidden>Add folder</button>
            <input type="file" data-folder webkitdirectory multiple hidden>
            <input type="file" data-loose multiple accept="${treExtensions.join(',')}" hidden>
            <input type="file" data-replacement hidden>
            <button type="button" class="lnk small" data-empty hidden>Clear list</button>
          </div>
          <p class="warn wrap" data-add-error role="alert" hidden></p>
          <fieldset class="box stack" data-folder-review hidden>
            <legend>Review folder paths</legend>
            <p data-folder-info class="wrap"></p>
            <label class="choice"><input type="checkbox" data-folder-parent> Keep the top folder in game paths</label>
            <small data-folder-example class="mono wrap"></small>
            <div class="actions">
              <button class="btn" type="button" data-folder-accept>Add to draft</button>
              <button class="lnk" type="button" data-folder-cancel>Cancel</button>
            </div>
          </fieldset>
          <div class="treDraft full" data-draft></div>
          <details>
            <summary>Supported files and limits</summary>
            <p>Up to 128 files, 32 MiB per file and 128 MiB in total. Keep each target under 512 characters with the source extension.</p>
            <p class="mono">${treExtensions.join(' · ')}</p>
            <p>The archive stores your bytes as supplied. Check the contents and permissions of each file before packaging it.</p>
          </details>
        </section>
        <section class="box treOutput">
          <span class="eyebrow">TREE 0005 · Stored</span>
          <h2>Save an archive</h2>
          <label class="field">Download name
            <input data-name value="my-mod.tre" maxlength="80" autocomplete="off" spellcheck="false">
          </label>
          <p data-tally class="wrap" role="status"></p>
          <label class="choice">
            <input type="checkbox" data-rights autocomplete="off">
            <span>I created these files or have permission to package them.</span>
          </label>
          <button type="button" class="btn primary full" data-download disabled>Download TRE</button>
          <button type="button" class="smallbtn soft" data-cancel hidden>Cancel</button>
          <p class="small wrap" data-write-status role="status"></p>
          <p class="small">This creates a standalone download. It leaves the game installation and all JAFFM Outpost profiles unchanged.</p>
        </section>
      </div>
    </section>`;
}

function sourceInfo(index, name, side, esc) {
  if (!index) return side === 'A'
    ? '<h3>Look inside an archive</h3><p>Choose a .tre or .toc file to search its paths.</p>'
    : '<h3>Check for conflicts</h3><p>Add a second index to see which paths overlap.</p>';
  const { format, version, members, tableOffset, tableBytes, namesBytes, tableCodec, namesCodec } = index;
  return `<h3 class="wrap">${esc(name)}</h3>
    <p>${format} ${version} · ${number(index.count)} paths · ${bytes(index.bytes)}${members ? ' · ' + number(members) + ' members' : ''}</p>
    ${index.sorted ? '' : '<p class="warn">Records are out of order. Native lookup may miss a path.</p>'}
    ${index.crcErrors ? `<p class="warn">${number(index.crcErrors)} path CRC mismatches. Use the CRC filter to inspect them.</p>` : ''}
    <details>
      <summary>Index layout</summary>
      <dl class="treFacts">
        <dt>Table offset</dt><dd>${code(tableOffset)}</dd>
        <dt>Records</dt><dd>${codec(tableCodec)} · ${number(tableBytes)} B</dd>
        <dt>Paths</dt><dd>${codec(namesCodec)} · ${number(namesBytes)} B</dd>
        <dt>Path bytes decoded</dt><dd>${number(index.decodedNames)} B</dd>
        <dt>Stored MD5 table</dt><dd>${index.checksums ? 'Present' : 'Unavailable'}</dd>
      </dl>
      ${members ? '<p>Member names and offsets come from this TOC. Member archives are never opened.</p>' : ''}
    </details>`;
}

function entryDetail(entry, side, esc) {
  if (!entry) return '';
  const { path, member, marker, size, stored, method, offset, crc, crcValid, storedMd5 } = entry;
  return `<div class="treDetail">
    <strong>Archive ${side}</strong>
    <dl class="treFacts">
      ${member ? `<dt>Member</dt><dd>${esc(member)}</dd>` : ''}
      <dt>Path CRC</dt><dd>${code(crc)}${crcValid ? '' : ` <span class="warn">Expected ${code(pathCrc(path))}</span>`}</dd>
      ${marker ? `<dt>Entry</dt><dd>${marker === 'deleted' ? 'Deletion marker' : 'Unavailable'}</dd>` :
        `<dt>Offset</dt><dd>${code(offset)}</dd>
        <dt>Stored</dt><dd>${number(stored)} B · ${codec(method)}</dd>
        <dt>Original</dt><dd>${number(size)} B</dd>
        ${storedMd5 ? `<dt>Stored MD5</dt><dd>${storedMd5}</dd>` : ''}`}
    </dl></div>`;
}

function resultRow({ path, a, b, status }, i, both, esc) {
  const size = entry => entry ? entry.marker || bytes(entry.size) : '—';
  const isMarker = a?.marker || b?.marker;
  const tag = isMarker ? 'Marker' : both ? labels[status] : codec((a || b).method);
  const eligible = treExtensions.some(ext => path.endsWith(ext));
  return `<details>
    <summary>
      <span class="mono">${esc(path)}</span>
      <span class="treSizes small">${both ? 'A ' + size(a) + ' · B ' + size(b) : size(a || b)}</span>
      <span class="badge ${isMarker || status === 'size' || status === 'checksumDiff' ? 'yellow' : a && b ? 'gold' : ''}">${tag}</span>
    </summary>
    <div class="treDetails">${entryDetail(a, 'A', esc)}${entryDetail(b, 'B', esc)}</div>
    ${eligible ? `<button class="smallbtn soft" type="button" data-target="${i}">Choose my own file for this path</button>` : ''}
  </details>`;
}

function matchesFilter(row, filter) {
  switch (filter) {
    case 'all': return true;
    case 'marker': return row.a?.marker || row.b?.marker;
    case 'crc': return row.a?.crcValid === false || row.b?.crcValid === false;
    case 'overlap': return row.a && row.b;
    default: return row.status === filter;
  }
}

function downloadTre(name, file) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(file);
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function bindTre(ctx) {
  const root = ctx.root.querySelector('.treBench');
  if (!root) return;
  const { esc } = ctx;
  const find = selector => root.querySelector(selector);
  const sources = { A: null, B: null };
  const query = find('[data-query]');
  const filter = find('[data-filter]');
  const list = find('[data-rows]');
  const report = find('[data-report]');
  const results = find('[data-results]');
  const next = find('[data-next]');
  const back = find('[data-back]');
  const count = find('[data-count]');
  let matches = [], page = 0, job = 0, timer;
  const paired = () => Boolean(sources.A && sources.B);

  function changeMode(mode) {
    for (const view of root.querySelectorAll('[data-view]')) view.hidden = view.dataset.view !== mode;
    for (const button of root.querySelectorAll('[data-mode]')) {
      const active = button.dataset.mode === mode;
      button.classList.toggle('on', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }
  for (const button of root.querySelectorAll('[data-mode]')) {
    button.addEventListener('click', () => changeMode(button.dataset.mode));
  }

  function paintPage() {
    const start = page * pageSize;
    const end = Math.min(matches.length, start + pageSize);
    list.innerHTML = matches.length
      ? matches.slice(start, end).map((row, i) => resultRow(row, i + start, paired(), esc)).join('')
      : '<p>No matching paths. Change the search or reset the filters.</p>';
    count.textContent = matches.length
      ? number(start + 1) + '–' + number(end) + ' of ' + number(matches.length) + ' paths'
      : '0 paths';
    back.disabled = page === 0;
    next.disabled = end >= matches.length;
    report.disabled = !matches.length || matches.length > reportLimit;
    find('[data-export-note]').textContent = matches.length > reportLimit
      ? 'Narrow the search to 10,000 paths or fewer to save a JSON report.'
      : 'A JSON report includes the matching virtual paths, member names and record metadata. No local source filenames or assets are attached.';
  }

  async function search(token) {
    const text = query.value.trim().toLowerCase().replaceAll('\\', '/');
    const crc = /^0x[0-9a-f]{1,8}$/.test(text) ? Number.parseInt(text.slice(2), 16) : null;
    const kind = filter.value;
    const found = [];
    let overlaps = 0, scanned = 0;
    for (const row of compareTre(sources.A, sources.B)) {
      if (++scanned % 16384 === 0) {
        await new Promise(resolve => setTimeout(resolve, 0));
        if (token !== job || !root.isConnected) return;
      }
      if (row.a && row.b) overlaps++;
      if (!matchesFilter(row, kind)) continue;
      if (crc !== null ? row.a?.crc !== crc && row.b?.crc !== crc :
        text && !row.path.includes(text) && !row.a?.member?.includes(text) && !row.b?.member?.includes(text)) continue;
      found.push(row);
    }
    if (token !== job || !root.isConnected) return;
    matches = found;
    page = 0;
    find('[data-summary]').textContent = paired()
      ? number(overlaps) + ' shared paths across both indexes. Shared names can conflict. Checksums describe stored bytes and can change with compression. Contents are never compared.'
      : 'Expand any path for compression, byte offsets and CRC details. Add a second index to compare paths.';
    paintPage();
  }

  function refresh(delay = 0) {
    const token = ++job;
    clearTimeout(timer);
    results.hidden = !sources.A && !sources.B;
    matches = [];
    list.replaceChildren();
    count.textContent = 'Searching…';
    back.disabled = next.disabled = report.disabled = true;
    for (const option of filter.querySelectorAll('[data-both]')) option.disabled = !paired();
    if (filter.selectedOptions[0]?.disabled) filter.value = 'all';
    if (!results.hidden) timer = setTimeout(() => search(token), delay);
  }

  query.addEventListener('input', () => refresh(140));
  filter.addEventListener('change', () => refresh());
  find('[data-reset]').addEventListener('click', () => {
    query.value = '';
    filter.value = 'all';
    refresh();
    query.focus();
  });
  back.addEventListener('click', () => { page--; paintPage(); });
  next.addEventListener('click', () => { page++; paintPage(); });
  report.addEventListener('click', () => {
    if (!matches.length || matches.length > reportLimit) return;
    const describe = index => index && ({
      format: index.format, version: index.version, count: index.count, bytes: index.bytes,
      sorted: index.sorted, crcErrors: index.crcErrors
    });
    ctx.save('archive-paths.json', {
      schema: 'outpost.tre-metadata/1', a: describe(sources.A), b: describe(sources.B), rows: matches
    });
  });

  for (const slot of root.querySelectorAll('[data-slot]')) {
    const side = slot.dataset.slot;
    const picker = slot.querySelector('[data-picker]');
    const open = slot.querySelector('[data-open]');
    const clear = slot.querySelector('[data-clear]');
    const progress = slot.querySelector('[data-progress]');
    const error = slot.querySelector('[data-error]');
    const info = slot.querySelector('[data-info]');
    let controller = null, name = '';

    function display() {
      info.innerHTML = sourceInfo(sources[side], name, side, esc);
      open.textContent = sources[side] ? 'Replace file' : 'Choose file';
      open.disabled = Boolean(controller);
      clear.hidden = !controller && !sources[side];
      clear.textContent = controller ? 'Cancel' : 'Remove';
      progress.textContent = controller ? 'Reading index…' : 'or drop a file here';
    }
    display();
    async function read(file) {
      if (!file || controller) return;
      error.hidden = true;
      controller = new AbortController();
      const { signal } = controller;
      display();
      try {
        const index = await readTreIndex(file, { signal, onProgress(done, total) {
          if (!root.isConnected) return controller?.abort();
          progress.textContent = number(done) + ' of ' + number(total) + ' paths';
        } });
        if (signal.aborted || !root.isConnected) return;
        sources[side] = index;
        name = file.name;
        refresh();
        updateDraft();
      } catch (reason) {
        if (!signal.aborted) {
          error.textContent = reason.message + (sources[side] ? ' The previous index remains open.' : '');
          error.hidden = false;
        }
      } finally {
        controller = null;
        display();
      }
    }
    open.addEventListener('click', () => picker.click());
    picker.addEventListener('change', () => { read(picker.files[0]); picker.value = ''; });
    clear.addEventListener('click', () => {
      if (controller) return controller.abort();
      sources[side] = null;
      name = '';
      error.hidden = true;
      display();
      refresh();
      updateDraft();
      open.focus();
    });
    slot.addEventListener('dragover', event => {
      event.preventDefault();
      slot.classList.add('treOver');
    });
    slot.addEventListener('dragleave', event => {
      if (!slot.contains(event.relatedTarget)) slot.classList.remove('treOver');
    });
    slot.addEventListener('drop', event => {
      event.preventDefault();
      slot.classList.remove('treOver');
      if (event.dataTransfer.files.length === 1) read(event.dataTransfer.files[0]);
      else {
        error.textContent = 'Drop a single .tre or .toc file here.';
        error.hidden = false;
      }
    });
  }

  const draft = find('[data-draft]');
  const loose = find('[data-loose]');
  const folder = find('[data-folder]');
  const chooseFolder = find('[data-folder-add]');
  const folderReview = find('[data-folder-review]');
  const keepParent = find('[data-folder-parent]');
  const acceptFolder = find('[data-folder-accept]');
  let pending = [];
  const replacement = find('[data-replacement]');
  const output = find('[data-name]');
  const addError = find('[data-add-error]');
  const tally = find('[data-tally]');
  const rights = find('[data-rights]');
  const download = find('[data-download]');
  const status = find('[data-write-status]');
  const cancel = find('[data-cancel]');
  const empty = find('[data-empty]');
  const items = [];
  let requestedPath = '', writer;

  function updateDraft() {
    if (writer) return;
    const targets = new Map();
    for (const [i, { file, path: target }] of items.entries()) {
      const caption = draft.querySelector('[data-caption="' + i + '"]');
      try {
        const path = creatorPath(file, target);
        const seen = targets.get(path);
        if (seen !== undefined) throw new Error('Same target as file ' + (seen + 1) + '. Choose a different path.');
        targets.set(path, i);
        let hit = false, warning = false;
        const details = ['A', 'B'].filter(side => sources[side]).map(side => {
          const entry = lookupTre(sources[side], path);
          if (!entry) return side + ' · no match';
          hit = true;
          const flags = [];
          if (entry.marker) flags.push(entry.marker === 'deleted' ? 'deletion marker' : entry.marker);
          if (entry.crcValid === false) flags.push('path CRC mismatch');
          if (flags.length) warning = true;
          return side + ' · ' + (flags.join(', ') || 'file entry');
        });
        caption.textContent = [path, code(pathCrc(path)), ...details].join(' · ');
        caption.classList.toggle('warm', hit && !warning);
        caption.classList.toggle('warn', warning);
      } catch (reason) {
        caption.classList.remove('warm');
        caption.classList.add('warn');
        caption.textContent = reason.message;
      }
    }
    download.disabled = true;
    tally.classList.remove('warn');
    if (!items.length) {
      tally.textContent = 'Add files to see the archive size.';
      return;
    }
    try {
      const plan = planTre(items);
      if (!/^[a-z0-9_-][a-z0-9_.-]{0,74}\.tre$/i.test(output.value) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(output.value)) {
        throw new Error('Choose a simple download name ending in .tre.');
      }
      tally.textContent = number(items.length) + (items.length === 1 ? ' file · ' : ' files · ') +
        bytes(plan.bytes) + ' including the index';
      download.disabled = !rights.checked || pending.length > 0;
    } catch (reason) {
      tally.textContent = reason.message;
      tally.classList.add('warn');
    }
  }

  function edited() {
    rights.checked = false;
    status.textContent = '';
    updateDraft();
  }

  function renderDraft() {
    empty.hidden = !items.length;
    draft.innerHTML = items.map(({ file, path }, i) => `<div class="treInput column">
      <div class="pair full">
        <strong class="wrap">${i + 1}. ${esc(file.name)} <span class="small">· ${bytes(file.size)}</span></strong>
        <button class="lnk small" type="button" data-remove="${i}" aria-label="Remove file ${i + 1}">Remove</button>
      </div>
      <label class="field">Target game path
        <input data-path="${i}" value="${esc(path)}" maxlength="511" autocomplete="off" spellcheck="false">
      </label>
      <span class="small mono" data-caption="${i}"></span>
    </div>`).join('');
    edited();
  }

  function addFiles(files, target, fromFolder = false) {
    if (!files.length || writer) return;
    changeMode('build');
    if (files.length + items.length > treLimits.files) {
      addError.textContent = 'A draft can contain up to 128 files.';
      addError.hidden = false;
      return;
    }
    addError.hidden = true;
    for (const file of files) items.push({ file, path: fromFolder ? folderPath(file) : target || file.name });
    renderDraft();
    draft.querySelector('[data-path="' + (items.length - files.length) + '"]').focus();
  }
  find('[data-add]').addEventListener('click', () => loose.click());
  loose.addEventListener('change', () => { addFiles(loose.files); loose.value = ''; });
  function folderPath(file) {
    const path = file.webkitRelativePath;
    return keepParent.checked ? path : path.slice(path.indexOf('/') + 1);
  }
  function cancelFolder() {
    pending = [];
    folderReview.hidden = true;
    updateDraft();
  }
  function showExample() {
    if (!pending.length) return;
    find('[data-folder-example]').textContent = 'First target · ' + folderPath(pending[0]);
  }
  chooseFolder.hidden = !('webkitdirectory' in folder);
  chooseFolder.onclick = () => folder.click();
  keepParent.onchange = showExample;
  folder.onchange = () => {
    if (!folder.files.length || writer) return;
    cancelFolder();
    const files = folder.files;
    const rootName = files[0].webkitRelativePath.split('/')[0];
    let count = 0;
    for (const file of files) {
      if (!treExtensions.some(ext => file.name.toLowerCase().endsWith(ext))) continue;
      if (!file.webkitRelativePath.startsWith(rootName + '/')) continue;
      if (++count <= treLimits.files) pending.push(file);
    }
    const skipped = files.length - count;
    folder.value = '';
    if (!count || count + items.length > treLimits.files) {
      pending = [];
      addError.textContent = count
        ? `${count} supported files found. Choose a smaller folder with at most ${treLimits.files - items.length} files.`
        : 'No supported files with relative paths were found. Check the file list below.';
      addError.hidden = false;
      return;
    }
    addError.hidden = true;
    keepParent.checked = false;
    find('[data-folder-info]').textContent = `${rootName} · ${count} supported, ${skipped} skipped. Check every target before packing.`;
    folderReview.hidden = false;
    showExample();
    updateDraft();
    keepParent.focus();
  };
  find('[data-folder-cancel]').onclick = () => { cancelFolder(); chooseFolder.focus(); };
  acceptFolder.onclick = () => {
    const files = pending;
    cancelFolder();
    addFiles(files, '', true);
  };
  list.addEventListener('click', event => {
    const button = event.target.closest('[data-target]');
    if (!button || writer) return;
    requestedPath = matches[Number(button.dataset.target)].path;
    replacement.accept = requestedPath.slice(requestedPath.lastIndexOf('.'));
    replacement.click();
  });
  replacement.addEventListener('change', () => {
    addFiles(replacement.files, requestedPath);
    requestedPath = '';
    replacement.value = '';
  });
  draft.addEventListener('click', event => {
    const button = event.target.closest('[data-remove]');
    if (!button || writer) return;
    items.splice(Number(button.dataset.remove), 1);
    addError.hidden = true;
    renderDraft();
  });
  draft.addEventListener('input', event => {
    if (!event.target.matches('[data-path]') || writer) return;
    items[Number(event.target.dataset.path)].path = event.target.value;
    edited();
  });
  empty.addEventListener('click', () => {
    if (writer) return;
    if (items.length && !window.confirm(`Remove all ${items.length} files and their edited target paths from this draft?`)) return;
    items.length = 0;
    addError.hidden = true;
    renderDraft();
  });
  output.addEventListener('input', edited);
  rights.addEventListener('change', updateDraft);
  cancel.addEventListener('click', () => writer?.abort());
  download.addEventListener('click', async () => {
    if (writer) return;
    updateDraft();
    if (download.disabled) return;
    writer = new AbortController();
    const controls = root.querySelectorAll('[data-view="build"] input, [data-view="build"] button:not([data-cancel]), [data-mode]');
    for (const control of controls) control.disabled = true;
    cancel.hidden = false;
    try {
      const archive = await createTre(items, {
        signal: writer.signal,
        approved: rights.checked,
        onProgress(done, total) {
          if (!root.isConnected) writer.abort();
          status.textContent = 'Packing files · ' + number(done) + ' of ' + number(total);
        }
      });
      if (!writer.signal.aborted && root.isConnected) {
        downloadTre(output.value, archive);
        status.textContent = 'Download requested · ' + number(archive.size) + ' bytes';
      }
    } catch (reason) {
      status.textContent = writer.signal.aborted ? 'Packaging canceled.' : reason.message;
    } finally {
      writer = null;
      for (const control of controls) control.disabled = false;
      cancel.hidden = true;
      updateDraft();
    }
  });
  renderDraft();
}
