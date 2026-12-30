// Read only the pinned art and explicitly selected, local furnishings. Neither
// catalog fields nor paths in a mesh or shader can choose a file on disk.
import { createHash } from 'node:crypto';
import { basename, isAbsolute, join } from 'node:path';
import { chunks, floorTriangles, portalCells, textureName } from '../../lib/assets.js';
import index from '../../public/outpost/resources/kit-index.json' with { type: 'json' };
import { readDDS } from '../../public/outpost/tools/dds.mjs';
import { parseIff } from '../../public/outpost/tools/iff-format.mjs';
import { readKitFile } from '../studio/galaxy.mjs';
import { privateDir, readPrivate } from './preview.mjs';

const screen = 'frn_all_data_terminal_wall_s2_scr';
const props = [
  'appearance/mesh/frn_spc_chair_pilot_s01_l0.msh',
  'appearance/mesh/frn_all_data_terminal_wall_s2_l0.msh',
  'shader/yt1300_cockpitchair_s01_as9.sht',
  'shader/frn_all_data_terminal_wall_s2_base.sht',
  'shader/' + screen + '.sht',
  'texture/yt1300_cockpitchair_s01.dds',
  'texture/frn_all_data_terminal_wall_s2_base.dds',
  'texture/' + screen + '.dds',
];

function check(ok, why = 'Check the ship meshes, shaders and textures against the original files.') {
  if (!ok) throw new Error(why);
}

function readSources(root, propRoot) {
  check(isAbsolute(root), 'Choose an absolute path to the original ship project.');
  const assets = new Map();
  for (const [path, expected] of Object.entries(index.art)) {
    const bytes = readKitFile(root, 'art/game/' + path, 2 * 1024 * 1024);
    check(createHash('sha256').update(bytes).digest('hex') === expected,
      'Ship artwork differs from the reviewed revision. Use ' + index.kit + '.');
    assets.set(path, bytes);
  }
  if (propRoot) {
    const dir = privateDir(propRoot);
    for (const path of props) assets.set(path, readPrivate(join(dir, path), 1024 * 1024));
  }
  return assets;
}

function shaderInfo(bytes, name, map, texture) {
  const materials = parseIff(bytes).nodes.filter(n => n.kind === 'chunk' && n.tag === 'MATL');
  check(materials.length === 1 && materials[0].length === 68);
  const read = offset => bytes.readFloatLE(materials[0].dataOffset + offset);
  // The four colors in MATL are stored as alpha, red, green, blue.
  const rgb = offset => [read(offset + 4), read(offset + 8), read(offset + 12)];
  const emission = rgb(32), specular = rgb(48), power = read(64);
  check([...emission, ...specular, power].every(Number.isFinite));
  return { name, map, texture, emission, specular, power, additive: name === screen };
}

function surfaceTable(assets, files) {
  const materials = [], slots = new Map(), maps = new Map();
  for (const [path, shader] of assets) {
    if (!path.endsWith('.sht')) continue;
    const texture = textureName(shader);
    check(texture?.endsWith('.dds') && assets.has(texture));
    if (!maps.has(texture)) {
      const bytes = assets.get(texture);
      check(bytes.length >= 128 && bytes.readUInt32LE(12) <= 1024 && bytes.readUInt32LE(16) <= 1024);
      readDDS(bytes);
      const map = 'ship-' + maps.size + '.dds';
      files.set(map, { bytes, type: 'application/octet-stream' });
      maps.set(texture, map);
    }
    slots.set(path, materials.length);
    materials.push(shaderInfo(shader, basename(path, '.sht'), maps.get(texture), basename(texture)));
  }
  return { materials, slots };
}

