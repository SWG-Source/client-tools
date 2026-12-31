import { enterWorld } from './world.js';
import { signInArt } from './splash.js';
import { validHost, validHostName, validPort, validServerName } from './endpoint.js';

const $ = id => document.getElementById(id);
const panel = $('panel');
const server = $('server');
const submit = $('submit');
const account = $('account');
const login = $('login');
const roster = $('roster');
const host = $('login-host');
const port = $('login-port');
const useLocal = $('use-local');
let preset;
let signedIn;
let sessionEpoch = 0;
let checkRequest;
let loginRequest;
let fileRequest;
let checking = false;
let selectToken = '';
let selectedServer = null;
let blockedServerIp = null;
let selectPollTimer = null;
let selectingServer = false;
{
  const meta = document.querySelector?.('meta[name="swg-select-token"]');
  const raw = typeof meta?.getAttribute === 'function' ? meta.getAttribute('content') : '';
  if (typeof raw === 'string' && /^[0-9a-f]{48}$/.test(raw)) selectToken = raw;
  if (typeof meta?.remove === 'function') meta.remove();
}

const errors = {
  offline: 'No reply from LoginServer. Check the server IP, UDP login port and server status.',
  closed: 'LoginServer closed the connection. Try again when the cluster is ready.',
  incomplete: 'The server answered, but the roster did not finish loading. Please try again.',
  protocol: 'This server sent an unsupported login response.',
  version: 'LoginServer requires a different client version.',
  rejected: 'LoginServer declined this account. Check the account name and whether the server supports password-free login.',
  invalidServer: 'Enter an IPv4 address or host name and a UDP port from 1 to 65535.',
  nameNotFound: 'This server name was not found. Check the spelling and your network connection, or enter the IPv4 address of the server.',
  invalid: 'Enter an account name of up to 64 bytes.',
  busy: 'Another check is in progress. Try again in a moment.',
  inWorld: 'A character session is already open. Leave the world in the other tab first.',
  internal: 'The local gateway is unavailable. Start the web client and refresh the page.',
};

const sample = {
  maxCharacters: 8,
  galaxies: [
    { id: 1, name: 'Aurora', status: 'Online', population: 'Light', online: 43 },
    { id: 2, name: 'Meridian', status: 'Loading' },
  ],
  characters: [
    { name: 'Kira Vel', id: '10000000001', galaxyId: 1, type: 'Normal', species: "Twi'lek", template: 1869526621 },
    { name: 'Dax Corren', id: '10000000002', galaxyId: 1, type: 'Normal', species: 'Rodian', template: 3415154589 },
    { name: 'Sevi Tal', id: '10000000003', galaxyId: 2, type: 'Jedi', species: 'Human', template: 3567725168 },
  ],
};

