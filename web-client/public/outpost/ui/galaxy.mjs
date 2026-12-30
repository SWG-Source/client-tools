import { clientId, clientKit, clientPaths, validateClient } from '../client.mjs';
import { parseData } from '../parse.mjs';
import { downloadPlayer } from './community.mjs';

const size = n => (n / 1048576).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' MiB';
const eligible = item => item.id === clientId && item.delivery?.kit === clientKit;

function packageCard({ state, esc, icon }, item) {
  const pack = state.player;
  if (!pack || pack.id !== item.id || !state.community) return '';
  return `<section class="box stack gf-download">
    <span class="eyebrow">${icon('download')} For players on ${esc(pack.galaxy)} only</span>
    <h2>${esc(pack.galaxy)} · ${esc(pack.version)}</h2>
    <p>Prepared by ${esc(pack.credit)}. This update belongs to ${esc(pack.galaxy)}. Check its name and release with your operator first.
    Start with the installation notes. Keep the matching file list, license and credit with the archive.</p>
    <div class="actions">
      <button class="btn primary" data-player="archive">${icon('download')} Download TRE · ${size(pack.archive.bytes)}</button>
      <button class="btn" data-player="descriptor">Client file list</button>
      <button class="smallbtn soft" data-player="readme">Setup notes</button>
      <button class="smallbtn soft" data-player="license">License</button>
      <button class="smallbtn soft" data-player="notice">Credits</button>
    </div>
    <div aria-live="polite" data-player-status></div>
    <details><summary>Compare SHA-256 with your operator</summary>
      <p>${esc(pack.archive.name)}</p><code>${esc(pack.archive.sha256)}</code>
      <p>client.json</p><code>${esc(pack.descriptorSha256)}</code></details>
  </section>`;
}

function checker(ctx) {
  const { state, icon } = ctx;
  const local = state.mode === 'local';
  return `<section class="box stack gf-check">
    <div class="eyebrow">${icon('search')} Player files</div>
    <h2>Check your files</h2>
    <p>${local ? 'Check the selected game folder for the 34 client resources. Add your operator’s client.json for an exact comparison.'
      : 'Use your operator’s client.json to check a downloaded TRE here. To check an installed folder, open this listing from Mods in your Web Client.'}</p>
    <div class="gf-inputs">
      <label class="field">Operator file list · client.json<input type="file" data-gf-receipt accept=".json,application/json"></label>
      <label class="field">Downloaded archive · optional<input type="file" data-gf-archive accept=".tre"></label>
    </div>
    <div data-gf-summary aria-live="polite"></div>
    <div class="actions">
      ${local ? '<button class="btn primary" data-gf-installed>Check selected game folder</button>' : ''}
      <button class="btn" data-gf-verify disabled>Verify downloaded TRE</button>
      <button class="smallbtn soft" data-gf-reset>Clear</button>
    </div>
    <small>These checks run on your computer. No files are uploaded or installed.</small>
    <div data-gf-result aria-live="polite"></div>
  </section>`;
}

export function renderGalaxyFiles(ctx, item) {
  if (!item.delivery) return '';
  const { esc, icon, link } = ctx;
  const { delivery } = item;
  const from = (url, label, style = 'btn') => `<a class="${style}" href="${esc(url)}" target="_blank"
    rel="noopener noreferrer" data-community-referral="feature/${esc(item.id)}">${label} ${icon('arrow')}</a>`;
  const pin = item.source + '/tree/' + delivery.kit;
  return `<div class="gf-files stack" data-gf>
    <div class="gf-columns">
      <section class="box stack">
        <span class="eyebrow">${icon('monitor')} Join a galaxy</span>
        <h2>Play on ${esc(delivery.galaxy)}</h2>
        <p>Install or update the client with the galaxy’s launcher. Choose that patched game folder on the Web Client start page. Keep each galaxy in a separate folder.</p>
        <div class="actions">${from(delivery.launcher, 'Get client files', 'btn primary')}
          ${ctx.state.mode === 'local' ? '<a href="/" class="smallbtn soft">Web Client start page</a>' : ''}</div>
        <details><summary>Client update ${esc(delivery.version)} · ${size(delivery.bytes)}</summary>
          <p>${from(delivery.client,'View the listed update','lnk')}</p>
          <p>The launcher supplies the complete installation. This catalog records one custom content update. Your launcher may have a newer release.</p>
          <small>Update SHA-256</small><br><code>${esc(delivery.sha256)}</code>
        </details>
        <small>Check ship availability with the galaxy operator. The launcher version alone cannot confirm it.</small>
      </section>
      <section class="box stack">
        <span class="eyebrow">${icon('globe')} Run a galaxy</span>
        <h2>Host at home</h2>
        <p>Build the client patch and the matching server files together from your own game data. Players need the client files even if you run the server on the same machine.</p>
        <div class="actions">${from(pin,'Client and server source')}
          ${link('guides/Galaxy-files','Setup guide','smallbtn soft')}</div>
        <details><summary>Source revision · ${esc(delivery.kit.slice(0, 10))}</summary>
          <code>${esc(delivery.kit)}</code>
          ${eligible(item) ? `<p>34 player resources · 9 server resources · 8 shared resources</p>
          <p>The operator package includes the server seat changes, Java scripts and template registrations for review.</p>
          <a download href="resources/kit-index.json">Download the build file list</a>` : ''}
        </details>
        <small>Review the license and your galaxy’s requirements before distributing any files.</small>
      </section>
    </div>
    ${packageCard(ctx, item)}
    ${eligible(item) ? checker(ctx) : ''}
  </div>`;
}

