import { assertId, validateRef } from '../model.mjs';
import { parseData } from '../parse.mjs';
import { contracts, maximumEntries, operationHint, parseDefinition, projectFormat, validateDefinition, validateDefinitions } from '../operations/contracts.mjs';
import { readField, text } from '../operations/fields.mjs';
import { decorationSchema, tableAuthorChanges, tableProfiles } from '../operations/table.mjs';
import { shipSlot } from '../operations/world.mjs';

// All entry links open the same project in this tab. Retain incomplete text
// across routes without adding it to the local catalog or browser storage.
const blank = () => ({ project:'', version:'', credit:'', entries:[] });
const maxFile = 2 * 1024 * 1024;
const bytes = new TextEncoder();
const creditType = text(192);
let book = blank(), selected = null, removed = null, dirty = false;
let library, query = '', area = '', paired = false;
const views = new Map();
const table = 'galaxy.table/1', ship = 'galaxy.ship/1';
const profiles = Object.entries(tableProfiles);
const packInsert = entry => entry.capability === table && entry.values.operation === 'insert';
// An editing aid only. An operator binds the real source and matching role.
const tableHints = new WeakMap();
const operationType = def => def.feature ? 'Feature declaration' : def.destination === 'builder' ? 'Source writer' : 'Server operation';
const word = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const title = name => name.charAt(0).toUpperCase() + name.slice(1).replace(/[A-Z]/g, c => ' ' + c.toLowerCase());
const lines = raw => raw === '' ? [] : raw.split('\n');
const inputString = value => Array.isArray(value) ? value.join('\n') : String(value);
const describe = entry => entry.name || library.available.get(entry.capability).title;

function warn(event) {
  event.preventDefault();
  event.returnValue = '';
}

function mark(changed) {
  dirty = changed;
  if (changed) window.addEventListener('beforeunload', warn);
  else window.removeEventListener('beforeunload', warn);
}

async function load(signal) {
  const response = await fetch('./resources/interfaces.json', {
    mode:'same-origin', redirect:'error', credentials:'omit', signal
  });
  const reader = response.body?.getReader();
  if (!reader) throw new Error();
  const decoder = new TextDecoder('utf-8', { fatal:true });
  let size = 0, source = '';
  try {
    if (response.status !== 200 || Number(response.headers.get('content-length')) > maxFile) throw new Error();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxFile) throw new Error();
      source += decoder.decode(value, { stream:true });
    }
    source += decoder.decode();
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const guide = parseData(source);
  const available = contracts(guide);
  const items = guide.interfaces.filter(item => available.has(item.id)).map(({ id, area, name }) => {
    const def = available.get(id);
    const { title, detail, operation, groups, method } = def;
    const kind = operationType(def);
    const search = [name, id, title, area, detail, operation, kind, method,
      ...Object.values(groups).flat().flatMap(field => [field.name, operationHint(def, field)]),
      ...(id === table ? profiles.flatMap(([key, p]) => [key, p.operation, p.kind, ...Object.keys(p.fields)]) : []),
      id === ship || id === 'galaxy.assets/1' ? 'Razor Crest import-pair' : ''
    ].join(' ').toLowerCase();
    return { id, name, title, area, search, method, kind, count:groups.author.length };
  });
  for (const def of available.values()) if (def.feature) {
    const area = 'Feature declarations';
    items.push({id:def.capability,name:def.title,title:def.operation,area,kind:operationType(def),
      method:def.method,count:def.groups.author.length,
      search:[def.feature,def.title,def.detail,area,def.capability,def.family].join(' ').toLowerCase()});
  }
  return { available, items, areas:[...new Set(items.map(i => i.area))] };
}

// Preserve the author's text until validation. A numeric-looking string is
// still text unless the installed contract explicitly specifies an integer.
function scalar(spec, raw) {
  if (spec.kind === 'integer' && /^(?:0|-?[1-9][0-9]*)$/.test(raw)) return Number(raw);
  if (spec.kind === 'boolean' && (raw === 'true' || raw === 'false')) return raw === 'true';
  return raw;
}

// The shared scene, symbol and zone descriptors specify their actual limits
// in their patterns. Keep those limits readable in both help and diagnostics.
const tokenHelp = new Map([
  [/^[a-z][a-z0-9_]{0,62}$/.source, 'Start with a letter. Use up to 63 lowercase letters, digits or underscores.'],
  [/^[a-z][a-z0-9_]{0,95}$/.source, 'Start with a letter. Use up to 96 lowercase letters, digits or underscores.'],
  [/^[a-z][a-z0-9_-]{0,63}$/.source, 'Start with a letter. Use up to 64 lowercase letters, digits, hyphens or underscores.']
]);

function single(spec, raw, label) {
  if (!raw) throw new Error(`${label} is empty. ${spec.kind === 'choice' || spec.kind === 'boolean' ? 'Choose an option.' : 'Enter a value.'}`);
  if (raw.trim() !== raw) throw new Error(`Remove leading or trailing spaces from ${label}.`);
  if (spec.max && spec.kind !== 'integer' && (raw.length > spec.max || bytes.encode(raw).length > spec.max))
    throw new Error(`${label} exceeds ${spec.max} UTF-8 bytes. Shorten it before continuing.`);
  if (spec.kind === 'token' && tokenHelp.has(spec.pattern.source) && !spec.pattern.test(raw))
    throw new Error(`Check ${label}. ${tokenHelp.get(spec.pattern.source)}`);
  return readField(spec, scalar(spec, raw), label);
}

function valueOf({ spec, name }, raw) {
  const label = title(name);
  if (spec.kind === 'list') {
    const rows = lines(raw);
    if (rows.length < spec.min) throw new Error(`${label} needs at least ${word(spec.min, 'line', 'lines')}.`);
    if (rows.length > spec.max) throw new Error(`${label} allows at most ${word(spec.max, 'line', 'lines')}.`);
    const seen = new Map();
    return rows.map((row, i) => {
      if (!row) throw new Error(`${label}, line ${i + 1} is blank. Enter a value or remove the empty line.`);
      const part = single(spec.element, row, `${label}, line ${i + 1}`);
      if (spec.unique && seen.has(part)) throw new Error(`${label}, line ${i + 1} repeats line ${seen.get(part)}.`);
      seen.set(part, i + 1);
      return part;
    });
  }
  return single(spec, raw, label);
}

