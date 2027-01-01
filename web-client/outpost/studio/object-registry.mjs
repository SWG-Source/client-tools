// Read the native CSTB/0000 format in the same order as CrcStringTable.
// Registry IDs are unsigned. A name somewhere in the string pool alone
// cannot establish that the engine can find it by its CRC.
import { parseIff } from '../../public/outpost/tools/iff-format.mjs';
import { pathCrc } from '../../public/outpost/tools/tre-format.mjs';
import { check } from './content-source.mjs';

export const registryPath = 'misc/object_template_crc_string_table.iff';

export function registry(data) {
  const { nodes } = parseIff(data);
  const tags = ['DATA','CRCT','STRT','STNG'];
  check(nodes.length === 6 && nodes[0].kind === 'form' && nodes[0].tag === 'CSTB' &&
    nodes[1].kind === 'form' && nodes[1].tag === '0000' && nodes[1].parent === 0 &&
    tags.every((tag,i) => nodes[i+2].kind === 'chunk' && nodes[i+2].parent === 1 && nodes[i+2].tag === tag),
  'Expected a version 0000 object registry with DATA, CRCT, STRT and STNG in engine order.');
  const [header,ids,offsets,strings] = nodes.slice(2).map(n=>data.subarray(n.dataOffset,n.end));
  check(header.length === 4, 'Invalid object registry header.');
  const count = header.readUInt32LE();
  check(count > 0 && count <= 500000 && ids.length === count*4 && offsets.length === count*4,
    'Invalid object registry sizes.');
  const entries = new Map();
  let previous = -1;
  for (let i=0; i<count; i++) {
    const id = ids.readUInt32LE(i*4);
    const offset = offsets.readUInt32LE(i*4);
    const length = strings.subarray(offset,offset+1024).indexOf(0);
    check(length > 0 && id > previous,'Invalid template name, duplicate CRC or registry order.');
    const name = strings.toString('latin1',offset,offset+length);
    check(pathCrc(name) === id,'A registered template name and CRC disagree.');
    entries.set(id,name);
    previous = id;
  }
  return entries;
}

export function requireRegistrations(data,names,role) {
  const entries = registry(data);
  for (const name of names) check(entries.get(pathCrc(name)) === name,
    'Rebuild the '+role+' object registry. Missing or conflicting registration for '+name+'.');
}
