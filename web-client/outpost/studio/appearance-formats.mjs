// Narrow, read-only dependency discovery for the snowball appearance study.
// Only schema-owned fields become paths. No printable-string scanning or writes.
import { parseIff } from '../../public/outpost/tools/iff-format.mjs';
import { readDDS } from '../../public/outpost/tools/dds.mjs';
import { trePath } from '../../public/outpost/tools/tre-format.mjs';

export const destination = 'appearance/lod/frn_all_trophy_ewok_unmounted.lod';
export const members = [
  { target: 'props.snowball.first', path: 'appearance/item_snowball.apt' },
  { target: 'props.snowball.second', path: 'appearance/item_snowball_s02.apt' }
];

function check(ok, message) {
  if (!ok) throw Error(message);
}

const types = {
  redirect: /^appearance\/.+\.(?:lod|msh)$/,
  detail: /^appearance\/.+\.msh$/,
  shader: /^shader\/.+\.sht$/,
  texture: /^texture\/.+\.dds$/,
  effect: /^effect\/.+\.eft$/
};

// The caller passes a bounded, materialized Buffer. Graph traversal owns the
// separate limits for total payload, depth, number of resources and edges.
export function describeResource(path, bytes) {
  if (path.endsWith('.dds')) {
    check(bytes.length >= 128 && bytes.readUInt32LE(12) <= 2048 && bytes.readUInt32LE(16) <= 2048,
      'Expected a DDS header and dimensions up to 2048 × 2048.');
    const { format, width, height, levels } = readDDS(bytes);
    return { type: 'DDS', format, width, height, mipLevels: levels.length, edges: [], holds: [] };
  }

  const { nodes, roots } = parseIff(bytes);
  check(roots.length === 1, 'Expected a single IFF root.');
  const root = nodes[roots[0]];
  const children = node => node.children.map(id => nodes[id]);
  const is = (node, tag, kind = 'form') => node?.kind === kind && node.tag === tag;
  const payload = node => bytes.subarray(node.dataOffset, node.end);
  const result = { type: root.tag, edges: [], holds: [] };
  const holds = new Set();
  function hold(reason) { holds.add(reason); }
  function single(node, tag, kind = 'form', optional = false) {
    const matches = children(node).filter(child => is(child, tag, kind));
    check(matches.length === 1 || (optional && !matches.length), 'Expected one ' + tag + ' in ' + node.tag + '.');
    return matches[0];
  }
  function version(node, tag, allowed) {
    const [v] = children(node);
    check(is(node, tag) && node.children.length === 1 && v?.kind === 'form' && allowed.includes(v.tag),
      'Expected ' + tag + ' with one supported version (' + allowed.join(', ') + ').');
    return v;
  }
  function edge(role, node, { skip = 0, ...details } = {}) {
    check(result.edges.length < 128, 'More than 128 references in a single resource.');
    const str = payload(node).subarray(skip);
    const max = role === 'texture' || role === 'effect' ? 256 : 260;
    check(node.kind === 'chunk' && str.length > 1 && str.length <= max && str.indexOf(0) === str.length - 1,
      'Expected a bounded, terminated ' + role + ' reference.');
    const raw = str.toString('latin1', 0, str.length - 1);
    // DetailAppearanceTemplate resolves CHLD through FileName::P_appearance.
    const inferred = role === 'detail' && !raw.startsWith('appearance/');
    const name = trePath((inferred ? 'appearance/' : '') + raw);
    check(name.length < 260 && /^[a-z0-9_./-]+$/.test(name) && !name.includes('..') &&
      !name.split('/').some(part => part.endsWith('.')) && types[role].test(name),
      'Unsupported ' + role + ' destination or path.');
    result.edges.push({ role, path: name, offset: node.dataOffset + skip, ...details });
  }

  // Only the *first* APPR extent describes the visible bounds. The second
  // extent in 0003 can describe collision. Never substitute it for the first.
  function appearance(node) {
    const app = version(single(node, 'APPR'), 'APPR', ['0001', '0002', '0003']);
    const blocks = children(app);
    const isExtent = block => block?.kind === 'form' && !['HPTS', 'FLOR'].includes(block.tag);
    const visual = blocks.shift();
    check(isExtent(visual), 'Missing APPR visual extent.');
    if (app.tag === '0003') {
      const collision = blocks.shift();
      check(isExtent(collision), 'Missing APPR collision extent.');
      if (!is(collision, 'NULL')) hold('Review non-empty or unknown collision extent.');
    }
    // AppearanceTemplate::loadHardpoints permits an omitted empty HPTS.
    if (is(blocks[0], 'HPTS') && blocks.shift().children.length) hold('Review attached hardpoints.');
    result.appearanceVersion = app.tag;
    if (app.tag !== '0001') {
      const floor = blocks.shift();
      check(is(floor, 'FLOR') && floor.children.length === 1, 'Expected FLOR with one DATA chunk.');
      const data = payload(single(floor, 'DATA', 'chunk'));
      // Iff::read_bool8 treats any nonzero byte as true. A true flag is
      // followed by exactly one terminated floor name. Never open that path.
      check(data.length && (data[0] === 0 ? data.length === 1 :
        data.length > 2 && data.indexOf(0, 1) === data.length - 1), 'Incomplete or invalid FLOR/DATA field.');
      result.hasFloor = data[0] !== 0;
      if (result.hasFloor) hold('Review floor dependencies separately.');
    }
    check(!blocks.length, 'Unexpected APPR fields or field order.');
    if (!is(visual, 'EXBX')) {
      hold('No supported visual box extent.');
      return;
    }
    const box = version(visual, 'EXBX', ['0001']);
    const data = payload(single(box, 'BOX ', 'chunk'));
    check(data.length === 24, 'Expected two float vectors in the box extent.');
    // BoxExtent::loadBox stores the maximum before the minimum.
    const vec = at => [0, 4, 8].map(i => data.readFloatLE(at + i));
    const max = vec(0), min = vec(12);
    check(max.every((x, i) => Number.isFinite(x) && Number.isFinite(min[i]) && min[i] <= x),
      'Invalid visual extent coordinates.');
    result.bounds = { min, max, size: max.map((x, i) => x - min[i]) };
  }

  function lod() {
    const v = version(root, 'DTLA', ['0007', '0008']);
    result.version = v.tag;
    appearance(v);
    const flags = single(v, 'PIVT', 'chunk');
    check(flags.length === 1 && is(nodes[v.children[0]], 'APPR') && v.children[1] === flags.id,
      'Expected a one-byte PIVT immediately after APPR.');
    const raw = payload(flags)[0];
    result.lodFlags = {
      raw, usePivotPoint: !!(raw & 1),
      disableLodCrossFade: v.tag === '0008' ? !!(raw & 2) : null
    };
    if (raw & ~(v.tag === '0008' ? 3 : 1)) hold('Additional PIVT bits have no reviewed meaning for this version.');
    const info = payload(single(v, 'INFO', 'chunk'));
    const data = children(single(v, 'DATA'));
    check(data.length && data.length <= 32 && info.length === 12 * data.length,
      'Expected matching LOD ranges and children, up to 32 levels.');
    const ranges = new Map();
    for (let i = 0; i < info.length; i += 12) {
      const id = info.readInt32LE(i), near = info.readFloatLE(i + 4), far = info.readFloatLE(i + 8);
      check(!ranges.has(id) && Number.isFinite(near) && Number.isFinite(far) && near >= 0 && near < far,
        'Invalid or duplicated LOD range.');
      ranges.set(id, { id, near, far });
    }
    for (const child of data) {
      check(is(child, 'CHLD', 'chunk') && child.length > 5, 'Expected a CHLD record with a path.');
      const id = payload(child).readInt32LE();
      check(ranges.has(id), 'Unmatched or repeated CHLD id.');
      edge('detail', child, { skip: 4, ...ranges.get(id) });
      ranges.delete(id);
    }
    let through = 0;
    for (const { near, far } of [...result.edges].sort((a, b) => a.near - b.near)) {
      if (near > through) hold('The declared detail ranges leave a viewing distance uncovered.');
      through = Math.max(through, far);
    }
    for (const tag of ['RADR', 'TEST', 'WRIT']) {
      const shape = payload(single(single(v, tag), 'INFO', 'chunk'));
      if (shape.length !== 4 || shape.readInt32LE()) hold('Review the ' + tag + ' shape.');
    }
  }

  // StaticShaderTemplate reads ENVM and placeholder slots dynamically.
  // Named textures are candidates, their use depends on the implementation.
  function texture(txm) {
    const v = version(txm, 'TXM ', ['0000', '0001', '0002']);
    const data = payload(single(v, 'DATA', 'chunk'));
    check(data.length === [5, 11, 12][Number(v.tag)], 'Unexpected texture binding data size.');
    const old = v.tag === '0000';
    const slot = data.readUInt32LE(old ? 1 : 0);
    if (data[old ? 0 : 4] || slot === 0x454e564d) {
      hold('A placeholder or environment texture needs runtime binding.');
      return;
    }
    edge('texture', single(v, 'NAME', 'chunk'), { slot: slot.toString(16).padStart(8, '0') });
  }
  function shader(shaderNode) {
    if (is(shaderNode, 'NAME', 'chunk')) return edge('shader', shaderNode);
    if (is(shaderNode, 'CSHD')) {
      const v = version(shaderNode, 'CSHD', ['0000', '0001']);
      hold('Only the base of a customizable shader is followed.');
      return shader(children(v)[0]);
    }
    if (is(shaderNode, 'SWSH')) {
      const v = version(shaderNode, 'SWSH', ['0000']);
      hold('Switch shader alternatives need selection review.');
      for (const choice of children(v).slice(1)) shader(choice);
      return;
    }
    const v = version(shaderNode, 'SSHT', ['0000', '0001']);
    const txms = single(v, 'TXMS', 'form', true);
    if (txms) for (const binding of children(txms)) texture(binding);
    const effect = children(v).at(v.tag === '0001' ? 0 : -1);
    if (is(effect, 'NAME', 'chunk')) edge('effect', effect);
    else hold('Embedded or unsupported shader effect needs review.');
  }
  function mesh() {
    const v = version(root, 'MESH', ['0004', '0005']);
    result.version = v.tag;
    appearance(v);
    const sps = version(single(v, 'SPS '), 'SPS ', ['0000', '0001']);
    const [count, ...groups] = children(sps);
    check(is(count, 'CNT ', 'chunk') && count.length === 4 && groups.length > 0 &&
      groups.length <= 128 && payload(count).readInt32LE() === groups.length, 'Invalid shader group count.');
    for (const group of groups) {
      const [binding, info] = children(group);
      check(group.kind === 'form' && is(info, 'INFO', 'chunk') && info.length === 4,
        'Unexpected shader primitive group.');
      shader(binding);
    }
  }

  if (path.endsWith('.apt')) {
    const v = version(root, 'APT ', ['0000']);
    result.version = v.tag;
    check(v.children.length === 1, 'Expected exactly one redirect.');
    edge('redirect', single(v, 'NAME', 'chunk'));
  } else if (path.endsWith('.lod')) lod();
  else if (path.endsWith('.msh')) mesh();
  else if (path.endsWith('.sht')) shader(root);
  else if (path.endsWith('.eft')) {
    result.version = version(root, 'EFCT', ['0000', '0001']).tag;
    hold('Effect implementation and executable shader dependencies remain outside this inspection.');
  } else throw Error('Unsupported resource family.');
  result.holds = [...holds];
  return result;
}