const keyHelp = {
  beasts:'Use the beast type starting with bm_.',
  incubator:'Use the start appearance path in appearance/ ending in .sat.',
  fish:'Use the fish name from the first column, in lowercase.',
  hair:'Use the shared hair template under object/tangible/hair/ with its species folder and shared_ filename ending in .iff.',
  vendor:'Use the exact master item key from this vendor’s item column.',
  decoration:'Keep the generated item_op_ key from the pack import.'
};
const ruleHelp = {
  positive:'Positive decimal, with no exponent or leading zeroes.',
  percent:'Whole percentage from 0 to 100.',
  mutation:'Use a reviewed object/mobile/beast_master/bm_ template ending in .iff. The writer fills the paired hash column.',
  nonnegative:'Whole number from 0 to 2147483647.',
  price:'Whole cash price from 1 to 2147483647.',
  boolean:'Use 1 for enabled or 0 for disabled.',
  archetype:'Copy the exact TCG decoration key from the reviewed pack inventory.'
};

// All compatible schemas share the same value rules for a given column.
// In particular a cash edit cannot identify the correct TCG series.
function checkTable(entry, { key, fields, operation }) {
  const hint = tableHints.get(entry);
  if (hint && tableProfiles[hint].operation !== operation)
    return { control:'v-operation', error:`This reference layout requires ${tableProfiles[hint].operation}. Change Operation or clear the layout hint.` };
  let candidates = hint ? [[hint, tableProfiles[hint]]] : profiles.filter(([, p]) => p.operation === operation);
  if (!candidates.length) return { control:'v-operation', error:'Choose an operation supported by an installed layout.' };
  if (operation === 'insert' && fields.length !== 1)
    return { control:'v-fields', error:'A decoration insert needs exactly one archetype assignment from its pack.' };
  for (const [i, pair] of fields.entries()) {
    const name = pair.split('=')[0];
    const match = candidates.filter(([, p]) => Object.hasOwn(p.fields, name));
    if (!match.length) {
      if (name === 'archetype' && operation !== 'insert')
        return { control:'v-operation', error:'Archetype is only available for a decoration pack insert. Check Operation and the layout hint.' };
      const guidance = hint || i || operation === 'insert' ? 'Choose from ' + Object.keys(candidates[0][1].fields).join(', ') + '.' :
        'Select a reference layout above to insert an allowed column.';
      return { control:'v-fields', error:`Fields, line ${i + 1}. Cannot use ${name} here. ${guidance}` };
    }
    candidates = match;
  }
  const eligible = candidates.filter(([, p]) => p.keyPattern.test(key));
  if (!eligible.length) return { control:'v-key', error:`Key does not match these fields. ${keyHelp[candidates[0][1].kind]}` };
  const [schema, profile] = eligible[0];
  let changes;
  try {
    changes = tableAuthorChanges(schema, key, fields).changes;
  } catch (error) {
    // Locate the first offending change using the writer’s exact rules.
    for (let i = 0; i < fields.length; i++) {
      try { tableAuthorChanges(schema, key, fields.slice(0, i + 1)); }
      catch {
        const name = fields[i].split('=')[0];
        const repeat = fields.findIndex(pair => pair.startsWith(name + '='));
        return { control:'v-fields', error:repeat < i ?
          `Fields, line ${i + 1} sets ${name} again. Keep one assignment for this column.` :
          `Fields, line ${i + 1}. Check ${name}. ${ruleHelp[profile.fields[name]]}` };
      }
    }
    throw error;
  }
  // Compare only proposed values. The writer checks the complete merged row.
  const number = name => changes.has(name) ? Math.fround(Number(changes.get(name))) : null;
  if (profile.kind === 'beasts' && changes.has('minscale') && changes.has('maxscale') && number('minscale') > number('maxscale'))
    return { control:'v-fields', error:'Keep minscale at or below maxscale.' };
  if (profile.kind === 'fish') {
    const min = number('lengthmin'), norm = number('lengthnorm'), max = number('lengthmax');
    if ((min !== null && norm !== null && min >= norm) || (min !== null && max !== null && min >= max) ||
        (norm !== null && max !== null && norm > max))
      return { control:'v-fields', error:'Keep lengthmin below lengthnorm and lengthnorm at or below lengthmax at 32-bit precision.' };
  }
  if (profile.kind === 'decoration') return { note:'The insert matches the decoration layout. Release review must verify the pack declaration, new key and original master table.' };
  return { note:eligible.length > 1 ? 'Several TCG vendor layouts match. Tell the operator which series to bind.' :
    `The field formats match ${profile.name}.tab. The operator must confirm the source and row.` };
}

function checkShip(def, values) {
  const { chassisKey, interiorId, fittings, stations, shipTemplate, deviceTemplate, deedTemplate } = values;
  const interior = 'datatables/ship_interiors/' + chassisKey + '.iff';
  if (interiorId !== interior) return { control:'v-interiorId', error:`This chassis needs ${interior}. Check the chassis key and interior table together.` };
  const refit = fittings.includes('stock');
  if (refit && fittings.length > 1)
    return { control:'v-fittings', error:'Use stock on its own for native refits. Remove stock to specify an exact loadout.' };
  for (const [name, rows] of [['fittings', fittings], ['stations', stations]]) {
    if (name === 'fittings' && refit) continue;
    const seen = new Map();
    for (const [i, row] of rows.entries()) {
      const key = row.split(':')[0];
      if (name === 'fittings' && !shipSlot.test(key))
        return { control:'v-fittings', error:`Fittings, line ${i + 1}. ${key} is not a supported chassis slot. Check the ship type table.` };
      if (seen.has(key)) return { control:'v-' + name,
        error:`${title(name)}, line ${i + 1} repeats ${key} from line ${seen.get(key)}. Use it once.` };
      seen.set(key, i + 1);
    }
  }
  if (shipTemplate === deviceTemplate || [shipTemplate, deviceTemplate].includes(deedTemplate))
    return { control:shipTemplate === deviceTemplate ? 'v-deviceTemplate' : 'v-deedTemplate',
      error:'Choose separate ship, control device and deed templates.' };
  // The installed boarding validator reads only these creator fields.
  // Never synthesize an operator hull, certification or boarding policy.
  try { def.validate(values); }
  catch (error) {
    const missing = refit ? [] : ['engine','reactor'].filter(slot =>
      !fittings.some(row => row.startsWith(slot + ':') && row !== slot + ':empty'));
    return missing.length ? { control:'v-fittings', error:`Install the missing ${missing.join(' and ')} in Fittings.` } :
      { control:'v-stations', error:error.message };
  }
}

const issue = (field, error) => ({ control:'v-' + field, error });
const validNetwork = value => BigInt(value) <= 9223372036854775807n; // Positive decimal syntax already checked.

function windowText(raw) {
  if (!/^[1-9][0-9]{0,9}\/[1-9][0-9]{0,9}$/.test(raw)) return '';
  const [start, end] = raw.split('/').map(Number);
  if (start >= end || end > 2147483647) return '';
  const utc = time => new Date(time * 1000).toISOString().replace('T', ' ').replace('.000Z', '');
  return `UTC · Opens ${utc(start)} · Closes ${utc(end)}`;
}