async function api(path, data, signal) {
  const options = data ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  } : {};
  const timeout = AbortSignal.timeout(data?.action === 'browse' ? 8000 : 30000);
  const response = await fetch('/api/' + path, {
    ...options,
    mode: 'same-origin',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const contentType = response.headers?.get?.('content-type');
  const badMime = typeof contentType === 'string' && contentType.split(';', 1)[0].trim().toLowerCase() !== 'application/json';
  if (badMime || (response.ok && response.status !== 200)) {
    try { await response.body?.cancel?.(); } catch {}
    throw new Error('internal');
  }
  let result;
  try { result = await response.json(); } catch { throw new Error('internal'); }
  if (!response.ok) throw new Error(result?.error || 'internal');
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('internal');
  return result;
}

const selectErrors = {
  inWorld: 'Leave the game first',
  token: 'Invalid or expired page token. Reload the page.',
  busy: 'Another check is in progress. Try again in a moment.',
  invalidServer: 'Enter an IPv4 address or host name and a UDP port from 1 to 65535.',
  nameNotFound: 'This server name was not found. Check the spelling and your network connection, or enter the IPv4 address of the server.',
  noBlockedServer: 'No matching blocked game server to allow.',
  blockedAddress: 'That server address is not allowed.',
  internal: 'The local gateway is unavailable. Start the web client and refresh the page.',
};

async function postSelectApi(path, data) {
  const response = await fetch('/api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    mode: 'same-origin',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  let result;
  try { result = await response.json(); } catch { result = null; }
  if (result && typeof result.nextToken === 'string' && /^[0-9a-f]{48}$/.test(result.nextToken)) {
    selectToken = result.nextToken;
  }
  return { ok: response.ok, status: response.status, data: result && typeof result === 'object' ? result : {} };
}

let selectMutationEpoch = 0;
let serverBusy = false;

function syncSelectButtons() {
  const disabled = selectingServer || serverBusy || !preset;
  $('select-server').disabled = disabled;
  $('allow-blocked-server').disabled = disabled || !blockedServerIp;
}

// chosen: the player has just chosen this server. Every other look leaves an error message where it stands.
function renderServerChoice(chosen = false) {
  const note = $('server-selected-note');
  const bar = $('blocked-server-bar');
  const text = $('blocked-server-text');
  if (selectedServer && typeof selectedServer.ip === 'string') {
    // addresses the server itself named, allowed for this session, are listed too.
    const game = [selectedServer.connectionIp, ...(Array.isArray(selectedServer.named) ? selectedServer.named : [])]
      .filter(ip => typeof ip === 'string' && ip);
    const extra = game.length ? ' · Game: ' + [...new Set(game)].join(', ') : '';
    if (chosen || !note.textContent || note.textContent.startsWith('Selected: ')) {
      note.textContent = 'Selected: ' + selectedServer.ip + ':' + selectedServer.port + extra;
      note.hidden = false;
    }
  } else {
    stopSelectPoll();
    if (!note.textContent || note.textContent.startsWith('Selected: ')) {
      note.textContent = '';
      note.hidden = true;
    }
  }
  if (blockedServerIp) {
    text.textContent = 'Blocked game server address: ' + blockedServerIp;
    bar.hidden = false;
  } else {
    text.textContent = '';
    bar.hidden = true;
  }
  syncSelectButtons();
}

async function syncServerChoice() {
  if (selectingServer || !preset) return;
  const myEpoch = selectMutationEpoch;
  try {
    const state = await api('select-server');
    if (myEpoch !== selectMutationEpoch || selectingServer) return;
    selectedServer = state.selected ?? null;
    blockedServerIp = typeof state.blocked?.ip === 'string' ? state.blocked.ip : null;
    renderServerChoice();
    if (selectedServer) startSelectPoll();
    else stopSelectPoll();
  } catch {}
}

async function pollServerChoice() {
  if (selectingServer || !selectedServer || !preset || document.hidden) return;
  const myEpoch = selectMutationEpoch;
  try {
    const state = await api('select-server');
    if (myEpoch !== selectMutationEpoch || selectingServer) return;
    selectedServer = state.selected ?? null;
    blockedServerIp = typeof state.blocked?.ip === 'string' ? state.blocked.ip : null;
    renderServerChoice();
  } catch {}
}

function stopSelectPoll() {
  if (selectPollTimer !== null) {
    clearInterval(selectPollTimer);
    selectPollTimer = null;
  }
}

function startSelectPoll() {
  stopSelectPoll();
  if (!selectedServer) return;
  selectPollTimer = setInterval(pollServerChoice, 3000);
}

async function chooseServerForPlay() {
  if (selectingServer || serverBusy || !preset) return;
  const target = formTarget();
  const note = $('server-selected-note');
  const clear = preset.sharedGpu === true && !target.host && !port.value.trim();
  if (!clear && (!target.host || !validPort(target.port))) {
    note.textContent = selectErrors.invalidServer;
    note.hidden = false;
    return;
  }
  const token = selectToken;
  selectToken = '';
  selectMutationEpoch += 1;
  selectingServer = true;
  syncSelectButtons();
  try {
    const res = await postSelectApi('select-server', clear ? { token, clear: true } : { token, target });
    if (res.ok && (clear ? res.data.selected === null : res.data.selected)) {
      selectedServer = res.data.selected;
      blockedServerIp = typeof res.data.blocked?.ip === 'string' ? res.data.blocked.ip : null;
      if (clear) note.textContent = '';
      renderServerChoice(true);
      startSelectPoll();
      return true;
    } else {
      const msg = Object.hasOwn(selectErrors, res.data?.error) ? selectErrors[res.data.error]
        : (res.data?.error === 'blockedAddress' && typeof res.data?.message === 'string' ? res.data.message : selectErrors.internal);
      note.textContent = res.data?.error === 'blockedAddress' && typeof res.data?.message === 'string'
        ? res.data.message : msg;
      note.hidden = false;
    }
  } catch {
    note.textContent = selectErrors.internal;
    note.hidden = false;
  } finally {
    selectingServer = false;
    syncSelectButtons();
    if (!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
      note.animate?.([{ opacity: .6 }, { opacity: 1 }], 140); // repeat feedback stays legible
  }
}

async function approveBlockedServer() {
  if (selectingServer || serverBusy || !blockedServerIp || !preset) return;
  const token = selectToken;
  selectToken = '';
  selectMutationEpoch += 1;
  selectingServer = true;
  syncSelectButtons();
  const note = $('server-selected-note');
  try {
    const res = await postSelectApi('allow-server', { token, host: blockedServerIp });
    if (res.ok && res.data.selected) {
      selectedServer = res.data.selected;
      blockedServerIp = null;
      renderServerChoice(true);
    } else {
      const msg = res.data?.error === 'blockedAddress' && typeof res.data?.message === 'string'
        ? res.data.message
        : (Object.hasOwn(selectErrors, res.data?.error) ? selectErrors[res.data.error] : selectErrors.internal);
      note.textContent = msg;
      note.hidden = false;
    }
  } catch {
    note.textContent = selectErrors.internal;
    note.hidden = false;
  } finally {
    selectingServer = false;
    syncSelectButtons();
  }
}

$('select-server').onclick = chooseServerForPlay;
$('allow-blocked-server').onclick = approveBlockedServer;
if (typeof window.addEventListener === 'function') window.addEventListener('pagehide', stopSelectPoll);
if (typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && preset) syncServerChoice();
  });
}

let filesReady = false;
signInArt(login, $('world'), $('tatooine'), () => filesReady);
let nativeStops = false;   // a file is missing without which the native client stops; the browser client may still work
let selectingFolder = false;