async function digest(buffer) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
}

async function folder(ctx) {
  const response = await fetch('api/coverage', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Outpost-Token': ctx.state.token },
    credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(45000),
    body: JSON.stringify({ id: clientId, kit: clientKit }),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Couldn’t check the game folder. Reload Mods.');
  const expected = new Set(clientPaths);
  if (result.files?.length !== expected.size || result.files.some(row => !expected.delete(row.path)))
    throw Error('Incomplete check. Reload the Web Client.');
  return result;
}

function comparison({ esc }, check, receipt) {
  const expected = new Map(receipt?.files.map(row => [row.path, row.sha256]));
  const issues = [];
  for (const file of check.files) {
    const status = file.status !== 'present' ? file.status : expected.size && expected.get(file.path) !== file.sha256 ? 'different' : '';
    if (status) issues.push(`<li><strong>${esc(status)}</strong> <code>${esc(file.path)}</code></li>`);
  }
  const outcome = expected.size ? 'match the supplied file list' : 'were found without a version check';
  return `<div class="stack"><p class="callout${issues.length || !expected.size ? ' attn' : ''}">${check.files.length - issues.length} of ${check.files.length} client files ${outcome}.</p>
    ${issues.length ? `<details open><summary>${issues.length} files to check</summary><ul>${issues.join('')}</ul></details>` : ''}
    ${check.notes.map(note => `<p>${esc(note)}</p>`).join('')}</div>`;
}

export function bindGalaxyFiles(ctx) {
  const box = ctx.root.querySelector('[data-gf]');
  if (!box) return;
  const controls = [...box.querySelectorAll('[data-player]')];
  for (const control of controls) control.onclick = async () => {
    const feedback = box.querySelector('[data-player-status]');
    controls.forEach(el => { el.disabled = true; });
    feedback.textContent = 'Checking the download…';
    try {
      await downloadPlayer(ctx, control.dataset.player);
      feedback.textContent = 'File checked. See your browser downloads.';
    } catch (e) { feedback.textContent = e.message; }
    finally { controls.forEach(el => { el.disabled = false; }); }
  };
  const receipt = box.querySelector('[data-gf-receipt]');
  if (!receipt) return;
  const archive = box.querySelector('[data-gf-archive]');
  const verify = box.querySelector('[data-gf-verify]');
  const installed = box.querySelector('[data-gf-installed]');
  const summary = box.querySelector('[data-gf-summary]');
  const output = box.querySelector('[data-gf-result]');
  let selected, epoch = 0;
  const update = () => {
    verify.disabled = !selected || !archive.files.length;
    if (installed) installed.disabled = !!receipt.files.length && !selected;
  };
  const problem = e => `<p class="callout error">${ctx.esc(e.message)}</p>`;
  receipt.onchange = async () => {
    const turn = ++epoch;
    selected = null;
    summary.textContent = output.textContent = '';
    update();
    const file = receipt.files[0];
    if (!file) return;
    try {
      if (file.size > 2 * 1024 * 1024) throw Error('Choose a client.json smaller than 2 MiB.');
      const bytes = await file.arrayBuffer();
      const item = validateClient(parseData(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      const hash = await digest(bytes);
      if (turn !== epoch) return;
      selected = item;
      summary.innerHTML = `<strong>${ctx.esc(item.galaxy)} · ${ctx.esc(item.version)}</strong>
        <p>${ctx.esc(item.credit)} · Compare this file list’s SHA-256 with your operator before using it.</p><code>${hash}</code>`;
      update();
    } catch (e) { if (turn === epoch) summary.innerHTML = problem(e); }
  };
  archive.onchange = () => { output.textContent = ''; update(); };
  box.querySelector('[data-gf-reset]').onclick = () => {
    receipt.value = archive.value = '';
    receipt.onchange();
  };
  const run = async fn => {
    const fields = box.querySelectorAll('.gf-check button, .gf-check input');
    fields.forEach(f => { f.disabled = true; });
    output.textContent = 'Checking files…';
    try { output.innerHTML = await fn(); }
    catch (e) { output.innerHTML = problem(e); }
    finally { fields.forEach(f => { f.disabled = false; }); update(); }
  };
  verify.onclick = () => run(async () => {
    const file = archive.files[0];
    if (!file || file.size !== selected.archive.bytes || await digest(await file.arrayBuffer()) !== selected.archive.sha256)
      throw Error('This archive differs from the operator’s file list. Keep the original installation and get the matching release.');
    return '<p class="callout">The archive matches the file list. Follow the operator’s setup notes and check the installed folder before playing.</p>';
  });
  if (installed) installed.onclick = () => run(async () => comparison(ctx, await folder(ctx), selected));
}
