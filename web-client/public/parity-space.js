// Pure-DOM Tier-7 Space (JTL) HUD & telemetry panel.
// Zero external dependencies; strictly uses DOM APIs (createElement / textContent / setAttribute).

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

function formatNum(value, decimals = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '0';
  return decimals > 0 ? value.toFixed(decimals) : String(Math.round(value));
}

function pctString(ratio) {
  const clamped = typeof ratio === 'number' && Number.isFinite(ratio)
    ? Math.max(0, Math.min(1, ratio))
    : 0;
  return `${Math.round(clamped * 100)}%`;
}

function createGaugeRow(doc, metricKey, label) {
  const row = makeEl(doc, 'div', 'parity-space-gauge');
  row.setAttribute('data-space-metric', metricKey);

  const head = makeEl(doc, 'div', 'parity-space-gauge-head');
  const labelEl = makeEl(doc, 'span', 'parity-space-gauge-label', label);
  const valueEl = makeEl(doc, 'span', 'parity-space-gauge-value', '0 / 0');
  head.appendChild(labelEl);
  head.appendChild(valueEl);

  const track = makeEl(doc, 'div', 'parity-space-gauge-track');
  const fill = makeEl(doc, 'div', 'parity-space-gauge-fill');
  if (fill.style) fill.style.width = '0%';
  track.appendChild(fill);

  row.appendChild(head);
  row.appendChild(track);

  return { row, valueEl, fill };
}

function updateGauge(gauge, current, maximum, ratio, suffix = '') {
  gauge.valueEl.textContent = suffix
    ? `${formatNum(current, 1)} / ${formatNum(maximum, 1)} ${suffix}`
    : `${formatNum(current)} / ${formatNum(maximum)}`;
  const pct = pctString(ratio);
  if (gauge.fill.style) gauge.fill.style.width = pct;
  gauge.row.setAttribute('data-gauge-pct', pct);
}