function fileIssue({ issue, detail, ready }) {
  const messages = {
    invalid: 'That is not a full folder path. Paste the whole path, starting with a drive letter on Windows or / on Mac and Linux (no ~ and no backslashes there).',
    drives: 'Could not list drives. Paste the installation path from File Explorer.',
    folder: 'That folder could not be opened. Check the path for typing mistakes, reconnect its drive, or choose another installation.',
    startup: detail === 'client.cfg' ? 'That folder has no client.cfg. Choose the folder your game starts from.'
      : 'The game cannot start from that folder: its settings files name no game archive that is there.' + (detail ? ' Missing: ' + detail + '.' : ''),
    index: 'Could not read ' + detail + '. Select the folder containing the game archives.',
    archive: 'Missing or incomplete archive ' + detail + '. Choose a complete SWG installation.',
    assets: 'Could not load .' + detail + ' assets from these archives. Check the game installation.',
    templates: 'The game archives are missing a readable object template table.',
    reader: 'The model reader could not load a character mesh. Check the installation and try again.',
    unreadable: 'These game files could not be read. Check the installation and folder permissions.',
    files: /, | and /.test(detail) ? 'These game files are missing from the folder: ' + detail + '. Add them, or choose the folder that has them.'
      : 'This game file is missing from the folder: ' + detail + '. Add it, or choose the folder that has it.',
    settings: 'Could not read game-folders.json. Choose the installation again.',
    save: 'Cannot save the folder. Extract the web client to a writable folder and try again.',
  };
  const error = (Object.hasOwn(messages, issue) ? messages[issue] : undefined) || (Object.hasOwn(errors, issue) ? errors[issue] : undefined);
  return error ? error + (ready ? ' Your current folder is still in use.' : '') : '';
}

function displayFiles(result) {
  const { ready, folder, count, archives } = result;
  filesReady = Boolean(ready);
  nativeStops = Boolean(ready && result.missing && preset?.native);
  const section = $('client-files');
  section.classList.toggle('ready', filesReady);
  section.setAttribute('aria-busy', 'false');
  $('files-label').textContent = filesReady ? 'Game files ready' : 'Locate your game files';
  $('folder-help').hidden = filesReady;
  $('folder-path').textContent = folder || '';
  $('folder-path').hidden = !folder;
  $('folder-path').title = filesReady
    ? folder + ' · ' + (Number.isFinite(count) ? count.toLocaleString() + ' assets in ' : '') +
      (Number.isFinite(archives) ? archives : 0) + (archives === 1 ? ' archive' : ' archives')
    : folder || '';
  const error = fileIssue(result);
  $('folder-error').textContent = error;
  $('folder-error').hidden = !error;
  $('choose-folder').hidden = false;
  $('choose-folder').className = filesReady ? 'link' : 'primary';
  $('choose-folder').querySelector('span').textContent = filesReady ? 'Change folder' : 'Choose client folder';
  $('recheck-folder').hidden = filesReady;
  if (nativeStops) {
    $('files-label').textContent = 'Game files missing';
    $('folder-error').textContent = [error, fileIssue({ issue: 'files', detail: result.missing })].filter(Boolean).join(' ');
    $('folder-error').hidden = $('recheck-folder').hidden = false;
  }
  if (preset?.native) showNativeSignIn();
  $('sign-in-fields').hidden = $('sign-in-fields').disabled = !filesReady;
  submit.disabled = !filesReady || nativeStops || checking || !preset;
}

// Only the effect bits cross the navigation to the game. The native boot page
// also reads this key when opened directly or inside the multi-client host.
function setupLighting() {
  const key = 'swgWebLighting';
  const effects = $('lighting-effects');
  if (!effects) return; // A cached sign-in page may predate the optional controls.
  const boxes = [...effects.querySelectorAll('input[type="checkbox"]')];
  const note = $('lighting-note'), hint = note.textContent;
  function restore(failed = false) {
    let mask = 0;
    try {
      const saved = window.localStorage.getItem(key);
      if (/^(?:\d|[12]\d|3[01])$/.test(saved)) mask = Number(saved);
    } catch { failed = true; }
    for (const box of boxes) box.checked = Boolean(mask & Number(box.value));
    const count = boxes.filter(box => box.checked).length;
    $('lighting-count').textContent = count ? count + ' of ' + boxes.length : 'Off';
    effects.disabled = failed;
    const message = failed ? 'This browser couldn’t save lighting settings.' : hint;
    if (note.textContent !== message) note.textContent = message;
  }
  effects.onchange = () => {
    let mask = 0;
    for (const box of boxes) if (box.checked) mask |= Number(box.value);
    try { window.localStorage.setItem(key, String(mask)); }
    catch { return restore(true); }
    restore();
  };
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) restore();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) restore(); });
  restore();
  $('lighting').hidden = false;
}