// Only author-owned relationships can be decided here. In particular,
// the operator supplies the exits, calendar, region phase and access points.
function checkSpace(capability, values) {
  const field = capability === 'galaxy.structure/1' ? 'footprint' : 'bounds';
  if (values[field]) {
    const [west, south, east, north] = values[field].map(n => Math.fround(Math.fround(n) / 100));
    if (west >= east || south >= north)
      return issue(field, west >= east ? 'Line 3 (east) must exceed line 1 (west) at game precision. Enter whole centimetres.' :
        'Line 4 (north) must exceed line 2 (south) at game precision. Enter whole centimetres.');
    if (field === 'bounds' && !values.objects.length && !values.spawns.length)
      return issue('objects', 'This region needs at least one template. Add a line to Objects or Spawns.');
  }
  if (capability === 'galaxy.structure/1') {
    const cells = new Set(values.cells), connected = new Set();
    for (const [i, row] of values.portals.entries()) {
      const [a, b] = row.split(':');
      if (!cells.has(a) || !cells.has(b) || a === b)
        return issue('portals', `Portals, line ${i + 1}. Connect two different rooms listed in Cells.`);
      if (connected.has(b + ':' + a))
        return issue('portals', `Portals, line ${i + 1}. The reverse connection already covers this pair. Remove one line.`);
      connected.add(row);
    }
    for (const [i, row] of values.floors.entries()) {
      if (!cells.delete(row.split(':')[0]))
        return issue('floors', `Floors, line ${i + 1}. Use a listed cell that does not yet have a floor.`);
    }
    if (cells.size) return issue('floors', `Supply a floor digest for ${cells.values().next().value}. Each room needs one.`);
  }
  if (capability === 'galaxy.atmosphere/1' || capability === 'galaxy.terrain/1') {
    const lighting = new Set();
    for (const name of values.water ? ['water'] : ['lighting','fronts']) {
      const seen = name === 'lighting' ? lighting : new Set();
      for (const [i, row] of values[name].entries()) {
        const key = row.split(':')[0];
        if (seen.has(key)) return issue(name, `${title(name)}, line ${i + 1}. Keep one assignment for ${key}.`);
        if (name === 'fronts' && !lighting.has(key))
          return issue(name, `Fronts, line ${i + 1}. Use a phase listed in Lighting or add a lighting assignment for ${key}.`);
        seen.add(key);
      }
    }
  }
}

function checkRelations(def, values) {
  const spatial = checkSpace(def.capability, values);
  if (spatial) return spatial;
  if (values.window && !windowText(values.window))
    return issue('window', 'Use a later closing time. Both times must be positive UTC Unix seconds through 2147483647.');
  if (def.capability === 'galaxy.contest/1') {
    const i = values.course.findIndex(value => !validNetwork(value));
    if (i !== -1) return issue('course', `Course, line ${i + 1}. Use a gate network ID up to 9223372036854775807.`);
    if (Number(values.rules.split('@')[1]) > 2147483647)
      return issue('rules', 'Keep the number after @ between 1 and 2147483647.');
  }
  if (def.capability === 'galaxy.faction/1') {
    const [low, high] = values.standing.split('..').map(Number);
    if (low < -5000 || high > 5000 || low > high)
      return issue('standing', 'Put the lower standing first. Keep both values between −5000 and 5000.');
    const i = values.ranks.findIndex((n, i, rows) => i && n <= rows[i - 1]);
    if (i >= 0) return issue('ranks', `Ranks, line ${i + 1}. List the accepted ranks in increasing order.`);
  }
  // These installed validators read only author fields. Other complete
  // validators must wait until a maintainer and operator supply their values.
  const authorOnly = { 'galaxy.vehicle/1':'seats', 'galaxy.interaction/1':'transition',
    'galaxy.encounter/1':'spawn', 'galaxy.avatar/1':'rig', 'galaxy.progression/1':'events' }[def.capability];
  if (!authorOnly && (def.groups.operator.length || def.groups.maintainer.length)) return;
  try { def.validate?.(values); }
  catch (error) {
    let field = authorOnly;
    if (def.capability === 'galaxy.dialogue/1') {
      if (values.guards.length !== values.replies.length) field = 'guards';
      else if (values.exits.length !== values.replies.length) field = 'exits';
      else field = 'speaker';
    } else if (def.capability === 'galaxy.quest/1') {
      field = values.checkpoints.some(name => !values.objectives.includes(name)) ? 'checkpoints' : 'issuer';
    } else if (def.capability === 'galaxy.discovery/1') {
      field = !validNetwork(values.destination) ? 'destination' : 'position';
    } else if (def.capability === 'galaxy.social/1') {
      if (!validNetwork(values.activity)) field = 'activity';
      else if (values.roles.length !== values.actions.length) field = 'actions';
      else if (values.lines.length !== values.timing.length) field = 'lines';
      else {
        const i = values.timing.findIndex((n, i, rows) => n % 1000 || (i && n <= rows[i - 1]));
        if (i >= 0) return issue('timing', `Timing, line ${i + 1}. Use increasing millisecond offsets in multiples of 1000.`);
      }
    } else if (def.capability === 'galaxy.progression/1') {
      const seen = new Set();
      for (const name of ['requires', 'events', 'unlock']) {
        for (const value of [].concat(values[name])) {
          const slot = value.toLowerCase();
          if (seen.has(slot)) return issue(name, `${value} repeats a collection slot. Use distinct names even when the case differs.`);
          seen.add(slot);
        }
      }
      field = 'cap';
    } else if (def.capability === 'galaxy.avatar/1' && values.body.replace('/player/', '/player/shared_') === values.rig) {
      const slots = values.wearables.map(row => row.split('=')[0]);
      field = new Set(slots).size !== slots.length || values.wearables.some(row => row.includes('//')) ? 'wearables' : 'morphs';
    } else if (def.capability === 'galaxy.schematic/1') {
      field = ['schematic','station','output'].find(name => values[name].includes('//'));
      if (!field) {
        const slots = values.inputs.map(row => row.split('=')[0]);
        field = new Set(slots).size !== slots.length || values.inputs.some(row => Number(row.split('*')[1]) > 2147483647) ?
          'inputs' : 'experiments';
      }
    }
    return field ? issue(field, error.message) : { error:error.message };
  }
}

const results = new WeakMap();
function inspect(entry) {
  if (results.has(entry)) return results.get(entry);
  const { capability, name } = entry;
  const def = library.available.get(capability);
  const fields = def.groups.author;
  const values = {};
  let control = 'name', result;
  try {
    if (!name) throw new Error('Give this definition a unique entry name.');
    if (!/^[a-z][a-z0-9_-]{0,47}$/.test(name))
      throw new Error('Use a unique entry name of up to 48 lowercase letters, digits, hyphens or underscores. Start with a letter.');
    for (const field of fields) {
      control = 'v-' + field.name;
      values[field.name] = valueOf(field, entry.values[field.name]);
    }
    control = 'name';
    const checked = validateDefinition(library.available, { name, capability, values }, book.project);
    const detail = capability === table ? checkTable(entry, checked.values) :
      capability === ship ? checkShip(def, checked.values) : checkRelations(def, checked.values);
    result = { entry:checked, ...detail };
  } catch (error) {
    result = { control, error:error.message };
  }
  results.set(entry, result);
  return result;
}

