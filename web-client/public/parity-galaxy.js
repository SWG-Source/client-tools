// Pure-DOM Tier-6 Galaxy & Social panel renderer.
// Uses only safe DOM node creation and textContent assignment; zero external deps.

function clearChildren(node) {
  if (typeof node.replaceChildren === 'function') {
    node.replaceChildren();
    return;
  }
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function makeEl(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function setData(node, key, value) {
  if (!node.dataset) node.dataset = {};
  node.dataset[key] = String(value);
}

function makeSection(doc, sectionKey, headingText) {
  const section = makeEl(doc, 'section', 'pg-section');
  setData(section, 'section', sectionKey);
  const heading = makeEl(doc, 'h3', 'pg-heading', headingText);
  const body = makeEl(doc, 'div', 'pg-body');
  section.appendChild(heading);
  section.appendChild(body);
  return { section, body };
}

function makeEmpty(doc, label) {
  return makeEl(doc, 'p', 'pg-empty', label);
}

function isObj(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function filterObjs(list) {
  return Array.isArray(list) ? list.filter(isObj) : [];
}

function filterPresent(list) {
  return Array.isArray(list) ? list.filter((item) => item !== null && item !== undefined) : [];
}

export function mountGalaxyPanel(container, runtime, opts = {}) {
  if (!container) {
    throw new TypeError('container element is required');
  }
  const doc = opts.document ?? container.ownerDocument ?? globalThis.document;
  if (!doc || typeof doc.createElement !== 'function') {
    throw new TypeError('A valid document with createElement is required');
  }

  const bindings = [];
  function bind(node, event, handler) {
    if (typeof node?.addEventListener === 'function') {
      node.addEventListener(event, handler);
      bindings.push({ node, event, handler });
    }
  }

  const root = makeEl(doc, 'div', 'parity-galaxy-panel');
  setData(root, 'parityTier', '6');
  root.setAttribute('data-parity-tier', '6');

  // Header
  const header = makeEl(doc, 'header', 'pg-header');
  const titleEl = makeEl(doc, 'h2', 'pg-title', opts.title || 'Galaxy & Social');
  const statusEl = makeEl(doc, 'span', 'pg-status', 'Initializing');
  header.appendChild(titleEl);
  header.appendChild(statusEl);
  root.appendChild(header);

  // Sections
  const mapSec = makeSection(doc, 'planet-map', 'Planet Map');
  const travelSec = makeSection(doc, 'travel', 'Travel Points');
  const missionSec = makeSection(doc, 'missions-quests', 'Missions & Quests');
  const groupSec = makeSection(doc, 'group-guild', 'Group & Guild');
  const chatSec = makeSection(doc, 'chat', 'Chat Rooms');
  const socialSec = makeSection(doc, 'social', 'Community & Who');
  const gcwSec = makeSection(doc, 'gcw', 'Galactic Civil War');
  const ticketSec = makeSection(doc, 'tickets', 'Support Tickets');
  const holoSec = makeSection(doc, 'holocron', 'Holocron');

  // Persistent chat controls inside chat section
  const chatRoomsBox = makeEl(doc, 'div', 'pg-chat-rooms');
  const chatLogBox = makeEl(doc, 'ul', 'pg-chat-log');
  const chatForm = makeEl(doc, 'form', 'pg-chat-form');
  const roomInput = makeEl(doc, 'input', 'pg-chat-room-input');
  roomInput.setAttribute('type', 'text');
  roomInput.setAttribute('placeholder', 'Room ID');
  roomInput.setAttribute('aria-label', 'Room ID');
  const msgInput = makeEl(doc, 'input', 'pg-chat-message-input');
  msgInput.setAttribute('type', 'text');
  msgInput.setAttribute('placeholder', 'Message...');
  msgInput.setAttribute('aria-label', 'Chat message');
  const sendBtn = makeEl(doc, 'button', 'pg-chat-send', 'Send');
  sendBtn.setAttribute('type', 'submit');
  const joinBtn = makeEl(doc, 'button', 'pg-chat-join', 'Join');
  joinBtn.setAttribute('type', 'button');
  chatForm.appendChild(roomInput);
  chatForm.appendChild(msgInput);
  chatForm.appendChild(sendBtn);
  chatForm.appendChild(joinBtn);
  chatSec.body.appendChild(chatRoomsBox);
  chatSec.body.appendChild(chatLogBox);
  chatSec.body.appendChild(chatForm);

  // Persistent who query controls inside social section
  const friendsBox = makeEl(doc, 'div', 'pg-friends');
  const ignoreBox = makeEl(doc, 'div', 'pg-ignored');
  const whoBox = makeEl(doc, 'div', 'pg-who');
  const whoForm = makeEl(doc, 'form', 'pg-who-form');
  const whoInput = makeEl(doc, 'input', 'pg-who-input');
  whoInput.setAttribute('type', 'text');
  whoInput.setAttribute('placeholder', 'Who filter...');
  whoInput.setAttribute('aria-label', 'Who query');
  const whoBtn = makeEl(doc, 'button', 'pg-who-submit', 'Who');
  whoBtn.setAttribute('type', 'submit');
  whoForm.appendChild(whoInput);
  whoForm.appendChild(whoBtn);
  socialSec.body.appendChild(friendsBox);
  socialSec.body.appendChild(ignoreBox);
  socialSec.body.appendChild(whoBox);
  socialSec.body.appendChild(whoForm);

  root.appendChild(mapSec.section);
  root.appendChild(travelSec.section);
  root.appendChild(missionSec.section);
  root.appendChild(groupSec.section);
  root.appendChild(chatSec.section);
  root.appendChild(socialSec.section);
  root.appendChild(gcwSec.section);
  root.appendChild(ticketSec.section);
  root.appendChild(holoSec.section);

  const MAX_UINT32 = 0xffffffff;
  function parseUint32RoomId(raw) {
    if (!/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < 0 || n > MAX_UINT32) return null;
    return n;
  }

  function reportError(message, err) {
    statusEl.textContent = message;
    if (err && typeof opts.onError === 'function') {
      try {
        opts.onError(err);
      } catch {
        // Error observer must not break panel handlers.
      }
    }
  }

  const emitPacket = typeof opts.onSendPacket === 'function' ? opts.onSendPacket : null;

  bind(chatForm, 'submit', (ev) => {
    if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
    const rawRoom = String(roomInput.value ?? '').trim();
    const text = String(msgInput.value ?? '').trim();
    if (!text) return;
    let numericRoom = 0;
    if (/^\d+$/.test(rawRoom)) {
      const parsed = parseUint32RoomId(rawRoom);
      if (parsed === null) {
        reportError(`Invalid room ID (must be 0..${MAX_UINT32}).`, new RangeError('roomId must be an unsigned 32-bit integer'));
        return;
      }
      numericRoom = parsed;
    }
    let sent = false;
    try {
      if (typeof opts.onChatSend === 'function') {
        sent = opts.onChatSend(numericRoom, text) !== false;
      } else if (typeof runtime?.buildChatSend === 'function') {
        const packet = runtime.buildChatSend(numericRoom, text);
        if (emitPacket) {
          sent = emitPacket(packet) !== false;
        } else {
          reportError('Chat send is not connected to a packet transport.');
        }
      } else {
        reportError('Chat send is unavailable.');
      }
    } catch (err) {
      reportError(`Chat send failed: ${err?.message || String(err)}`, err);
      return;
    }
    if (sent) {
      msgInput.value = '';
    }
  });

  bind(joinBtn, 'click', () => {
    const rawRoom = String(roomInput.value ?? '').trim();
    if (!rawRoom) return;
    let target = rawRoom;
    if (/^\d+$/.test(rawRoom)) {
      const parsed = parseUint32RoomId(rawRoom);
      if (parsed === null) {
        reportError(`Invalid room ID (must be 0..${MAX_UINT32}).`, new RangeError('roomId must be a uint32 room id or non-empty room path'));
        return;
      }
      target = parsed;
    }
    try {
      if (typeof opts.onRoomJoin === 'function') {
        opts.onRoomJoin(target);
      } else if (typeof runtime?.buildRoomJoin === 'function') {
        const packet = runtime.buildRoomJoin(target);
        if (emitPacket) emitPacket(packet);
      } else {
        reportError('Room join is unavailable.');
      }
    } catch (err) {
      reportError(`Room join failed: ${err?.message || String(err)}`, err);
    }
  });

  bind(whoForm, 'submit', (ev) => {
    if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
    const query = String(whoInput.value ?? '').trim();
    try {
      if (typeof opts.onWhoQuery === 'function') {
        opts.onWhoQuery(query);
      } else if (typeof runtime?.buildWhoQuery === 'function') {
        const packet = runtime.buildWhoQuery(query);
        if (emitPacket) emitPacket(packet);
      } else {
        reportError('Who query is unavailable.');
      }
    } catch (err) {
      reportError(`Who query failed: ${err?.message || String(err)}`, err);
    }
  });

  container.appendChild(root);

  let destroyed = false;
  let unsubscribe = null;

  function renderList(parent, items, formatItem, emptyText) {
    clearChildren(parent);
    if (!Array.isArray(items) || items.length === 0) {
      parent.appendChild(makeEmpty(doc, emptyText));
      return;
    }
    const ul = makeEl(doc, 'ul', 'pg-list');
    for (let i = 0; i < items.length; i += 1) {
      ul.appendChild(makeEl(doc, 'li', 'pg-item', formatItem(items[i])));
    }
    parent.appendChild(ul);
  }

  function update(snapshot) {
    if (destroyed || !snapshot || typeof snapshot !== 'object') return;

    const planet = snapshot.planet || 'unknown';
    const loop = isObj(snapshot.loopTimes)
      ? ` | loop ${snapshot.loopTimes.currentFrameMilliseconds}ms`
      : '';
    const chat = isObj(snapshot.chat) ? snapshot.chat : null;
    const chatState = chat?.connected ? 'chat online' : 'chat idle';
    statusEl.textContent = `${planet} | ${chatState}${loop}`;

    // 1. PlanetMap locations
    const primaryMapLocs = filterObjs(snapshot.mapLocations);
    const mapLocs = primaryMapLocs.length > 0
      ? primaryMapLocs
      : filterObjs(snapshot.planetMapLocations);
    renderList(
      mapSec.body,
      mapLocs,
      (loc) => {
        const name = loc.locationName ?? loc.name ?? loc.locationId ?? 'Location';
        const x = Number.isFinite(loc.x) ? Math.round(loc.x) : 0;
        const z = Number.isFinite(loc.y ?? loc.z) ? Math.round(loc.y ?? loc.z) : 0;
        return `${name} (${x}, ${z})`;
      },
      'No map locations.',
    );

    // 2. Travel points
    clearChildren(travelSec.body);
    if (isObj(snapshot.ticketPurchaseMode)) {
      const m = snapshot.ticketPurchaseMode;
      const modeLabel = m.instantTravel ? 'Instant travel' : 'Starport ticket';
      travelSec.body.appendChild(
        makeEl(doc, 'p', 'pg-banner', `${modeLabel}: ${m.planetName} / ${m.travelPointName}`),
      );
    }
    const tps = filterObjs(snapshot.travelPoints);
    const tpContainer = makeEl(doc, 'div', 'pg-travel-points');
    renderList(
      tpContainer,
      tps,
      (tp) => `${tp.name} — ${tp.cost} cr${tp.interplanetary ? ' [interplanetary]' : ''}`,
      'No travel points.',
    );
    travelSec.body.appendChild(tpContainer);

    // 3. Missions & Quests
    clearChildren(missionSec.body);
    const missionsObj = isObj(snapshot.missions) ? snapshot.missions : null;
    const questsObj = isObj(snapshot.quests) ? snapshot.quests : null;
    const missionBrowser = filterObjs(missionsObj?.browser);
    const missionIds = filterPresent(missionsObj?.rawIds);
    const activeQuests = filterObjs(questsObj?.active);
    const completedQuests = filterPresent(questsObj?.completed);
    missionSec.body.appendChild(
      makeEl(doc, 'p', 'pg-sub', `Missions: ${missionBrowser.length || missionIds.length} | Active quests: ${activeQuests.length} | Completed: ${completedQuests.length}`),
    );
    const missionListBox = makeEl(doc, 'div', 'pg-missions');
    const missionEntries = missionBrowser.length > 0
      ? missionBrowser.map((m) => `${m.title} (${m.payment} cr)`)
      : missionIds.map((id) => `Mission ${id}`);
    renderList(missionListBox, missionEntries, (line) => line, 'No missions.');
    missionSec.body.appendChild(missionListBox);
    if (activeQuests.length > 0) {
      const questBox = makeEl(doc, 'div', 'pg-quests');
      renderList(
        questBox,
        activeQuests,
        (q) => {
          const tasks = filterObjs(q.tasks);
          const done = tasks.filter((t) => t.completed).length;
          const total = tasks.length;
          return `${q.title} [${done}/${total}]`;
        },
        'No active quests.',
      );
      missionSec.body.appendChild(questBox);
    }

    // 4. Group & Guild
    clearChildren(groupSec.body);
    const groupObj = isObj(snapshot.group) ? snapshot.group : null;
    const groupMembers = filterObjs(groupObj?.members);
    const lootRule = groupObj?.lootRule || 'freeForAll';
    groupSec.body.appendChild(
      makeEl(doc, 'p', 'pg-sub', `Group: ${groupMembers.length} (${lootRule})`),
    );
    const groupListBox = makeEl(doc, 'div', 'pg-group-list');
    renderList(
      groupListBox,
      groupMembers,
      (m) => `${m.name}${m.isLeader ? ' [L]' : ''} (Lv ${m.level})`,
      'Not in a group.',
    );
    groupSec.body.appendChild(groupListBox);
    const guilds = filterObjs(snapshot.guilds);
    const guildRoster = filterObjs(snapshot.guildRoster);
    const guildListBox = makeEl(doc, 'div', 'pg-guild-list');
    const guildLines = guilds.length > 0
      ? guilds.map((g) => `${g.guildName || 'Unaffiliated'} — ${g.memberTitle || g.targetId}`)
      : guildRoster.map((m) => `${m.name} (${m.title || 'Member'})`);
    renderList(guildListBox, guildLines, (line) => line, 'No guild records.');
    groupSec.body.appendChild(guildListBox);

    // 5. Chat rooms & messages (keep persistent form intact)
    const rooms = filterObjs(chat?.rooms);
    renderList(
      chatRoomsBox,
      rooms,
      (rm) => `#${rm.id ?? '?'} ${rm.title || rm.path} (${rm.memberCount ?? 0} members)`,
      'No chat rooms.',
    );
    if (!roomInput.value && rooms.length > 0 && rooms[0].id !== null && rooms[0].id !== undefined) {
      roomInput.value = String(rooms[0].id);
    }
    clearChildren(chatLogBox);
    const messages = filterObjs(chat?.messages);
    const tail = messages.slice(-25);
    for (let i = 0; i < tail.length; i += 1) {
      const m = tail[i];
      chatLogBox.appendChild(
        makeEl(doc, 'li', 'pg-chat-line', `[${m.roomName || m.channel || 'galaxy'}] ${m.sender || 'System'}: ${m.text || ''}`),
      );
    }

    // 6. Friends / Ignore / Who (keep persistent whoForm intact)
    const socialObj = isObj(snapshot.social) ? snapshot.social : null;
    const friends = filterObjs(socialObj?.friends);
    clearChildren(friendsBox);
    friendsBox.appendChild(makeEl(doc, 'p', 'pg-sub', `Friends (${friends.length})`));
    const fList = makeEl(doc, 'div', 'pg-friends-list');
    renderList(
      fList,
      friends,
      (f) => `${f.name} — ${f.online ? 'online' : 'offline'}`,
      'No friends.',
    );
    friendsBox.appendChild(fList);

    const ignored = filterPresent(socialObj?.ignored);
    clearChildren(ignoreBox);
    ignoreBox.appendChild(makeEl(doc, 'p', 'pg-sub', `Ignored (${ignored.length})`));
    const igList = makeEl(doc, 'div', 'pg-ignored-list');
    renderList(igList, ignored, (name) => name, 'No ignored players.');
    ignoreBox.appendChild(igList);

    const who = filterPresent(socialObj?.who);
    clearChildren(whoBox);
    whoBox.appendChild(makeEl(doc, 'p', 'pg-sub', `Who (${who.length})`));
    const wList = makeEl(doc, 'div', 'pg-who-list');
    renderList(wList, who, (entry) => entry, 'No who results.');
    whoBox.appendChild(wList);

    // 7. GCW summary
    clearChildren(gcwSec.body);
    const gcwObj = isObj(snapshot.gcw) ? snapshot.gcw : null;
    const gcwSummary = isObj(gcwObj?.summary) ? gcwObj.summary : null;
    const summaryText = gcwSummary
      ? `${gcwSummary.planet}: Rebel ${gcwSummary.rebelPercent}% / Imperial ${gcwSummary.imperialPercent}% (${gcwSummary.controller})`
      : 'No GCW summary.';
    gcwSec.body.appendChild(makeEl(doc, 'p', 'pg-sub', summaryText));
    const gcwRegions = filterObjs(gcwObj?.regions);
    const gcwGroups = filterObjs(gcwObj?.groups);
    const gcwLines = [
      ...gcwRegions.map((r) => `${r.planet}/${r.name}: (${Math.round(r.x)}, ${Math.round(r.z)}) r=${Math.round(r.size)}`),
      ...gcwGroups.map((g) => `${g.group}/${g.key}: ${g.score}`),
    ];
    const gcwListBox = makeEl(doc, 'div', 'pg-gcw-list');
    renderList(gcwListBox, gcwLines, (line) => line, 'No GCW regions or groups.');
    gcwSec.body.appendChild(gcwListBox);

    // 8. Support tickets
    clearChildren(ticketSec.body);
    const supportObj = isObj(snapshot.support) ? snapshot.support : null;
    const tickets = filterObjs(supportObj?.tickets);
    const activity = isObj(supportObj?.activity) ? supportObj.activity : null;
    const activityLabel = activity?.newActivity
      ? `New activity (${activity.ticketCount})`
      : `Tickets: ${tickets.length}`;
    ticketSec.body.appendChild(makeEl(doc, 'p', 'pg-sub', activityLabel));
    const ticketListBox = makeEl(doc, 'div', 'pg-ticket-list');
    renderList(
      ticketListBox,
      tickets,
      (t) => `#${t.ticketId} [${t.closed ? 'closed' : 'open'}${t.read ? '' : ', unread'}] ${t.details || t.characterName}`,
      'No support tickets.',
    );
    ticketSec.body.appendChild(ticketListBox);
    if (supportObj?.article) {
      ticketSec.body.appendChild(makeEl(doc, 'p', 'pg-kb-article', supportObj.article));
    }

    // 9. Holocron page
    clearChildren(holoSec.body);
    const holo = isObj(snapshot.holocron) ? snapshot.holocron : { open: false, page: null, highlightCount: 0 };
    const holoState = holo.open
      ? `Open: ${holo.page || 'index'}`
      : 'Closed';
    holoSec.body.appendChild(makeEl(doc, 'p', 'pg-holo-state', holoState));
    if (holo.lastRequest) {
      holoSec.body.appendChild(makeEl(doc, 'p', 'pg-holo-req', `Last request: ${holo.lastRequest}`));
    }
    holoSec.body.appendChild(makeEl(doc, 'p', 'pg-holo-highlights', `Highlights: ${holo.highlightCount ?? 0}`));
  }

  if (typeof runtime?.subscribe === 'function') {
    unsubscribe = runtime.subscribe(update);
  }
  if (typeof runtime?.getSnapshot === 'function') {
    update(runtime.getSnapshot());
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (typeof unsubscribe === 'function') {
      unsubscribe();
      unsubscribe = null;
    }
    for (let i = 0; i < bindings.length; i += 1) {
      const { node, event, handler } = bindings[i];
      if (typeof node?.removeEventListener === 'function') {
        node.removeEventListener(event, handler);
      }
    }
    bindings.length = 0;
    if (root.parentNode && typeof root.parentNode.removeChild === 'function') {
      root.parentNode.removeChild(root);
    } else if (typeof root.remove === 'function') {
      root.remove();
    }
  }

  return Object.freeze({
    el: root,
    update,
    destroy,
  });
}