// With the native client installed, signing in here opens it and signs in to the game, with the
// server and game folder chosen on this page. The game's own sign-in screen opens only if that fails.
function showNativeSignIn() {
  $('folder-help').textContent = 'Choose the SWG folder with client.cfg and the archives for your server. Your game files stay on this PC.';
  $('folder-instructions').textContent = 'Open the folder containing client.cfg and the game archives. Keep your server’s filenames.';
  host.required = port.required = account.required = false;
  if (preset.sharedGpu === true) {
    account.value = $('password').value = '';
    account.disabled = $('password').disabled = true;
    $('sign-in-fields').querySelector('.login-fields').hidden = true;
    $('password-hint').textContent = 'Sign in separately inside each client. All clients use this server and game folder. Closing a client discards its in-game settings and layouts.';
    submit.querySelector('span').textContent = 'Open multiple clients';
    return;
  }
  $('password').disabled = false;
  $('password').placeholder = 'Password';
  $('password-hint').textContent = 'Leave the password blank if the server does not use one.';
}

async function openNative() {
  if (!filesReady || selectingFolder || submit.disabled || signingIn) return;
  // The name on screen now is the one that is sent: nothing can be typed until this ends.
  const username = preset.sharedGpu === true ? '' : account.value.trim();
  account.value = username;
  lockSignIn(true);
  let opening = false;
  try { opening = await handOver(username); } catch {}
  // Guard against another submit during navigation. Restore the form if navigation stops.
  if (opening) unlockTimer = setTimeout(lockSignIn, 3000, false);
  else lockSignIn(false);
}
let signingIn = false;
let unlockTimer;

function lockSignIn(on) {
  clearTimeout(unlockTimer);
  signingIn = account.readOnly = $('password').readOnly = on;
  const lighting = $('lighting');
  if (lighting) lighting.inert = on;
  $('choose-folder').disabled = on;
  submit.disabled = on || !filesReady || nativeStops || checking || !preset || selectingFolder || serverBusy;
  submit.setAttribute('aria-busy', String(on));
  if (preset.sharedGpu === true) {
    host.readOnly = port.readOnly = on;
    useLocal.disabled = on || serverBusy;
  }
  submit.querySelector('span').textContent = on ? 'Opening game…' :
    (preset.sharedGpu === true ? 'Open multiple clients' : 'Sign in');
}

async function handOver(username) {
  $('notice').hidden = true;
  if (preset.sharedGpu === true) {
    // Never hand an account to a shared gateway, even after autofill.
    const route = preset.native;
    if (typeof route !== 'string' || !/^\/[a-z0-9-]+\/multi\.html$/.test(route) ||
        !await chooseServerForPlay()) return false;
    window.location.assign(route);
    return true;
  }
  // Without an address here, the client uses the server in the game folder's own login.cfg.
  if ((host.value.trim() || port.value.trim()) && !await chooseServerForPlay()) return false;
  if (username) {
    try {
      // The gateway keeps this in memory and hands it to the client once. Nothing is stored in the browser.
      await api('native-sign-in', { username, password: $('password').value });
    } catch (error) {
      $('notice').textContent = Object.hasOwn(errors, error?.message) ? errors[error.message] : errors.internal;
      $('notice').hidden = false;
      return false;
    }
  }
  window.location.assign(preset.native + (username ? '#sign-in' : ''));
  return true;
}

async function setupFiles(action) {
  if (selectingFolder) return;
  selectingFolder = true;
  const controller = new AbortController();
  fileRequest = controller;
  const epoch = sessionEpoch;
  $('client-files').classList.remove('ready');
  $('client-files').setAttribute('aria-busy', 'true');
  $('files-label').textContent = 'Checking game files…';
  for (const id of ['folder-path', 'folder-help', 'folder-error', 'choose-folder', 'recheck-folder',
    'notice']) $(id).hidden = true;
  // With the original client, fields that are already shown stay usable, so no letter typed meanwhile is lost.
  // Sign in waits for the answer.
  if (!preset?.native || !filesReady) $('sign-in-fields').hidden = $('sign-in-fields').disabled = true;
  try {
    const result = await api('game-files', { action }, controller.signal);
    if (controller.signal.aborted || epoch !== sessionEpoch) return;
    displayFiles(result);
  } catch (error) {
    if (controller.signal.aborted || epoch !== sessionEpoch) return;
    displayFiles({ ready: false, issue: Object.hasOwn(errors, error?.message) ? error.message : 'internal' });
  } finally {
    if (fileRequest === controller) {
      fileRequest = undefined;
      selectingFolder = false;
    }
  }
  if (controller.signal.aborted || epoch !== sessionEpoch) return;
  else if (action !== 'status') {
    setupFocus();
  }
}

const folderDialog = $('folder-dialog');
const installation = $('installation');
const folderList = $('folder-list');
const feedback = $('folder-feedback');
let listing;
let folderRequest;
// Mac and Linux gateways have no drive list, so the drive button is hidden there.
const rooted = path => typeof path === 'string' && path.startsWith('/');

function folderMessage(message, state = '') {
  feedback.className = state;
  feedback.textContent = message;
}

function folderControls() {
  const verifying = installation.readOnly;
  const path = installation.value.trim();
  $('folder-home').disabled = verifying;
  $('folder-up').disabled = verifying || !listing?.folder || (rooted(listing.folder) && !listing.parent);
  $('browse-folder').disabled = verifying || !path;
  $('use-folder').disabled = verifying || !path || (!listing && Boolean(folderRequest)) ||
    (path === listing?.folder && !listing.index);
  folderList.inert = verifying;
}

