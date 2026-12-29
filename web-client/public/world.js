import { inventoryPanel } from './inventory.js';
import { panels } from './panels.js';
import { viewport } from './viewport.js';
import { loadingArt } from './splash.js';
import { placementPanel } from './placement.js';
import { mountLiveParityOverlay } from './parity-mount.js';
import { mountWorldEnvPanel } from './parity-world-env.js';
import { mountHudPanel } from './parity-hud.js';
import { mountInteractionPanel } from './parity-interaction.js';
import { mountCombatPanel } from './parity-combat.js';
import { mountCharacterPanel } from './parity-character.js';
import { mountEconomyPanel } from './parity-economy.js';
import { mountGalaxyPanel } from './parity-galaxy.js';
import { mountSpacePanel } from './parity-space.js';

const PARITY_OVERLAY_KEYMAP = {
  'Alt+P': 'toggle',
  'Alt+0': 0, 'Alt+1': 1, 'Alt+2': 2, 'Alt+3': 3,
  'Alt+4': 4, 'Alt+5': 5, 'Alt+6': 6, 'Alt+7': 7,
};

function wrapTierSliceMount(tierKey, rawMount) {
  return (panelEl, runtime, opts) => {
    const mounted = rawMount(panelEl, runtime, opts);
    if (!mounted || typeof mounted.update !== 'function') return mounted;
    return {
      ...mounted,
      update(snap) {
        const slice = snap && typeof snap === 'object' && snap.tiers && Object.hasOwn(snap.tiers, tierKey)
          ? snap.tiers[tierKey]
          : snap;
        return mounted.update(slice);
      },
    };
  };
}

const PARITY_SLICE_MOUNTERS = {
  worldEnv: wrapTierSliceMount('worldEnv', mountWorldEnvPanel),
  hud: wrapTierSliceMount('hud', mountHudPanel),
  interaction: wrapTierSliceMount('interaction', mountInteractionPanel),
  combat: wrapTierSliceMount('combat', mountCombatPanel),
  character: wrapTierSliceMount('character', mountCharacterPanel),
  economy: wrapTierSliceMount('economy', mountEconomyPanel),
  galaxy: wrapTierSliceMount('galaxy', mountGalaxyPanel),
  space: wrapTierSliceMount('space', mountSpacePanel),
};
const $ = id => document.getElementById(id);
const phases = {
  connecting: 'Connecting…', authorizing: 'Checking permissions…', selecting: 'Selecting character…',
  loading: 'Loading scene…', ready: 'In world', leaving: 'Logging out…',
};
const errors = {
  gameFiles: 'Check your SWG installation on the sign-in screen.',
  character: 'The character was not in the latest roster. Refresh and select again.',
  galaxy: 'The galaxy is unavailable or its reported game port is invalid. Refresh the roster.',
  denied: 'ConnectionServer did not grant permission to play.',
  gameRejected: 'The game server declined the session.',
  gameProtocol: 'The game server sent an unexpected message.',
  gameOffline: 'No reply from ConnectionServer. Check that the server’s game UDP port is reachable.',
  unacknowledged: 'The game server stopped acknowledging messages.',
  lost: 'The connection was lost. Check the server before entering again.',
  closed: 'The game server ended the session.',
  inWorld: 'Another tab is in the world. Leave that session first.',
  protocol: 'The server sent an unreadable game packet during world entry.',
  incomplete: 'LoginServer did not finish the roster check. Refresh the roster and try again.',
  rejected: 'LoginServer declined this account during world entry.',
  version: 'The client version does not match LoginServer.',
  internal: 'The local gateway could not start the character session.',
  clientEvent: 'The browser could not display a world update. Reload the web client and try again.',
  invalidStream: 'The browser received an incomplete world update from the web client.',
  sceneTimeout: 'The server did not finish loading the character. Try again when the galaxy is ready.',
  logoutTimeout: 'The connection closed without a logout confirmation. Check the character before reconnecting.',
  offline: 'LoginServer is unavailable. Check the server and network.',
  session: 'This session has ended.',
  invalidMessage: 'Check the message length and remove any control characters.',
  recipient: 'Use a single character’s first name on this galaxy.',
  busy: 'Another request is pending. Wait a moment and try again.',
  notReady: 'Wait for the scene to finish loading.',
  letter: 'This letter is no longer available.',
  clock: 'Synchronizing movement with the server…',
  noFloor: 'Walking is unavailable here. No matching floor was found.',
};
const chatErrors = {
  '-1': 'No confirmation received. Check before resending.',
  1: 'The chat service timed out.', 4: 'Recipient unavailable. Check the character name.',
  5: 'Recipient address unavailable.', 17: 'The chat database could not complete the request.',
  21: 'Message not found.', 23: 'Message declined.',
};
const channels = ['local', 'tell', 'mail'];
const node = (tag, text, className) => {
  const el = document.createElement(tag);
  el.textContent = text;
  if (className) el.className = className;
  return el;
};

