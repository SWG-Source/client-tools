import { reviewFile } from './share.mjs';
import { parseData } from '../parse.mjs';

const number = new Intl.NumberFormat();
const maxDescriptor = 8192;
const maxFile = 2 * 1024 * 1024;
const releaseName = file => file.kind === 'project' ? 'v' + file.version : 'Revision ' + file.version;
const publisher = (ctx, id) => ctx.state.registries?.find(row => row.id === id);

function identity({ esc }, row) {
  return `<dl class="registry-identity">
    <div><dt>Publisher ID</dt><dd>${esc(row.id)}</dd></div>
    ${row.counts ? `<div><dt>Signed catalog</dt><dd>Projects · ${esc(row.counts.projects)} &nbsp; Collections · ${esc(row.counts.collections)} &nbsp; Galaxy features · ${esc(row.counts.features)}</dd></div>` : ''}
    ${row.verifiedAt ? `<div><dt>Last verified</dt><dd>${esc(new Date(row.verifiedAt).toLocaleString())}</dd></div>` : ''}
    ${row.communityURL && !row.primary ? `<div><dt>Community</dt><dd><a href="${esc(row.communityURL)}" target="_blank" rel="noopener noreferrer">${esc(new URL(row.communityURL).host)}</a></dd></div>` : ''}
    <div><dt>Catalog host</dt><dd>${esc(row.origin)}</dd></div>
    <div><dt>Key fingerprint · SHA-256</dt><dd><code>${esc(row.fingerprint)}</code></dd></div>
  </dl>`;
}

function status({ esc }, row) {
  const verified = row.sequence != null;
  const offline = row.status === 'offline' || !!row.error;
  const label = offline ? 'Offline' : verified ? 'Verified' :
    row.status === 'unchecked' ? 'Not checked' : 'Bundled';
  const checked = row.checkedAt
    ? `Last check <time datetime="${esc(row.checkedAt)}">${esc(new Date(row.checkedAt).toLocaleString())}</time>`
    : 'Never checked';
  const copy = verified ? `${offline ? 'Last verified catalog' : 'Catalog'} ${esc(row.sequence)}`
    : row.primary ? 'Using bundled listings' : 'No verified catalog yet';
  return `<div class="row small">
    <span class="badge ${offline ? 'yellow' : verified ? 'green' : ''}">${label}</span>
    <span>${copy}</span><span>${checked}</span>
    ${row.paused ? '<span class="warm">Automatic checks paused</span>' : ''}
  </div>`;
}

function controls({ icon, esc }, row) {
  function action(name, label, symbol, style = 'soft') {
    return `<button type="button" class="smallbtn ${style}" data-registry-action="${name}"
      aria-label="${label} · ${esc(row.name)}">${symbol ? icon(symbol) : ''}${label}</button>`;
  }
  if (row.primary && !row.managed && !row.enabled && !row.paused)
    return action('registryConnect', 'Connect', 'plus', 'primary');
  if (row.primary && row.repairable) return '<a class="smallbtn primary" href="#updates">Review repair</a>';
  const check = row.repairable ? action('registryRepair', 'Repair catalog', 'refresh', 'primary')
    : action('registryCheck', 'Check now', 'refresh', row.paused ? '' : 'primary');
  if (row.managed) return check;
  if (!row.primary) return check + action('registryRemove', 'Remove', 'trash');
  return check + (row.paused ? action('registryConnect', 'Resume checks', '', 'primary')
    : action('registryPause', 'Pause checks'));
}

