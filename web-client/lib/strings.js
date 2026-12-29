import { chunks } from './iff.js';
import { Reader } from './login.js';

const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });
const toLatin1 = bytes => {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
};

// English string tables have two sections, joined by numeric ID (not row order).
export function decodeTable(bytes) {
  const result = new Map();
  if (!bytes?.length || bytes.length > 8 * 1024 * 1024) return result;
  try {
    const r = new Reader(bytes);
    if (r.u32() !== 0xabcd || r.byte() !== 1) return result;
    r.u32();
    const count = r.u32(), values = new Map();
    if (count > 50000 || count * 20 > bytes.length) return result;
    for (let i = 0; i < count; i++) {
      const index = r.u32();
      r.u32(); // CRC
      const value = r.wide();
      if (value.length <= 8192 && value.isWellFormed()) values.set(index, value);
    }
    for (let i = 0; i < count; i++) {
      const value = values.get(r.u32());
      const key = utf8.decode(r.take(r.u32()));
      if (value && key.length <= 200) result.set(key.toLowerCase(), value);
    }
  } catch { result.clear(); }
  return result;
}

const clean = text => typeof text === 'string' ? text.toWellFormed().replace(/\\#(?:[a-f\d]{6}|\.)/gi, '')
  .replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2048) : '';
const readable = key => typeof key === 'string' ? clean(key.split(/[/:.]/).at(-1)).replace(/^(?:shared_|dressed_|npe_)+/i,'')
  .replace(/_(?:weak|strong|\d+)$/i,'').replace(/[_-]+/g,' ').trim().replace(/\b[a-z]/g,c=>c.toUpperCase()) : '';

function templateInfo(data) {
  const info = {};
  if (!data || data.length > 1024 * 1024) return info;
  try {
    chunks(data, (tag, value) => {
      if (tag !== 'XXXX' || value.length > 512) return;
      const match = /^(objectName|detailedDescription|lookAtText)\0\x01\x01([^\0]+)\0\x01([^\0]+)\0/.exec(toLatin1(value));
      if (match) info[match[1]] = { table: match[2], key: match[3] };
    });
  } catch { /* An incomplete template must not disable selection. */ }
  return info;
}

const radialKeys = [
  'unknown','combat_target','combat_untarget','combat_attack','combat_peace','combat_duel','combat_death_blow',
  'examine','examine_charactersheet','trade_start','trade_accept','item_pickup','item_equip','item_unequip',
  'item_drop','item_destroy','item_token','item_open','item_open_new_window','item_activate','item_deactivate',
  'item_use','item_use_self','item_use_other','item_sit','item_mail','converse_start','converse_respond',
  'converse_response','converse_stop','craft_options','craft_start','craft_hopper_input','craft_hopper_output',
  'terminal_mission_list','mission_details','loot','loot_all','group_invite','group_join','group_leave',
  'group_kick','group_disband','group_decline',
];

export class Strings {
  #read;
  #tables = new Map();
  #templates = new Map();
  #bytes = 0;
  constructor(assets) { this.#read = name => assets?.file?.(name); }

  lookup(ref) {
    if (typeof ref?.table !== 'string' || typeof ref?.key !== 'string') return '';
    const name = ref.table.toLowerCase(), key = ref.key.toLowerCase();
    if (!key || !name || name.length > 100 || !/^[a-z\d_-]+(?:\/[a-z\d_-]+)*$/.test(name)) return '';
    let table = this.#tables.get(name);
    if (!table) {
      const file = this.#read('string/en/' + name + '.stf');
      const bytes = file instanceof Uint8Array ? Math.min(file.byteLength, 8 * 1024 * 1024) : 0;
      while (this.#tables.size >= 48 || this.#bytes + bytes > 16 * 1024 * 1024) {
        const oldest = this.#tables.keys().next().value;
        this.#bytes -= this.#tables.get(oldest).bytes;
        this.#tables.delete(oldest);
      }
      table = { bytes, values: decodeTable(file) };
      this.#bytes += bytes;
      this.#tables.set(name, table);
    }
    return clean(table.values.get(key));
  }

  text(value) {
    const input = clean(value);
    let count = 0;
    let outLen = 0;
    let last = 0;
    let out = '';
    const pattern = /@([\w/-]+):([\w.-]+)/g;
    let match;
    while ((match = pattern.exec(input)) && count < 32 && outLen < 2048) {
      out += input.slice(last, match.index);
      out += this.lookup({ table: match[1], key: match[2] }) || readable(match[2]);
      outLen = out.length;
      count++;
      last = pattern.lastIndex;
    }
    if (outLen < 2048) out += input.slice(last);
    return out.slice(0, 2048);
  }

  radial(type, label) {
    const key = Number.isInteger(type) && type >= 0 && type < radialKeys.length ? radialKeys[type] : undefined;
    return (this.text(label) || this.lookup({ table:'ui_radial', key }) || readable(key) ||
      'Action ' + type).slice(0, 96);
  }

  attributes(rows) {
    if (!Array.isArray(rows)) return [];
    return rows.slice(0, 128).filter(row => Array.isArray(row) && typeof row[0] === 'string').map(([key,value]) => [
      (key.startsWith('@') ? this.text(key) : this.lookup({ table:'obj_attr_n', key }) ||
        this.lookup({ table:'obj_attr_n', key:key.split('.').at(-1) }) || readable(key)).slice(0, 120),
      this.text(value),
    ]).filter(([key, value]) => key && value);
  }

  describe(item) {
    if (!item || typeof item !== 'object') return { name: 'Unknown object', title: undefined, description: undefined };
    const path = typeof item.template === 'string' ? item.template : undefined;
    if (path && !this.#templates.has(path)) {
      if (this.#templates.size >= 1024) this.#templates.delete(this.#templates.keys().next().value);
      this.#templates.set(path, templateInfo(this.#read(path)));
    }
    const info = (path && this.#templates.get(path)) || {};
    const base = this.lookup(item.nameRef) || this.lookup(info.objectName);
    const name = this.text(item.customName) || base || readable(item.nameRef?.key || info.objectName?.key) ||
      readable(path?.replace(/\.iff$/i,'')) || 'Unknown object';
    const description = this.lookup(item.descriptionRef) || this.lookup(info.detailedDescription) ||
      this.lookup(info.lookAtText);
    return { name:name.slice(0, 100), title:base && base !== name ? base : undefined,
      description:description && description !== name ? description : undefined };
  }
}