function showFolders(result) {
  listing = result;
  const currentFolder = typeof result.folder === 'string' ? result.folder : '';
  installation.value = currentFolder;
  if (rooted(currentFolder)) $('folder-home').hidden = true;
  const rows = document.createDocumentFragment();
  const folders = Array.isArray(result.folders) ? result.folders.filter(n => typeof n === 'string') : [];
  for (const name of folders) {
    const row = element('button');
    row.type = 'button';
    row.append(icon(currentFolder ? 'folder-icon' : 'drive-icon'), element('span', name), icon('right'));
    row.onclick = () => openFolder(!currentFolder ? name : rooted(currentFolder)
      ? currentFolder.replace(/\/$/, '') + '/' + name : currentFolder.replace(/\\$/, '') + '\\' + name);
    rows.append(row);
  }
  if (!folders.length) rows.append(element('p', currentFolder ? 'No subfolders' : 'No drives found'));
  folderList.replaceChildren(rows);
  folderList.scrollTop = 0;
  if (!result.folder) folderMessage('Choose a drive to browse or paste a folder path.');
  else if (result.index) folderMessage('Found the game files. Select “Use folder” to check the archives.', 'found');
  else folderMessage(preset?.native ? 'Open the folder containing client.cfg.' : 'Open the folder containing sku0_client.toc.');
  folderControls();
  folderList.querySelector('button')?.focus({ preventScroll: true });
}

function stopFolderRequest() {
  folderRequest?.abort();
  folderRequest = undefined;
}

async function openFolder(folder, verify = false) {
  stopFolderRequest();
  const controller = new AbortController();
  folderRequest = controller;
  installation.readOnly = verify;
  if (!verify) {
    folderList.replaceChildren(element('p', 'Loading folders…'));
    installation.value = folder;
    listing = undefined;
  }
  folderControls();
  folderMessage(verify ? 'Checking game archives, models and textures…' : '');
  try {
    const result = await api('game-files', { action: verify ? 'use' : 'browse', folder }, controller.signal);
    if (controller.signal.aborted || !folderDialog.open) return;
    if (result.issue) {
      folderMessage(fileIssue(result), 'error');
    } else if (!verify) {
      showFolders(result);
      return;
    } else {
      displayFiles(result);
      folderDialog.close();
      setupFocus();
      return;
    }
  } catch (error) {
    if (controller.signal.aborted || !folderDialog.open) return;
    const fallback = verify ? 'internal' : folder ? 'folder' : 'drives';
    const issue = error?.message === 'invalid' || Object.hasOwn(errors, error?.message) ? error.message : fallback;
    if (!verify && !folder && issue === 'invalid') {
      $('folder-home').hidden = true;
      folderMessage('Paste the full folder path above, for example /Games/SWG, then select “Use folder”.');
    } else folderMessage(fileIssue({ issue }), 'error');
  } finally {
    if (folderRequest === controller) folderRequest = undefined;
  }
  if (!verify) folderList.replaceChildren(element('p', $('folder-home').hidden
    ? 'Folders appear here after you open a path.' : 'Choose This PC to see your drives.'));
  installation.readOnly = false;
  folderControls();
  installation.focus();
  installation.select();
}

$('choose-folder').onclick = () => {
  folderDialog.showModal();
  openFolder($('folder-path').textContent);
};
$('folder-home').onclick = () => openFolder('');
$('folder-up').onclick = () => { if (listing?.parent != null) openFolder(listing.parent); };
$('browse-folder').onclick = () => openFolder(installation.value);
installation.oninput = () => {
  if (folderRequest) {
    stopFolderRequest();
    folderList.replaceChildren(element('p', 'Press Enter to browse this path.'));
  }
  folderControls();
  folderMessage('Press Enter to open this path or use the folder directly.');
};
installation.onkeydown = event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  if (!installation.readOnly) openFolder(installation.value);
};
$('folder-form').onsubmit = event => {
  event.preventDefault();
  if (!$('use-folder').disabled) openFolder(installation.value, true);
};
$('cancel-folder').onclick = () => folderDialog.close();
folderDialog.onclose = stopFolderRequest;
$('recheck-folder').onclick = () => setupFiles('recheck');

function returnToSetup() {
  reset();
  return setupFiles('status');
}

function element(tag, value, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  use.setAttribute('href', '#' + name);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}

function fields(items) {
  const list = element('dl');
  for (const [name, value] of items) {
    const row = element('div');
    row.append(element('dt', name), element('dd', value));
    list.append(row);
  }
  return list;
}

function dialog(kicker, title, contents, connection = false) {
  $('panel-kicker').textContent = kicker;
  $('panel-title').textContent = title;
  $('details').replaceChildren(...contents);
  $('check').hidden = !connection;
  $('enter').hidden = true;
  $('enter').onclick = null;
  $('status').textContent = '';
  panel.showModal();
}

function connectionStatus(ok, latency) {
  server.classList.toggle('online', ok);
  server.classList.toggle('offline', !ok);
  $('server-label').textContent = ok ? 'Server online' : 'No response';
  if (!$('check').hidden) {
    $('status').className = ok ? 'online' : 'offline';
    $('status').textContent = ok
      ? (Number.isFinite(latency) ? 'Handshake confirmed in ' + latency + ' ms.' : 'Handshake confirmed.')
      : errors.offline;
  }
}