function fileRow(ctx, row, file, index) {
  const { esc, icon } = ctx;
  const format = file.kind === 'project' ? 'Project' : 'Collection';
  const version = esc(releaseName(file));
  const title = esc(file.title);
  const source = `<a href="${esc(file.sourceURL)}" target="_blank" rel="noopener noreferrer">
    ${icon('git')} ${esc(file.repository)} ${icon('arrow')}</a>`;
  // A matching ID in another registry says nothing about a local listing.
  const deferred = row.primary && ctx.state.deferred?.find(item => item.kind === file.kind && item.id === file.id);
  const name = row.primary && !deferred ? `<a href="#${esc(file.kind)}/${esc(file.id)}/${esc(file.version)}">${title}</a>` : title;
  return `<article class="registry-file" data-file-index="${index}">
    <div class="column">
      <h3>${name} <span class="small">${version}</span></h3>
      ${deferred ? `<p class="warm">${esc(deferred.reason)} <a href="#library/imports">Review local imports</a></p>` : ''}
      <div class="small">${format} · By ${esc(file.by)} · ${number.format(file.bytes)} bytes</div>
      <details>
        <summary>Source and checksum</summary>
        ${file.description ? `<p>${esc(file.description)}</p>` : ''}
        ${source}
        <dl class="registry-identity">
          <div><dt>File</dt><dd><code>${esc(file.path)}</code></dd></div>
          <div><dt>Commit</dt><dd><code>${esc(file.revision)}</code></dd></div>
          <div><dt>SHA-256</dt><dd><code>${esc(file.sha256)}</code></dd></div>
        </dl>
      </details>
    </div>
    <div class="actions">
      <button type="button" class="smallbtn" data-registry-review
        aria-label="Review · ${title} · ${version}">Review</button>
      <button type="button" class="smallbtn soft" data-registry-download
        aria-label="Download JSON · ${title} · ${version}">${icon('download')} Download JSON</button>
    </div>
    <div class="registry-result" role="status" data-file-result></div>
  </article>`;
}

const pageSize = 20;
function matchingFiles(row, query) {
  const current = [], previous = [];
  row.files.forEach((file, index) => {
    if (!query || [file.id, file.title, file.by, file.version].join(' ').toLowerCase().includes(query))
      (file.current ? current : previous).push(index);
  });
  return { current, previous };
}

function batch(ctx, row, results, offset, group) {
  const end = offset + pageSize;
  const more = results.length - end;
  return results.slice(offset, end).map(index => fileRow(ctx, row, row.files[index], index)).join('') +
    (more > 0 ? `<button type="button" class="smallbtn soft" data-more-files="${group}" data-offset="${end}">
      Show more · ${number.format(more)} left</button>` : '');
}

function fileResults(ctx, row, { current, previous }) {
  if (!current.length && !previous.length) return '<p role="status">No files match.</p>';
  return batch(ctx, row, current, 0, 'current') +
    (previous.length ? `<details class="registry-history"><summary>Earlier releases · ${number.format(previous.length)}</summary>
      <div data-history></div></details>` : '');
}

function files(ctx, row) {
  if (!row.files.length) return '';
  const matches = matchingFiles(row, '');
  return `<div class="registry-files full">
    <div class="pair">
      <h3>Reviewed files <span class="small" data-file-total>· ${number.format(matches.current.length)}</span></h3>
      ${row.files.length > 8 ? `<label class="field"><input type="search" data-file-filter
        aria-label="Find files from ${ctx.esc(row.name)}" placeholder="Find a file"></label>` : ''}
    </div>
    <div data-file-results>${fileResults(ctx, row, matches)}</div>
  </div>`;
}

function sourceCard(ctx, row) {
  const { esc, icon } = ctx;
  const problem = row.error || (row.status === 'offline' && 'Couldn’t reach the publisher. Try checking again.');
  const extra = !row.primary;
  return `<section class="box registry-source" data-registry="${esc(row.id)}">
    <div class="pair full">
      <div class="column">
        <div class="eyebrow">${icon(extra ? 'layers' : 'globe')} ${extra ? 'Additional registry' : 'Primary registry'}
          ${row.managed ? ' · Operator managed' : ''}</div>
        <h2 tabindex="-1">${esc(row.name)}</h2>
      </div>
      <div class="actions">${controls(ctx, row)}</div>
    </div>
    ${status(ctx, row)}
    ${extra ? '<p>Check this publisher manually. Its files stay separate until you open and import them.</p>'
      : !row.enabled && !row.managed && !row.paused
        ? '<p>Connect to get new listings and reviewed files from SWG Source. The bundled catalog works without a connection.</p>'
        : ''}
    <details data-publisher-details>
      <summary>Publisher details</summary>
      ${identity(ctx, row)}
    </details>
    ${problem ? `<p class="callout attn full">${esc(problem)}</p>` : ''}
    ${row.fileError ? `<p class="callout attn full">File index · ${esc(row.fileError)}</p>` : ''}
    ${!row.files.length && row.sequence != null && !row.fileError
      ? '<p class="small">No reviewed downloads are available from this publisher.</p>' : ''}
    <div class="registry-result" data-source-result role="status"></div>
    ${files(ctx, row)}
  </section>`;
}

