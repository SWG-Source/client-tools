import { Reader } from './login.js';

const captions = new Map(Object.entries({
  '@ok':'OK','@yes':'Yes','@cancel':'Cancel','@no':'No','@close':'Close',
  '@refresh':'Refresh','@back':'Back','@next':'Next','@revert':'Revert',
}));

function ref(r) {
  const table = r.text();
  r.u32();
  return {table, key:r.text()};
}

// An NPC line can be entirely binary even though it is archived as a wide
// string. Decode before cleaning text, so embedded nulls and padding survive.
function unpack(oob, strings, name) {
  const input = new Reader(Buffer.from(oob, 'utf16le'));
  const lines = [];
  while (input.pos < input.packet.length && lines.length < 12) {
    const padding = input.u16(), type = input.byte();
    if (padding > 1) break;
    input.int(); // position
    if (type === 1) {
      const line = strings.lookup(ref(input));
      const values = Object.create(null);
      for (const code of ['TU','TT','TO']) {
        const id = input.id(), label = strings.lookup(ref(input)), literal = strings.text(input.wide());
        values[code] = literal || label || name(id);
      }
      values.DI = String(input.int());
      const f = input.float();
      values.DF = Number.isFinite(f) ? String(Number(f.toFixed(2))) : '0';
      input.byte(); // complex grammar flag
      if (line) lines.push(line.replace(/%(TU|TT|TO|DI|DF)\b/gi,
        (original, code) => values[code.toUpperCase()] || original));
    } else if (type === 5) lines.push(strings.lookup(ref(input)));
    else if (type === 6) lines.push(strings.text(input.text()));
    else break;
    input.take(padding);
  }
  return lines.filter(Boolean).join(' ');
}

export function dialogueText(raw, strings, name = ()=>'', binary = false) {
  if (typeof raw !== 'string' || !raw || raw.length > 32768) return '';
  if (!strings || typeof strings.text !== 'function' || typeof strings.lookup !== 'function') return '';
  const resolveName = typeof name === 'function' ? name : () => '';
  const idx = raw.indexOf('\0');
  const normal = binary ? '' : idx === -1 ? raw : raw.slice(0,idx);
  const prose = binary ? raw : idx === -1 ? '' : raw.slice(idx+1);
  const caption = captions.get(normal.toLowerCase()) || strings.text(normal);
  if (!prose) return caption;
  try {
    return [caption, unpack(prose,strings,resolveName)].filter(Boolean).join(' ').slice(0,4096);
  } catch { return caption; }
}