function report() {
  const names = new Set(), duplicates = new Set();
  for (const { name } of book.entries) {
    if (name && names.has(name)) duplicates.add(name);
    names.add(name);
  }
  return book.entries.map(entry => duplicates.has(entry.name) ?
    { control:'name', error:'Give this entry a different name. Each name must be unique in the project.' } : inspect(entry));
}

function readProject(file) {
  if (typeof file !== 'string' || !file.length) throw new Error('Choose a saved definition project in UTF-8 JSON.');
  if (file.length > maxFile || bytes.encode(file).length > maxFile) throw new Error('Choose a definition project up to 2 MiB.');
  const input = parseDefinition(file);
  if (input?.schema !== projectFormat)
    throw new Error('Choose a definition project. For import-pair, open project.json. Keep policy, bindings and provenance files separate.');
  let data;
  try { data = validateDefinitions(library.available, input); }
  catch (error) {
    // The project validator reports the failing value. Locate its entry in
    // a bounded file without ever replacing the open project on a failure.
    if (Array.isArray(input.entries) && input.entries.length <= maximumEntries && typeof input.project === 'string' && input.project.length <= 46) {
      const seen = new Map();
      for (const [i, row] of input.entries.entries()) {
        let checked;
        try { checked = validateDefinition(library.available, row, input.project); }
        catch (reason) { throw new Error(`Entry ${i + 1}. ${reason.message}`); }
        if (seen.has(checked.name))
          throw new Error(`Entry ${i + 1} repeats the name of entry ${seen.get(checked.name)}. Give each a unique name.`);
        seen.set(checked.name, i + 1);
      }
    }
    throw error;
  }
  return {
    project:data.project, version:data.version, credit:data.credit,
    entries:data.entries.map(({ name, capability, values }) => ({
      name, capability, values:Object.fromEntries(Object.entries(values).map(([k,v]) => [k, inputString(v)]))
    }))
  };
}

function fixed(spec) {
  if (spec.kind === 'list' && spec.min === 1 && spec.max === 1) return fixed(spec.element);
  if (spec.kind === 'integer' && spec.min === spec.max) return String(spec.min);
  if (spec.kind === 'choice' && spec.choices.length === 1) return spec.choices[0];
  return '';
}

function choose(capability) {
  const { groups } = library.available.get(capability);
  selected = { name:'', capability, values:Object.fromEntries(groups.author.map(f => [f.name, fixed(f.spec)])) };
}

const profileNotes = {
  beasts:'The final minimum scale must fit within the maximum.',
  incubator:'Extend only empty positions in a continuous, unambiguous chain. The maintainer pins the beasts table.',
  fish:'Keep the minimum below normal and the maximum at least normal, in the table’s existing units.',
  hair:'The shared and server template pairs must match.',
  vendor:'Change cash only on an existing credit-only listing. Use the exact vendor series. The maintainer pins the master item catalogue.',
  decoration:'The maintainer pins the reviewed pack declaration. The operator pins the original server master table.'
};

function layoutDetails({ esc, icon }, schema, operation) {
  const p = tableProfiles[schema || (operation === 'insert' ? decorationSchema : '')];
  if (!p) return '<p>Choose a layout to see its key and permitted fields, or enter the changes below to check all layouts for the chosen operation.</p>';
  const conflict = operation && p.operation !== operation;
  return `<p><strong>${esc(p.role)} · ${esc(p.name)}.tab</strong> · ${esc(p.operation)} · Key <code>${esc(p.columns[0])}</code></p>
    ${conflict ? `<p class="dfe-callout" role="status">Change Operation to ${esc(p.operation)} or clear this layout hint. Your values are unchanged.</p>` : ''}
    <p>${esc(keyHelp[p.kind])} ${esc(profileNotes[p.kind])}</p>
    <ul class="dfe-columns">${Object.entries(p.fields).map(([name, rule]) =>
      `<li><button type="button" class="smallbtn" data-append="fields" data-choice="${esc(name)}=" ${conflict ? 'disabled' : ''}
        aria-label="Add ${esc(name)} to Fields">${icon('plus')} ${esc(name)}</button><span>${esc(ruleHelp[rule])}</span></li>`
    ).join('')}</ul>`;
}

function layoutGuide(ctx, entry) {
  const { esc, link } = ctx;
  const hint = tableHints.get(entry);
  return `<section class="dfe-layout">
    <div class="field">
      <div class="dfe-bar"><label for="dfe-layout">Reference layout (optional)</label>
        ${link('guides/Table-api', 'Read the table guide', 'dfe-link')}</div>
      <select id="dfe-layout" aria-describedby="dfe-layout-help">
        <option value="">Check all matching layouts</option>
        ${profiles.map(([id, p]) => `<option value="${esc(id)}"${hint === id ? ' selected' : ''}>${esc(p.name)}.tab · ${esc(p.role)} · ${esc(p.operation)}</option>`).join('')}
      </select>
      <small id="dfe-layout-help">This hint stays in the tab. Choose Operation separately. The operator binds the sheet.</small>
    </div>
    <div id="dfe-profile">${layoutDetails(ctx, hint, entry.values.operation)}</div>
  </section>`;
}

function limits(spec, explained = false, external = false) {
  switch (spec.kind) {
    case 'integer': return `Whole numbers from ${spec.min} to ${spec.max}.`;
    case 'boolean': case 'choice': return '';
    case 'text': return `One clean line, up to ${spec.max} UTF-8 bytes.`;
    case 'id': return `Start with a lowercase letter. Use lowercase letters, digits, dots, hyphens and underscores, up to ${spec.max} characters.`;
    case 'token': return tokenHelp.get(spec.pattern.source) ||
      [explained ? '' : spec.hint || 'Match ' + spec.pattern.source + '.', `Up to ${spec.max} UTF-8 bytes.`].filter(Boolean).join(' ');
    case 'list': {
      if (!spec.max) return 'This operation requires an empty list.';
      const count = spec.min === spec.max ? String(spec.min) : `${spec.min}–${spec.max}`;
      const format = external ? (spec.max === 1 ? 'value in an array' : 'values in an array') :
        (spec.max === 1 ? 'value' : 'values, one per line');
      return `${count} ${format}. ${spec.unique && spec.max > 1 ? 'No repeats. ' : ''}${limits(spec.element, explained)}`;
    }
  }
}