export function renderRegistries(ctx) {
  const { state, icon, link } = ctx;
  if (state.mode !== 'local' || !state.registries?.length) {
    return `<section class="box"><h1>Registries</h1>
      <p>Open Mods in your local Web Client to manage registries.</p>${link('discover', 'Browse mods')}</section>`;
  }
  return `<div class="registry-page wrap">
    <header class="lead">
      <div class="pair full">
        <h1>Registries</h1>
        <div class="actions">
          ${link('open', 'Open a file', 'smallbtn soft')}
          <button type="button" class="smallbtn" data-registry-choose>${icon('plus')} Add registry</button>
          <input hidden type="file" accept=".json,application/json" aria-label="Choose a registry JSON file">
        </div>
      </div>
      <p>Check publishers and download verified files. Your setup stays the same until you review and apply changes.</p>
    </header>
    ${state.registryWarning ? '<p class="callout attn">' + ctx.esc(state.registryWarning) + '</p>' : ''}
    ${state.inactiveRegistries ? `<div class="pair box">
      <p>Inactive publisher copies · ${ctx.esc(state.inactiveRegistries)}</p>
      <button type="button" class="smallbtn" data-clear-inactive>Clear unused copies</button>
    </div>` : ''}
    <div class="registry-result" data-page-result role="status"></div>
    <form class="box registry-preview" hidden>
      <div class="eyebrow">${icon('lock')} Confirm publisher</div>
      <div class="column full" data-preview></div>
      <label><input type="checkbox" required> I verified this fingerprint with the publisher through a separate channel.</label>
      <div class="actions">
        <button type="submit" class="btn primary" disabled>Trust and add</button>
        <button type="button" class="smallbtn soft" data-registry-cancel>Cancel</button>
      </div>
      <div class="registry-result" data-add-result role="status"></div>
    </form>
    ${state.registries.map(row => sourceCard(ctx, row)).join('')}
  </div>`;
}

async function request(ctx, path, data) {
  let response;
  try {
    response = await fetch('api/' + path, {
      method: 'POST', cache: 'no-store', credentials: 'same-origin', redirect: 'error',
      signal: AbortSignal.timeout(45000),
      headers: { 'Content-Type': 'application/json', 'X-Outpost-Token': ctx.state.token },
      body: JSON.stringify(data)
    });
  } catch {
    throw new Error('Couldn’t reach your Web Client. Reconnect and try again.');
  }
  if (!response.ok) {
    const reason = await response.json().catch(() => null);
    throw new Error(reason?.error || 'The request failed. Check the registry and try again.');
  }
  return response;
}

async function verifiedFile(ctx, row, file) {
  const response = await request(ctx, 'download', {
    id: row.id, kind: file.kind, project: file.id, version: file.version, sha256: file.sha256,
    revision: ctx.state.revision
  });
  const bytes = await response.arrayBuffer().catch(() => {
    throw new Error('Download interrupted. Check the connection and try again.');
  });
  if (bytes.byteLength !== file.bytes || bytes.byteLength > maxFile)
    throw new Error('The file size changed. Check this registry before trying again.');
  // The gateway verifies the signed record and the complete document. Check
  // the bytes again in browsers with Web Crypto, then save them unchanged.
  if (globalThis.crypto?.subtle) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (Array.from(digest, value => value.toString(16).padStart(2, '0')).join('') !== file.sha256)
      throw new Error('The downloaded file does not match this release. Check the registry and try again.');
  }
  return bytes;
}

function saveFile(row, file, bytes) {
  const a = document.createElement('a');
  a.download = row.id + '-' + file.id + '-' + file.version + '.' + file.kind + '.json';
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/json' }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  return a.download;
}