export function mountSpacePanel(container, runtime, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const doc = options.document ?? container?.ownerDocument ?? globalThis.document;
  if (!container || !doc || typeof doc.createElement !== 'function') {
    throw new TypeError('mountSpacePanel requires a DOM container element.');
  }

  const listeners = [];

  function on(target, eventName, handler) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(eventName, handler);
    listeners.push({ target, eventName, handler });
  }

  const el = makeEl(doc, 'section', 'parity-space-panel');
  el.dataset.parityTier = '7';
  el.setAttribute('data-parity-panel', 'space');

  // --- Header ---
  const header = makeEl(doc, 'header', 'parity-space-header');
  const titleEl = makeEl(doc, 'h2', 'parity-space-title', options.title ?? 'Space Flight (JTL)');
  const metaEl = makeEl(doc, 'div', 'parity-space-meta', 'Zone: —');
  const shipStatusEl = makeEl(doc, 'div', 'parity-space-ship-status', 'Ship: awaiting baseline');
  header.appendChild(titleEl);
  header.appendChild(metaEl);
  header.appendChild(shipStatusEl);
  el.appendChild(header);

  // --- Gauges ---
  const gaugeSection = makeEl(doc, 'div', 'parity-space-gauges');
  gaugeSection.setAttribute('data-space-section', 'gauges');
  const gauges = {
    shieldsFront: createGaugeRow(doc, 'shields-front', 'Shields Front'),
    shieldsBack: createGaugeRow(doc, 'shields-back', 'Shields Back'),
    armor: createGaugeRow(doc, 'armor', 'Armor'),
    capacitor: createGaugeRow(doc, 'capacitor', 'Capacitor'),
    booster: createGaugeRow(doc, 'booster', 'Booster'),
    speed: createGaugeRow(doc, 'speed', 'Speed'),
  };
  for (const g of Object.values(gauges)) {
    gaugeSection.appendChild(g.row);
  }
  el.appendChild(gaugeSection);

  // --- Radar Contacts ---
  const radarSection = makeEl(doc, 'div', 'parity-space-section');
  radarSection.setAttribute('data-space-section', 'radar');
  const radarTitle = makeEl(doc, 'h3', 'parity-space-subtitle', 'Radar Contacts');
  const radarList = makeEl(doc, 'ul', 'parity-space-list');
  radarList.setAttribute('data-space-list', 'radar');
  radarSection.appendChild(radarTitle);
  radarSection.appendChild(radarList);
  el.appendChild(radarSection);

  // --- Active Missiles ---
  const missileSection = makeEl(doc, 'div', 'parity-space-section');
  missileSection.setAttribute('data-space-section', 'missiles');
  const missileTitle = makeEl(doc, 'h3', 'parity-space-subtitle', 'Active Missiles');
  const missileList = makeEl(doc, 'ul', 'parity-space-list');
  missileList.setAttribute('data-space-list', 'missiles');
  missileSection.appendChild(missileTitle);
  missileSection.appendChild(missileList);
  el.appendChild(missileSection);

  // --- Ship Components ---
  const componentSection = makeEl(doc, 'div', 'parity-space-section');
  componentSection.setAttribute('data-space-section', 'components');
  const componentTitle = makeEl(doc, 'h3', 'parity-space-subtitle', 'Ship Components');
  const componentBalanceEl = makeEl(doc, 'div', 'parity-space-summary', 'Mass: 0 / 0 · Reactor: 0 / 0');
  const componentList = makeEl(doc, 'ul', 'parity-space-list');
  componentList.setAttribute('data-space-list', 'components');
  componentSection.appendChild(componentTitle);
  componentSection.appendChild(componentBalanceEl);
  componentSection.appendChild(componentList);
  el.appendChild(componentSection);

  // --- Weapon Groups ---
  const weaponSection = makeEl(doc, 'div', 'parity-space-section');
  weaponSection.setAttribute('data-space-section', 'weapon-groups');
  const weaponTitle = makeEl(doc, 'h3', 'parity-space-subtitle', 'Weapon Groups');
  const weaponSlotSelect = makeEl(doc, 'select', 'parity-space-select');
  weaponSlotSelect.setAttribute('data-space-control', 'weapon-slot');
  const weaponButtonsWrap = makeEl(doc, 'div', 'parity-space-buttons');
  weaponButtonsWrap.setAttribute('data-space-list', 'weapon-groups');
  const weaponStatusEl = makeEl(doc, 'div', 'parity-space-note', '');
  weaponSection.appendChild(weaponTitle);
  weaponSection.appendChild(weaponSlotSelect);
  weaponSection.appendChild(weaponButtonsWrap);
  weaponSection.appendChild(weaponStatusEl);
  el.appendChild(weaponSection);

  // --- Hyperspace Destination Selector ---
  const hyperSection = makeEl(doc, 'div', 'parity-space-section');
  hyperSection.setAttribute('data-space-section', 'hyperspace');
  const hyperTitle = makeEl(doc, 'h3', 'parity-space-subtitle', 'Hyperspace Jump');
  const hyperSelect = makeEl(doc, 'select', 'parity-space-select');
  hyperSelect.setAttribute('data-space-control', 'hyperspace-zone');
  const hyperJumpBtn = makeEl(doc, 'button', 'parity-space-btn', 'Jump');
  hyperJumpBtn.type = 'button';
  hyperJumpBtn.setAttribute('data-space-action', 'hyperspace-jump');
  const hyperStatusEl = makeEl(doc, 'div', 'parity-space-note', 'State: idle');
  hyperSection.appendChild(hyperTitle);
  hyperSection.appendChild(hyperSelect);
  hyperSection.appendChild(hyperJumpBtn);
  hyperSection.appendChild(hyperStatusEl);
  el.appendChild(hyperSection);

  // --- Mining & Group Status ---
  const miningSection = makeEl(doc, 'div', 'parity-space-section');
  miningSection.setAttribute('data-space-section', 'mining-group');
  const miningTitle = makeEl(doc, 'h3', 'parity-space-subtitle', 'Mining & Space Group');
  const miningStatusEl = makeEl(doc, 'div', 'parity-space-summary', 'Mining: closed');
  const groupStatusEl = makeEl(doc, 'div', 'parity-space-summary', 'Group launch: 0 invites · 0 terminals');
  const mscoStatusEl = makeEl(doc, 'div', 'parity-space-summary', 'MSCO schematics: 0');
  miningSection.appendChild(miningTitle);
  miningSection.appendChild(miningStatusEl);
  miningSection.appendChild(groupStatusEl);
  miningSection.appendChild(mscoStatusEl);
  el.appendChild(miningSection);

  let renderedZonesKey = '';
  let renderedSlotsKey = '';
  let weaponButtons = [];
  let weaponBtnListeners = [];
  let destroyed = false;

  function clearWeaponButtons() {
    for (const { target, eventName, handler } of weaponBtnListeners) {
      if (typeof target.removeEventListener === 'function') {
        target.removeEventListener(eventName, handler);
      }
    }
    weaponBtnListeners = [];
    weaponButtons = [];
    clearChildren(weaponButtonsWrap);
  }

  on(hyperJumpBtn, 'click', () => {
    if (destroyed || !runtime || typeof runtime.buildHyperspaceJump !== 'function') return;
    const dest = hyperSelect.value;
    const result = runtime.buildHyperspaceJump(dest);
    if (result?.ok) {
      hyperStatusEl.textContent = `Jump ${result.command?.state ?? 'initiated'} -> ${dest}`;
    } else {
      hyperStatusEl.textContent = `Jump blocked: ${result?.error ?? result?.code ?? 'invalid'}`;
    }
  });

  function update(snapshot) {
    if (destroyed) return;
    const snap = snapshot && typeof snapshot === 'object' ? snapshot : {};
    const ship = snap.ship && typeof snap.ship === 'object' ? snap.ship : null;
    const flight = snap.flight && typeof snap.flight === 'object' ? snap.flight : {};
    const scene = snap.scene && typeof snap.scene === 'object' ? snap.scene : {};
    const radar = snap.radar && typeof snap.radar === 'object' ? snap.radar : { range: 0, contacts: [] };
    const missiles = snap.missiles && typeof snap.missiles === 'object' ? snap.missiles : { active: [], resolvedCount: 0 };
    const weapons = snap.weapons && typeof snap.weapons === 'object' ? snap.weapons : { maxGroups: 4, groups: [], registeredWeapons: [] };
    const hyper = snap.hyperspace && typeof snap.hyperspace === 'object' ? snap.hyperspace : { zones: [], state: 'idle' };
    const mining = snap.miningSale && typeof snap.miningSale === 'object' ? snap.miningSale : { open: false, totalUnitsSold: 0, sales: [] };
    const group = snap.spaceGroup && typeof snap.spaceGroup === 'object' ? snap.spaceGroup : { terminals: [], launchInvites: [] };
    const mscoList = Array.isArray(snap.msco) ? snap.msco : [];

    // Header
    const zoneLabel = hyper.currentZone ?? scene.name ?? '—';
    const hsFlag = hyper.inHyperspace ? ' · IN HYPERSPACE' : '';
    metaEl.textContent = `Zone: ${zoneLabel}${hsFlag}`;
    if (ship) {
      const destroyedTag = ship.destroyed ? ' [DESTROYED]' : '';
      const factionTag = ship.faction ? ` (${ship.faction})` : '';
      shipStatusEl.textContent = `Ship: ${ship.name}${factionTag}${destroyedTag}`;
    } else {
      shipStatusEl.textContent = 'Ship: awaiting baseline';
    }

    // Gauges
    const sf = ship?.shields ?? {};
    updateGauge(gauges.shieldsFront, sf.frontCurrent ?? 0, sf.frontMaximum ?? 0, sf.frontRatio ?? 0);
    updateGauge(gauges.shieldsBack, sf.backCurrent ?? 0, sf.backMaximum ?? 0, sf.backRatio ?? 0);
    const arm = ship?.armor ?? {};
    updateGauge(gauges.armor, arm.current ?? 0, arm.maximum ?? 0, arm.ratio ?? 0);
    const cap = ship?.capacitor ?? {};
    updateGauge(gauges.capacitor, cap.current ?? 0, cap.maximum ?? 0, cap.ratio ?? 0);
    const bst = ship?.booster ?? {};
    updateGauge(gauges.booster, bst.current ?? 0, bst.maximum ?? 0, bst.ratio ?? 0);
    updateGauge(
      gauges.speed,
      flight.speed ?? 0,
      flight.maxSpeed ?? 0,
      flight.throttle ?? 0,
      `(${pctString(flight.throttle ?? 0)})`,
    );

    // Radar contacts
    const contacts = Array.isArray(radar.contacts) ? radar.contacts : [];
    radarTitle.textContent = `Radar Contacts (${contacts.length} · ${formatNum(radar.range ?? 0)}m)`;
    clearChildren(radarList);
    if (contacts.length === 0) {
      radarList.appendChild(makeEl(doc, 'li', 'parity-space-empty', 'No contacts'));
    } else {
      for (const c of contacts) {
        if (!c || typeof c !== 'object') continue;
        const rangeTag = c.outOfRange ? ' [OOR]' : '';
        const text = `${c.name ?? c.key} [${c.blipClass ?? 'other'}] ${formatNum(c.distance ?? 0)}m${rangeTag}`;
        const li = makeEl(doc, 'li', 'parity-space-item', text);
        li.setAttribute('data-blip-class', c.blipClass ?? 'other');
        radarList.appendChild(li);
      }
    }

    // Active missiles
    const activeMissiles = Array.isArray(missiles.active) ? missiles.active : [];
    missileTitle.textContent = `Active Missiles (${activeMissiles.length} active · ${missiles.resolvedCount ?? 0} resolved)`;
    clearChildren(missileList);
    if (activeMissiles.length === 0) {
      missileList.appendChild(makeEl(doc, 'li', 'parity-space-empty', 'No active missiles'));
    } else {
      for (const m of activeMissiles) {
        if (!m || typeof m !== 'object') continue;
        const li = makeEl(
          doc,
          'li',
          'parity-space-item',
          `#${m.missileId}: ${m.source ?? '?'} -> ${m.target ?? '?'} (${m.status ?? 'active'})`,
        );
        missileList.appendChild(li);
      }
    }

    // Ship components
    const comps = Array.isArray(ship?.components) ? ship.components : [];
    const bal = ship?.componentBalance && typeof ship.componentBalance === 'object' ? ship.componentBalance : null;
    if (bal) {
      const massWarn = bal.massOverload ? ' [OVERLOAD]' : '';
      const reactWarn = bal.reactorOverload ? ' [OVERLOAD]' : '';
      componentBalanceEl.textContent =
        `Mass: ${formatNum(bal.totalMass, 1)} / ${formatNum(bal.maxMass, 1)}${massWarn} · ` +
        `Energy: ${formatNum(bal.totalEnergyDrain, 1)} / ${formatNum(bal.reactorGeneration, 1)}${reactWarn}`;
    } else {
      componentBalanceEl.textContent = 'Mass: 0 / 0 · Energy: 0 / 0';
    }
    clearChildren(componentList);
    if (comps.length === 0) {
      componentList.appendChild(makeEl(doc, 'li', 'parity-space-empty', 'No components installed'));
    } else {
      for (const comp of comps) {
        if (!comp || typeof comp !== 'object') continue;
        const tag = comp.destroyed ? ' [DESTROYED]' : '';
        const li = makeEl(
          doc,
          'li',
          'parity-space-item',
          `${comp.slotKey} ${comp.name} · A ${formatNum(comp.armorCurrent)}/${formatNum(comp.armorMaximum)} · HP ${formatNum(comp.hitpointsCurrent)}/${formatNum(comp.hitpointsMaximum)}${tag}`,
        );
        li.setAttribute('data-component-slot', comp.slotKey);
        componentList.appendChild(li);
      }
    }

    // Weapon slot selector & group buttons
    const regWeapons = Array.isArray(weapons.registeredWeapons)
      ? weapons.registeredWeapons.filter((w) => w && typeof w === 'object')
      : [];
    const slotsKey = regWeapons.map((w) => w.slotKey).join(',');
    if (slotsKey !== renderedSlotsKey) {
      const prevSlot = weaponSlotSelect.value;
      clearChildren(weaponSlotSelect);
      if (regWeapons.length === 0) {
        const opt = makeEl(doc, 'option', null, 'slot_0');
        opt.value = 'slot_0';
        weaponSlotSelect.appendChild(opt);
      } else {
        for (const w of regWeapons) {
          const opt = makeEl(doc, 'option', null, `${w.slotKey} (${w.name})`);
          opt.value = w.slotKey;
          weaponSlotSelect.appendChild(opt);
        }
      }
      if (prevSlot && regWeapons.some((w) => w.slotKey === prevSlot)) {
        weaponSlotSelect.value = prevSlot;
      } else if (weaponSlotSelect.firstChild) {
        weaponSlotSelect.value = weaponSlotSelect.firstChild.value;
      }
      renderedSlotsKey = slotsKey;
    }

    const groups = Array.isArray(weapons.groups)
      ? weapons.groups.filter((g) => g && typeof g === 'object')
      : [];
    const groupIdsKey = groups.map((g) => g.groupId).join(',');
    if (groupIdsKey !== weaponButtons.map((b) => b.groupId).join(',')) {
      clearWeaponButtons();
      for (const grp of groups) {
        const groupId = grp.groupId;
        const btn = makeEl(doc, 'button', 'parity-space-btn', `G${groupId + 1}: empty`);
        btn.type = 'button';
        btn.setAttribute('data-weapon-group', String(groupId));
        const handler = () => {
          if (destroyed || !runtime || typeof runtime.assignWeaponGroup !== 'function') return;
          const slot = weaponSlotSelect.value || 'slot_0';
          const res = runtime.assignWeaponGroup(groupId, slot);
          if (res?.ok) {
            weaponStatusEl.textContent = `Assigned ${res.slot} to G${groupId + 1}`;
          } else {
            weaponStatusEl.textContent = `Assign failed: ${res?.error ?? res?.code ?? 'invalid'}`;
          }
        };
        if (typeof btn.addEventListener === 'function') {
          btn.addEventListener('click', handler);
          weaponBtnListeners.push({ target: btn, eventName: 'click', handler });
        }
        weaponButtons.push({ groupId, btn });
        weaponButtonsWrap.appendChild(btn);
      }
    }
    for (let i = 0; i < groups.length; i += 1) {
      const grp = groups[i];
      if (!grp || !weaponButtons[i]?.btn) continue;
      const members = Array.isArray(grp.weapons) && grp.weapons.length > 0
        ? grp.weapons.join(', ')
        : 'empty';
      weaponButtons[i].btn.textContent = `G${grp.groupId + 1}: ${members}`;
    }

    // Hyperspace destination selector
    const zones = Array.isArray(hyper.zones)
      ? hyper.zones.filter((z) => z !== null && z !== undefined && typeof z !== 'object')
      : [];
    const zonesKey = zones.join(',');
    if (zonesKey !== renderedZonesKey) {
      const prevZone = hyperSelect.value;
      clearChildren(hyperSelect);
      for (const zone of zones) {
        const opt = makeEl(doc, 'option', null, zone);
        opt.value = zone;
        hyperSelect.appendChild(opt);
      }
      if (prevZone && zones.includes(prevZone)) {
        hyperSelect.value = prevZone;
      } else if (hyper.selectedZone && zones.includes(hyper.selectedZone)) {
        hyperSelect.value = hyper.selectedZone;
      } else if (zones.length > 0) {
        hyperSelect.value = zones[0];
      }
      renderedZonesKey = zonesKey;
    }
    const lockTag = hyper.locked ? ' [LOCKED]' : '';
    const remTag = hyper.chargeRemainingMs > 0 ? ` (${formatNum(hyper.chargeRemainingMs)}ms)` : '';
    hyperStatusEl.textContent = `State: ${hyper.state ?? 'idle'}${remTag}${lockTag}`;

    // Mining & Group & MSCO
    miningStatusEl.textContent = mining.open
      ? `Mining: OPEN @ ${mining.stationName || mining.stationId || 'station'} · Sold: ${formatNum(mining.totalUnitsSold)}`
      : `Mining: closed · Sold: ${formatNum(mining.totalUnitsSold)}`;
    const invites = Array.isArray(group.launchInvites) ? group.launchInvites : [];
    const terms = Array.isArray(group.terminals) ? group.terminals : [];
    groupStatusEl.textContent = `Group launch: ${invites.length} invites · ${terms.length} terminals`;
    mscoStatusEl.textContent = `MSCO schematics: ${mscoList.length}`;
  }

  container.appendChild(el);
  const unsub = runtime && typeof runtime.subscribe === 'function'
    ? runtime.subscribe((snap) => update(snap))
    : null;

  const initialSnap = options.snapshot ?? (runtime && typeof runtime.getSnapshot === 'function' ? runtime.getSnapshot() : null);
  update(initialSnap);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (typeof unsub === 'function') unsub();
    clearWeaponButtons();
    for (const { target, eventName, handler } of listeners) {
      if (typeof target.removeEventListener === 'function') {
        target.removeEventListener(eventName, handler);
      }
    }
    listeners.length = 0;
    if (typeof el.remove === 'function') {
      el.remove();
    } else if (typeof container.removeChild === 'function' && el.parentNode === container) {
      container.removeChild(el);
    }
  }

  return { el, update, destroy };
}
