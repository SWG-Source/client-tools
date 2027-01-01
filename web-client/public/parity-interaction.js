// Pure-DOM Tier-2 Live Interaction & Trade UI panel.
// Zero external dependencies, pure DOM node construction only.
// Treats every game-provided string strictly as plain textContent.

function clearNode(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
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

function makeEl(doc, tag, attrs = null, text = null) {
  const el = doc.createElement(tag);
  if (attrs) {
    for (const key of Object.keys(attrs)) {
      const value = attrs[key];
      if (value === undefined || value === null) continue;
      if (key === 'className') el.className = value;
      else if (key === 'disabled') el.disabled = Boolean(value);
      else if (key === 'hidden') el.hidden = Boolean(value);
      else if (key === 'dataset' && typeof value === 'object') {
        if (!el.dataset) el.dataset = {};
        for (const dk of Object.keys(value)) {
          el.dataset[dk] = String(value[dk]);
        }
      } else {
        el.setAttribute(key, String(value));
      }
    }
  }
  if (text !== null && text !== undefined) {
    el.textContent = String(text);
  }
  return el;
}

function makeSection(doc, name, headingText) {
  const section = makeEl(doc, 'section', {
    className: `parity-interaction-section parity-${name}`,
    dataset: { section: name },
  });
  const heading = makeEl(doc, 'h3', { className: 'parity-interaction-heading' }, headingText);
  const body = makeEl(doc, 'div', { className: 'parity-interaction-body' });
  section.appendChild(heading);
  section.appendChild(body);
  return { section, body };
}

export function mountInteractionPanel(container, runtime, opts = {}) {
  const doc = opts?.document ?? container?.ownerDocument ?? globalThis.document;
  if (!doc || typeof doc.createElement !== 'function') {
    throw new TypeError('A DOM document with createElement is required');
  }

  let destroyed = false;
  let unsubscribe = null;
  const boundListeners = [];
  const dynamicListeners = [];

  function bindStatic(target, eventName, handler) {
    target.addEventListener(eventName, handler);
    boundListeners.push([target, eventName, handler]);
  }

  function bindDynamic(target, eventName, handler) {
    target.addEventListener(eventName, handler);
    dynamicListeners.push([target, eventName, handler]);
  }

  function clearDynamicListeners() {
    while (dynamicListeners.length > 0) {
      const [target, eventName, handler] = dynamicListeners.pop();
      if (typeof target.removeEventListener === 'function') {
        target.removeEventListener(eventName, handler);
      }
    }
  }

  const root = makeEl(doc, 'div', {
    className: 'parity-interaction-panel',
    role: 'region',
    'aria-label': 'Interaction and Trade',
    dataset: { parityTier: '2' },
  });

  const statusLine = makeEl(doc, 'div', {
    className: 'parity-interaction-status',
    role: 'status',
    dataset: { role: 'status' },
  }, 'Ready');
  root.appendChild(statusLine);

  function setStatus(text) {
    statusLine.textContent = String(text ?? '');
  }

  function runAction(label, methodName, ...args) {
    if (destroyed || !runtime) return;
    if (typeof runtime[methodName] !== 'function') {
      setStatus(`${label} unavailable`);
      return;
    }
    try {
      runtime[methodName](...args);
    } catch (err) {
      const detail = err && typeof err.message === 'string' ? err.message : String(err);
      setStatus(`${label} failed: ${detail}`);
    }
  }

  // --- 1. Secure Trade ---
  const tradeSec = makeSection(doc, 'trade', 'Secure Trade');
  const tradeMeta = makeEl(doc, 'div', { dataset: { role: 'trade-meta' } }, 'State: idle');
  const tradeSelfMoney = makeEl(doc, 'div', { dataset: { role: 'trade-self-money' } }, 'Your credits: 0');
  const tradeOtherMoney = makeEl(doc, 'div', { dataset: { role: 'trade-other-money' } }, 'Partner credits: 0');
  const tradeSelfList = makeEl(doc, 'ul', { dataset: { role: 'trade-self-items' } });
  const tradeOtherList = makeEl(doc, 'ul', { dataset: { role: 'trade-other-items' } });

  const tradeControls = makeEl(doc, 'div', { className: 'parity-trade-controls' });
  const moneyInput = makeEl(doc, 'input', {
    type: 'number',
    min: '0',
    'aria-label': 'Trade credits',
    dataset: { role: 'trade-money-input' },
  });
  const setMoneyBtn = makeEl(doc, 'button', {
    type: 'button',
    dataset: { action: 'trade-set-money' },
  }, 'Set Money');
  const addItemInput = makeEl(doc, 'input', {
    type: 'text',
    'aria-label': 'Trade item ID',
    dataset: { role: 'trade-item-input' },
  });
  const addItemBtn = makeEl(doc, 'button', {
    type: 'button',
    dataset: { action: 'trade-add-item' },
  }, 'Add Item');
  const acceptBtn = makeEl(doc, 'button', {
    type: 'button',
    dataset: { action: 'trade-accept' },
  }, 'Accept');
  const verifyBtn = makeEl(doc, 'button', {
    type: 'button',
    dataset: { action: 'trade-verify' },
  }, 'Verify');
  const denyBtn = makeEl(doc, 'button', {
    type: 'button',
    dataset: { action: 'trade-deny' },
  }, 'Deny');
  const abortBtn = makeEl(doc, 'button', {
    type: 'button',
    dataset: { action: 'trade-abort' },
  }, 'Abort');

  bindStatic(setMoneyBtn, 'click', () => {
    const amount = Number.parseInt(moneyInput.value, 10);
    runAction('Set money', 'tradeSetMoney', Number.isFinite(amount) ? amount : 0);
  });
  bindStatic(addItemBtn, 'click', () => {
    const itemId = String(addItemInput.value ?? '').trim();
    if (!itemId) return;
    runAction('Add item', 'tradeAddItem', itemId);
  });
  bindStatic(acceptBtn, 'click', () => runAction('Accept', 'tradeAccept'));
  bindStatic(verifyBtn, 'click', () => runAction('Verify', 'tradeVerify'));
  bindStatic(denyBtn, 'click', () => runAction('Deny', 'tradeDeny'));
  bindStatic(abortBtn, 'click', () => runAction('Abort', 'tradeAbort'));

  tradeControls.appendChild(moneyInput);
  tradeControls.appendChild(setMoneyBtn);
  tradeControls.appendChild(addItemInput);
  tradeControls.appendChild(addItemBtn);
  tradeControls.appendChild(acceptBtn);
  tradeControls.appendChild(verifyBtn);
  tradeControls.appendChild(denyBtn);
  tradeControls.appendChild(abortBtn);

  const selfHeader = makeEl(doc, 'div', null, 'Your Offer');
  const otherHeader = makeEl(doc, 'div', null, 'Partner Offer');

  tradeSec.body.appendChild(tradeMeta);
  tradeSec.body.appendChild(selfHeader);
  tradeSec.body.appendChild(tradeSelfMoney);
  tradeSec.body.appendChild(tradeSelfList);
  tradeSec.body.appendChild(otherHeader);
  tradeSec.body.appendChild(tradeOtherMoney);
  tradeSec.body.appendChild(tradeOtherList);
  tradeSec.body.appendChild(tradeControls);
  root.appendChild(tradeSec.section);

  // --- 2. Container & Loot ---
  const containerSec = makeSection(doc, 'containers', 'Containers & Loot');
  const containerList = makeEl(doc, 'ul', { dataset: { role: 'container-list' } });
  const lootSummary = makeEl(doc, 'div', { dataset: { role: 'loot-summary' } }, 'No active loot lottery');
  const lootList = makeEl(doc, 'ul', { dataset: { role: 'loot-list' } });
  containerSec.body.appendChild(containerList);
  containerSec.body.appendChild(lootSummary);
  containerSec.body.appendChild(lootList);
  root.appendChild(containerSec.section);

  // --- 3. Consent & Permissions ---
  const consentSec = makeSection(doc, 'consent', 'Consent & Permissions');
  const consentList = makeEl(doc, 'ul', { dataset: { role: 'consent-list' } });
  const permList = makeEl(doc, 'ul', { dataset: { role: 'permission-list' } });
  consentSec.body.appendChild(consentList);
  consentSec.body.appendChild(permList);
  root.appendChild(consentSec.section);

  // --- 4. Droid & Radial Menu ---
  const radialSec = makeSection(doc, 'radial', 'Radial Menu & Droid');
  const droidMeta = makeEl(doc, 'div', { dataset: { role: 'droid-meta' } }, 'Droid: stored');
  const droidList = makeEl(doc, 'ul', { dataset: { role: 'droid-commands' } });
  const radialMeta = makeEl(doc, 'div', { dataset: { role: 'radial-meta' } }, 'Catalog: 0 actions');
  const radialButtons = makeEl(doc, 'div', { role: 'menu', dataset: { role: 'radial-buttons' } });
  radialSec.body.appendChild(droidMeta);
  radialSec.body.appendChild(droidList);
  radialSec.body.appendChild(radialMeta);
  radialSec.body.appendChild(radialButtons);
  root.appendChild(radialSec.section);

  // --- 5. Examine ---
  const examineSec = makeSection(doc, 'examine', 'Examine');
  const examineMeta = makeEl(doc, 'div', { dataset: { role: 'examine-meta' } }, 'No object examined');
  const examineRows = makeEl(doc, 'dl', { dataset: { role: 'examine-rows' } });
  examineSec.body.appendChild(examineMeta);
  examineSec.body.appendChild(examineRows);
  root.appendChild(examineSec.section);

  // --- 6. SUI Pages ---
  const suiSec = makeSection(doc, 'sui', 'SUI Pages');
  const suiList = makeEl(doc, 'ul', { dataset: { role: 'sui-pages' } });
  suiSec.body.appendChild(suiList);
  root.appendChild(suiSec.section);

  function renderTrade(trade) {
    const t = isObj(trade) ? trade : {};
    const stateName = t.state ?? 'idle';
    const partner = t.otherId ?? 'none';
    const flags = `selfAccepted=${Boolean(t.selfAccepted)} otherAccepted=${Boolean(t.otherAccepted)} selfVerified=${Boolean(t.selfVerified)} otherVerified=${Boolean(t.otherVerified)}`;
    tradeMeta.textContent = `State: ${stateName} | Partner: ${partner} | ${flags}`;
    tradeSelfMoney.textContent = `Your credits: ${t.selfMoney ?? 0}`;
    tradeOtherMoney.textContent = `Partner credits: ${t.otherMoney ?? 0}`;

    clearNode(tradeSelfList);
    const selfItems = filterPresent(t.selfItems);
    for (const itemId of selfItems) {
      const li = makeEl(doc, 'li', null, `Item ${itemId}`);
      const removeBtn = makeEl(doc, 'button', {
        type: 'button',
        disabled: stateName !== 'negotiating',
        dataset: { action: 'trade-remove-item', itemId },
      }, 'Remove');
      bindDynamic(removeBtn, 'click', () => runAction('Remove item', 'tradeRemoveItem', itemId));
      li.appendChild(removeBtn);
      tradeSelfList.appendChild(li);
    }

    clearNode(tradeOtherList);
    const otherItems = filterPresent(t.otherItems);
    for (const itemId of otherItems) {
      tradeOtherList.appendChild(makeEl(doc, 'li', null, `Item ${itemId}`));
    }

    const active = stateName === 'negotiating' || stateName === 'verifying';
    setMoneyBtn.disabled = stateName !== 'negotiating';
    addItemBtn.disabled = stateName !== 'negotiating';
    acceptBtn.disabled = stateName !== 'negotiating';
    verifyBtn.disabled = stateName !== 'verifying';
    denyBtn.disabled = !active;
    abortBtn.disabled = !active;
  }

  function renderContainers(containers, lootLottery) {
    clearNode(containerList);
    const list = filterObjs(containers);
    if (list.length === 0) {
      containerList.appendChild(makeEl(doc, 'li', null, 'No open containers'));
    } else {
      for (const c of list) {
        const count = Array.isArray(c.items) ? c.items.length : 0;
        const text = `Container ${c.id} (${c.slot || 'default'}) ${c.usedVolume ?? 0}/${c.capacity ?? 0} [${count} items]`;
        containerList.appendChild(makeEl(doc, 'li', null, text));
      }
    }

    clearNode(lootList);
    const loot = isObj(lootLottery) ? lootLottery : { items: [] };
    const items = filterObjs(loot.items);
    if (items.length === 0) {
      lootSummary.textContent = 'No active loot lottery';
    } else {
      const mode = loot.resolved ? 'resolved' : loot.expired ? 'expired' : 'open';
      lootSummary.textContent = `Loot Lottery: ${mode} (${loot.remainingMs ?? 0}ms remaining)`;
      for (const item of items) {
        const entrantsCount = Array.isArray(item.entrants) ? item.entrants.length : 0;
        const winner = item.winnerKey ? `winner: ${item.winnerKey}` : `entrants: ${entrantsCount}`;
        lootList.appendChild(makeEl(doc, 'li', null, `${item.name} (${winner})`));
      }
    }
  }

  function renderConsent(consent, permissions) {
    clearNode(consentList);
    const consentObj = isObj(consent) ? consent : null;
    const pending = filterObjs(consentObj?.pending);
    if (pending.length === 0) {
      consentList.appendChild(makeEl(doc, 'li', null, 'No pending consent requests'));
    } else {
      for (const prompt of pending) {
        const li = makeEl(doc, 'li', { dataset: { consentId: prompt.id } });
        li.appendChild(makeEl(doc, 'span', null, prompt.question ?? 'Consent requested'));
        const okBtn = makeEl(doc, 'button', {
          type: 'button',
          dataset: { action: 'consent-accept', consentId: prompt.id },
        }, 'Accept');
        const noBtn = makeEl(doc, 'button', {
          type: 'button',
          dataset: { action: 'consent-deny', consentId: prompt.id },
        }, 'Deny');
        bindDynamic(okBtn, 'click', () => runAction('Accept consent', 'answerConsent', prompt.id, true));
        bindDynamic(noBtn, 'click', () => runAction('Deny consent', 'answerConsent', prompt.id, false));
        li.appendChild(okBtn);
        li.appendChild(noBtn);
        consentList.appendChild(li);
      }
    }

    clearNode(permList);
    const permObj = isObj(permissions) ? permissions : null;
    const lists = filterObjs(permObj?.lists);
    if (lists.length === 0) {
      permList.appendChild(makeEl(doc, 'li', null, 'No permission lists loaded'));
    } else {
      for (const pl of lists) {
        const members = Array.isArray(pl.current) ? pl.current.join(', ') : '';
        const diffObj = isObj(pl.diff) ? pl.diff : null;
        const added = Array.isArray(diffObj?.added) ? diffObj.added.length : 0;
        const removed = Array.isArray(diffObj?.removed) ? diffObj.removed.length : 0;
        const text = `${pl.listName}: [${members}] (+${added}/-${removed})`;
        permList.appendChild(makeEl(doc, 'li', null, text));
      }
    }
  }

  function renderRadialAndDroid(radial, droid) {
    const d = isObj(droid) ? droid : { stored: true, commands: [] };
    droidMeta.textContent = `Droid: ${d.stored ? 'stored' : 'active'} | Target: ${d.activeTargetKey ?? 'none'}`;
    clearNode(droidList);
    const commands = filterObjs(d.commands);
    for (const cmd of commands) {
      const state = cmd.ready ? 'ready' : `${cmd.remainingMs}ms`;
      droidList.appendChild(makeEl(doc, 'li', null, `${cmd.name} (${state})`));
    }

    const r = isObj(radial) ? radial : { entries: [], catalogCount: 0 };
    radialMeta.textContent = `Target: ${r.objectId ?? 'none'} | Category: ${r.targetCategory || 'unknown'} | Range: ${r.range ?? 0}m | Catalog: ${r.catalogCount ?? 0} actions`;
    clearNode(radialButtons);
    const entries = filterObjs(r.entries);
    for (const entry of entries) {
      const label = entry.label || entry.typeName || `Menu ${entry.id}`;
      const disabled = Boolean(entry.reason);
      const btn = makeEl(doc, 'button', {
        type: 'button',
        role: 'menuitem',
        disabled,
        title: entry.reason || entry.typeName || label,
        dataset: {
          action: 'radial-select',
          objectId: r.objectId ?? '',
          menuId: entry.id,
          menuType: entry.typeName ?? '',
        },
      }, label);
      bindDynamic(btn, 'click', () => {
        if (disabled || !r.objectId) return;
        runAction('Radial select', 'chooseRadial', r.objectId, entry.id);
      });
      radialButtons.appendChild(btn);
    }
  }

  function renderExamine(examine) {
    const ex = isObj(examine) ? examine : {};
    clearNode(examineRows);
    if (!ex.objectId) {
      examineMeta.textContent = 'No object examined';
      return;
    }
    examineMeta.textContent = `${ex.staticItemName || ex.objectId} (${ex.objectId})`;
    const exData = isObj(ex.data) ? ex.data : null;
    const rows = filterObjs(exData?.rows);
    for (const row of rows) {
      examineRows.appendChild(makeEl(doc, 'dt', null, row.key));
      examineRows.appendChild(makeEl(doc, 'dd', null, row.value));
    }
  }

  function renderSui(sui) {
    clearNode(suiList);
    const suiObj = isObj(sui) ? sui : null;
    const pages = filterObjs(suiObj?.pages);
    if (pages.length === 0) {
      suiList.appendChild(makeEl(doc, 'li', null, 'No active SUI pages'));
      return;
    }
    for (const page of pages) {
      const label = `${page.title || page.pageName} (#${page.pageId})`;
      const li = makeEl(doc, 'li', { dataset: { suiPageId: page.pageId } });
      li.appendChild(makeEl(doc, 'span', null, label));
      if (Array.isArray(page.subscriptions) && page.subscriptions.length > 0) {
        const respondBtn = makeEl(doc, 'button', {
          type: 'button',
          dataset: { action: 'sui-respond', pageId: page.pageId },
        }, 'Respond');
        bindDynamic(respondBtn, 'click', () => runAction('SUI respond', 'respondSui', page.pageId, { subscribedEventIndex: 0 }));
        li.appendChild(respondBtn);
      }
      suiList.appendChild(li);
    }
  }

  function update(snapshot) {
    if (destroyed || !snapshot || typeof snapshot !== 'object') return;
    clearDynamicListeners();
    setStatus(snapshot.lastEvent ? `Event: ${snapshot.lastEvent}` : 'Ready');
    renderTrade(snapshot.trade);
    renderContainers(snapshot.containers, snapshot.lootLottery);
    renderConsent(snapshot.consent, snapshot.permissions);
    renderRadialAndDroid(snapshot.radial, snapshot.droid);
    renderExamine(snapshot.examine);
    renderSui(snapshot.sui);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (typeof unsubscribe === 'function') {
      unsubscribe();
      unsubscribe = null;
    }
    clearDynamicListeners();
    while (boundListeners.length > 0) {
      const [target, eventName, handler] = boundListeners.pop();
      if (typeof target.removeEventListener === 'function') {
        target.removeEventListener(eventName, handler);
      }
    }
    if (root.parentNode && typeof root.parentNode.removeChild === 'function') {
      root.parentNode.removeChild(root);
    } else if (typeof root.remove === 'function') {
      root.remove();
    }
  }

  if (container && typeof container.appendChild === 'function') {
    container.appendChild(root);
  }

  if (runtime && typeof runtime.subscribe === 'function') {
    unsubscribe = runtime.subscribe((snap) => update(snap));
  }
  if (runtime && typeof runtime.getSnapshot === 'function') {
    update(runtime.getSnapshot());
  }

  return {
    el: root,
    update,
    destroy,
  };
}
