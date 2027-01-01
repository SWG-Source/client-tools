// Pure-DOM Tier-5 Economy & Crafting UI panel.
// Zero HTML-string injection, zero dynamic code execution, zero external deps.

function getDoc(container, opts) {
  if (opts && opts.document) return opts.document;
  if (container && container.ownerDocument) return container.ownerDocument;
  return globalThis.document;
}

function clearNode(node) {
  if (!node) return;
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

function setData(el, key, value) {
  if (el.dataset) {
    el.dataset[key] = String(value);
  }
  if (typeof el.setAttribute === 'function') {
    const attr = `data-${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
    el.setAttribute(attr, String(value));
  }
}

function formatCredits(value) {
  const n = Number.isFinite(value) ? Math.trunc(value) : 0;
  return n.toLocaleString('en-US');
}

function efficiencyColor(efficiency) {
  const e = Math.max(0, Math.min(1, Number.isFinite(efficiency) ? efficiency : 0));
  if (e <= 0.1) return '#1f2937';
  const hue = Math.round(e * 120); // 0=red -> 120=green
  const light = Math.round(28 + e * 22);
  return `hsl(${hue}, 70%, ${light}%)`;
}

function makeSection(doc, name, headingText) {
  const section = makeEl(doc, 'section', `parity-economy-section parity-economy-${name}`);
  setData(section, 'section', name);
  const heading = makeEl(doc, 'h3', 'parity-economy-heading', headingText);
  const body = makeEl(doc, 'div', 'parity-economy-body');
  section.appendChild(heading);
  section.appendChild(body);
  return { section, body };
}

function safeObj(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

function safeObjList(raw) {
  return Array.isArray(raw) ? raw.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : [];
}

function safeFixed(v, d = 1) {
  const fallback = d > 0 ? `0.${'0'.repeat(d)}` : '0';
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : fallback;
}

export function mountEconomyPanel(container, runtime, opts = {}) {
  const doc = getDoc(container, opts);
  const onSendPacket = typeof opts.onSendPacket === 'function' ? opts.onSendPacket : null;
  const onBid = typeof opts.onBid === 'function' ? opts.onBid : null;
  const heatmapSize = Number.isInteger(opts.heatmapSize) && opts.heatmapSize >= 3 && opts.heatmapSize <= 11
    ? opts.heatmapSize
    : 5;

  const root = makeEl(doc, 'div', 'parity-economy-panel');
  setData(root, 'parityTier', '5');
  setData(root, 'parityPanel', 'economy');

  const moneySec = makeSection(doc, 'money', 'Credits');
  const cashVal = makeEl(doc, 'span', 'parity-money-cash', '0');
  const bankVal = makeEl(doc, 'span', 'parity-money-bank', '0');
  const totalVal = makeEl(doc, 'span', 'parity-money-total', '0');
  setData(cashVal, 'role', 'cash');
  setData(bankVal, 'role', 'bank');
  setData(totalVal, 'role', 'total');
  const cashRow = makeEl(doc, 'div', 'parity-money-row');
  cashRow.appendChild(makeEl(doc, 'span', 'parity-label', 'Cash: '));
  cashRow.appendChild(cashVal);
  const bankRow = makeEl(doc, 'div', 'parity-money-row');
  bankRow.appendChild(makeEl(doc, 'span', 'parity-label', 'Bank: '));
  bankRow.appendChild(bankVal);
  const totalRow = makeEl(doc, 'div', 'parity-money-row');
  totalRow.appendChild(makeEl(doc, 'span', 'parity-label', 'Total: '));
  totalRow.appendChild(totalVal);
  moneySec.body.appendChild(cashRow);
  moneySec.body.appendChild(bankRow);
  moneySec.body.appendChild(totalRow);

  const bazaarSec = makeSection(doc, 'bazaar', 'Bazaar Listings');
  const bazaarStatus = makeEl(doc, 'div', 'parity-bazaar-status', '');
  const bazaarList = makeEl(doc, 'div', 'parity-bazaar-list');
  setData(bazaarList, 'role', 'bazaar-list');
  bazaarSec.body.appendChild(bazaarStatus);
  bazaarSec.body.appendChild(bazaarList);

  const vendorSec = makeSection(doc, 'vendor', 'Vendor Status');
  const vendorSummary = makeEl(doc, 'div', 'parity-vendor-summary', 'No vendor data');
  setData(vendorSummary, 'role', 'vendor-summary');
  vendorSec.body.appendChild(vendorSummary);

  const surveySec = makeSection(doc, 'survey', 'Resource Survey');
  const surveyMeta = makeEl(doc, 'div', 'parity-survey-meta', 'No survey data');
  const surveyResources = makeEl(doc, 'div', 'parity-survey-resources');
  const heatmapGrid = makeEl(doc, 'div', 'parity-survey-heatmap');
  setData(heatmapGrid, 'role', 'heatmap-grid');
  if (heatmapGrid.style) {
    heatmapGrid.style.display = 'grid';
    heatmapGrid.style.gridTemplateColumns = `repeat(${heatmapSize}, 1fr)`;
  }
  surveySec.body.appendChild(surveyMeta);
  surveySec.body.appendChild(surveyResources);
  surveySec.body.appendChild(heatmapGrid);

  const harvesterSec = makeSection(doc, 'harvester', 'Harvester');
  const harvesterSummary = makeEl(doc, 'div', 'parity-harvester-summary', 'Inactive');
  const harvesterResources = makeEl(doc, 'div', 'parity-harvester-resources');
  setData(harvesterSummary, 'role', 'harvester-summary');
  harvesterSec.body.appendChild(harvesterSummary);
  harvesterSec.body.appendChild(harvesterResources);

  const craftingSec = makeSection(doc, 'crafting', 'Crafting Session');
  const craftingSummary = makeEl(doc, 'div', 'parity-crafting-summary', 'Stage: idle');
  const craftingSlots = makeEl(doc, 'div', 'parity-crafting-slots');
  setData(craftingSummary, 'role', 'crafting-summary');
  setData(craftingSlots, 'role', 'crafting-slots');
  craftingSec.body.appendChild(craftingSummary);
  craftingSec.body.appendChild(craftingSlots);

  root.appendChild(moneySec.section);
  root.appendChild(bazaarSec.section);
  root.appendChild(vendorSec.section);
  root.appendChild(surveySec.section);
  root.appendChild(harvesterSec.section);
  root.appendChild(craftingSec.section);

  if (container && typeof container.appendChild === 'function') {
    container.appendChild(root);
  }

  let dynamicCleanups = [];
  let destroyed = false;

  function clearDynamicListeners() {
    for (const cleanup of dynamicCleanups) {
      cleanup();
    }
    dynamicCleanups = [];
  }

  function renderBazaar(snap) {
    clearDynamicListeners();
    clearNode(bazaarList);

    const bazaar = safeObj(snap?.bazaar);
    const lastResponses = safeObj(bazaar.lastResponses);
    const lastBid = lastResponses.bid && typeof lastResponses.bid === 'object' && !Array.isArray(lastResponses.bid)
      ? lastResponses.bid
      : null;
    bazaarStatus.textContent = lastBid
      ? `Last bid: ${lastBid.resultName ?? ''} (${lastBid.itemId ?? ''})`
      : `Pane: ${bazaar.activePane ?? 'all'}`;

    const pageView = safeObj(bazaar.pageView);
    const items = safeObjList(pageView.items);
    if (items.length === 0) {
      bazaarList.appendChild(makeEl(doc, 'div', 'parity-empty', 'No listings'));
      return;
    }

    for (const item of items) {
      const row = makeEl(doc, 'div', 'parity-bazaar-row');
      setData(row, 'itemId', item.key ?? '');

      const label = makeEl(
        doc,
        'span',
        'parity-bazaar-item-label',
        `${item.name ?? ''} — ${item.seller ?? ''} (Bid: ${formatCredits(item.highBid)}${item.buyoutPrice ? `, Buy: ${formatCredits(item.buyoutPrice)}` : ''})`,
      );
      row.appendChild(label);

      const defaultBid = Math.max(Number(item.price) || 0, (Number(item.highBid) || 0) + 1, 1);
      const bidInput = makeEl(doc, 'input', 'parity-bazaar-bid-input');
      bidInput.value = String(defaultBid);
      if (typeof bidInput.setAttribute === 'function') {
        bidInput.setAttribute('type', 'number');
        bidInput.setAttribute('min', '1');
        bidInput.setAttribute('aria-label', `Bid for ${item.name ?? ''}`);
      }
      setData(bidInput, 'role', 'bid-input');

      const bidBtn = makeEl(doc, 'button', 'parity-bazaar-bid-btn', 'Bid');
      if (typeof bidBtn.setAttribute === 'function') {
        bidBtn.setAttribute('type', 'button');
      }
      setData(bidBtn, 'role', 'bid-button');
      setData(bidBtn, 'itemId', item.key ?? '');

      const onClick = () => {
        const raw = Number.parseInt(String(bidInput.value ?? ''), 10);
        const amount = Number.isInteger(raw) && raw > 0 ? raw : defaultBid;
        if (onBid) {
          onBid(item.key, amount);
        }
        if (onSendPacket && runtime && typeof runtime.buildAuctionBid === 'function') {
          onSendPacket(runtime.buildAuctionBid(item.key, amount));
        }
      };

      if (typeof bidBtn.addEventListener === 'function') {
        bidBtn.addEventListener('click', onClick);
        if (typeof bidBtn.removeEventListener === 'function') {
          dynamicCleanups.push(() => bidBtn.removeEventListener('click', onClick));
        }
      }

      row.appendChild(bidInput);
      row.appendChild(bidBtn);
      bazaarList.appendChild(row);
    }
  }

  function renderVendor(snap) {
    const vendor = safeObj(snap?.vendor);
    const ownership = vendor.ownership && typeof vendor.ownership === 'object' && !Array.isArray(vendor.ownership)
      ? vendor.ownership
      : null;
    if (!ownership) {
      vendorSummary.textContent = `No vendor data (Stock: ${vendor.stockCount ?? 0})`;
      return;
    }
    const roleLabel = vendor.isOwner ? 'Owner' : ownership.ownerResultName || 'Not owner';
    vendorSummary.textContent = `${ownership.marketName || ownership.containerId || ''} — ${roleLabel} (Max page: ${ownership.maxPageSize ?? 0}, Stock: ${vendor.stockCount ?? 0})`;
  }

  function renderSurvey(snap) {
    clearNode(surveyResources);
    clearNode(heatmapGrid);

    const survey = safeObj(snap?.survey);
    const resList = safeObjList(survey.resources);
    const samples = Array.isArray(survey.samples) ? survey.samples : [];
    const maxPct = Number.isFinite(survey.maxEfficiency)
      ? `${(survey.maxEfficiency * 100).toFixed(1)}%`
      : '—';
    surveyMeta.textContent = survey.hasSurvey
      ? `Tool: ${survey.surveyType || survey.toolId || '—'} | Samples: ${samples.length} | Peak: ${maxPct}`
      : `Tool: ${survey.surveyType || survey.toolId || '—'} | No survey samples`;

    if (resList.length > 0) {
      const names = resList.map((r) => `${r.resourceName ?? ''} (${r.parentClassName ?? ''})`).join(', ');
      surveyResources.textContent = `Resources: ${names}`;
    } else {
      surveyResources.textContent = 'Resources: none';
    }

    const totalCells = heatmapSize * heatmapSize;
    const gridValues = new Array(totalCells).fill(0);
    const lastToolSurvey = safeObj(survey.lastToolSurvey);
    const points = safeObjList(lastToolSurvey.points);
    for (const p of points) {
      if (!Number.isFinite(p.nx) || !Number.isFinite(p.ny) || !Number.isFinite(p.efficiency)) continue;
      const col = Math.max(0, Math.min(heatmapSize - 1, Math.floor(((p.nx + 1) / 2) * heatmapSize)));
      const row = Math.max(0, Math.min(heatmapSize - 1, Math.floor(((p.ny + 1) / 2) * heatmapSize)));
      const idx = row * heatmapSize + col;
      if (p.efficiency > gridValues[idx]) gridValues[idx] = p.efficiency;
    }

    for (let i = 0; i < totalCells; i += 1) {
      const eff = gridValues[i];
      const cell = makeEl(
        doc,
        'div',
        'parity-heatmap-cell',
        eff > 0 ? `${Math.round(eff * 100)}%` : '·',
      );
      setData(cell, 'role', 'heatmap-cell');
      setData(cell, 'efficiency', safeFixed(eff, 3));
      if (cell.style) {
        cell.style.backgroundColor = efficiencyColor(eff);
      }
      heatmapGrid.appendChild(cell);
    }
  }

  function renderHarvester(snap) {
    clearNode(harvesterResources);
    const harvester = safeObj(snap?.harvester);
    const stateLabel = harvester.active ? 'Active' : (harvester.pageActive ? 'Page Open' : 'Inactive');
    const status = harvester.status && typeof harvester.status === 'object' && !Array.isArray(harvester.status)
      ? harvester.status
      : null;
    const hopper = status
      ? ` | Hopper: ${status.hopperCurrent ?? 0}/${status.hopperMax ?? 0}`
      : '';
    harvesterSummary.textContent = `Harvester ${harvester.id ?? '—'}: ${stateLabel}${hopper}`;

    const resources = safeObjList(harvester.resources);
    for (const r of resources) {
      const item = makeEl(
        doc,
        'div',
        'parity-harvester-resource',
        `${r.name ?? ''} (${r.parentName ?? ''}): ${r.efficiency ?? 0}%`,
      );
      harvesterResources.appendChild(item);
    }
  }

  function renderCrafting(snap) {
    clearNode(craftingSlots);
    const crafting = safeObj(snap?.crafting);
    const stage = crafting.stage ?? 'idle';
    const schem = crafting.schematicName ? ` | ${crafting.schematicName}` : '';
    const exp = crafting.experimentBudget
      ? ` | Exp: ${crafting.experimentSpent ?? 0}/${crafting.experimentBudget} (Risk ${crafting.riskPercent ?? 0}%)`
      : '';
    craftingSummary.textContent = `Stage: ${stage}${schem}${exp}`;

    const slots = safeObjList(crafting.slots);
    if (slots.length === 0) {
      craftingSlots.appendChild(makeEl(doc, 'div', 'parity-empty', 'No slots'));
      return;
    }
    for (const slot of slots) {
      const fill = slot.filledKey
        ? `filled (${slot.filledQuantity ?? 0}/${slot.maxQuantity ?? 0})`
        : `empty (0/${slot.maxQuantity ?? 0})`;
      const row = makeEl(
        doc,
        'div',
        'parity-crafting-slot',
        `${slot.name ?? ''} [${slot.required ? 'req' : 'opt'}]: ${fill}`,
      );
      setData(row, 'slotKey', slot.key ?? '');
      craftingSlots.appendChild(row);
    }
  }

  function update(snapshot) {
    if (destroyed) return;
    const snap = safeObj(snapshot ?? (runtime && typeof runtime.getSnapshot === 'function' ? runtime.getSnapshot() : {}));
    const money = safeObj(snap.money);
    cashVal.textContent = formatCredits(money.cash);
    bankVal.textContent = formatCredits(money.bank);
    totalVal.textContent = formatCredits(money.total);

    renderBazaar(snap);
    renderVendor(snap);
    renderSurvey(snap);
    renderHarvester(snap);
    renderCrafting(snap);
  }

  let unsubscribe = null;
  if (opts.autoSubscribe !== false && runtime && typeof runtime.subscribe === 'function') {
    unsubscribe = runtime.subscribe(update);
  }

  if (runtime && typeof runtime.getSnapshot === 'function') {
    update(runtime.getSnapshot());
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    clearDynamicListeners();
    if (typeof unsubscribe === 'function') {
      unsubscribe();
      unsubscribe = null;
    }
    if (typeof root.remove === 'function') {
      root.remove();
    } else if (root.parentNode && typeof root.parentNode.removeChild === 'function') {
      root.parentNode.removeChild(root);
    }
  }

  return { el: root, update, destroy };
}