function matchesPreset(target) {
  return preset?.host && target.host === preset.host && target.port === preset.port;
}

function formTarget() {
  return { host: host.value.trim(), port: Number(port.value.trim()) };
}

function serverChanged() {
  const target = formTarget();
  // Both empty: the native client takes the server from the game folder's login.cfg.
  const empty = Boolean(preset?.native) && !target.host && !port.value.trim();
  host.setCustomValidity(empty || validHost(target.host) || (preset?.native ? validServerName : validHostName)(target.host) ? '' : 'Enter the server address or host name supplied by the operator.');
  port.setCustomValidity(empty || /^\d{1,5}$/.test(port.value.trim()) && validPort(target.port)
    ? '' : 'Enter a UDP port from 1 to 65535.');
  useLocal.hidden = !preset?.host || matchesPreset(target);
  $('notice').hidden = true;
  server.classList.remove('online', 'offline');
  $('server-label').textContent = 'Check server';
}

function setServerBusy(busy) {
  serverBusy = Boolean(busy);
  for (const control of [host, port, useLocal, $('refresh'), $('check')]) control.disabled = busy;
  submit.disabled = signingIn || busy || !filesReady || nativeStops || selectingFolder;
  syncSelectButtons();
}

host.oninput = port.oninput = serverChanged;
useLocal.onclick = () => {
  host.value = preset.host;
  port.value = preset.port;
  serverChanged();
  (preset?.sharedGpu ? submit : account).focus();
};

server.onclick = () => {
  if (!signedIn && (!host.reportValidity() || !port.reportValidity())) return;
  const target = signedIn?.target ?? formTarget();
  const local = matchesPreset(target) && preset.gamePort;
  dialog(local ? 'Local Docker' : 'SWG network', 'Login server', [
    fields([['Server IP', target.host], ['Login UDP', target.port],
      ['Game UDP', local || 'From the selected galaxy'], ['Sign-in', preset?.sharedGpu ? 'Inside each client' : 'Account name only']]),
    element('p', 'Check whether LoginServer responds without sending your account name. Galaxy availability is checked at sign-in.'),
  ], true);
};

async function checkConnection() {
  if (checking) return;
  checking = true;
  const controller = new AbortController();
  checkRequest = controller;
  const epoch = sessionEpoch;
  setServerBusy(true);
  $('check').textContent = 'Checking…';
  $('server-label').textContent = 'Checking…';
  $('status').textContent = '';
  try {
    const { latencyMs } = await api('check', { target: signedIn?.target ?? formTarget() }, controller.signal);
    if (controller.signal.aborted || epoch !== sessionEpoch) return;
    connectionStatus(true, latencyMs);
  } catch (error) {
    if (controller.signal.aborted || epoch !== sessionEpoch) return;
    connectionStatus(false);
    if (!$('check').hidden) $('status').textContent = Object.hasOwn(errors, error?.message) ? errors[error.message] : errors.internal;
  } finally {
    if (checkRequest === controller) {
      checkRequest = undefined;
      checking = false;
      setServerBusy(false);
      $('check').textContent = 'Check connection';
    }
  }
}
$('check').onclick = checkConnection;

$('about').onclick = () => dialog('SWG Source  /  v0.7 preview', 'About this client', [
  element('p', 'WASD moves relative to the camera and activates mouse look. Move the mouse to turn and hold Shift to walk. Alt switches between mouse look and the cursor. With the cursor visible, drag to look or right-drag to turn. Esc stops movement and releases the mouse. V switches cameras.'),
  element('p', 'Click a character or terminal to select it. Right-click or press R to open its menu. Tab cycles visible targets, E examines and N toggles names. Escape closes a panel or clears the selection.'),
  element('p', 'Press I for your inventory, equipment and status. Live inventory is read only.'),
  element('p', 'Choose Converse on a friendly speaker or Use on a supported terminal. Click a reply beside the speaker or press its number. Esc ends the conversation. Live choices can affect your character.'),
  element('p', 'The client uses local models and animations for you and nearby characters. Missing outfits and unsupported appearances use substitutes from the same installation.'),
  element('p', 'Use Leave world to log out before closing the tab. The client waits for the game server to confirm logout.'),
]);

const full = $('fullscreen');
full.hidden = !document.fullscreenEnabled;
full.onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    dialog('Display', 'Full screen unavailable', [element('p', 'Your browser blocked full screen for this page.')]);
  }
};
document.onfullscreenchange = () => {
  const active = Boolean(document.fullscreenElement);
  full.title = active ? 'Exit full screen' : 'Full screen';
  full.setAttribute('aria-label', full.title);
  full.replaceChildren(icon(active ? 'shrink' : 'full'));
};

