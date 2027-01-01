import { parseData } from '../parse.mjs';
import { maximumEntries } from '../operations/contracts.mjs';
import { validateItem, validateItems } from '../operations/decoration-items.mjs';
import { decorationArchetypes, decorationCatalogue } from '../operations/table.mjs';

// Display labels follow the reviewed master_item.tab string_name column.
// Only the unmodified inventory key is passed to the drafter.
const names = {
  '1_bas_relief':'Great Hyperspace War bas-relief',
  '1_dooku_bust':'Count Dooku bust',
  '1_painting_jedi_crest':'Jedi Crest painting',
  '1_painting_trooper':'Trooper painting',
  '2_chon_bust':'Chon Actrion bust',
  '2_painting_alliance_propaganda':'Alliance Propaganda painting',
  '2_painting_darth_vader':'Darth Vader painting',
  '3_darth_vader_obi_wan_diorama':'Darth Vader vs. Obi-Wan Kenobi diorama',
  '3_emperor_palpatine_statuette':'Emperor Palpatine statuette',
  '3_hoth_travel_advertisement':'Hoth travel advertisement',
  '3_mustafar_travel_advertisement':'Mustafar travel advertisement',
  '3_swg_tcg_painting':'Star Wars Galaxies Trading Card Game painting',
  '3_wampa_skin_rug':'Wampa-skin rug',
  '4_kashyyyk_travel_advertisement_02_01':'Kashyyyk travel advertisement',
  '4_leia_and_r2_diorama_02_01':'Princess Leia & R2-D2 diorama',
  '4_tatooine_travel_advertisement_02_01':'Tatooine travel advertisement',
  '5_galactic_hunters_poster':'Galactic Hunter painting',
  '5_mustafar_diorama':'Mustafar diorama',
  '5_painting_jedi_techniques':'Lightsaber Techniques painting',
  '5_theater_poster':'A Forbidden Love theater poster',
  '5_trench_run_diorama':'Trench Run diorama',
  '6_han_greedo_diorama':'Han and Greedo diorama',
  '6_jedi_council_diorama':'Jedi Council diorama',
  '7_lando_poster':'Lando Blue Milk poster',
  '8_glass_sculpture':'Glass helix sculpture',
  '8_painting_hanleia':'Rebel Kiss painting',
  '8_painting_victory':'Victory painting',
  '8_painting_vintage':'Vintage painting',
  '8_painting_yoda':'Yoda painting',
  '8_shield_generator_blueprint':'Shield generator blueprint'
};
const words = text => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const references = decorationArchetypes.map((key, index) => {
  const [number, suffix, leaf, stem, tier] = decorationCatalogue[index];
  const series = String(number);
  const name = names[series + '_' + suffix] ?? suffix.replaceAll('_',' ');
  const appearance = 'appearance/' + stem + '.apt';
  return { key, index, series, name, appearance, tier, search:words(`${name} series ${series} ${key} ${leaf} ${appearance}`) };
});
const byKey = new Map(references.map(ref => [ref.key, ref]));
const series = [...new Set(references.map(ref => ref.series))];
const limit = Math.floor((maximumEntries - 1) / 4);
const maxBytes = 64 * 1024;
const sizes = { id:35, name:96, description:512 };
const labels = { id:'Local ID', name:'Display name', description:'Examine text' };
const count = (n, one, plural = one + 's') => `${n} ${n === 1 ? one : plural}`;

// One in-memory collection survives visits to the guides. Only its four
// author fields leave this module, on an explicit local download.
let items = [], selected = null, mode = 'add', removed, inventory;
let query = '', group = '', revision = 0, dirty = false;

function warn(event) {
  event.preventDefault();
  event.returnValue = '';
}

function mark(changed) {
  revision++;
  dirty = changed;
  if (dirty) window.addEventListener('beforeunload', warn);
  else window.removeEventListener('beforeunload', warn);
}

