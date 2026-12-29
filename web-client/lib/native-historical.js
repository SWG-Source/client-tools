import { filterStockConfig } from '../public/native/stock.mjs';

// Historical never serves custom settings directly. This
// separate input is assembled from the selected stock catalog and validated
// display values. The native parser expands includes and '&' assignments.
const STOCK_CFG_SET = new Set(['client.cfg', 'live.cfg', 'login.cfg', 'preload.cfg', 'options.cfg', 'user.cfg']);
const displayKeys = new Map([
  ['ClientGraphics', ['screenWidth', 'screenHeight', 'windowed', 'useHardwareMouseCursor']],
  ['ClientUserInterface', ['uiScalingFactor']],
]);
const displayLookup = new Map(
  [...displayKeys].map(([section, names]) => [
    section.toLowerCase(),
    new Map(names.map(name => [name.toLowerCase(), name])),
  ]),
);

function displayValue(name, value) {
  if (name === 'screenWidth' || name === 'screenHeight')
    return /^[1-9]\d{1,4}$/.test(value) && Number(value) <= 32768;
  if (name === 'uiScalingFactor')
    return /^\d(?:\.\d{1,8})?$/.test(value) && Number(value) >= 1 && Number(value) <= 3;
  return /^(?:[01]|true|false)$/i.test(value);
}