function lineCount(entry, name, spec) {
  const max = packInsert(entry) && name === 'fields' ? 1 : spec.max;
  return `${lines(entry.values[name]).length} / ${max} ${max === 1 ? 'line' : 'lines'}`;
}

function fieldHelp(entry, field) {
  if (packInsert(entry) && field.name === 'fields')
    return 'Use one line with archetype= followed by the exact TCG decoration key in the reviewed pack.';
  const note = operationHint(library.available.get(entry.capability), field);
  return [note, limits(field.spec, !!note)].filter(Boolean).join(' ') || 'Choose one of the listed values.';
}

function fieldView(ctx, entry, field) {
  const { name, spec } = field;
  const note = operationHint(library.available.get(entry.capability), field);
  const { esc } = ctx;
  const key = 'dfe-v-' + name;
  const raw = entry.values[name];
  const list = spec.kind === 'list';
  const item = list ? spec.element : spec;
  const choices = item.kind === 'boolean' ? ['true', 'false'] : item.choices;
  const optional = list && !spec.min;
  const clock = name === 'window';
  const attrs = `id="${key}" data-value="${name}" aria-describedby="${key}-help${clock ? ' dfe-utc' : ''}" ${optional ? '' : 'required'}`;
  const typed = 'spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off"';
  if (list && !spec.max) return `<div class="dfe-line"><strong>${esc(title(name))}</strong><p>${esc(note || 'Empty list · fixed by this definition type')}</p></div>`;
  if (fixed(spec))
    return `<div class="dfe-line dfe-fixed"><strong>${esc(title(name))}</strong> <code>${esc(raw)}</code>
      <small>${esc(note || 'Fixed by this definition type')}</small></div>`;
  let control;
  if (list && spec.max > 1) {
    control = `<textarea ${attrs} ${typed} rows="${Math.min(6, Math.max(3, spec.min))}" maxlength="${maxFile}">\n${esc(raw)}</textarea>
      <div class="dfe-tail">${choices ? choices.map(choice =>
        `<button class="smallbtn" type="button" data-append="${name}" data-choice="${esc(choice)}" aria-label="Append ${esc(choice)} to ${esc(title(name))}">${ctx.icon('plus')} ${esc(choice)}</button>`
      ).join('') : ''}<small id="${key}-count">${lineCount(entry, name, spec)}</small></div>`;
  } else if (choices) {
    control = `<select ${attrs}><option value="">Choose…</option>${choices.map(option =>
      `<option value="${esc(option)}"${option === raw ? ' selected' : ''}>${esc(option)}</option>`).join('')}</select>`;
  } else {
    control = `<input type="text" ${attrs} ${typed} ${item.kind === 'integer' && item.min >= 0 ? 'inputmode="numeric"' : ''}
      value="${esc(raw)}">`;
  }
  return `<div class="field dfe-line">
    <label for="${key}">${esc(title(name))}${optional ? ' (optional)' : ''}</label>
    <div id="${key}-help" class="dfe-help">${esc(fieldHelp(entry, field))}</div>
    ${control}
    ${clock ? `<output id="dfe-utc" for="${key}">${esc(windowText(raw))}</output>` : ''}
  </div>`;
}

const groups = {
  maintainer:'Maintainer bindings', operator:'Galaxy policy', live:'Live checks'
};
const producer = { maintainer:'Maintainer', operator:'Operator', runtime:'Server', player:'Player', observation:'Evidence' };

function roleNote(def, field) {
  const { spec } = field;
  const note = operationHint(def, field);
  if (!spec) return note || field.guard || field.meaning;
  const fixedValue = fixed(spec);
  if (fixedValue) return [spec.kind === 'list' ? JSON.stringify([fixedValue]) : fixedValue, note].filter(Boolean).join(' · ');
  const item = spec.kind === 'list' ? spec.element : spec;
  const options = item.kind === 'choice' ? item.choices.join(', ') + '.' : '';
  return [note, options, limits(spec, !!note, true)].filter(Boolean).join(' ');
}

function outside({ esc }, def) {
  return `<section class="dfe-outside">
    <h3>Outside this file</h3>
    <p>Use these notes to plan the remaining review. The editor cannot verify live behavior.</p>
    ${Object.entries(groups).map(([id, label]) => {
      const rows = def.groups[id];
      return !rows.length ? '' : `<details><summary>${label} · ${rows.length}</summary><dl>${rows.map(row =>
        `<dt>${esc(title(row.name))} <small>${producer[row.producer]}</small></dt><dd>${esc(roleNote(def, row))}</dd>`
      ).join('')}</dl></details>`;
    }).join('')}
  </section>`;
}

function guide(ctx, def) {
  if (def.capability === table) return ''; // The layout chooser already links to the table guide.
  const topic = def.feature ? 'Extensions' : def.capability === 'galaxy.assets/1' ? 'Required-assets' :
    def.capability === ship || def.capability === 'galaxy.vehicle/1' ? 'Travel-api' :
    def.destination === 'builder' ? 'Operations' :
    def.method.startsWith('outpost_items') ? 'Items-api' :
    def.method.startsWith('outpost_systems') ? 'Systems-api' : 'World-api';
  return ctx.link('guides/' + topic, 'Implementation guide', 'dfe-link');
}

function edit(ctx) {
  const { esc, link, icon } = ctx;
  const def = library.available.get(selected.capability);
  const existing = book.entries.includes(selected);
  const count = def.groups.author.length;
  return `<div class="dfe-entry">
    <div class="dfe-bar"><span class="eyebrow">${existing ? 'Project entry' : 'New entry'}</span>
      ${def.feature ? link('extensions/'+def.feature,'Decision · '+def.feature,'dfe-link mono') :
        link('interfaces/' + def.capability, 'Design · ' + def.capability, 'dfe-link mono')}</div>
    <h2 id="dfe-editor-title" tabindex="-1">${esc(def.title)}</h2>
    <p>${esc(def.detail)}</p>
    <div class="dfe-method"><span>${operationType(def)}</span> <code>${esc(def.method)}</code> ${guide(ctx, def)}</div>
    <div class="field dfe-line">
      <label for="dfe-name">Entry name</label>
      <div class="dfe-help" id="dfe-name-help">Start with a lowercase letter. Use up to 48 lowercase letters, digits, hyphens or underscores.</div>
      <input id="dfe-name" value="${esc(selected.name)}" required spellcheck="false" autocapitalize="off" autocomplete="off" aria-describedby="dfe-name-help">
    </div>
    ${def.capability === table ? layoutGuide(ctx, selected) : ''}
    ${count ? def.groups.author.map(field => fieldView(ctx, selected, field)).join('') :
      def.feature ? '<p class="dfe-callout">Give this feature a stable entry name. Add it to the release, then configure the matching policy in Galaxy extensions.</p>' :
      '<p class="dfe-callout">Name only. Your entry requests this operation for review. All decisions and checks stay with the responsible parties below.</p>'}
    <div class="dfe-actions">
      <button type="button" class="btn primary" data-action="check">${icon('check')} Check entry</button>
      ${book.entries.length < maximumEntries ? `<button type="button" class="btn" data-action="pick">${icon('plus')} Add entry</button>` : ''}
      <button type="button" class="btn soft" data-action="remove" ${existing ? '' : 'hidden'}>${icon('trash')} Remove</button>
    </div>
    <p class="dfe-check" role="status"></p>
    ${outside(ctx, def)}
  </div>`;
}