async function post(path, data, signal, key) {
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers['X-World-Session'] = key;
  const response = await fetch('/api/' + path, {
    method: 'POST',
    mode: 'same-origin',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers,
    body: JSON.stringify(data),
    signal,
  });
  const rawType = response.headers?.get?.('content-type');
  const mime = typeof rawType === 'string' ? rawType.split(';', 1)[0].trim().toLowerCase() : null;
  if (response.status !== 200) {
    let code = 'internal';
    if (mime === 'application/json') {
      try { code = (await response.json())?.error || code; } catch {}
    } else {
      try { await response.body?.cancel?.(); } catch {}
    }
    throw new Error(code);
  }
  const badMime = path === 'enter'
    ? mime !== null && mime !== 'application/x-ndjson' && mime !== 'text/plain'
    : mime !== null && mime !== 'application/json';
  if (badMime) {
    try { await response.body?.cancel?.(); } catch {}
    throw new Error(path === 'enter' ? 'invalidStream' : 'internal');
  }
  return response;
}

async function getParity(signal, key) {
  const response = await fetch('/api/parity', {
    method: 'GET',
    mode: 'same-origin',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: { 'X-World-Session': key },
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  if (response.status !== 200) return null;
  const rawType = response.headers?.get?.('content-type');
  const mime = typeof rawType === 'string' ? rawType.split(';', 1)[0].trim().toLowerCase() : null;
  if (mime !== null && mime !== 'application/json') return null;
  return response.json();
}

export async function enterWorld({ character, galaxy, preview, username, target, onReturn }) {
  const controller = new AbortController();
  const { signal } = controller;
  const listen = (id, event, fn) => $(id).addEventListener(event, fn, { signal });
  const letters = new Map();
  const sent = new Map();
  const earlyResults = new Map();
  const unread = { local: 0, tell: 0 };
  const drafts = { local: '', tell: '' };
  let key, phase, currentLetter, mailTimer, mailSendTimer, parityTimer, parityOverlay, parityRoot, channel = 'local', sending = false;
  let parityInFlight = false;
  let parityPollSeq = 0;
  let timeout;
  const feedback = (message = '') => { $('feedback').textContent = message; };
  const firstName = player => (typeof player === 'string' ? player : '').split(/\s+/)[0] || '';
  $('roster').hidden = true;
  $('world').hidden = false;
  const showArrival = loadingArt($('world'), $('entry-art'), signal);
  const windows = panels({ signal, preview, action, pause: () => view.pause() });
  const view = viewport({ signal, preview, action: preview ? undefined : action, interact: windows.start, bubbles: windows.bubbles, errors });
  const placement = placementPanel({ signal, action, notice: text => line({ kind:'system', from:'Structure', text }) });
  const inventory=inventoryPanel({signal,preview,view,character,action:preview?undefined:action});
  const folded = () => $('comms').classList.contains('folded');
  const collapse = () => {
    $('comms').classList.add('folded');
    $('stage').querySelector('canvas')?.focus({ preventScroll: true });
    badges();
  };

  const worldEl = $('world');
  if (!preview && typeof document?.createElement === 'function' && typeof worldEl?.appendChild === 'function') {
    parityRoot = document.createElement('div');
    parityRoot.id = 'parity-root';
    worldEl.appendChild(parityRoot);
    parityOverlay = mountLiveParityOverlay(parityRoot, {
      open: false,
      keymap: PARITY_OVERLAY_KEYMAP,
      modules: PARITY_SLICE_MOUNTERS,
    });
    const pollParity = async () => {
      if (parityInFlight || signal.aborted || phase !== 'ready' || !key || !parityOverlay?.shell?.isOpen?.()) return;
      parityInFlight = true;
      const seq = ++parityPollSeq;
      try {
        const snap = await getParity(signal, key);
        if (!signal.aborted && seq === parityPollSeq && snap && typeof snap === 'object') {
          parityOverlay.shell.updateFromSession(snap);
        }
      } catch {} finally {
        if (seq === parityPollSeq) parityInFlight = false;
      }
    };
    parityTimer = setInterval(() => { pollParity(); }, 2000);
  }

  function finish(reason, navigating = false) {
    if (signal.aborted) return;
    clearTimeout(timeout);
    clearTimeout(mailTimer);
    clearTimeout(mailSendTimer);
    mailSendTimer = undefined;
    clearInterval(parityTimer);
    parityPollSeq++;
    parityInFlight = false;
    try { parityOverlay?.destroy?.(); } catch {}
    parityRoot?.remove?.();
    parityOverlay = undefined;
    parityRoot = undefined;
    controller.abort();
    key = undefined;
    $('world').hidden = true;
    $('talk').reset();
    $('draft').reset();
    for (const id of ['chat-log', 'tell-log', 'letters', 'player', 'galaxy', 'planet-name', 'coordinates',
      'objects', 'phase', 'subject', 'byline', 'letter-text', 'feedback', 'mail-count', 'room-name']) $(id).replaceChildren();
    $('planet-name').removeAttribute('title');
    if (!navigating) onReturn(['loggedOut', 'cancelled'].includes(reason) ? '' : Object.hasOwn(errors, reason) ? errors[reason] : errors.lost,
      reason === 'loggedOut', reason);
  }

  function controls() {
    const blocked = phase !== 'ready';
    for (const id of ['recipient', 'speech', 'send-chat', 'compose', 'reply', 'send-mail',
      'discard', 'to', 'draft-subject', 'body-text']) {
      $(id).disabled = blocked || sending;
    }
    $('leave').disabled = phase === 'leaving';
    $('leave').textContent = phase === 'leaving' ? 'Logging out…' :
      preview ? 'End preview' : phase === 'ready' ? 'Leave world' : 'Cancel';
  }

  function setPhase(event) {
    phase = event.phase;
    if (phase !== 'ready') { windows.reset(); inventory.reset(); placement.close(false); }
    view.phase(phase);
    showArrival(event);
    $('phase').textContent = preview ? 'Offline preview' : Object.hasOwn(phases, phase) ? phases[phase] : '';
    $('phase').classList.toggle('online', phase === 'ready' && !preview);
    if (typeof event.scene === 'string' && event.scene) {
      const scene = event.scene.split('/').pop().replace(/\.trn$/i, '').replaceAll('_', ' ');
      $('planet-name').textContent = scene.replace(/([a-z])(\d)/gi, '$1 $2').replace(/\b\w/g, c => c.toUpperCase());
      $('planet-name').title = event.scene;
      $('coordinates').textContent = Array.isArray(event.position) ? event.position.map(n => Number.isFinite(n) ? Math.round(n) : '—').join('  /  ') : '';
    }
    if (phase === 'loading') $('objects').textContent = '';
    feedback(phase === 'leaving' ? 'Waiting for the game server to finish logout. Keep this tab open.' : '');
    controls();
  }

  function badges() {
    for (const name of channels) {
      const btn = $(name + '-tab');
      const count = name === 'mail' ? [...letters.values()].filter(item => item.unread).length : unread[name];
      btn.querySelector('b').textContent = count || '';
      btn.querySelector('b').hidden = !count;
      btn.setAttribute('aria-pressed', String(name === channel && !folded()));
    }
  }

  function switchTab(name) {
    if (channel !== 'mail') drafts[channel] = $('speech').value;
    channel = name;
    const tell = name === 'tell';
    $('mail-view').hidden = name !== 'mail';
    $('conversation').hidden = name === 'mail';
    $('chat-log').hidden = tell;
    $('tell-log').hidden = !tell;
    $('recipient').hidden = !tell;
    $('recipient').required = tell;
    $('speech').placeholder = tell ? 'Write a private message…' : 'Say something nearby, or type a /command…';
    $('send-chat').title = tell ? 'Send tell' : 'Send nearby';
    $('send-chat').setAttribute('aria-label', $('send-chat').title);
    if (name !== 'mail') {
      unread[name] = 0;
      $('speech').value = drafts[name];
      const log = $(tell ? 'tell-log' : 'chat-log');
      log.scrollTop = log.scrollHeight;
    }
    badges();
    if (phase !== 'leaving') feedback();
  }

  function line(event) {
    const tell = event.kind === 'tell';
    const name = tell ? 'tell' : 'local';
    const log = $(tell ? 'tell-log' : 'chat-log');
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 42;
    const kind = typeof event.kind === 'string' && /^[a-z-]+$/i.test(event.kind) ? event.kind : 'system';
    const entry = node('div', '', 'chat-line ' + kind);
    const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const source = event.self ? 'You' : (typeof event.from === 'string' ? event.from : '');
    const label = event.room ? 'Room ' + event.room + ' · ' + source : event.private ? 'Private · ' + source : source;
    const sender = node(tell && !event.self ? 'button' : 'strong', label);
    if (tell && !event.self) {
      const target = event.to || firstName(source);
      sender.title = 'Send a tell to ' + target;
      sender.onclick = () => {
        $('recipient').value = target;
        $('speech').focus();
      };
    }
    entry.append(node('time', stamp), sender, node('span', event.text ?? ''));
    if (log.querySelector('.empty')) log.replaceChildren();
    log.append(entry);
    if (log.childElementCount > 250) log.firstElementChild.remove();
    if (atBottom || event.self || event.to) log.scrollTop = log.scrollHeight;
    if ((folded() || channel !== name) && !event.to && !event.self && !preview) unread[name]++;
    badges();
    return entry;
  }

  function mailPage(page) {
    if (page !== 'letter-view') clearTimeout(mailTimer);
    for (const id of ['inbox-view', 'letter-view', 'draft']) $(id).hidden = id !== page;
    if (phase !== 'leaving') feedback();
  }

  function updateInbox() {
    $('mail-count').textContent = 'Inbox  ·  ' + letters.size;
    const list = $('letters');
    list.replaceChildren();
    if (!letters.size) list.append(node('p', 'No mail received in this session.', 'empty'));
    for (const letter of [...letters.values()].sort((a, b) => (Number.isFinite(b.time) ? b.time : 0) - (Number.isFinite(a.time) ? a.time : 0))) {
      const button = node('button', '', 'mail-item' + (letter.unread ? ' unread' : ''));
      button.append(node('strong', letter.subject || '(No subject)'), node('small', letter.from || ''),
        node('time', Number.isFinite(letter.time) ? new Date(letter.time * 1000).toLocaleDateString() : ''));
      button.onclick = () => openLetter(letter);
      list.append(button);
    }
    badges();
  }

  async function openLetter(letter) {
    if (phase !== 'ready') return;
    currentLetter = letter;
    clearTimeout(mailTimer);
    mailPage('letter-view');
    $('subject').textContent = letter.subject || '(No subject)';
    $('byline').textContent = (letter.from || '') + (Number.isFinite(letter.time) ? ' · ' + new Date(letter.time * 1000).toLocaleString() : '');
    $('letter-text').textContent = letter.header ? 'Loading message…' : letter.text || '(Empty message)';
    if (preview) {
      letter.unread = false;
      updateInbox();
    } else if (letter.header) {
      const timer = mailTimer = setTimeout(() => {
        if (!signal.aborted && currentLetter === letter) $('letter-text').textContent = 'No reply. Return to the inbox to retry.';
      }, 12000);
      try { await action({ kind: 'read', id: letter.id }); }
      catch {
        if (mailTimer === timer) { clearTimeout(timer); mailTimer = undefined; }
        if (!signal.aborted && currentLetter === letter) $('letter-text').textContent = 'Could not load this message.';
      }
    }
  }

  function compose(reply) {
    if (reply && !currentLetter) return;
    $('draft').reset();
    if (reply) {
      $('to').value = firstName(currentLetter.from);
      $('draft-subject').value = ('Re: ' + (currentLetter.subject || '')).slice(0, 80);
    }
    mailPage('draft');
    $(reply ? 'body-text' : 'to').focus();
  }

  async function action(data) {
    const response = await post('action', data, AbortSignal.any([signal, AbortSignal.timeout(10000)]), key);
    return response.json();
  }

  function delivery(event) {
    const item = sent.get(event.sequence);
    if (!item) {
      if (earlyResults.size < 16) earlyResults.set(event.sequence, event);
      return;
    }
    sent.delete(event.sequence);
    const error = event.result !== 0;
    if (item.command) {
      item.status.textContent = error ? (event.result === -1 ? 'No reply from the server.' :
        'Not allowed (' + event.result + (event.detail ? '/' + event.detail : '') + ')') : 'Done';
      return;
    }
    const isMail = item.mail || event.kind === 'mail';
    const message = error ? (Object.hasOwn(chatErrors, event.result) ? chatErrors[event.result] : 'Server declined the message (' + event.result + ').')
      : isMail ? 'Mail accepted by the server.' : 'Accepted';
    if (item.status) item.status.textContent = message;
    if (error || isMail) feedback(message);
    if (isMail) {
      clearTimeout(mailSendTimer);
      mailSendTimer = undefined;
      sending = false;
      controls();
      if (!error) {
        $('draft').reset();
        mailPage('inbox-view');
        feedback(message);
      }
    }
  }

  async function send(event) {
    event.preventDefault();
    if (sending || phase !== 'ready') return;
    const kind = channel === 'local' ? 'say' : channel;
    const mail = kind === 'mail';
    const to = $(mail ? 'to' : 'recipient').value.trim();
    const text = $(mail ? 'body-text' : 'speech').value.trim();
    const subject = $('draft-subject').value.trim();
    if (!text || (mail && !subject)) return feedback('Enter a message' + (mail ? ' and subject.' : '.'));
    if ((kind !== 'say' && !/^[a-z][a-z'-]*$/i.test(to)) || (mail && /^(guild|citizens)$/i.test(to))) {
      return feedback(errors.recipient);
    }
    // A leading slash is a command line, as in the native chat box. The
    // server validates the command, its permissions and its arguments.
    if (kind === 'say' && text.startsWith('/') && !preview) {
      if (/^\/logout\s*$/i.test(text)) { $('speech').value = ''; return $('leave').click(); }
      sending = true;
      controls();
      try {
        const result = await action({ kind:'command', text });
        if (signal.aborted) return;
        const entry = line({ kind:'system', from:'Command', text, self:true });
        const status = node('small', 'Queued…');
        entry.append(status);
        if (result?.sequence != null) {
          if (sent.size >= 256) sent.delete(sent.keys().next().value);
          sent.set(result.sequence, { status, command:true });
          if (earlyResults.has(result.sequence)) {
            delivery(earlyResults.get(result.sequence));
            earlyResults.delete(result.sequence);
          }
        }
        $('speech').value = '';
        drafts.local = '';
      } catch (error) {
        if (!signal.aborted) feedback(Object.hasOwn(errors, error?.message) ? errors[error.message] : 'The command could not be sent.');
      } finally {
        if (!signal.aborted) { sending = false; controls(); $('speech').focus(); }
      }
      return;
    }
    const data = { kind, text };
    if (kind !== 'say') data.to = to;
    if (mail) data.subject = subject;
    sending = true;
    controls();
    feedback();
    let waiting = false;
    try {
      const result = preview ? {} : await action(data);
      if (signal.aborted) return;
      let status;
      if (mail) {
        if (preview) {
          mailPage('inbox-view');
          feedback('Preview only. No mail was sent.');
        } else if (result?.sequence != null) {
          waiting = true;
          const pendingSeq = result.sequence;
          clearTimeout(mailSendTimer);
          mailSendTimer = setTimeout(() => {
            mailSendTimer = undefined;
            if (signal.aborted || !sending) return;
            sent.delete(pendingSeq);
            sending = false;
            controls();
            feedback('Mail confirmation timed out. Check before resending.');
          }, 25000);
          feedback('Waiting for mail confirmation…');
        } else {
          feedback('No confirmation. Check before resending.');
        }
      } else {
        // The server normally echoes our spatial speech. Show it only once.
        if (kind === 'tell' || preview) {
          const entry = line({ kind, text, from: kind === 'tell' ? 'To ' + to : 'You', to: data.to, self: kind === 'say' });
          if (!preview) {
            status = node('small', 'Sending…');
            entry.append(status);
          }
        }
        if (channel === (kind === 'say' ? 'local' : 'tell')) $('speech').value = '';
        drafts[kind === 'say' ? 'local' : 'tell'] = '';
      }
      if (!preview && result?.sequence != null) {
        if (sent.size >= 256) sent.delete(sent.keys().next().value);
        sent.set(result.sequence, { status, mail });
        if (earlyResults.has(result.sequence)) {
          delivery(earlyResults.get(result.sequence));
          earlyResults.delete(result.sequence);
        }
      }
    } catch (error) {
      if (!signal.aborted) feedback(Object.hasOwn(errors, error?.message) ? errors[error.message] : 'No confirmation. Check before resending.');
    } finally {
      if (!waiting && !signal.aborted) {
        sending = false;
        controls();
        if (!mail && channel === (kind === 'say' ? 'local' : 'tell') && document.activeElement === document.body) {
          $('speech').focus();
        }
      }
    }
  }

  function receive(event) {
    if (signal.aborted || !event || typeof event !== 'object' || Array.isArray(event)) return;
    clearTimeout(timeout);
    timeout = setTimeout(() => finish('lost'), 35000);
    switch (event.type) {
      case 'state': setPhase(event); break;
      case 'window':
        if (event.layout!=='conversation') inventory.close();
        windows.receive(event);
        break;
      case 'windowClose':
      case 'interaction': windows.receive(event); break;
      case 'view':
      case 'nearby':
        view.receive(event);
        if (phase==='ready') inventory.receive(event);
        break;
      case 'pose': view.receive(event); break;
      case 'placement': inventory.close(); placement.open(event); break;
      case 'environment': view.environment?.(event); break;
      case 'objects': $('objects').textContent = (Number.isFinite(event.count) ? event.count : 0).toLocaleString() + ' objects'; break;
      case 'chat': line(event); break;
      case 'result': delivery(event); break;
      case 'letter':
        if (event.header && letters.get(event.id)?.header === false) break;
        if (!letters.has(event.id) && letters.size >= 500) letters.delete(letters.keys().next().value);
        letters.set(event.id, event);
        updateInbox();
        if (!event.header && currentLetter?.id === event.id && !$('letter-view').hidden) openLetter(event);
        break;
      case 'end': finish(event.reason); break;
    }
  }

  $('comms').classList.add('folded');
  $('read-notice').hidden = preview;
  $('galaxy').textContent = preview ? 'Offline preview  /  ' + galaxy.name : galaxy.name;
  $('player').textContent = character.name;
  $('player').focus({ preventScroll: true });
  window.scrollTo(0, 0);
  $('chat-log').replaceChildren(node('p', 'Nearby speech and system messages will appear here.', 'empty'));
  $('tell-log').replaceChildren(node('p', 'Send a private message using a character’s first name.', 'empty'));
  mailPage('inbox-view');
  updateInbox();
  switchTab('local');
  setPhase({ phase: 'connecting' });
  for (const name of channels) listen(name + '-tab', 'click', () => {
    if (channel === name && !folded()) return collapse();
    $('comms').classList.remove('folded');
    switchTab(name);
    if (name !== 'mail') $(name === 'tell' && !$('recipient').value ? 'recipient' : 'speech').focus();
  });
  listen('hide-chat', 'click', collapse);
  window.addEventListener('keydown', e => {
    if (e.defaultPrevented) return;
    if (e.key === 'Escape' && !folded()) collapse();
    if (e.key === 'Enter' && folded() && !e.target?.closest?.('input,button,textarea,dialog')) {
      e.preventDefault();
      $('local-tab').click();
    }
  }, {signal});
  listen('talk', 'submit', send);
  listen('draft', 'submit', send);
  listen('compose', 'click', () => compose(false));
  listen('reply', 'click', () => compose(true));
  listen('inbox', 'click', () => mailPage('inbox-view'));
  listen('discard', 'click', () => mailPage('inbox-view'));
  listen('leave', 'click', async () => {
    if (preview || phase !== 'ready') return finish('cancelled');
    $('leave').disabled = true;
    try { await action({ kind: 'leave' }); }
    catch (error) {
      // The server can confirm logout on the stream even if the action
      // response times out. Keep listening until that stream actually ends.
      if (signal.aborted || phase !== 'ready') return;
      if (['session', 'closed'].includes(error?.message)) return finish(error.message);
      $('leave').disabled = false;
      $('scene-notice').textContent = 'Logout request unconfirmed. Select Leave world to try again.';
    }
  });
  window.addEventListener('pagehide', () => finish('cancelled', true), { signal });

  if (preview) {
    setPhase({ phase: 'ready', scene: 'dungeon1', position: [-104, -32, -201] });
    line({ kind: 'system', from: 'Preview', text: 'Sample session. Messages stay in this tab.' });
    line({ kind: 'say', from: 'Nera Sol', text: 'The next shuttle leaves from the east platform.' });
    letters.set(1, { id: 1, from: 'Nera Sol', time: Date.now() / 1000, subject: 'Shuttle schedule',
      unread: true, text: 'Meet me by the terminal before departure.' });
    updateInbox();
    try {
      const data = await (await post('preview', {}, AbortSignal.any([signal, AbortSignal.timeout(15000)]))).json();
      if (!signal.aborted && data && typeof data === 'object' && !Array.isArray(data)) { view.receive(data); inventory.receive(data); }
    } catch (error) {
      if (signal.aborted) return;
      if (error?.message === 'gameFiles') return finish('gameFiles');
      $('scene-notice').textContent = 'Preview room unavailable. Check the local client data folder.';
    }
    return;
  }

  timeout = setTimeout(() => finish('lost'), 20000);
  try {
    const response = await post('enter', { username, target, id: character.id, galaxyId: character.galaxyId }, signal);
    key = response.headers.get('X-World-Session');
    if (!key) throw new Error('session');
    if (!response.body) throw new Error('invalidStream');
    const stream = response.body.pipeThrough(new TextDecoderStream()).getReader();
    const cancelStream = () => { stream.cancel?.().catch?.(() => {}); };
    signal.addEventListener('abort', cancelStream, { once: true });
    const MAX_STREAM_LINE = 2 * 1024 * 1024;
    let partial = '';
    let eof = false;
    try {
      while (!signal.aborted) {
        const { value, done } = await stream.read();
        if (done) { eof = true; break; }
        const newline = value.indexOf('\n');
        if (newline === -1) {
          if (partial.length + value.length > MAX_STREAM_LINE) return finish('invalidStream');
          partial += value;
          continue;
        }
        if (partial.length + newline > MAX_STREAM_LINE) return finish('invalidStream');
        const rows = (partial + value).split('\n');
        partial = rows.pop();
        if (partial.length > MAX_STREAM_LINE) return finish('invalidStream');
        for (const row of rows) {
          if (!row || signal.aborted) continue;
          if (row.length > MAX_STREAM_LINE) return finish('invalidStream');
          let event;
          try { event=JSON.parse(row); }
          catch { return finish('invalidStream'); }
          if (!event || typeof event !== 'object' || Array.isArray(event)) return finish('invalidStream');
          try { receive(event); }
          catch (error) {
            // Report the stage and code location without including game messages or credentials.
            const location=error?.stack?.match(/[\w-]+\.js:\d+:\d+/)?.[0];
            console.error('World update failed',phase,event?.type,error?.name,location);
            return finish('clientEvent');
          }
        }
      }
    } finally {
      signal.removeEventListener('abort', cancelStream);
      if (!eof) cancelStream();
    }
    if (!signal.aborted) finish(partial ? 'invalidStream' : 'lost');
  } catch (error) {
    if (signal.aborted) return;
    if (!Object.hasOwn(errors,error?.message)) console.error('World stream failed',phase,error?.name);
    finish(error?.message);
  }
}