// The meshes in this release have one indexed triangle list per shader
// group. Several groups can share the same shader and have distinct indices.
function geometry(mesh, slots, group, translation) {
  const { nodes, roots } = parseIff(mesh);
  const children = n => n.children.map(id => nodes[id]);
  const bytes = n => mesh.subarray(n.dataOffset, n.end);
  const count = n => n.length === 4 && bytes(n).readUInt32LE();
  const [sps, extra] = nodes.filter(n => n.tag === 'SPS ');
  check(roots.length === 1 && nodes[roots[0]].tag === 'MESH' && !extra && sps?.children.length === 1);
  const [set] = children(sps);
  const [total, ...groups] = children(set);
  check(set.tag === '0001' && total?.tag === 'CNT ' && groups.length && count(total) === groups.length);
  const parts = [];
  for (const section of groups) {
    const [name, info, list] = children(section);
    check(section.children.length === 3 && name.tag === 'NAME' && info.tag === 'INFO' && count(info) === 1);
    const ref = bytes(name);
    check(ref.indexOf(0) === ref.length - 1);
    const shader = ref.toString('latin1', 0, ref.length - 1);
    // This surface stops the game camera at the canopy and has no visible material.
    if (group === 'cabin' && shader === 'shader/e_invisible_collidable.sht') continue;
    const material = slots.get(shader);
    check(material !== undefined && list.tag === '0001' && list.children.length === 3);
    const [type, array, indices] = children(list);
    check(type.tag === 'INFO' && type.length === 6 && bytes(type).readUInt32LE() === 9 && bytes(type)[4] === 1 &&
      array.tag === 'VTXA' && array.children.length === 1 && indices.tag === 'INDX');
    const [stream] = children(array);
    const [format, data] = children(stream);
    check(stream.tag === '0003' && stream.children.length === 2 && format.tag === 'INFO' &&
      format.length === 8 && bytes(format).readUInt32LE() === 0x1105 && data.tag === 'DATA');
    // VTXA 0x1105 already contains interleaved XYZ, normal XYZ and UV floats.
    // Keep the authored normals, seams and winding, even for repeated shaders.
    const size = bytes(format).readUInt32LE(4), n = bytes(indices).readUInt32LE();
    check(size > 0 && size <= 65536 && data.length === size * 32 && n > 0 && n % 3 === 0 && indices.length === 4 + n * 2);
    const v = translation ? Buffer.from(bytes(data)) : bytes(data);
    const i = bytes(indices).subarray(4);
    for (let at = 0; at < v.length; at += 4) {
      const axis = (at % 32) / 4;
      if (translation && axis < 3) v.writeFloatLE(v.readFloatLE(at) + translation[axis], at);
      check(Number.isFinite(v.readFloatLE(at)));
    }
    for (let at = 0; at < i.length; at += 2) check(i.readUInt16LE(at) < size);
    parts.push({ v: v.toString('base64'), i: i.toString('base64'), material, group });
  }
  return parts;
}

function bridgeData(assets) {
  const layout = assets.get('appearance/razor_crest.pob');
  const bridge = portalCells(layout)[1];
  check(bridge?.name === 'bridge' && Array.isArray(bridge.lights));
  const floor = floorTriangles(assets.get(bridge.floor)), boxes = [];
  let cell = -1;
  chunks(layout, (tag, data, parents, form) => {
    if (form && tag === 'CELL') ++cell;
    if (form || cell !== bridge.index || tag !== 'BOX ' || !parents.includes('CELL')) return;
    check(data.length === 24);
    // EXBX stores the high corner before the low corner.
    boxes.push([12, 16, 20, 0, 4, 8].map(at => data.readFloatLE(at)));
  });
  check(floor.length && boxes.length === 9);
  return { floor, boxes, lights: bridge.lights };
}

export function readShip(kitRoot, propRoot, catalog) {
  const { id, kit } = index;
  check(catalog.features?.some(feature => feature.id === id && feature.delivery?.kit === kit),
    'Match the local ship project to its catalog listing and reviewed revision.');
  const assets = readSources(kitRoot, propRoot);
  const files = new Map();
  const { materials, slots } = surfaceTable(assets, files);
  const model = (name, parts) => {
    const key = 'ship-' + name + '.json';
    files.set(key, { bytes: Buffer.from(JSON.stringify({ parts })), type: 'application/json' });
    return key;
  };
  const hull = lod => geometry(assets.get('appearance/mesh/of_razor_crest_r0_l' + lod + '.msh'), slots, 'hull');
  const cabin = geometry(assets.get('appearance/mesh/of_razor_crest_r1.msh'), slots, 'cabin');
  if (propRoot) {
    // Original ship layout positions, in the same Y-up frame as the bridge.
    cabin.push(...geometry(assets.get(props[0]), slots, 'chair', [0, 0.8, 3.913]));
    cabin.push(...geometry(assets.get(props[1]), slots, 'terminal', [1.5, 0.65, -5.65]));
  }
  const models = { near: model('near', hull(0)), far: model('far', hull(1)), cabin: model('cabin', cabin) };
  return { info: { id, kit, props: !!propRoot, models, materials, ...bridgeData(assets) }, files };
}
