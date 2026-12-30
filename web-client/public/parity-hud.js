// Pure-DOM Tier-1 HUD panel bound to lib/parity/live-hud.js snapshots.
// Zero external dependencies; safe DOM construction only (createElement + textContent).

function makeEl(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function clearNode(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function setData(node, key, value) {
  if (!node.dataset) node.dataset = {};
  node.dataset[key] = String(value);
}

function clampPercent(ratio) {
  if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return 0;
  if (ratio <= 0) return 0;
  if (ratio >= 1) return 100;
  return Math.round(ratio * 1000) / 10;
}

function formatSeconds(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
  return `${(ms / 1000).toFixed(1)}s`;
}

export function mountHudPanel(container, runtime, opts = {}) {
  if (!container) {
    throw new TypeError('mountHudPanel requires a container element');
  }
  const options = opts && typeof opts === 'object' ? opts : {};
  const doc = options.document ?? container.ownerDocument ?? globalThis.document;
  if (!doc || typeof doc.createElement !== 'function') {
    throw new TypeError('mountHudPanel requires a DOM document');
  }

  const root = makeEl(doc, 'section', 'parity-hud');
  setData(root, 'parityTier', '1');
  root.setAttribute('aria-label', 'HUD');

  // --- Vitals section ---
  const hamSection = makeEl(doc, 'div', 'parity-hud-ham');
  setData(hamSection, 'section', 'ham');
  const hamTitle = makeEl(doc, 'h3', 'parity-hud-heading', 'Vitals');
  const hamRows = {};
  hamSection.appendChild(hamTitle);
  for (const key of ['health', 'action']) {
    const labelName = key[0].toUpperCase() + key.slice(1);
    const row = makeEl(doc, 'div', `parity-hud-meter parity-hud-meter-${key}`);
    setData(row, 'pool', key);
    const header = makeEl(doc, 'div', 'parity-hud-meter-label', `${labelName}: 0/0`);
    const track = makeEl(doc, 'div', 'parity-hud-meter-track');
    const fill = makeEl(doc, 'div', 'parity-hud-meter-fill');
    track.appendChild(fill);
    row.appendChild(header);
    row.appendChild(track);
    hamSection.appendChild(row);
    hamRows[key] = { row, header, fill, labelName };
  }

  // --- Posture section ---
  const postureSection = makeEl(doc, 'div', 'parity-hud-posture');
  setData(postureSection, 'section', 'posture');
  const postureLabel = makeEl(doc, 'div', 'parity-hud-posture-label', 'Posture: upright');
  setData(postureLabel, 'role', 'posture-label');
  const postureBar = makeEl(doc, 'div', 'parity-hud-posture-bar');
  setData(postureBar, 'role', 'posture-bar');
  postureSection.appendChild(postureLabel);
  postureSection.appendChild(postureBar);

  // --- States section ---
  const statesSection = makeEl(doc, 'div', 'parity-hud-states');
  setData(statesSection, 'section', 'states');
  const statesSummary = makeEl(doc, 'div', 'parity-hud-states-summary', 'States: 0/41');
  setData(statesSummary, 'role', 'states-summary');
  const statesList = makeEl(doc, 'div', 'parity-hud-state-badges');
  setData(statesList, 'role', 'state-badges');
  statesSection.appendChild(statesSummary);
  statesSection.appendChild(statesList);

  // --- Target / Intended target section ---
  const targetSection = makeEl(doc, 'div', 'parity-hud-target');
  setData(targetSection, 'section', 'target');
  const targetHeading = makeEl(doc, 'h3', 'parity-hud-heading', 'Target');
  const intendedLine = makeEl(doc, 'div', 'parity-hud-target-intended', 'Intended: None');
  setData(intendedLine, 'role', 'intended-target');
  const lookAtLine = makeEl(doc, 'div', 'parity-hud-target-lookat', 'LookAt: None');
  setData(lookAtLine, 'role', 'lookat-target');
  targetSection.appendChild(targetHeading);
  targetSection.appendChild(intendedLine);
  targetSection.appendChild(lookAtLine);

  // --- Buffs / debuffs section ---
  const buffsSection = makeEl(doc, 'div', 'parity-hud-buffs');
  setData(buffsSection, 'section', 'buffs');
  const buffsHeading = makeEl(doc, 'h3', 'parity-hud-heading', 'Buffs');
  const buffsList = makeEl(doc, 'ul', 'parity-hud-buff-list');
  setData(buffsList, 'role', 'buff-list');
  buffsSection.appendChild(buffsHeading);
  buffsSection.appendChild(buffsList);

  // --- Toolbar hotbar section ---
  const toolbarSection = makeEl(doc, 'div', 'parity-hud-toolbar');
  setData(toolbarSection, 'section', 'toolbar');
  const toolbarHeading = makeEl(doc, 'h3', 'parity-hud-heading', 'Toolbar');
  const toolbarGrid = makeEl(doc, 'div', 'parity-hud-toolbar-grid');
  setData(toolbarGrid, 'role', 'toolbar-slots');
  toolbarSection.appendChild(toolbarHeading);
  toolbarSection.appendChild(toolbarGrid);

  // --- Group frame summary ---
  const groupSection = makeEl(doc, 'div', 'parity-hud-group');
  setData(groupSection, 'section', 'group');
  const groupSummary = makeEl(doc, 'div', 'parity-hud-group-summary', 'Group: 0/8');
  setData(groupSummary, 'role', 'group-summary');
  const groupList = makeEl(doc, 'ul', 'parity-hud-group-list');
  setData(groupList, 'role', 'group-list');
  groupSection.appendChild(groupSummary);
  groupSection.appendChild(groupList);

  // --- Radar blip list ---
  const radarSection = makeEl(doc, 'div', 'parity-hud-radar');
  setData(radarSection, 'section', 'radar');
  const radarSummary = makeEl(doc, 'div', 'parity-hud-radar-summary', 'Radar: 128m (north-up)');
  setData(radarSummary, 'role', 'radar-summary');
  const radarList = makeEl(doc, 'ul', 'parity-hud-radar-list');
  setData(radarList, 'role', 'radar-blips');
  radarSection.appendChild(radarSummary);
  radarSection.appendChild(radarList);

  root.appendChild(hamSection);
  root.appendChild(postureSection);
  root.appendChild(statesSection);
  root.appendChild(targetSection);
  root.appendChild(buffsSection);
  root.appendChild(toolbarSection);
  root.appendChild(groupSection);
  root.appendChild(radarSection);
  container.appendChild(root);

  let destroyed = false;
  let toolbarBindingsCleanup = [];
  let unsubscribe = null;

  function clearToolbarListeners() {
    for (const cleanup of toolbarBindingsCleanup) {
      cleanup();
    }
    toolbarBindingsCleanup = [];
  }

  function formatTargetSummary(prefix, view, con) {
    if (!view) return `${prefix}: None`;
    const hp = view.pools?.health;
    const hpText = hp ? `HP ${hp.current}/${hp.maximum}` : 'HP 0/0';
    const conText = con?.tier ? ` [${con.tier}]` : '';
    const distText = Number.isFinite(view.distance) ? ` ${view.distance.toFixed(1)}m` : '';
    const postureText = view.posture ? ` (${view.posture})` : '';
    return `${prefix}: ${view.name}${conText}${postureText} ${hpText}${distText}`;
  }

  function update(snapshot) {
    if (destroyed || !snapshot || typeof snapshot !== 'object') return;

    // 1. Vitals bars
    const ham = snapshot.ham ?? {};
    for (const key of ['health', 'action']) {
      const pool = ham[key];
      const refs = hamRows[key];
      if (!pool) continue;
      refs.header.textContent = `${refs.labelName}: ${pool.clampedCurrent}/${pool.max}`;
      refs.fill.style.width = `${clampPercent(pool.ratio)}%`;
      setData(refs.row, 'incapacitated', pool.incapacitated ? 'true' : 'false');
    }

    // 2. Posture bar (all 15 postures)
    const posture = snapshot.posture ?? { id: 0, name: 'upright', all: [] };
    postureLabel.textContent = `Posture: ${posture.name}`;
    clearNode(postureBar);
    const allPostures = Array.isArray(posture.all)
      ? posture.all.filter((x) => x && typeof x === 'object')
      : [];
    for (const item of allPostures) {
      const pill = makeEl(doc, 'span', 'parity-hud-posture-pill', item.name);
      setData(pill, 'postureId', item.id);
      const isActive = item.id === posture.id;
      setData(pill, 'active', isActive ? 'true' : 'false');
      pill.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      postureBar.appendChild(pill);
    }

    // 3. State badges (all active out of 41 States.def entries)
    const states = snapshot.states ?? { activeCount: 0, badges: [] };
    const badges = Array.isArray(states.badges)
      ? states.badges.filter((x) => x && typeof x === 'object')
      : [];
    const activeCount = Number.isInteger(states.activeCount)
      ? states.activeCount
      : badges.filter((b) => b.active).length;
    statesSummary.textContent = `States: ${activeCount}/${badges.length || 41}`;
    setData(statesSection, 'activeCount', activeCount);
    clearNode(statesList);
    for (const badge of badges) {
      if (!badge.active && !options.showInactiveStates) continue;
      const chip = makeEl(doc, 'span', 'parity-hud-state-badge', badge.name);
      setData(chip, 'stateBit', badge.bit);
      setData(chip, 'stateName', badge.name);
      setData(chip, 'active', badge.active ? 'true' : 'false');
      statesList.appendChild(chip);
    }

    // 4. Target frame
    const target = snapshot.target ?? {};
    intendedLine.textContent = formatTargetSummary('Intended', target.intended, target.intendedCon);
    lookAtLine.textContent = formatTargetSummary('LookAt', target.lookAt, target.lookAtCon);
    setData(targetSection, 'hasTarget', target.intended || target.lookAt ? 'true' : 'false');

    // 5. Buff / debuff timer bar
    const buffs = snapshot.buffs ?? {};
    const buffEntries = Array.isArray(buffs.slots)
      ? buffs.slots.filter((x) => x && typeof x === 'object')
      : [];
    clearNode(buffsList);
    for (const entry of buffEntries) {
      const rem = formatSeconds(entry.remainingMs);
      const stacks = entry.stacks > 1 ? ` x${entry.stacks}` : '';
      const text = `${entry.name}${stacks}${rem ? ` (${rem})` : ''}`;
      const li = makeEl(doc, 'li', `parity-hud-buff parity-hud-buff-${entry.kind}`, text);
      setData(li, 'buffId', entry.id);
      setData(li, 'kind', entry.kind);
      setData(li, 'blinking', entry.blinking ? 'true' : 'false');
      buffsList.appendChild(li);
    }

    // 6. Clickable toolbar slots + cooldowns
    const toolbar = snapshot.toolbar ?? { pane: 0, slots: [] };
    const slotList = Array.isArray(toolbar.slots)
      ? toolbar.slots.filter((x) => x && typeof x === 'object')
      : [];
    clearToolbarListeners();
    clearNode(toolbarGrid);
    for (const slotInfo of slotList) {
      const binding = slotInfo.binding;
      const cd = slotInfo.cooldown;
      const isCooling = Boolean(cd && cd.active);
      const baseLabel = binding
        ? (binding.label ?? binding.actionId ?? binding.text ?? binding.itemKey ?? `Slot ${slotInfo.slot}`)
        : `Slot ${slotInfo.slot}`;
      const cdLabel = isCooling ? ` [${cd.swgProgressPercent}%]` : '';
      const btn = makeEl(doc, 'button', 'parity-hud-slot', `${slotInfo.slot}: ${baseLabel}${cdLabel}`);
      btn.type = 'button';
      setData(btn, 'slot', slotInfo.slot);
      setData(btn, 'pane', slotInfo.pane ?? toolbar.pane ?? 0);
      setData(btn, 'ready', isCooling ? 'false' : 'true');
      btn.setAttribute('aria-disabled', isCooling ? 'true' : 'false');
      if (isCooling) {
        btn.disabled = true;
      }
      const onClick = () => {
        if (!destroyed && runtime && typeof runtime.triggerToolbarSlot === 'function') {
          runtime.triggerToolbarSlot(slotInfo.slot, { pane: slotInfo.pane ?? toolbar.pane ?? 0 });
        }
      };
      btn.addEventListener('click', onClick);
      toolbarBindingsCleanup.push(() => btn.removeEventListener('click', onClick));
      toolbarGrid.appendChild(btn);
    }

    // 7. Group frame summary
    const group = snapshot.group ?? { size: 0, maxSize: 8, lootCode: 'FF', members: [] };
    const members = Array.isArray(group.members)
      ? group.members.filter((x) => x && typeof x === 'object')
      : [];
    groupSummary.textContent = `Group: ${group.size ?? members.length}/${group.maxSize ?? 8} (${group.lootCode ?? 'FF'})`;
    clearNode(groupList);
    for (const member of members) {
      const flags = [];
      if (member.isLeader) flags.push('L');
      if (member.isMasterLooter) flags.push('ML');
      if (!member.online) flags.push('offline');
      const suffix = flags.length ? ` [${flags.join(',')}]` : '';
      const li = makeEl(doc, 'li', 'parity-hud-group-member', `${member.name} (Lv ${member.level})${suffix}`);
      setData(li, 'memberKey', member.key);
      groupList.appendChild(li);
    }

    // 8. Radar blip list
    const radar = snapshot.radar ?? { range: 128, orientation: 'north-up', blips: [] };
    const blips = Array.isArray(radar.blips)
      ? radar.blips.filter((x) => x && typeof x === 'object')
      : [];
    radarSummary.textContent = `Radar: ${radar.range}m (${radar.orientation}) - ${blips.length} blips`;
    clearNode(radarList);
    for (const blip of blips) {
      const marker = blip.isTarget ? '* ' : '';
      const clamped = blip.clamped ? ' [edge]' : '';
      const label = blip.label ?? blip.key ?? 'unknown';
      const dist = Number.isFinite(blip.distance) ? `${blip.distance.toFixed(1)}m` : '?';
      const li = makeEl(doc, 'li', `parity-hud-radar-blip parity-hud-radar-${blip.kind}`, `${marker}${label} (${blip.kind}) ${dist}${clamped}`);
      setData(li, 'kind', blip.kind);
      if (blip.key) setData(li, 'entityKey', blip.key);
      setData(li, 'target', blip.isTarget ? 'true' : 'false');
      radarList.appendChild(li);
    }
  }

  if (runtime && typeof runtime.subscribe === 'function') {
    unsubscribe = runtime.subscribe(update);
  }
  if (runtime && typeof runtime.getSnapshot === 'function') {
    update(runtime.getSnapshot());
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (typeof unsubscribe === 'function') {
      unsubscribe();
      unsubscribe = null;
    }
    clearToolbarListeners();
    if (root.parentNode && typeof root.parentNode.removeChild === 'function') {
      root.parentNode.removeChild(root);
    } else if (typeof root.remove === 'function') {
      root.remove();
    }
  }

  return { el: root, update, destroy };
}
