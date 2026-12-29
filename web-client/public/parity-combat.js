// Pure-DOM Tier-3 Live Combat & Meters panel.
// Zero external dependencies, zero Node-only APIs, strictly safe DOM construction.

function clearNode(node) {
  if (typeof node.replaceChildren === 'function') {
    node.replaceChildren();
    return;
  }
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function makeEl(doc, tag, className, text) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function formatSec(ms) {
  const value = typeof ms === 'number' && Number.isFinite(ms) ? Math.max(0, ms / 1000) : 0;
  return `${value.toFixed(1)}s`;
}

function formatNumber(n, digits = 1) {
  const value = typeof n === 'number' && Number.isFinite(n) ? n : 0;
  return digits > 0 ? value.toFixed(digits) : String(Math.floor(value));
}

export function mountCombatPanel(container, runtime, opts = {}) {
  const doc = opts?.document ?? container?.ownerDocument ?? globalThis.document;
  if (!container || !doc || typeof doc.createElement !== 'function') {
    throw new TypeError('mountCombatPanel requires a valid container element and document');
  }

  const root = makeEl(doc, 'section', 'parity-combat-panel');
  root.dataset.parityTier = '3';
  root.dataset.parityPanel = 'combat';

  // Header & vitals
  const header = makeEl(doc, 'header', 'parity-combat-header');
  const titleEl = makeEl(doc, 'h3', 'parity-combat-title', opts?.title ?? 'Combat & Meters');
  const statusEl = makeEl(doc, 'div', 'parity-combat-status');
  const vitalsEl = makeEl(doc, 'div', 'parity-combat-vitals');
  header.appendChild(titleEl);
  header.appendChild(statusEl);
  header.appendChild(vitalsEl);
  root.appendChild(header);

  // Meters (DPS + Kill meter)
  const metersSection = makeEl(doc, 'div', 'parity-combat-meters');
  metersSection.dataset.section = 'meters';
  const metersTitle = makeEl(doc, 'h4', 'parity-combat-subtitle', 'Meters');
  const dpsEl = makeEl(doc, 'div', 'parity-combat-dps');
  const killMeterEl = makeEl(doc, 'div', 'parity-combat-kill-meter');
  metersSection.appendChild(metersTitle);
  metersSection.appendChild(dpsEl);
  metersSection.appendChild(killMeterEl);
  root.appendChild(metersSection);

  // Command Queue
  const queueSection = makeEl(doc, 'div', 'parity-combat-queue');
  queueSection.dataset.section = 'queue';
  const queueTitle = makeEl(doc, 'h4', 'parity-combat-subtitle', 'Command Queue');
  const queueList = makeEl(doc, 'ul', 'parity-combat-queue-list');
  queueSection.appendChild(queueTitle);
  queueSection.appendChild(queueList);
  root.appendChild(queueSection);

  // Cooldowns
  const cooldownSection = makeEl(doc, 'div', 'parity-combat-cooldowns');
  cooldownSection.dataset.section = 'cooldowns';
  const cooldownTitle = makeEl(doc, 'h4', 'parity-combat-subtitle', 'Cooldowns');
  const cooldownList = makeEl(doc, 'ul', 'parity-combat-cooldown-list');
  cooldownSection.appendChild(cooldownTitle);
  cooldownSection.appendChild(cooldownList);
  root.appendChild(cooldownSection);

  // Active Effects & Projectiles
  const effectsSection = makeEl(doc, 'div', 'parity-combat-effects');
  effectsSection.dataset.section = 'effects';
  const effectsTitle = makeEl(doc, 'h4', 'parity-combat-subtitle', 'Effects & Projectiles');
  const effectsList = makeEl(doc, 'ul', 'parity-combat-effects-list');
  effectsSection.appendChild(effectsTitle);
  effectsSection.appendChild(effectsList);
  root.appendChild(effectsSection);

  // Combat Spam Feed
  const spamSection = makeEl(doc, 'div', 'parity-combat-spam');
  spamSection.dataset.section = 'spam';
  const spamTitle = makeEl(doc, 'h4', 'parity-combat-subtitle', 'Combat Log');
  const spamList = makeEl(doc, 'ul', 'parity-combat-spam-list');
  spamSection.appendChild(spamTitle);
  spamSection.appendChild(spamList);
  root.appendChild(spamSection);

  // Incap / Death / Clone / Insurance
  const respawnSection = makeEl(doc, 'div', 'parity-combat-respawn');
  respawnSection.dataset.section = 'respawn';
  const respawnTitle = makeEl(doc, 'h4', 'parity-combat-subtitle', 'Recovery / Respawn');
  const respawnStateEl = makeEl(doc, 'div', 'parity-combat-respawn-state');
  const respawnSummaryEl = makeEl(doc, 'div', 'parity-combat-respawn-summary');
  const respawnChoicesEl = makeEl(doc, 'div', 'parity-combat-respawn-choices');
  respawnSection.appendChild(respawnTitle);
  respawnSection.appendChild(respawnStateEl);
  respawnSection.appendChild(respawnSummaryEl);
  respawnSection.appendChild(respawnChoicesEl);
  root.appendChild(respawnSection);

  container.appendChild(root);

  let destroyed = false;
  let boundHandlers = [];
  const maxSpamShown = Number.isInteger(opts?.maxSpamShown) && opts.maxSpamShown > 0
    ? opts.maxSpamShown
    : 20;

  function clearHandlers() {
    for (const { el, event, handler } of boundHandlers) {
      el.removeEventListener?.(event, handler);
    }
    boundHandlers = [];
  }

  function bindClick(el, handler) {
    if (typeof el.addEventListener === 'function') {
      el.addEventListener('click', handler);
      boundHandlers.push({ el, event: 'click', handler });
    }
  }

  function update(snapshot) {
    if (destroyed || !snapshot || typeof snapshot !== 'object') return;
    clearHandlers();

    const postureName = snapshot.posture?.name ?? 'unknown';
    const targetId = snapshot.targetId ?? '0';
    statusEl.textContent = `Posture: ${postureName} | Target: ${targetId}`;

    if (snapshot.targetVitals) {
      const v = snapshot.targetVitals;
      vitalsEl.textContent = `Target Vitals: H ${v.health} / A ${v.action}`;
    } else {
      vitalsEl.textContent = 'Target Vitals: --';
    }

    // DPS & Kill meters
    const dps = snapshot.dps ?? {};
    dpsEl.textContent = `DPS Done: ${formatNumber(dps.dpsDone)} | DPS Taken: ${formatNumber(dps.dpsTaken)} | Total: ${formatNumber(dps.totalDamageDone, 0)} / ${formatNumber(dps.totalDamageTaken, 0)}`;
    const km = snapshot.killMeter ?? {};
    killMeterEl.dataset.color = km.color ?? 'white';
    killMeterEl.dataset.visible = km.visible ? 'true' : 'false';
    killMeterEl.textContent = `Kill Meter: ${km.value ?? 0} (${km.color ?? 'white'}, ${km.totalKillsRecorded ?? 0} kills)`;

    // Command Queue
    clearNode(queueList);
    const entries = Array.isArray(snapshot.queue?.entries)
      ? snapshot.queue.entries.filter((x) => x && typeof x === 'object')
      : [];
    if (entries.length === 0) {
      queueList.appendChild(makeEl(doc, 'li', 'parity-combat-empty', 'Queue empty'));
    } else {
      for (const entry of entries) {
        const li = makeEl(doc, 'li', 'parity-combat-queue-item');
        li.dataset.sequenceId = String(entry.sequenceId);
        const label = makeEl(
          doc,
          'span',
          'parity-combat-queue-label',
          `${entry.commandName || entry.commandHash} -> ${entry.targetId}`,
        );
        li.appendChild(label);
        if (runtime && typeof runtime.cancelCommand === 'function') {
          const btn = makeEl(doc, 'button', 'parity-combat-cancel-btn', 'Cancel');
          btn.type = 'button';
          btn.dataset.action = 'cancel-command';
          btn.dataset.sequenceId = String(entry.sequenceId);
          bindClick(btn, () => {
            runtime.cancelCommand(entry.sequenceId);
          });
          li.appendChild(btn);
        }
        queueList.appendChild(li);
      }
    }

    // Cooldowns
    clearNode(cooldownList);
    const cooldowns = Array.isArray(snapshot.cooldowns)
      ? snapshot.cooldowns.filter((x) => x && typeof x === 'object')
      : [];
    if (cooldowns.length === 0) {
      cooldownList.appendChild(makeEl(doc, 'li', 'parity-combat-empty', 'No active cooldowns'));
    } else {
      for (const cd of cooldowns) {
        const li = makeEl(
          doc,
          'li',
          'parity-combat-cooldown-item',
          `${cd.command}: ${formatSec(cd.remainingMs)}`,
        );
        li.dataset.cooldownKey = String(cd.key);
        cooldownList.appendChild(li);
      }
    }

    // Effects & Projectiles
    clearNode(effectsList);
    const projectiles = Array.isArray(snapshot.effects?.projectiles)
      ? snapshot.effects.projectiles.filter((x) => x && typeof x === 'object')
      : [];
    const effects = Array.isArray(snapshot.effects?.effects)
      ? snapshot.effects.effects.filter((x) => x && typeof x === 'object')
      : [];
    const slowDowns = Array.isArray(snapshot.effects?.slowDowns)
      ? snapshot.effects.slowDowns.filter((x) => x && typeof x === 'object')
      : [];
    if (projectiles.length === 0 && effects.length === 0 && slowDowns.length === 0) {
      effectsList.appendChild(makeEl(doc, 'li', 'parity-combat-empty', 'No active effects'));
    } else {
      for (const p of projectiles) {
        const rem = Number.isFinite(p.remaining) ? ` (${p.remaining.toFixed(1)}s)` : '';
        const li = makeEl(
          doc,
          'li',
          'parity-combat-projectile-item',
          `Projectile: ${p.weaponObjectTemplateName ?? p.type}${rem}`,
        );
        li.dataset.kind = 'projectile';
        effectsList.appendChild(li);
      }
      for (const fx of effects) {
        const li = makeEl(
          doc,
          'li',
          'parity-combat-effect-item',
          `Effect: ${fx.label || fx.effectName || fx.type}`,
        );
        li.dataset.kind = 'effect';
        effectsList.appendChild(li);
      }
      for (const sd of slowDowns) {
        const li = makeEl(
          doc,
          'li',
          'parity-combat-slowdown-item',
          `SlowDown: ${sd.source} -> ${sd.target} (${sd.expireTime ?? 0}ms)`,
        );
        li.dataset.kind = 'slowDown';
        effectsList.appendChild(li);
      }
    }

    // Combat Spam Feed
    clearNode(spamList);
    const spamEntries = (Array.isArray(snapshot.spam)
      ? snapshot.spam.filter((x) => x && typeof x === 'object')
      : []
    ).slice(-maxSpamShown);
    if (spamEntries.length === 0) {
      spamList.appendChild(makeEl(doc, 'li', 'parity-combat-empty', 'No combat log entries'));
    } else {
      for (const entry of spamEntries) {
        const li = makeEl(doc, 'li', 'parity-combat-spam-item', entry.text || entry.kind);
        li.dataset.kind = String(entry.kind ?? 'combatSpam');
        spamList.appendChild(li);
      }
    }

    // Respawn / Incap / Clone / Insurance
    const respawn = snapshot.respawn ?? { state: 'alive', suiOptions: [] };
    root.dataset.respawnState = String(respawn.state ?? 'alive');
    const counterText = respawn.counter > 0 ? ` (${respawn.counter}s)` : '';
    respawnStateEl.textContent = `State: ${respawn.state}${counterText}`;

    const summaryParts = [];
    if (respawn.selectedClone?.label) summaryParts.push(`Clone: ${respawn.selectedClone.label}`);
    if (respawn.selectedInsurance?.label) summaryParts.push(`Insurance: ${respawn.selectedInsurance.label}`);
    respawnSummaryEl.textContent = summaryParts.join(' | ');

    clearNode(respawnChoicesEl);
    const suiOptions = Array.isArray(respawn.suiOptions) ? respawn.suiOptions : [];
    if (suiOptions.length > 0 && (respawn.state === 'choosingClone' || respawn.state === 'choosingInsurance')) {
      const token = respawn.suiToken;
      const isClone = respawn.state === 'choosingClone';
      suiOptions.forEach((label, idx) => {
        const btn = makeEl(doc, 'button', 'parity-combat-choice-btn', label);
        btn.type = 'button';
        btn.dataset.choiceKind = isClone ? 'clone' : 'insurance';
        btn.dataset.choiceIndex = String(idx);
        btn.dataset.suiToken = String(token);
        bindClick(btn, () => {
          if (!runtime) return;
          if (isClone && typeof runtime.selectCloneOption === 'function') {
            runtime.selectCloneOption(token, idx);
          } else if (!isClone && typeof runtime.selectInsuranceOption === 'function') {
            runtime.selectInsuranceOption(token, idx);
          }
        });
        respawnChoicesEl.appendChild(btn);
      });
    }
  }

  const unsubscribe = runtime && typeof runtime.subscribe === 'function'
    ? runtime.subscribe((snap) => update(snap))
    : null;

  if (runtime && typeof runtime.getSnapshot === 'function') {
    update(runtime.getSnapshot());
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    clearHandlers();
    if (typeof unsubscribe === 'function') unsubscribe();
    if (typeof root.remove === 'function') {
      root.remove();
    } else if (root.parentNode && typeof root.parentNode.removeChild === 'function') {
      root.parentNode.removeChild(root);
    }
  }

  return { el: root, update, destroy };
}
