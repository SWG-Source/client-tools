// The browser and command-line drafter accept the same plain item text.
// The installed source inventory can further restrict eligible archetypes.
import { assertId } from '../model.mjs';
import { boundedArray } from './contracts.mjs';
import { exact } from './fields.mjs';
import { decorationArchetypes } from './table.mjs';

const check = (ok,message) => { if (!ok) throw new Error(message); };

function plain(text, length, label) {
  // Text belongs only in STF and the two master-table comment columns. Keep
  // markup, interpolation, control sequences and spreadsheet formulas out.
  check(typeof text === 'string' && text.length && text.length <= length && text === text.trim() &&
    text === text.normalize('NFC') && !/^[=+\-@]/u.test(text) &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\\"<>%@]/u.test(text),
    label + ' needs one line of plain NFC text up to ' + length + ' UTF-16 units without formatting or control characters.');
}

export function validateItem(item,label = 'Item') {
  exact(item,['id','archetype','name','description'],label);
  try { assertId(item.id); } catch (error) { throw new Error(label+' · '+error.message); }
  check(item.id.length <= 35, label+' needs a local ID of up to 35 characters.');
  check(decorationArchetypes.includes(item.archetype), label+' needs a reviewed TCG decoration key.');
  plain(item.name,96,label+' name');
  plain(item.description,512,label+' description');
  return item;
}

export function validateItems(items,label = 'Items') {
  const ids = new Map();
  for (const [i,row] of boundedArray(items,1,64,label).entries()) {
    const item = validateItem(row,label+' · item '+(i+1));
    check(!ids.has(item.id),label+' · items '+ids.get(item.id)+' and '+(i+1)+' share ID '+item.id+'. Use distinct IDs.');
    ids.set(item.id,i+1);
  }
  return items;
}