function matches() {
  const terms = query.toLowerCase().trim().split(/\s+/);
  return library.items.filter(item => (!area || item.area === area) && terms.every(term => item.search.includes(term)));
}

function choices({ esc, icon }, items) {
  return library.areas.map((group, i) => {
    const visible = items.filter(item => item.area === group);
    if (!visible.length) return '';
    return `<section class="dfe-section"><h3>${esc(group)}</h3><div class="dfe-options">${visible.map(item =>
      `<button type="button" data-type="${esc(item.id)}">
        <span>${icon(['globe','box','layers'][i] || 'grid')} ${esc(item.name)}</span>
        <strong>${esc(item.title)}</strong><small>${esc(item.kind)} · <code>${esc(item.method)}</code></small>
        <span>${item.count ? word(item.count, 'creator field', 'creator fields') : 'Name only'} ${icon('next')}</span>
      </button>`).join('')}</div></section>`;
  }).join('') || '<p class="dfe-callout">Try a different term or choose all groups.</p>';
}

function chooser(ctx) {
  const { esc } = ctx;
  const items = matches();
  if (book.entries.length >= maximumEntries)
    return `<h2 id="dfe-editor-title" tabindex="-1">Project full</h2><p>Remove an entry or start a second project to add more definitions.</p>`;
  return `<div class="dfe-bar">
    <h2 id="dfe-editor-title" tabindex="-1">Choose a definition</h2>
    <small id="dfe-count" role="status">${word(items.length, 'type', 'types')}</small>
  </div>
  <div class="dfe-filter">
    <label class="field">Find by name, action or field<input id="dfe-search" type="search" maxlength="120" autocomplete="off" value="${esc(query)}"></label>
    <label class="field">Group<select id="dfe-group"><option value="">All groups</option>
      ${library.areas.map(id => `<option${area === id ? ' selected' : ''}>${esc(id)}</option>`).join('')}
    </select></label>
    <button type="button" class="btn soft" data-action="clear">Clear</button>
  </div>
  <div id="dfe-options">${choices(ctx, items)}</div>`;
}

function summary({ esc, icon }) {
  const checks = report();
  const rows = book.entries.map((entry, i) => {
    const valid = !checks[i].error;
    return `<li><button type="button" data-index="${i}" id="dfe-entry-${i}" ${entry === selected ? 'aria-current="true"' : ''}>
      <span class="dfe-row-title">${esc(entry.name || 'Unnamed entry')}</span>
      <span class="dfe-flag ${valid ? 'ok' : ''}">${icon(valid ? 'check' : 'pencil')}${valid ? 'Checked' : 'Edit'}</span>
      <small>${esc(library.available.get(entry.capability).title)}</small>
    </button></li>`;
  });
  const canAdd = rows.length < maximumEntries;
  return `<div class="dfe-bar">
      <h2 id="dfe-list-title" tabindex="-1">Entries</h2><small>${rows.length} / ${maximumEntries}</small>
    </div>
    ${rows.length ? `<p>${checks.filter(row => !row.error).length} of ${rows.length} pass creator checks</p>
      <ol class="dfe-list">${rows.join('')}</ol>` : '<p>Choose a definition, then enter a name to begin. Combine several types in one project.</p>'}
    ${selected && canAdd ? `<button type="button" class="btn" data-action="pick">${icon('plus')} Add entry</button>` : ''}
    ${removed && canAdd ? `<button type="button" class="btn soft" data-action="undo">${icon('back')} Undo removal</button>` : ''}
    <p class="dfe-note">Download the JSON before closing this tab. No changes go to a galaxy.</p>`;
}

function workspace(ctx) {
  const { esc, icon } = ctx;
  const fields = [
    ['project', 'Project ID', 'Lowercase letters, digits and single hyphens. Start with a letter. Up to 46 characters.'],
    ['version', 'Version', 'Three whole numbers from 0 to 999999 separated by dots. No leading zeroes.'],
    ['credit', 'Credit', 'One public line. Up to 192 UTF-8 bytes.']
  ];
  return `<div class="dfe-bar dfe-toolbar">
    <div class="dfe-actions">
      <button type="button" data-action="open" class="btn">${icon('box')} Open JSON</button>
      <input type="file" id="dfe-file" accept=".json,application/json" hidden>
      <button type="button" data-action="new" class="btn soft">Start over</button>
    </div>
    <div class="dfe-actions">
      <small id="dfe-dirty">${dirty ? 'Unsaved changes' : 'Only in this tab'}</small>
      <button type="button" data-action="export" class="btn primary">${icon('download')} Download JSON</button>
    </div>
  </div>
  <div class="dfe-callout" data-pack-note ${book.entries.some(packInsert) ? '' : 'hidden'}>For revisions, edit the
    ${ctx.link('decorations', 'original decoration pack', 'dfe-link')} and run <code>operations.mjs import-pack</code> again.
    ${ctx.link('guides/Pack-release','Review the registration steps','dfe-link')}</div>
  ${paired ? `<div class="dfe-callout"><strong>Razor Crest</strong> · Keep the Old Flurry Development Team credit and license.
    The deed clears all 11 default components. Keep <code>stock</code> alone in Fittings for normal pilot refits.
    The <code>ship</code> and <code>files</code> names link to separate review records. Changes require a new review against the original pair.</div>` : ''}
  <div class="dfe-meta">
    ${fields.map(([name, label, help]) => `<div class="field"><label for="dfe-${name}">${label}</label>
      <input type="text" id="dfe-${name}" data-project="${name}" required value="${esc(book[name])}"
        aria-describedby="dfe-${name}-help" autocomplete="off" autocapitalize="off" spellcheck="false">
      <small id="dfe-${name}-help">${help}</small></div>`).join('')}
  </div>
  <div class="dfe-work">
    <nav class="dfe-summary" aria-labelledby="dfe-list-title">${summary(ctx)}</nav>
    <section class="dfe-stage" aria-labelledby="dfe-editor-title">${selected ? edit(ctx) : chooser(ctx)}</section>
  </div>`;
}