function characterRow(character, galaxy, preview) {
  const row = element('button', undefined, 'row');
  const name = typeof character.name === 'string' ? character.name : '';
  const initials = name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(word => [...word][0]).join('');
  const avatar = element('span', initials.toUpperCase(), 'avatar');
  avatar.setAttribute('aria-hidden', 'true');
  const title = element('span', name, 'group-title');
  const description = [character.species, character.type === 'Normal' ? '' : character.type].filter(Boolean);
  title.append(element('small', description.join(' · ') || 'Standard character'));
  const arrow = icon('right');
  arrow.classList.add('chevron');
  row.append(avatar, title, arrow);
  row.onclick = () => {
    const available = preview || galaxy.status === 'Online';
    const crc = Number.isFinite(character.template) ? (character.template >>> 0).toString(16).toUpperCase().padStart(8, '0') : '00000000';
    dialog(preview ? 'Preview  /  Sample character' : 'Character details', name, [
      fields([['Galaxy', galaxy.name], ['Status', galaxy.status], ['Species', character.species || 'Unknown'],
        ['Character type', character.type],
        ['Network ID', character.id], ['Template CRC', '0x' + crc]]),
      element('p', preview ? 'Explore the chat and mailbox with sample data. Nothing is sent to the server.'
        : available ? 'Your character will appear online. Movement changes your saved position. Entering may disconnect another session on this account.'
          : 'Refresh the roster when this galaxy is online.'),
    ]);
    const enter = $('enter');
    enter.hidden = !available;
    enter.textContent = preview ? 'Preview session' : 'Enter world';
    enter.onclick = () => {
      abortAuthRequests();
      panel.close();
      enter.onclick = null;
      enterWorld({ character, galaxy, preview, ...signedIn, onReturn: (reason, loggedOut, code) => {
        if (code === 'gameFiles') return returnToSetup();
        $('logout-notice').hidden = !loggedOut;
        $('logout-notice').textContent = loggedOut ? character.name + ' logged out. Server confirmed.' : '';
        $('refresh-error').hidden = !reason;
        $('refresh-error').textContent = reason || '';
        roster.hidden = false;
        row.focus({ preventScroll: true });
        window.scrollTo(0, 0);
      } });
    };
  };
  return row;
}