function message(ctx, target, text, failed = false) {
  if (!target?.isConnected) {
    if (text) ctx.notify(text);
    return;
  }
  target.classList.toggle('warn', failed);
  target.textContent = text;
}

function checked(row) {
  if (row.error || row.status === 'offline') return 'Couldn’t refresh ' + row.name + '.';
  if (row.fileError) return 'Catalog available. Check the file index warning.';
  return row.status === 'current' ? 'Checked ' + row.name + '.' : 'Check ' + row.name + ' to load its catalog.';
}

export function bindRegistries(ctx) {
  const { root } = ctx;
  const page = root.querySelector('.registry-page');
  if (!page) return;
  const choose = page.querySelector('[data-registry-choose]');
  const input = page.querySelector('input[type="file"]');
  const form = page.querySelector('form');
  const check = form.querySelector('input[type="checkbox"]');
  const add = form.querySelector('button[type="submit"]');
  const main = page.querySelector('[data-page-result]');
  const preview = form.querySelector('[data-preview]');
  let pending;
  let busy = false;

  // Hold the descriptor and its checked fingerprint together until this
  // confirmation is accepted or dismissed. A new file always starts unchecked.
  function reset() {
    pending = null;
    form.hidden = true;
    check.checked = false;
    add.disabled = true;
    preview.replaceChildren();
    message(ctx, form.querySelector('[data-add-result]'), '');
  }

  async function run(target, progress, task) {
    if (busy) return;
    busy = true;
    const focused = document.activeElement;
    const controls = page.querySelectorAll('button:enabled, input:enabled');
    controls.forEach(control => { control.disabled = true; });
    message(ctx, target, progress);
    try {
      await task();
    } catch (error) {
      message(ctx, target, error.message, true);
    } finally {
      busy = false;
      controls.forEach(control => { control.disabled = false; });
      add.disabled = !pending || !check.checked;
      if (document.activeElement === document.body && focused?.isConnected && page.contains(focused))
        focused.focus({ preventScroll: true });
    }
  }

  async function change(action, payload, id) {
    const state = await ctx.mutate(action, payload);
    const row = state.registries.find(entry => entry.id === id);
    const text = action === 'registryClearInactive' ? 'Unused copies cleared. Your subscriptions are unchanged.'
      : action === 'registryRemove' ? 'Registry removed. Imported files and profiles are unchanged.'
      : action === 'registryPause' ? 'Automatic checks paused. You can still check manually.'
      : row ? checked(row) : 'Registry unavailable.';
    if (!page.isConnected) {
      if (ctx.route === 'registries') ctx.render();
      ctx.notify(text);
      return;
    }
    const expanded = [...page.querySelectorAll('[data-publisher-details][open]')]
      .map(details => details.closest('[data-registry]').dataset.registry);
    ctx.render();
    const sections = [...root.querySelectorAll('[data-registry]')];
    for (const section of sections) {
      if (expanded.includes(section.dataset.registry)) section.querySelector('[data-publisher-details]').open = true;
    }
    const target = sections.find(section => section.dataset.registry === id);
    const result = target?.querySelector('[data-source-result]') || root.querySelector('[data-page-result]');
    const problem = row ? row.error || row.fileError || row.status === 'offline' : !['registryRemove', 'registryClearInactive'].includes(action);
    message(ctx, result, text, action !== 'registryPause' && !!problem);
    const focus = target?.querySelector('h2') || root.querySelector('[data-registry-choose]');
    focus?.focus({ preventScroll: true });
    focus?.scrollIntoView({ block: 'nearest' });
  }

  choose.onclick = () => input.click();
  input.onchange = () => {
    const file = input.files[0];
    input.value = '';
    if (!file || busy) return;
    reset();
    void run(main, 'Reading publisher details…', async () => {
      if (!file.size || file.size > maxDescriptor) throw new Error('Choose a registry JSON file up to 8 KiB.');
      let descriptor;
      try {
        descriptor = parseData(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
      } catch {
        throw new Error('Use the publisher’s registry file in UTF-8 JSON format.');
      }
      const response = await request(ctx, 'registry-preview', { descriptor });
      const row = await response.json();
      if (!page.isConnected) return;
      if (!row?.id || row.id !== descriptor?.id || !row.name || !row.origin || !/^[0-9a-f]{64}$/i.test(row.fingerprint))
        throw new Error(row?.error || 'Couldn’t verify the publisher details. Choose a different registry file.');
      if (publisher(ctx, row.id)) throw new Error('A registry with that publisher ID is already listed.');
      pending = { descriptor, id: row.id, fingerprint: row.fingerprint };
      preview.innerHTML = `<h2 tabindex="-1">${ctx.esc(row.name)}</h2>${identity(ctx, row)}`;
      form.hidden = false;
      message(ctx, main, '');
      preview.querySelector('h2').focus();
    });
  };
  check.onchange = () => { add.disabled = !pending || !check.checked || busy; };
  form.querySelector('[data-registry-cancel]').onclick = () => {
    reset();
    choose.focus();
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (busy || !pending || !check.checked) return;
    const { descriptor, id, fingerprint } = pending;
    void run(form.querySelector('[data-add-result]'), 'Adding and checking…',
      () => change('registryAdd', { descriptor, fingerprint }, id));
  };

  page.querySelector('[data-clear-inactive]')?.addEventListener('click', () => {
    if (window.confirm('Clear the saved catalogs and release history for unavailable or retired publishers? Imports and profiles will stay in your library.'))
      void run(main, 'Clearing unused copies…', () => change('registryClearInactive', {}));
  });

  for (const section of page.querySelectorAll('[data-registry]')) {
    const row = publisher(ctx, section.dataset.registry);
    const filter = section.querySelector('[data-file-filter]');
    const results = section.querySelector('[data-file-results]');
    let matches = matchingFiles(row, '');
    function historyRows(expand) {
      const history = results?.querySelector('.registry-history');
      if (!history) return;
      history.ontoggle = () => {
        const target = history.querySelector('[data-history]');
        if (history.open && !target.childElementCount)
          target.innerHTML = batch(ctx, row, matches.previous, 0, 'previous');
      };
      if (expand) history.open = true;
    }
    historyRows(false);
    if (filter) filter.oninput = () => {
      const query = filter.value.trim().toLowerCase();
      matches = matchingFiles(row, query);
      section.querySelector('[data-file-total]').textContent = '· ' + number.format(matches.current.length);
      results.innerHTML = fileResults(ctx, row, matches);
      historyRows(!!query);
    };
    section.onclick = event => {
      const button = event.target.closest('button');
      if (!button || button.disabled || busy) return;
      if (button.dataset.moreFiles) {
        const group = button.dataset.moreFiles;
        button.insertAdjacentHTML('afterend', batch(ctx, row, matches[group], Number(button.dataset.offset), group));
        const next = button.nextElementSibling;
        button.remove();
        next?.querySelector('a, summary, button')?.focus();
        return;
      }
      const reviewing = button.hasAttribute('data-registry-review');
      if (reviewing || button.hasAttribute('data-registry-download')) {
        const node = button.closest('[data-file-index]');
        const file = row.files[node.dataset.fileIndex];
        const target = node.querySelector('[data-file-result]');
        void run(target, 'Downloading and checking the file…', async () => {
          const bytes = await verifiedFile(ctx, row, file);
          if (!page.isConnected) return;
          if (reviewing) return reviewFile(ctx, bytes);
          const filename = saveFile(row, file, bytes);
          message(ctx, target, filename + ' sent to your browser downloads.');
        });
        return;
      }
      const action = button.dataset.registryAction;
      if (!action) return;
      if (action === 'registryRepair' && !window.confirm(`Replace the unreadable copy of ${row.name} with a fresh catalog signed by this publisher? Your imports and profiles will stay in the library.`)) return;
      if (action === 'registryRemove' && !window.confirm(`Remove ${row.name} from Registries? Your imports and saved profiles will stay in the library.`)) return;
      const progress = action === 'registryRemove' ? 'Removing…' : action === 'registryPause' ? 'Pausing…' : 'Checking publisher…';
      void run(section.querySelector('[data-source-result]'), progress, () => change(action, { id: row.id }, row.id));
    };
  }
}