export function renderDefinitionsEditor(ctx) {
  return `<section class="dfe">
    <div class="dfe-head dfe-bar">
      <div><h1>Galaxy definitions</h1><p>Open an existing <code>project.json</code> or start a proposal. A home host can take the downloaded file to the ${ctx.link('release','Release editor','lnk')}.</p></div>
      ${ctx.link('guides/Definitions', 'Read the guide', 'btn soft')}
    </div>
    <div class="dfe-error" tabindex="-1" role="alert"></div>
    <div class="dfe-body"><p role="status">Loading definition types…</p></div>
  </section>`;
}

export function bindDefinitionsEditor(ctx) {
  const root = ctx.root.querySelector('.dfe');
  const find = selector => root.querySelector(selector);
  const body = find('.dfe-body'), message = find('.dfe-error');
  const key = history.state?.outpostEntry;
  let hash = location.hash;
  const current = () => root.isConnected && hash === location.hash && key === history.state?.outpostEntry;
  let reader, timer, revision = 0;
  message.id = 'dfe-error';
  // Consume a handoff from Open once, on this navigation. Keep it local
  // across a guide retry so a later visit cannot unexpectedly replace work.
  let transfer;
  if (ctx.route === 'definitions' && Object.hasOwn(ctx, 'creatorDefinition')) {
    transfer = { source:ctx.creatorDefinition };
    delete ctx.creatorDefinition;
  }

  function clearError() {
    message.textContent = '';
    if (message.parentElement !== root) root.insertBefore(message, body);
    const previous = find('[aria-invalid]');
    if (previous) {
      previous.removeAttribute('aria-invalid');
      const prior = previous.getAttribute('aria-describedby').replace(/^dfe-error\s*/, '');
      if (prior) previous.setAttribute('aria-describedby', prior);
      else previous.removeAttribute('aria-describedby');
    }
  }

  function fail(reason, control) {
    clearError();
    message.textContent = reason;
    const target = control && find('#dfe-' + control);
    if (!target) return message.focus();
    target.setAttribute('aria-invalid', 'true');
    target.setAttribute('aria-describedby', ['dfe-error', target.getAttribute('aria-describedby')].filter(Boolean).join(' '));
    // Put the error beside a distant field as well as announcing it.
    target.closest('.field').append(message);
    target.focus();
  }

  function redraw(focus) {
    clearError();
    views.set(key, selected);
    if (views.size > 100) views.delete(views.keys().next().value);
    body.innerHTML = workspace(ctx);
    const list = find('.dfe-list'), active = find('.dfe-list [aria-current]');
    if (active && list) {
      const { top, height } = list.getBoundingClientRect();
      const box = active.getBoundingClientRect();
      if (box.bottom > top + height) list.scrollTop = box.bottom - top - height + 6;
    }
    if (focus) find('#dfe-' + focus)?.focus();
  }

  function updateList() {
    const nav = find('.dfe-summary');
    const top = find('.dfe-list')?.scrollTop || 0;
    nav.innerHTML = summary(ctx);
    if (find('.dfe-list')) find('.dfe-list').scrollTop = top;
  }

  function change() {
    revision++;
    mark(true);
    clearError();
    find('#dfe-dirty').textContent = 'Unsaved changes';
    const status = find('.dfe-check');
    if (status) status.textContent = '';
  }

  function update(input) {
    if (!current()) return;
    const { project, value } = input.dataset;
    if (project) {
      book[project] = input.value;
      change();
    } else if (input.id === 'dfe-search' || input.id === 'dfe-group') {
      query = find('#dfe-search').value;
      area = find('#dfe-group').value;
      const items = matches();
      find('#dfe-count').textContent = word(items.length, 'type', 'types');
      find('#dfe-options').innerHTML = choices(ctx, items);
    } else if (selected && (input.id === 'dfe-name' || value)) {
      if (!book.entries.includes(selected)) {
        if (book.entries.length >= maximumEntries) return fail('The project is full. Remove an entry first.');
        book.entries.push(selected);
        find('[data-action="remove"]').hidden = false;
        find('.dfe-entry .eyebrow').textContent = 'Project entry';
        if (book.entries.length === maximumEntries) find('.dfe-entry [data-action="pick"]')?.remove();
      }
      if (value) {
        selected.values[value] = input.value;
        if (selected.capability === table && value === 'operation') {
          find('#dfe-profile').innerHTML = layoutDetails(ctx, tableHints.get(selected), input.value);
          find('[data-pack-note]').hidden = !book.entries.some(packInsert);
          const field = library.available.get(table).groups.author.find(f => f.name === 'fields');
          find('#dfe-v-fields-help').textContent = fieldHelp(selected, field);
          find('#dfe-v-fields-count').textContent = lineCount(selected, field.name, field.spec);
        }
        if (value === 'window') find('#dfe-utc').textContent = windowText(input.value);
        const count = find('#' + input.id + '-count');
        if (count) {
          const spec = library.available.get(selected.capability).fields[value];
          count.textContent = lineCount(selected, value, spec);
        }
      } else selected.name = input.value;
      results.delete(selected);
      change();
      updateList();
    }
  }

  function verify() {
    const index = book.entries.indexOf(selected);
    const check = index < 0 ? inspect(selected) : report()[index];
    if (check.error) return fail(check.error, check.control);
    find('.dfe-check').textContent = 'Entry passes creator checks. ' +
      (check.note || 'Operator review and game checks are still required.');
  }

  function download() {
    let control = 'project';
    try {
      assertId(book.project);
      control = 'version';
      validateRef({ project:book.project, version:book.version });
      control = 'credit';
      single(creditType, book.credit, 'Credit');
      control = '';
      if (!book.entries.length) return fail('Choose a definition and enter its name before downloading.', selected ? 'name' : 'search');
      const checks = report();
      const failed = checks.findIndex(check => check.error);
      if (failed >= 0) {
        selected = book.entries[failed];
        redraw();
        return fail(`Entry ${failed + 1} · ${describe(selected)}. ${checks[failed].error}`, checks[failed].control);
      }
      const file = validateDefinitions(library.available, {
        schema:projectFormat, ...book, entries:checks.map(check => check.entry)
      });
      if (bytes.encode(JSON.stringify(file)).length > maxFile) throw new Error('The project exceeds 2 MiB. Split the entries between projects.');
      ctx.save(`${file.project}-${file.version}.definitions.json`, file);
      mark(false);
      find('#dfe-dirty').textContent = 'Download requested';
      ctx.notify('Creator checks passed. Keep the downloaded file for operator review.');
    } catch (error) {
      fail(error.message, control);
    }
  }

  function replace(next) {
    const reset = !next.entries.length;
    if (dirty && !window.confirm('Replace this project and its unsaved changes? Cancel to download or continue editing.')) return;
    if (!dirty && reset && book.entries.length && !window.confirm('Clear this project from the tab? Make sure you have a copy before starting over.')) return;
    revision++;
    book = next;
    views.clear();
    paired = next.project === 'razor-crest-pob' &&
      next.entries.some(row => row.capability === ship && row.values.chassisKey === 'player_razor_crest');
    query = area = '';
    selected = book.entries[0] || null;
    removed = null;
    mark(false);
    redraw(reset ? 'project' : 'editor-title');
    if (!reset) ctx.notify(`Opened ${book.project} ${book.version} with ${word(book.entries.length, 'entry', 'entries')}.`);
  }

  function openSource(source) {
    const next = readProject(source);
    replace(next);
  }

  async function open(input) {
    const file = input.files?.[0];
    input.value = '';
    if (!file || !current()) return;
    const start = ++revision;
    const button = find('[data-action="open"]');
    button.disabled = true;
    try {
      if (file.size > maxFile) throw new Error('Choose a definition project up to 2 MiB.');
      if (!file.size) throw new Error('The selected file is empty. Choose a saved definition project.');
      const data = await file.arrayBuffer();
      if (!current() || !input.isConnected) return;
      if (start !== revision) return fail('Your project changed while the file opened. Choose the file again to replace it.');
      let content;
      try { content = new TextDecoder('utf-8', { fatal:true }).decode(data); }
      catch { throw new Error('Choose UTF-8 JSON. For a paired kit, open project.json.'); }
      openSource(content);
    } catch (error) {
      if (current() && input.isConnected) fail('Could not open this project. ' + error.message + ' This tab is unchanged.');
    } finally {
      button.disabled = false;
      if (current() && button.isConnected && !message.textContent) button.focus();
    }
  }

  function act(event) {
    const button = event.target.closest('button');
    if (!button || !current()) return;
    const { action, index, type, choice, append } = button.dataset;
    if (action === 'retry') return start();
    if (!library) return;
    clearError();
    if (type) {
      if (book.entries.length >= maximumEntries) return fail('The project is full. Remove an entry first.');
      choose(type);
      return redraw('editor-title');
    }
    if (index !== undefined) {
      selected = book.entries[Number(index)];
      return redraw('editor-title');
    }
    if (append) {
      const input = find('#dfe-v-' + append);
      const spec = library.available.get(selected.capability).fields[append];
      const rows = lines(input.value);
      if (rows[rows.length - 1] === '') rows.pop();
      if (selected.capability === table && rows.some(row => row.startsWith(choice))) {
        const line = rows.findIndex(row => row.startsWith(choice));
        fail(`${choice.slice(0, -1)} is already on line ${line + 1}. Edit that value in place.`, 'v-' + append);
        const offset = rows.slice(0, line).reduce((n, value) => n + value.length + 1, 0);
        input.setSelectionRange(offset + choice.length, offset + rows[line].length);
        return;
      }
      if (packInsert(selected) && rows.length)
        return fail('Keep only the archetype assignment from the reviewed pack. Remove the other line first.', 'v-fields');
      if (spec.unique && rows.includes(choice)) return fail('This value is already present. Choose a different value.', 'v-' + append);
      if (rows.length >= spec.max) return fail('This list is full. Remove a line first.', 'v-' + append);
      input.value = [...rows, choice].join('\n');
      update(input);
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      return;
    }
    switch (action) {
      case 'open': return find('#dfe-file').click();
      case 'new': return replace(blank());
      case 'export': return download();
      case 'check': return verify();
      case 'pick':
        selected = null;
        return redraw('editor-title');
      case 'clear':
        query = area = '';
        return redraw('search');
      case 'remove': {
        const position = book.entries.indexOf(selected);
        if (position < 0 || !window.confirm(`Remove “${describe(selected)}” from the project?`)) return;
        removed = { position, entry:selected };
        book.entries.splice(position, 1);
        for (const [id, view] of views) if (view === selected) views.delete(id);
        selected = null;
        change();
        return redraw('list-title');
      }
      case 'undo':
        if (!removed || book.entries.length >= maximumEntries) return;
        selected = removed.entry;
        book.entries.splice(removed.position, 0, selected);
        removed = null;
        change();
        return redraw('editor-title');
    }
  }

  function begin() {
    if (!current()) return;
    const route = ctx.route;
    const prefix = 'definitions/new/';
    const requested = route.startsWith(prefix) ? route.slice(prefix.length) : '';
    if (route !== 'definitions' && !library.available.has(requested)) {
      body.innerHTML = `<h2>Definition unavailable</h2><p>This edition does not include that type.</p>
        ${ctx.link('definitions', 'Return to project')}`;
      return;
    }
    if (requested) {
      if (book.entries.length >= maximumEntries) {
        body.innerHTML = `<h2>Project full</h2><p>Remove an entry or start a second project before adding this definition.</p>
          ${ctx.link('definitions', 'Return to project')}`;
        return;
      }
      // Consume this one-shot link. Back and guide navigation must return to
      // the same in-tab entry, without reapplying the new-entry action.
      history.replaceState(history.state, '', '#definitions');
      hash = location.hash;
      ctx.route = 'definitions';
      choose(requested);
    } else if (transfer) {
      const { source } = transfer;
      transfer = undefined;
      redraw();
      try { openSource(source); }
      catch (error) { fail('Could not open this project. ' + error.message + ' This tab is unchanged.'); }
      return;
    } else if (views.has(key)) {
      selected = views.get(key);
      if (book.entries.length >= maximumEntries && !book.entries.includes(selected)) selected = null;
    }
    redraw();
  }

  async function start() {
    if (library) return begin();
    const retry = !!find('[data-action="retry"]');
    clearError();
    body.innerHTML = '<p role="status">Loading definition types…</p>';
    const controller = new AbortController();
    reader = controller;
    timer = setTimeout(() => controller.abort(), 20000);
    try {
      const loaded = await load(controller.signal);
      if (!current()) return;
      if (controller.signal.aborted) throw new Error();
      library = loaded;
      begin();
      if (retry && !message.textContent) find('#dfe-editor-title')?.focus();
    } catch {
      if (!current()) return;
      body.innerHTML = '<button type="button" data-action="retry" class="btn">Try again</button>';
      fail('The installed definition types could not be loaded. Check the connection and make sure Outpost and its guide match.');
    } finally {
      clearTimeout(timer);
    }
  }

  body.addEventListener('click', act);
  body.addEventListener('input', event => update(event.target));
  body.addEventListener('change', event => {
    if (!current()) return;
    if (event.target.id === 'dfe-file') return open(event.target);
    if (event.target.id === 'dfe-layout' && selected?.capability === table) {
      const schema = event.target.value;
      if (schema) tableHints.set(selected, schema);
      else tableHints.delete(selected);
      results.delete(selected);
      clearError();
      find('.dfe-check').textContent = '';
      find('#dfe-profile').innerHTML = layoutDetails(ctx, schema, selected.values.operation);
      updateList();
    }
  });
  start();
  return () => { clearTimeout(timer); reader?.abort(); };
}