function showRoster(data, preview) {
  const galaxyList = Array.isArray(data?.galaxies) ? data.galaxies.filter(g => g && typeof g === 'object') : [];
  const characterList = Array.isArray(data?.characters) ? data.characters.filter(c => c && typeof c === 'object') : [];
  const galaxies = new Map(galaxyList.map(g => [g.id, { ...g, characters: [] }]));
  for (const character of characterList) {
    if (!galaxies.has(character.galaxyId)) {
      galaxies.set(character.galaxyId, { name: 'Galaxy ' + character.galaxyId, status: 'Unknown', characters: [] });
    }
    galaxies.get(character.galaxyId).characters.push(character);
  }
  $('refresh').hidden = preview;
  server.hidden = preview;
  $('logout-notice').hidden = true;
  $('refresh-error').hidden = true;
  $('mode').textContent = preview ? 'Offline preview  /  Sample data'
    : signedIn.target.host + ':' + signedIn.target.port + '  /  ' + signedIn.username;
  const count = characterList.length;
  const maxChars = Number.isFinite(data?.maxCharacters) && data.maxCharacters > 0 ? data.maxCharacters : 0;
  $('summary').textContent = count + (maxChars ? ' of ' + maxChars : '') +
    (maxChars === 1 || (!maxChars && count === 1) ? ' character' : ' characters') +
    '  ·  ' + galaxies.size + (galaxies.size === 1 ? ' galaxy' : ' galaxies');
  const list = $('galaxies');
  list.replaceChildren();
  for (const galaxy of galaxies.values()) {
    const group = element('details');
    group.open = true;
    const heading = element('summary');
    const title = element('span', galaxy.name, 'group-title');
    const population = [];
    if (Number.isFinite(galaxy.online)) population.push(galaxy.online + ' online');
    if (galaxy.population && galaxy.status !== 'Offline') population.push(galaxy.population + ' population');
    if (population.length) title.append(element('small', population.join(' · ')));
    const arrow = icon('right');
    arrow.classList.add('chevron');
    const stateClass = typeof galaxy.status === 'string' && /^[a-z-]+$/i.test(galaxy.status) ? galaxy.status.toLowerCase() : 'unknown';
    heading.append(icon('planet'), title, element('span', galaxy.status || 'Unknown', 'state ' + stateClass), arrow);
    group.append(heading);
    for (const character of galaxy.characters) group.append(characterRow(character, galaxy, preview));
    if (!galaxy.characters.length) group.append(element('p', 'No characters on this galaxy.', 'empty'));
    list.append(group);
  }
  if (!galaxies.size) list.append(element('p', 'No galaxies were returned for this account.', 'empty'));
  $('back').querySelector('span').textContent = preview ? 'Back to sign in' : 'Sign out';
  login.hidden = true;
  roster.hidden = false;
  $('roster-title').focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function abortAuthRequests() {
  if (checkRequest) {
    checkRequest.abort();
    checkRequest = undefined;
    checking = false;
    setServerBusy(false);
    $('check').textContent = 'Check connection';
  }
  if (loginRequest) {
    loginRequest.abort();
    loginRequest = undefined;
    setServerBusy(false);
    $('galaxies').inert = false;
    $('choose-folder').disabled = $('back').disabled = server.disabled = account.disabled = false;
    $('refresh').querySelector('span').textContent = 'Refresh';
    submit.querySelector('span').textContent = 'Sign in';
  }
}

function reset() {
  sessionEpoch += 1;
  abortAuthRequests();
  $('galaxies').inert = false;
  if (fileRequest) {
    fileRequest.abort();
    fileRequest = undefined;
    selectingFolder = false;
    setServerBusy(false);
    $('choose-folder').disabled = false;
    $('client-files').setAttribute('aria-busy', 'false');
  }
  stopFolderRequest();
  if (folderDialog.open) folderDialog.close();
  panel.close();
  $('enter').onclick = null;
  $('logout-notice').textContent = '';
  $('details').replaceChildren();
  $('panel-title').textContent = $('panel-kicker').textContent = '';
  $('galaxies').replaceChildren();
  $('summary').textContent = $('mode').textContent = '';
  $('notice').hidden = true;
  signedIn = undefined;
  server.hidden = false;
  account.value = $('password').value = '';
  if (preset?.native) lockSignIn(false);
  roster.hidden = true;
  login.hidden = false;
}
// With the original client, letters go where the player is already typing: only a page without a field in use gets the focus set.
const typing = () => Boolean(preset?.native) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
function setupFocus() {
  if (typing()) return;
  const target = !filesReady ? $('choose-folder') : preset?.sharedGpu ? submit : account;
  target?.focus({ preventScroll:true });
}
$('back').onclick = () => {
  reset();
  setupFocus();
  window.scrollTo(0, 0);
};
window.addEventListener('pagehide', reset);
// Sample session with local data. Nothing on the page opens it.
function explore() {
  if (!filesReady || selectingFolder) return;
  abortAuthRequests();
  login.hidden = true;
  enterWorld({ character: sample.characters[0], galaxy: sample.galaxies[0], preview: true,
    onReturn: (reason, loggedOut, code) => {
      if (location.hash === '#preview') history.replaceState(null, '', location.pathname);
      if (code === 'gameFiles') return returnToSetup();
      login.hidden = false;
      setupFocus();
    } });
};

async function loadRoster(refresh) {
  if (!filesReady || selectingFolder || submit.disabled || (refresh && !signedIn)) return;
  const request = refresh ? signedIn : { username: account.value.trim(), target: formTarget() };
  $('logout-notice').hidden = true;
  const notice = $(refresh ? 'refresh-error' : 'notice');
  notice.hidden = true;
  setServerBusy(true);
  if (refresh) $('galaxies').inert = true;
  $('choose-folder').disabled = $('back').disabled = server.disabled = account.disabled = true;
  $('refresh').querySelector('span').textContent = 'Refreshing…';
  submit.querySelector('span').textContent = 'Loading roster…';
  const controller = new AbortController();
  loginRequest = controller;
  const epoch = sessionEpoch;
  try {
    const result = await api('login', request, controller.signal);
    if (controller.signal.aborted || epoch !== sessionEpoch) return;
    signedIn = request;
    $('server-label').textContent = 'Server online';
    server.classList.remove('offline');
    server.classList.add('online');
    showRoster(result, false);
  } catch (error) {
    if (controller.signal.aborted || epoch !== sessionEpoch) return;
    if (error?.message === 'gameFiles') return returnToSetup();
    if (error?.message === 'offline') connectionStatus(false);
    notice.textContent = Object.hasOwn(errors, error?.message) ? errors[error.message] : errors.internal;
    notice.hidden = false;
  } finally {
    if (loginRequest === controller) {
      loginRequest = undefined;
      setServerBusy(false);
      $('galaxies').inert = false;
      $('choose-folder').disabled = $('back').disabled = server.disabled = account.disabled = false;
      $('refresh').querySelector('span').textContent = 'Refresh';
      submit.querySelector('span').textContent = 'Sign in';
    }
  }
}
$('refresh').onclick = () => loadRoster(true);
$('credentials').onsubmit = event => {
  event.preventDefault();
  return preset?.native ? openNative() : loadRoster(false);
};

try {
  preset = await api('target');
  if (preset.host && !preset.gamePort) useLocal.textContent = 'Use saved server';
  host.value = preset.host;
  port.value = preset.port;
  serverChanged();
  server.disabled = host.disabled = port.disabled = false;
  $('server-choice').hidden = false;
  syncSelectButtons();
  await syncServerChoice();
  // Reopening the gateway must show the current choice. Do not replace a
  // server the player has already started typing during the async lookup.
  if (preset.sharedGpu && selectedServer && host.value === String(preset.host) && port.value === String(preset.port)) {
    host.value = selectedServer.host;
    port.value = selectedServer.port;
    serverChanged();
  }
  await setupFiles('status');
  if (preset.native) {
    setupLighting();
    // As soon as the account field is there, letters go into it. Without game files the server address comes first, as before.
    if (!typing()) {
      if (filesReady) (preset.sharedGpu ? submit : account).focus({ preventScroll: true });
      else if (!preset.host) host.focus();
    }
    if (preset.host && !preset.sharedGpu) await checkConnection();
  } else if (preset.host && !login.hidden) await checkConnection();
  else if (!login.hidden) host.focus();
} catch {
  displayFiles({ ready: false, issue: 'internal' });
}