function issue(item) {
  try { validateItem(item, 'Decoration'); }
  catch (error) {
    const field = error.message.startsWith('Decoration name ') ? 'name' :
      error.message.startsWith('Decoration description ') ? 'description' : 'id';
    const value = item[field];
    if (!value) return { field, text:`Enter the ${labels[field].toLowerCase()}.` };
    if (value.trim() !== value) return { field, text:`Remove spaces at the beginning or end of the ${labels[field].toLowerCase()}.` };
    if (value.length > sizes[field]) return { field, text:`Shorten the ${labels[field].toLowerCase()} to ${sizes[field]} UTF-16 units.` };
    if (field === 'id') return { field, text:'Start with a lowercase letter. Use lowercase letters, digits and single hyphens between words. Avoid reserved names.' };
    if (value.normalize('NFC') !== value) return { field, text:'Use NFC text. Retype the accented characters in this field.' };
    const unsupported = value.match(/^[=+\-@]|[\\%"<>@]/u);
    if (unsupported) return { field, text:`Remove “${unsupported[0]}” at position ${unsupported.index + 1}. Use plain text.` };
    return { field, text:'Keep this to one plain line. Remove line breaks, invisible controls and formatting.' };
  }
}

function inspect() {
  const conflicts = new Map();
  items.forEach(({ id }, i) => {
    if (!id) return;
    if (!conflicts.has(id)) conflicts.set(id, []);
    conflicts.get(id).push(i + 1);
  });
  return items.map(item => {
    const duplicates = conflicts.get(item.id);
    return duplicates?.length > 1 ?
      { field:'id', text:`Items ${duplicates.join(', ')} share this local ID. Keep it on one item and give the others distinct IDs.` } :
      issue(item);
  });
}

// An optional local report can only narrow the picker. Its files and
// appearance paths are never opened, rendered or written into the export.
function readInventory(data) {
  const sha = data?.source?.mappingSha256;
  const bad = 'Choose the JSON report from pack.mjs inventory --json for this Outpost version.';
  if (data?.schema !== 'outpost-pack-inventory/1' || typeof sha !== 'string' || !/^[a-f0-9]{64}$/.test(sha) ||
      !Array.isArray(data.source.files) || !Array.isArray(data.archetypes) ||
      !Array.isArray(data.rejected) || !Array.isArray(data.baseIssues)) throw new Error(bad);
  const keys = new Set(), seen = new Set();
  for (const list of [data.archetypes, data.rejected]) {
    for (const row of list) {
      if (!byKey.has(row?.key) || seen.has(row.key)) throw new Error(bad);
      seen.add(row.key);
      if (list === data.archetypes) {
        if (row.appearance !== byKey.get(row.key).appearance) throw new Error(bad);
        keys.add(row.key);
      }
    }
  }
  if (seen.size !== references.length) throw new Error(bad);
  return { keys, sha, issues:data.baseIssues.length };
}

const unavailable = item => inventory && !inventory.keys.has(item.archetype);
function inventoryNote() {
  if (!inventory) return '';
  const absent = items.filter(unavailable).length;
  const base = inventory.issues ? `Resolve ${count(inventory.issues, 'base template issue')} before drafting.` : '';
  const missing = absent ? `${count(absent, 'item uses', 'items use')} a reference missing from this report.` : '';
  return [base, missing].filter(Boolean).join(' ');
}

function sourceDetails(esc, ref) {
  return `<details><summary aria-label="Master key and appearance for ${esc(ref.name)}">Master key and appearance</summary>
    <span>Tier ${ref.tier}</span><code>${esc(ref.key)}</code><code>${esc(ref.appearance)}</code>
    <a class="lnk" href="#decorations/reference/${esc(ref.key)}" target="_blank" rel="noopener noreferrer">Open reference in a new tab</a></details>`;
}

function sourceView({ esc }, item) {
  const ref = byKey.get(item.archetype);
  return `<div class="dcp-source">
    <div class="dcp-bar"><div><small>Series ${ref.series} · TCG reference</small>
      <strong>${esc(ref.name)}</strong></div>
      <button type="button" class="smallbtn" data-dcp="replace">Change reference</button>
    </div>
    ${unavailable(item) ? '<p class="dcp-attention">Missing from this inventory. Check the source or choose another reference.</p>' : ''}
    ${sourceDetails(esc, ref)}
  </div>`;
}

function visible() {
  const terms = words(query).split(' ');
  return references.filter(ref => (!group || group === ref.series) &&
    (!inventory || inventory.keys.has(ref.key)) && terms.every(term => ref.search.includes(term)));
}

function cards({ esc, icon }, refs) {
  if (!refs.length) return `<div class="dcp-empty">
    ${inventory && !inventory.keys.size ?
      '<p>This inventory has no available references. Check its rejected rows or clear the inventory filter.</p><button type="button" class="btn" data-dcp="forget">Clear inventory</button>' :
      '<p>No references match this search and inventory. Clear the filters or check the source inventory.</p>'}
  </div>`;
  return refs.map(ref => {
    const current = mode === 'replace' && selected.archetype === ref.key;
    const used = items.filter(item => item.archetype === ref.key).length;
    const context = current ? 'Current' : used ? `Used × ${used}` : '';
    return `<div class="dcp-ref">
      <button type="button" data-source="${ref.index}" ${current ? 'aria-current="true"' : ''}
        aria-label="${mode === 'replace' ? 'Use' : 'Add'} ${esc(ref.name)}, series ${ref.series}">
        <span class="dcp-bar"><small>Series ${ref.series}</small>${context ? `<small>${context}</small>` : ''}</span>
        <strong>${esc(ref.name)}</strong>${icon(current ? 'check' : mode === 'replace' ? 'next' : 'plus')}
      </button>
      ${sourceDetails(esc, ref)}
    </div>`;
  }).join('');
}

function chooser(ctx) {
  const { esc } = ctx;
  const refs = visible();
  const replacing = mode === 'replace';
  const name = selected && (selected.name || selected.id || byKey.get(selected.archetype).name);
  return `<div class="dcp-bar">
      <h2 id="dcp-title" tabindex="-1">${replacing ? 'Change reference' : 'Choose a TCG reference'}</h2>
      ${selected ? '<button type="button" class="btn soft" data-dcp="cancel">Return to item</button>' : ''}
    </div>
    <p>${replacing ? `Choose a reference for <strong>${esc(name)}</strong>. Its ID and text will stay the same.` :
      'Start a new item from any listed appearance. Several items can share a reference.'}</p>
    <div class="dcp-filters">
      <div class="field"><label for="dcp-search">Name or master key</label>
        <input type="search" id="dcp-search" value="${esc(query)}" maxlength="160" autocomplete="off" spellcheck="false" aria-controls="dcp-cards"></div>
      <div class="field"><label for="dcp-series">Series</label>
        <select id="dcp-series" aria-controls="dcp-cards"><option value="">All series</option>
          ${series.map(n => `<option value="${n}"${group === n ? ' selected' : ''}>Series ${n}</option>`).join('')}
        </select></div>
    </div>
    <div class="dcp-bar"><small id="dcp-match" role="status">${count(refs.length, 'reference')}</small>
      <button type="button" class="smallbtn" data-dcp="reset">Show all references</button></div>
    <div class="dcp-cards" id="dcp-cards">${cards(ctx, refs)}</div>`;
}

function collection({ esc, icon }, checks) {
  const current = items.indexOf(selected);
  const done = items.length - checks.filter(Boolean).length;
  const available = items.length < limit;
  return `<div class="dcp-bar"><h2 id="dcp-list-title">Collection</h2><span class="dcp-tally">${items.length} / ${limit}</span></div>
    ${!items.length ? '<p>Choose a reference to add the first decoration.</p>' : `<small>${done} of ${items.length} pass item checks · ${4 * items.length + 1} of ${maximumEntries} release entries</small>
    <ol class="dcp-list">${items.map((item, i) => {
      const ref = byKey.get(item.archetype);
      const status = checks[i] ? checks[i].field === 'id' && item.id ? 'Check ID' : 'Incomplete' :
        unavailable(item) ? 'Check inventory' : 'Complete';
      return `<li><button type="button" data-item="${i}" ${i === current ? 'aria-current="true"' : ''}>
        <span>${i + 1}. ${esc(item.name || ref.name)}</span>
        <small>${item.name ? esc(ref.name) + ' · ' : ''}Series ${ref.series}</small>
        <small>${esc(item.id || 'ID needed')}</small>
        <small class="${checks[i] || unavailable(item) ? 'dcp-attention' : 'dcp-complete'}">${status}</small>
      </button></li>`;
    }).join('')}</ol>`}
    ${!available ? '<small>Collection full. Remove an item to make space.</small>' : ''}
    ${removed && available ? `<button type="button" class="smallbtn" data-dcp="undo">${icon('back')} Undo removal</button>` : ''}
    ${checks.some(Boolean) ? '<button type="button" class="smallbtn" data-dcp="issue">Go to first issue</button>' : ''}
    <details class="dcp-count"><summary>Why ${limit} items?</summary><p>Each decoration uses two strings, a template and a master row. One required-file entry covers this pack. Other projects share the same ${maximumEntries}-entry limit.</p></details>`;
}

function itemEditor(ctx) {
  const { esc, icon } = ctx;
  const index = items.indexOf(selected);
  const form = Object.keys(sizes).map(name => {
    const value = selected[name];
    const hint = name === 'id' ? 'Permanent within this pack. Use up to 35 lowercase letters, digits and single hyphens. Start with a letter.' :
      name === 'name' ? 'Your English name for the new decoration.' : 'One English line shown when the player examines it.';
    const attrs = `id="dcp-${name}" data-edit="${name}" aria-describedby="dcp-${name}-help dcp-${name}-size" required maxlength="2048" autocomplete="off"`;
    return `<div class="field">
      <div class="dcp-bar"><label for="dcp-${name}">${labels[name]}</label>
        <small id="dcp-${name}-size">${value.length} / ${sizes[name]}</small></div>
      <small id="dcp-${name}-help">${hint}</small>
      ${name === 'description' ? `<textarea rows="4" ${attrs}>\n${esc(value)}</textarea>` :
        `<input type="text" ${attrs} ${name === 'id' ? 'autocapitalize="off" autocorrect="off" spellcheck="false"' : ''} value="${esc(value)}">`}
    </div>`;
  }).join('');
  return `<div class="dcp-bar">
      <h2 id="dcp-title" tabindex="-1">Decoration ${index + 1} of ${items.length}</h2>
      <div class="dcp-actions">
        ${index ? `<button type="button" data-item="${index - 1}" class="smallbtn">${icon('back')} Previous</button>` : ''}
        ${index + 1 < items.length ? `<button type="button" data-item="${index + 1}" class="smallbtn">Next ${icon('next')}</button>` : ''}
      </div></div>
    ${sourceView(ctx, selected)}
    <div class="dcp-form">${form}</div>
    <details class="dcp-count"><summary>Text rules</summary>
      <p>Use plain NFC text with no surrounding spaces, line breaks or formatting. Omit double quotes, backslashes, angle brackets, percent and at signs. Avoid a leading equals sign, plus or minus. Lengths use UTF-16 units.</p>
    </details>
    <p id="dcp-verdict" role="status"></p>
    <div class="dcp-actions">
      <button type="button" class="btn" data-dcp="check">${icon('check')} Check item</button>
      ${items.length < limit ? `<button type="button" class="btn primary" data-dcp="add">${icon('plus')} Add decoration</button>` : ''}
      <button type="button" class="btn soft" data-dcp="remove">${icon('trash')} Remove</button>
    </div>`;
}

function toolbar(ctx) {
  const { icon, esc } = ctx;
  const note = inventoryNote();
  return `<div class="dcp-bar dcp-toolbar">
    <div class="dcp-actions">
      <button type="button" class="btn" data-file="open">${icon('box')} Open items</button>
      ${items.length && items.length < limit ? '<button type="button" class="smallbtn" data-file="append">Append items</button>' : ''}
      ${items.length || dirty ? '<button type="button" class="smallbtn" data-dcp="clear">Start over</button>' : ''}
    </div>
    <div class="dcp-actions"><small id="dcp-dirty">${dirty ? 'Unsaved changes' : 'Only in this tab'}</small>
      <button type="button" class="btn primary" data-dcp="download" ${items.length ? '' : 'disabled'}>${icon('download')} Download items</button>
    </div>
  </div>
  <div class="dcp-inventory">
    <div class="dcp-bar"><details>
      <summary>${inventory ? `${inventory.keys.size} of ${references.length} references in local inventory` : 'Filter with a local inventory'}</summary>
      <p>From the Web Client directory, set DSRC to the source root containing sku.0 and INVENTORY to a new JSON file path.</p>
      <code>node outpost/studio/pack.mjs inventory --dsrc "$DSRC" --json &gt; "$INVENTORY"</code>
      <p>The report filters references. The CLI rechecks the checkout at draft time.</p>
      ${inventory ? `<small>Reported source mapping</small><code>${esc(inventory.sha)}</code>` : ''}
    </details>
    <div class="dcp-actions">
      <button type="button" class="smallbtn" data-file="inventory">${inventory ? 'Change' : 'Open'} inventory</button>
      ${inventory ? '<button type="button" class="smallbtn" data-dcp="forget">Clear inventory</button>' : ''}
    </div></div>
    ${note ? `<small class="dcp-attention">${esc(note)}</small>` : ''}
  </div>`;
}

function workspace(ctx) {
  const checks = inspect();
  return `${toolbar(ctx)}
    <div class="dcp-layout">
      <nav aria-labelledby="dcp-list-title" class="dcp-collection">${collection(ctx, checks)}</nav>
      <section class="dcp-main" aria-labelledby="dcp-title">${mode === 'edit' ? itemEditor(ctx) : chooser(ctx)}</section>
    </div>`;
}

export function renderDecorationEditor(ctx) {
  // Reference links narrow the picker. They never edit, replace or export
  // an item. Only an exact installed key can change the picker.
  const prefix = 'decorations/reference/';
  const ref = ctx.route.startsWith(prefix) && byKey.get(ctx.route.slice(prefix.length));
  if (ref && !ctx.restoreView && items.length < limit) {
    query = ref.name;
    group = ref.series;
    mode = 'add';
  }
  return `<section class="dcp">
    <div class="dcp-bar">
      <div><span class="eyebrow">TCG furniture</span><h1>Decoration packs</h1></div>
      ${ctx.link('guides/Decoration-editor', 'Read the guide', 'btn soft')}
    </div>
    <p>Write new names and descriptions for items that reuse appearances from your source checkout. Download the item list for the pack CLI. No game files are included.</p>
    <input type="file" hidden accept="application/json,.json" id="dcp-file">
    <div class="dcp-alert" role="alert" id="dcp-alert" tabindex="-1"></div>
    <p class="dcp-status" role="status" tabindex="-1"></p>
    <div class="dcp-body">${workspace(ctx)}</div>
  </section>`;
}

export function bindDecorationEditor(ctx) {
  const root = ctx.root.querySelector('.dcp');
  const find = selector => root.querySelector(selector);
  const body = find('.dcp-body'), fileInput = find('#dcp-file');
  const message = find('#dcp-alert'), status = find('.dcp-status');
  const visit = history.state?.outpostEntry, hash = location.hash;
  const current = () => root.isConnected && hash === location.hash && visit === history.state?.outpostEntry;
  let fileChoice, opened = 0;

  function clear() {
    if (message.parentElement !== root) root.insertBefore(message, status);
    message.textContent = status.textContent = '';
    const previous = find('[aria-invalid]');
    if (previous) {
      previous.removeAttribute('aria-invalid');
      previous.setAttribute('aria-describedby', previous.getAttribute('aria-describedby').replace('dcp-alert ', ''));
    }
    const verdict = find('#dcp-verdict');
    if (verdict) verdict.textContent = '';
  }

  function fail(text, field) {
    clear();
    message.textContent = text;
    const input = field && find('#dcp-' + field);
    if (!input) return message.focus();
    input.closest('.field').append(message);
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', 'dcp-alert ' + input.getAttribute('aria-describedby'));
    input.focus();
  }

  function draw(focus = 'title') {
    clear();
    body.innerHTML = workspace(ctx);
    const active = find('.dcp-list [aria-current]');
    if (active) {
      const nav = active.closest('ol');
      const box = active.getBoundingClientRect(), list = nav.getBoundingClientRect();
      if (box.bottom > list.bottom) nav.scrollTop = box.bottom - list.bottom + 7;
    }
    if (focus) find('#dcp-' + focus)?.focus();
  }

  function select(item, focus) {
    selected = item;
    mode = item ? 'edit' : 'add';
    draw(focus);
  }

  function problem(checks, index) {
    if (selected !== items[index] || mode !== 'edit') select(items[index], '');
    const { field, text } = checks[index];
    fail(`Item ${index + 1} · ${text}`, field);
  }

  function applySearch() {
    const refs = visible();
    find('#dcp-match').textContent = count(refs.length, 'reference');
    find('#dcp-cards').innerHTML = cards(ctx, refs);
  }

  function pick(ref) {
    if (!ref || (inventory && !inventory.keys.has(ref.key))) return fail('Choose an available reference.');
    if (mode === 'replace') {
      if (selected.archetype !== ref.key) {
        selected.archetype = ref.key;
        mark(true);
      }
      return select(selected);
    }
    if (items.length >= limit) return fail('This collection is full. Remove an item before adding another.');
    const item = { id:'', archetype:ref.key, name:'', description:'' };
    items.push(item);
    mark(true);
    select(item, 'id');
  }

  function edit(input) {
    const key = input.dataset.edit;
    if (!selected || !Object.hasOwn(sizes, key) || selected[key] === input.value) return;
    clear();
    selected[key] = input.value;
    mark(true);
    find('#dcp-dirty').textContent = 'Unsaved changes';
    const size = find('#dcp-' + key + '-size');
    size.textContent = `${input.value.length} / ${sizes[key]}`;
    size.classList.toggle('dcp-attention', input.value.length > sizes[key]);
    const scroll = find('.dcp-list').scrollTop;
    find('.dcp-collection').innerHTML = collection(ctx, inspect());
    find('.dcp-list').scrollTop = scroll;
  }

  function restart(next) {
    if ((dirty || items.length) && !window.confirm((next.length ? 'Replace this collection?' : 'Clear this collection?') +
      (dirty ? ' Unsaved changes will be lost. Cancel to keep editing.' : ' Keep a copy of the file before continuing.'))) return false;
    items = next;
    removed = null;
    query = group = '';
    mark(false);
    select(items[0] || null);
    return true;
  }

  async function open() {
    const file = fileInput.files?.[0], action = fileChoice;
    fileInput.value = '';
    if (!file || !current()) return;
    const turn = ++opened, before = revision;
    clear();
    status.textContent = 'Reading the local file…';
    try {
      const report = action === 'inventory';
      if (!file.size || file.size > (report ? 2 * 1024 * 1024 : maxBytes))
        throw new Error(report ? 'Choose an inventory report up to 2 MiB.' : 'Choose an item list up to 64 KiB.');
      const bytes = await file.arrayBuffer();
      if (!current() || turn !== opened) return;
      if (before !== revision) throw new Error('The collection changed while the file opened. Choose the file again.');
      let text;
      try { text = new TextDecoder('utf-8', { fatal:true }).decode(bytes); }
      catch { throw new Error('Choose a UTF-8 JSON file.'); }
      const data = parseData(text);
      if (report) {
        inventory = readInventory(data);
        query = group = '';
        draw();
        status.textContent = `Inventory loaded. ${count(inventory.keys.size, 'reference')} available. ${inventoryNote()}`;
        return;
      }
      if (!Array.isArray(data)) throw new Error('Choose the item array used by pack.mjs draft --items. Keep declarations and inventory reports separate.');
      const incoming = validateItems(data);
      const append = action === 'append';
      if (incoming.length + (append ? items.length : 0) > limit)
        throw new Error(`This editor supports ${limit} items for one integrated pack. Split the collection first. Larger standalone lists can use pack.mjs directly.`);
      if (append) {
        const first = items.length;
        const overlap = incoming.filter(entry => items.some(row => row.id === entry.id));
        if (overlap.length && !window.confirm(`${count(overlap.length, 'ID already exists', 'IDs already exist')} in this collection. Append without renaming and fix the conflicting IDs here?`)) {
          status.textContent = 'Kept the open collection.';
          return;
        }
        items.push(...incoming);
        mark(true);
        const checks = inspect();
        const conflict = checks.findIndex((result, i) => i >= first && result);
        if (conflict >= 0) return problem(checks, conflict);
        select(items[first]);
      } else if (!restart(incoming)) {
        status.textContent = 'Kept the open collection.';
        return;
      }
      status.textContent = `${append ? 'Appended' : 'Opened'} ${count(incoming.length, 'item')}. ${inventoryNote()}`;
    } catch (error) {
      if (current() && turn === opened) fail(error.message + ' The previous collection was kept.');
    }
  }

  function download() {
    if (!items.length) return fail('Add a decoration before downloading.');
    const checks = inspect();
    const first = checks.findIndex(Boolean);
    if (first >= 0) return problem(checks, first);
    try {
      const rows = validateItems(items);
      // ctx.save adds indentation and a final newline. Match the drafter’s
      // byte limit for the actual items file, including that whitespace.
      if (new TextEncoder().encode(JSON.stringify(rows, null, 2) + '\n').length > maxBytes)
        throw new Error('The item list exceeds 64 KiB. Shorten the text or split the collection.');
      ctx.save('pack-items.json', rows);
      mark(false);
      find('#dcp-dirty').textContent = 'Download requested';
      status.textContent = `Check the downloaded pack-items.json before leaving. Use it with pack.mjs draft --items. ${inventoryNote()}`;
      status.focus();
    } catch (error) { fail(error.message); }
  }

  function act(event) {
    const button = event.target.closest('button');
    if (!button || !current()) return;
    const { file, item, source, dcp:action } = button.dataset;
    clear();
    if (file) {
      opened++;
      fileChoice = file;
      return fileInput.click();
    }
    if (item !== undefined) return select(items[Number(item)]);
    if (source !== undefined) return pick(references[Number(source)]);
    switch (action) {
      case 'replace': case 'add':
        mode = action;
        return draw('search');
      case 'cancel': return select(selected);
      case 'check': case 'issue': {
        const checks = inspect();
        const i = action === 'check' ? items.indexOf(selected) : checks.findIndex(Boolean);
        if (checks[i]) return problem(checks, i);
        const verdict = find('#dcp-verdict');
        if (verdict) verdict.textContent = unavailable(selected) ?
          'Fields pass. This reference is missing from the loaded inventory.' :
          'Item fields and local ID pass. The CLI still checks the source files.';
        return;
      }
      case 'remove': {
        const index = items.indexOf(selected);
        if (index < 0) return;
        removed = { index, item:selected };
        items.splice(index, 1);
        mark(true);
        select(items[index] || items.at(-1) || null);
        status.textContent = 'Item removed. Undo removal restores it to the same position.';
        return;
      }
      case 'undo':
        if (!removed || items.length >= limit) return;
        items.splice(removed.index, 0, removed.item);
        selected = removed.item;
        removed = null;
        mark(true);
        return select(selected);
      case 'clear': return restart([]);
      case 'download': return download();
      case 'forget':
        opened++;
        inventory = null;
        query = group = '';
        return draw();
      case 'reset':
        query = group = '';
        return draw('search');
    }
  }

  body.addEventListener('click', act);
  body.addEventListener('input', event => {
    if (!current()) return;
    const input = event.target;
    if (input.id === 'dcp-search') { query = input.value; applySearch(); }
    else if (input.dataset.edit) edit(input);
  });
  body.addEventListener('change', event => {
    if (!current() || event.target.id !== 'dcp-series') return;
    group = event.target.value;
    applySearch();
  });
  fileInput.addEventListener('change', open);
  return () => { opened++; };
}