const header = /^\[([a-z0-9_/]+)\]$/i;
const mount = /^search(TOC|Tree)_(\d\d)_(\d{1,2})\s*=\s*([a-z0-9_.-]+)$/i;
const retailToc = /^sku\d+(?:_client)?\.toc$/;
const retailTocSku = /^sku(\d{1,2})(?:_client)?\.toc$/;
const leadingDisplayInvisible = /^(?:[^\S\r\n]|\xef\xbb\xbf|[\u200b-\u200d\u2060\x85])+/;
const leadingMountInvisible = /^(?:[^\S\r\n]|\xef\xbb\xbf|[\u200b-\u200d\u2060\x85]|\xe2\x80[\x8b-\x8d]|\xe2\x81\xa0|\xc2[\x85\xa0])+/;
function stripMountTrailing(s, rawUtf8 = true) {
  let end = s.length;
  while (end > 0) {
    const c = s.charCodeAt(end - 1);
    if (c === 0x20 || c === 0x09 || c === 0x0b || c === 0x0c || c === 0x85 || c === 0xa0 ||
        c === 0xfeff || c === 0x200b || c === 0x200c || c === 0x200d || c === 0x2060) {
      if (rawUtf8 && end >= 2 && (c === 0x85 || c === 0xa0) && s.charCodeAt(end - 2) === 0xc2) end -= 2;
      else if (rawUtf8 && end >= 3 && c === 0xa0 && s.charCodeAt(end - 2) === 0x81 && s.charCodeAt(end - 3) === 0xe2) end -= 3;
      else end--;
    } else if (end >= 3 && s.charCodeAt(end - 3) === 0xef && s.charCodeAt(end - 2) === 0xbb && c === 0xbf) {
      end -= 3;
    } else if (rawUtf8 && end >= 3 && s.charCodeAt(end - 3) === 0xe2 && s.charCodeAt(end - 2) === 0x80 && c >= 0x8b && c <= 0x8d) {
      end -= 3;
    } else if (c >= 0x1680 && /[^\S\r\n]/.test(s[end - 1])) {
      end--;
    } else {
      break;
    }
  }
  return end === s.length ? s : s.slice(0, end);
}
function isJsSpace(s, i) {
  const c = s.charCodeAt(i);
  if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0b || c === 0x0c || c === 0x0d) return true;
  if (c < 0x80) return false;
  return c === 0xa0 || c === 0xfeff || /\s/.test(s[i]);
}
function normalizeFirstEq(line) {
  const eq = line.indexOf('=');
  if (eq < 0) return line;
  let left = eq;
  while (left > 0 && isJsSpace(line, left - 1)) left--;
  let right = eq + 1;
  while (right < line.length && isJsSpace(line, right)) right++;
  return left === eq && right === eq + 1 ? line : line.slice(0, left) + '=' + line.slice(right);
}
// Matches public/native/stock.mjs stripBidiFormat (not exported from stock.mjs).
function isBidiFormatUnit(c) {
  return c === 0x00ad || c === 0x034f || c === 0x061c || c === 0x180e ||
    c === 0x200e || c === 0x200f || (c >= 0x202a && c <= 0x202e) ||
    (c >= 0x2061 && c <= 0x2064) || (c >= 0x2066 && c <= 0x206f);
}
function stripBidiFormat(s) {
  let out = null;
  let last = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    let skip = 0;
    if (isBidiFormatUnit(c)) {
      skip = 1;
    } else if (i + 1 < s.length) {
      const c1 = s.charCodeAt(i + 1);
      if ((c === 0xc2 && c1 === 0xad) || (c === 0xcd && c1 === 0x8f) || (c === 0xd8 && c1 === 0x9c)) {
        skip = 2;
      } else if (i + 2 < s.length) {
        const c2 = s.charCodeAt(i + 2);
        if ((c === 0xe1 && c1 === 0xa0 && c2 === 0x8e) ||
            (c === 0xe2 && c1 === 0x80 && (c2 === 0x8e || c2 === 0x8f || (c2 >= 0xaa && c2 <= 0xae))) ||
            (c === 0xe2 && c1 === 0x81 && ((c2 >= 0xa1 && c2 <= 0xa4) || (c2 >= 0xa6 && c2 <= 0xaf)))) {
          skip = 3;
        }
      }
    }
    if (skip) {
      if (out === null) out = s.slice(0, i);
      else if (i > last) out += s.slice(last, i);
      i += skip - 1;
      last = i + 1;
    }
  }
  if (out === null) return s;
  return last < s.length ? out + s.slice(last) : out;
}
const toLatin1 = bytes => {
  if (!bytes) return '';
  try {
    return Buffer.isBuffer(bytes)
      ? bytes.toString('latin1')
      : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  } catch {
    return '';
  }
};
// Treat a renderer file as a display source only when every setting is
// unambiguous. In particular, a mixed file supplies no display overrides.
function displayFile(text, mountSet) {
  if (text === undefined) return;
  const values = new Map();
  let section;
  for (let start = 0; start < text.length;) {
    let end = start;
    while (end < text.length) {
      const ch = text.charCodeAt(end);
      if (ch === 0x0a || ch === 0x0d) break;
      end++;
    }
    const rawLine = start === 0 && end === text.length ? text : text.slice(start, end);
    start = end < text.length && text.charCodeAt(end) === 0x0d && text.charCodeAt(end + 1) === 0x0a ? end + 2 : end + 1;
    let i = 0;
    while (i < rawLine.length) {
      const c = rawLine.charCodeAt(i);
      if (c !== 0x20 && c !== 0x09 && c !== 0x0b && c !== 0x0c) break;
      i++;
    }
    if (i === rawLine.length) continue;
    const c0 = rawLine.charCodeAt(i);
    if (c0 === 0x2f) {
      const c1 = rawLine.charCodeAt(i + 1);
      if (c1 === 0x2f) return;
      if (c1 >= 0x80 && /^\/\//.test(stripBidiFormat(rawLine.slice(i)).replace(leadingMountInvisible, ''))) return;
    } else if (c0 >= 0x80) {
      if (/^\/\//.test(stripBidiFormat(rawLine.slice(i)).replace(leadingMountInvisible, ''))) return;
    }
    const line = stripMountTrailing(
      c0 < 0x80 ? (i === 0 ? rawLine : rawLine.slice(i)) : rawLine.replace(leadingDisplayInvisible, ''),
      false,
    );
    if (!line || line[0] === ';' || line[0] === '#' || line.startsWith('//')) continue;
    const group = header.exec(line);
    if (group) {
      section = group[1];
      if (!displayKeys.has(section) && !(mountSet && section === 'SharedFile')) return;
      continue;
    }
    if (section === 'SharedFile') {
      if (!mountSet.has(normalizeFirstEq(line))) return;
      continue;
    }
    const pair = /^([a-z]+)\s*=\s*([a-z0-9.]+)$/i.exec(line);
    if (!pair || !displayKeys.get(section)?.includes(pair[1]) || values.has(pair[1]) ||
        !displayValue(pair[1], pair[2])) return;
    values.set(pair[1], pair[2]);
  }
  return values;
}

function stockMounts(pins, getText) {
  const active = pins.filter(row => row.role === 'stock' && row.priority !== null);
  const activeIndex = new Map();
  for (const row of active) {
    if (!Number.isSafeInteger(row.priority) || row.priority < 0) throw Error('Invalid stock priority');
    // A numbered retail TOC identifies its own SKU, independent of priority.
    if (!retailToc.test(row.name)) {
      const key = row.name + '\0' + row.priority;
      if (!activeIndex.has(key)) activeIndex.set(key, row);
    }
  }
  const declared = new Map();
  if (activeIndex.size > 0) {
    for (const file of ['client.cfg', 'live.cfg', 'custom.cfg']) {
      const text = getText(file);
      if (!text) continue;
      let section;
      for (let start = 0; start < text.length;) {
        let end = start;
        while (end < text.length) {
          const ch = text.charCodeAt(end);
          if (ch === 0x0a || ch === 0x0d) break;
          end++;
        }
        const rawLine = start === 0 && end === text.length ? text : text.slice(start, end);
        start = end < text.length && text.charCodeAt(end) === 0x0d && text.charCodeAt(end + 1) === 0x0a ? end + 2 : end + 1;
        let i = 0;
        while (i < rawLine.length) {
          const c = rawLine.charCodeAt(i);
          if (c !== 0x20 && c !== 0x09 && c !== 0x0b && c !== 0x0c) break;
          i++;
        }
        if (i === rawLine.length) continue;
        const c0 = rawLine.charCodeAt(i);
        if (c0 === 0x3b || c0 === 0x23) continue;
        if (c0 < 0x80 && c0 !== 0x5b && c0 !== 0x2f && section?.toLowerCase() !== 'sharedfile') continue;
        const trimmedStart = c0 < 0x80 ? (i === 0 ? rawLine : rawLine.slice(i)) : rawLine.replace(leadingMountInvisible, '');
        const line = stripMountTrailing(c0 < 0x80 ? stripBidiFormat(trimmedStart) : stripBidiFormat(rawLine).replace(leadingMountInvisible, ''));
        if (!line || line[0] === ';' || line[0] === '#') continue;
        if (line.startsWith('//')) {
          let j = 2;
          while (j < line.length) {
            const c = line.charCodeAt(j);
            if (c !== 0x20 && c !== 0x09 && c !== 0x0b && c !== 0x0c) break;
            j++;
          }
          if (j < line.length) {
            const cj = line.charCodeAt(j);
            if (cj === 0x5b || (cj >= 0x80 && line.slice(j).replace(leadingMountInvisible, '').startsWith('['))) {
              section = undefined;
            }
          }
          continue;
        }
        if (line.startsWith('[')) section = header.exec(line)?.[1];
        const hit = section?.toLowerCase() === 'sharedfile' && mount.exec(line);
        if (!hit) continue;
        const [, method, sku, priority, name] = hit;
        const row = activeIndex.get(name.toLowerCase() + '\0' + Number(priority));
        if (!row || (method.toLowerCase() === 'toc') !== row.name.endsWith('.toc')) continue;
        if (Number(sku) > 31) continue;
        if (declared.has(row.name) && declared.get(row.name) !== sku) throw Error('Conflicting stock mounts');
        declared.set(row.name, sku);
      }
    }
  }
  const result = [];
  for (const row of active) {
    const sku = retailTocSku.exec(row.name)?.[1] ?? declared.get(row.name);
    if (sku === undefined) throw Error('No stock SKU mapping for an active archive');
    if (Number(sku) > 31) throw Error('Invalid stock SKU');
    const method = row.name.endsWith('.toc') ? 'TOC' : 'Tree';
    result.push('search' + method + '_' + sku.padStart(2, '0') + '_' + row.priority + '=' + row.name);
  }
  if (result.length) {
    const maxPriority = active.reduce((max, p) => (p.priority > max ? p.priority : max), 0);
    result.unshift('[SharedFile]', 'maxSearchPriority=' + maxPriority);
  }
  return result;
}

export function historicalFiles(inputs, pins = []) {
  const output = new Map();
  const textCache = new Map();
  const getText = name => {
    if (textCache.has(name)) return textCache.get(name);
    const bytes = inputs.get(name);
    const text = bytes ? toLatin1(bytes) : '';
    textCache.set(name, text);
    return text;
  };
  const extra = stockMounts(pins, getText);
  const display = new Map();
  if (inputs.get('custom.cfg')) {
    const values = displayFile(getText('custom.cfg'), new Set(extra));
    if (values) for (const [k, v] of values) display.set(k, v);
  }
  const overridden = display.size === 0 ? undefined : (section, key) => {
    if (!section || !key) return false;
    const lower = section.toLowerCase();
    const cut = lower.search(/[\s\\/;#&=]/);
    const sectionKey = cut < 0 ? lower : lower.slice(0, cut);
    const canonical = sectionKey ? displayLookup.get(sectionKey)?.get(key.toLowerCase()) : undefined;
    return Boolean(canonical && display.has(canonical));
  };
  for (const [name, bytes] of inputs) {
    if (!STOCK_CFG_SET.has(name)) continue;
    const text = getText(name);
    const clean = filterStockConfig(name, text, overridden);
    output.set(name, clean === text ? bytes : Buffer.from(clean, 'latin1'));
  }
  for (const [section, names] of displayKeys) {
    const rows = names.filter(k => display.has(k)).map(k => k + '=' + display.get(k));
    if (rows.length) extra.push('[' + section + ']', ...rows);
  }
  if (extra.length) output.set('historical.cfg', Buffer.from(extra.join('\n') + '\n'));
  return output;
}
