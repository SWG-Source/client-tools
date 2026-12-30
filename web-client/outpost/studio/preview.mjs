// Assemble local display media from an explicit owner-reviewed recipe. Names
// embedded in game files are only compared with selected paths, never opened.
import {
  closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync,
  readSync, realpathSync, rmdirSync, unlinkSync, writeFileSync
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { chunks, meshParts, textureName } from '../../lib/assets.js';
import { assertId } from '../../public/outpost/model.mjs';
import { parseData } from '../../public/outpost/parse.mjs';
import { readDDS } from '../../public/outpost/tools/dds.mjs';
import { parseIff } from '../../public/outpost/tools/iff-format.mjs';
import { readPreviews } from '../host/preview.mjs';

export const usage = `JAFFM Outpost  •  Local comparisons
node outpost/studio/preview.mjs pack --recipe FILE.json --out NEW_DIRECTORY

Create a private directory outside your source checkout and recipe folder.
Review the JSON and every named file first. Use relative paths with / under
the recipe folder, without links. Keep the shader/ and texture/ path suffixes.

{"schema":1,"previews":[{"id":"CATALOG-ID","subjects":[{
  "id":"SUBJECT-ID","title":"Display name",
  "hd":{"mesh":"hd/LOD.msh","materials":[
    {"shader":"hd/shader/NAME.sht","diffuse":"hd/texture/NAME.dds"}]},
  "original":{"mesh":"base/LOD.msh","materials":[
    {"shader":"base/shader/NAME.sht","diffuse":"base/texture/NAME.dds"}]}
}]}]}

Replace all uppercase placeholders. Use lowercase IDs. Choose complete static
indexed triangle meshes with 1–8 shaders per model. Optional model fields
are normal (first HD shader), camera (yaw/pitch in degrees) and zoom (1–4).
For a pair of in-game captures use kind "scene" with original and hd paths
to matching JPG files. For extracted maps use kind "surface" and WebP files.
Both support frame [x,y,width,height] in HD pixels. Scenes can use hdOffsetY
to align a landmark across small camera height differences. Any subject may supply
a poster (WebP) and note (up to 260 characters). Optional inventory on
each preview requires packs, installedBytes, transferBytes, resources, meshes,
skinned, textures and shaders. Use up to 12 subjects and 192 MiB total media.

Add matching preview IDs to a private catalog and sign it. See
docs/outpost/Previews.md. The bundled catalog has no previews.
Run on this computer only, without a proxy or port forwarding.
node outpost/host/serve.mjs --catalog SIGNED_JSON --public-key PUBLIC_PEM --local-previews ABSOLUTE_OUTPUT_DIRECTORY`;

const MiB = 1024 * 1024;
const limits = { json: 2 * MiB, msh: 32 * MiB, sht: 2 * MiB, dds: 24 * MiB, webp: 3 * MiB, jpg: 4 * MiB };
const check = (ok, why) => { if (!ok) throw new Error(why); };
const nameOf = data => data.toString('latin1').split('\0', 1)[0].replaceAll('\\', '/').toLowerCase();
const matches = (path, key) => typeof path === 'string' && key && ('/' + path.toLowerCase()).endsWith('/' + key);

function fields(row, required, optional = []) {
  check(row && typeof row === 'object' && !Array.isArray(row) &&
    required.every(k => Object.hasOwn(row, k)) &&
    Object.keys(row).every(k => required.includes(k) || optional.includes(k)),
    'Expected ' + required.join(', ') + (optional.length ? ' with optional ' + optional.join(', ') : '') + '.');
}

function read(root, file, ext) {
  check(typeof file === 'string' && file.toLowerCase().endsWith('.' + ext) &&
    !/[\\:\p{Cc}\p{Cf}]/u.test(file) && file.split('/').every(part => part && !part.startsWith('.')),
    'Choose a relative .' + ext + ' path under the recipe directory.');
  const path = join(root, file);
  const before = lstatSync(path, { bigint: true });
  const problem = 'Choose a regular, unlinked file of at most ' + limits[ext] / MiB + ' MiB. Check ' + file;
  check(before.isFile() && before.nlink === 1n && before.size > 0n && before.size <= limits[ext] &&
    realpathSync.native(path) === path, problem);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const verify = () => {
      const now = fstatSync(fd, { bigint: true });
      check(['dev', 'ino', 'size', 'nlink', 'ctimeNs', 'mtimeNs'].every(k => now[k] === before[k]), problem);
    };
    verify();
    const bytes = Buffer.alloc(Number(before.size));
    for (let at = 0; at < bytes.length;) {
      const n = readSync(fd, bytes, at, bytes.length - at);
      check(n > 0, problem);
      at += n;
    }
    verify();
    return bytes;
  } finally { closeSync(fd); }
}

function iff(bytes, tag) {
  const { roots, nodes } = parseIff(bytes);
  check(roots.length === 1 && nodes[0].kind === 'form' && nodes[0].tag === tag, 'Expected a single ' + tag + ' form.');
  return nodes;
}

// meshParts deliberately skips unsupported sections during gameplay. Count
// every declared shader and primitive independently so a preview cannot lose
// a section or silently inherit a preceding section's shader.
function meshShaders(bytes) {
  const nodes = iff(bytes, 'MESH');
  const children = node => node.children.map(id => nodes[id]);
  const data = node => bytes.subarray(node.dataOffset, node.end);
  const [sps, extra] = nodes.filter(node => node.tag === 'SPS ');
  check(sps && !extra && sps.children.length === 1, 'Choose a mesh with one shader primitive set.');
  const [version] = children(sps);
  const [count, ...groups] = children(version);
  check(version.tag === '0001' && count?.tag === 'CNT ' && count.length === 4 &&
    groups.length && groups.length === data(count).readUInt32LE(), 'Expected a complete SPS 0001 mesh.');
  const shaders = [];
  for (const group of groups) {
    const [name, info, ...primitives] = children(group);
    check(name?.tag === 'NAME' && info?.tag === 'INFO' && info.length === 4 &&
      primitives.length && primitives.length === data(info).readUInt32LE(), 'Missing shader or primitive.');
    const key = nameOf(data(name));
    check(/^shader\/[a-z0-9_./ -]+\.sht$/.test(key), 'Choose an external shader for every part.');
    for (const primitive of primitives) {
      const [type, array, indices, ...rest] = children(primitive);
      // ShaderPrimitiveSetTemplate.cpp identifies indexed triangle lists as type 9.
      check(['0000', '0001'].includes(primitive.tag) && type?.tag === 'INFO' && type.length >= 6 &&
        data(type).readInt32LE() === 9 && data(type)[4] && array?.tag === 'VTXA' && indices?.tag === 'INDX' &&
        rest.every(node => node.tag === 'SIDX'), 'Choose complete indexed triangle lists only.');
      const [buffer] = children(array);
      check(array.children.length === 1 && ['0002', '0003'].includes(buffer.tag), 'Unsupported vertex format.');
      const [format, vertices] = children(buffer);
      check(buffer.children.length === 2 && format?.tag === 'INFO' && format.length === 8 &&
        vertices?.tag === 'DATA', 'Incomplete vertex data.');
      const flags = data(format).readUInt32LE(), size = data(format).readUInt32LE(4);
      const sets = (flags >>> 8) & 15;
      check((flags & 0x23) === 1 && sets && sets <= 8 && (flags >>> 12 & 3) === 1,
        'Each part needs positions and a 2D first UV set.');
      let stride = 12 + (flags & 4 ? 12 : 0) + (flags & 8 ? 4 : 0) + (flags & 16 ? 4 : 0);
      for (let i = 0; i < sets; i++) stride += 4 * (1 + (flags >>> (12 + 2 * i) & 3));
      check(size > 0 && size <= 65536 && size * stride === vertices.length, 'Incomplete vertex stream.');
      shaders.push(key);
    }
  }
  return shaders;
}

function checkMaterial(root, material, normal) {
  fields(material, ['shader', 'diffuse']);
  const bytes = read(root, material.shader, 'sht');
  iff(bytes, 'SSHT');
  const maps = new Map();
  let slot;
  chunks(bytes, (tag, data, parents, form) => {
    if (form && tag === 'TXM ') slot = undefined;
    if (form || !parents.includes('TXM ')) return;
    if (tag === 'DATA') slot = data.toString('latin1', 0, 4);
    if (tag === 'NAME') {
      check(slot && !maps.has(slot), 'Ambiguous texture binding in ' + material.shader);
      maps.set(slot, nameOf(data));
      slot = undefined;
    }
  });
  const diffuse = textureName(bytes);
  check(diffuse?.startsWith('texture/') && maps.get('NIAM') === diffuse && matches(material.diffuse, diffuse),
    'Select the MAIN texture for ' + material.shader + ' (' + (diffuse || 'missing') + ').');
  if (normal !== undefined) check(['LMRN', 'MRNC'].some(k =>
    maps.get(k)?.startsWith('texture/') && matches(normal, maps.get(k))),
    'Choose the normal map referenced by ' + material.shader + '.');
}

function subject(root, row, stem, save) {
  if (row?.kind === 'scene' || row?.kind === 'surface') {
    fields(row, ['kind', 'id', 'title', 'hd', 'original'], ['poster', 'note', 'frame', 'hdOffsetY']);
    const { id, title, kind, note, frame, hdOffsetY } = row;
    const ext = kind === 'scene' ? 'jpg' : 'webp';
    const original = save(stem + '-original.' + ext, read(root, row.original, ext));
    const hd = save(stem + '-hd.' + ext, read(root, row.hd, ext));
    const poster = row.poster === undefined ? hd : save(stem + '-poster.webp', read(root, row.poster, 'webp'));
    return { id: assertId(id), title, kind, original, hd, note, frame, hdOffsetY, poster };
  }
  fields(row, ['id', 'title', 'hd', 'original'], ['normal', 'poster', 'note', 'camera', 'zoom']);
  const { id, title, camera, note, zoom } = row;
  const result = { id: assertId(id), title, camera, note, zoom };
  let vertices = 0, triangles = 0, sections = 0, texels = 0;
  function texture(file, label, normal = false) {
    const bytes = read(root, file, 'dds');
    const { width, height } = readDDS(bytes);
    if (!normal) texels += width * height;
    check(texels <= 32 * MiB, 'Choose smaller diffuse textures for this pair.');
    return save(stem + '-' + label + '.dds', bytes);
  }
  for (const role of ['hd', 'original']) {
    const hd = role === 'hd';
    fields(row[role], ['mesh', 'materials']);
    const { mesh, materials } = row[role];
    check(Array.isArray(materials) && materials.length && materials.length <= 8,
      'Select one to eight shaders for each model.');
    const bytes = read(root, mesh, 'msh');
    const names = meshShaders(bytes);
    const slots = new Map();
    for (const name of new Set(names)) {
      const found = materials.map((m, i) => matches(m?.shader, name) ? i : -1).filter(i => i >= 0);
      check(found.length === 1, 'Declare exactly one material for ' + name + ' in ' + mesh + '.');
      slots.set(name, String(found[0]));
    }
    check(slots.size === materials.length && new Set(slots.values()).size === materials.length,
      'Select one distinct material per shader in ' + mesh + '.');
    const parts = meshParts(bytes, name => slots.get(name));
    check(parts.length === names.length && parts.every((part, i) => part.texture === slots.get(names[i])),
      'Some sections of ' + mesh + ' could not be converted.');
    for (const part of parts) {
      vertices += part.v.length / 32;
      triangles += part.i.length / 8;
      const stream = Buffer.from(part.v, 'base64');
      for (let i = 0; i < stream.length; i += 24)
        for (let k = 0; k < 5; k++) check(Math.abs(stream.readFloatLE(i + k * 4)) <= (k < 3 ? 1e7 : 65536),
          'Invalid position or UV in ' + mesh + '.');
    }
    check((sections += parts.length) <= 256 && vertices <= 300000 && triangles <= 500000,
      'Choose smaller levels of detail for this pair.');
    const geometry = Buffer.from(JSON.stringify(parts));
    check(geometry.length <= 5 * MiB, 'Choose a smaller mesh. Each converted mesh must fit in 5 MiB.');
    result[hd ? 'parts' : 'referenceParts'] = save(stem + '-' + role + '.json', geometry);
    const images = materials.map((m, i) => {
      checkMaterial(root, m, hd && i === 0 ? row.normal : undefined);
      return texture(m.diffuse, role + '-' + i);
    });
    if (hd) {
      result.hd = images[0];
      if (images.length > 1) result.layers = images.slice(1);
    } else result.originals = images;
  }
  if (row.normal !== undefined) result.normal = texture(row.normal, 'normal', true);
  if (row.poster !== undefined) result.poster = save(stem + '-poster.webp', read(root, row.poster, 'webp'));
  return result;
}

function destination(root, out) {
  const parent = realpathSync.native(dirname(resolve(out)));
  const dir = join(parent, basename(resolve(out)));
  for (let p = parent; ; p = dirname(p)) {
    check(!existsSync(join(p, '.git')) && p !== resolve(import.meta.dirname, '../..'),
      'Keep preview media outside source checkouts.');
    if (p === dirname(p)) break;
  }
  const rel = relative(root, dir);
  check(rel === '..' || rel.startsWith('..' + sep), 'Choose an output outside the recipe directory.');
  check(!existsSync(dir), 'Choose a new output directory.');
  return dir;
}

export function packPreview(recipe, out) {
  check(typeof process.getuid === 'function' && constants.O_NOFOLLOW, 'Use a POSIX filesystem for local media.');
  const root = realpathSync.native(dirname(resolve(recipe)));
  const dir = destination(root, out);
  const input = parseData(new TextDecoder('utf-8', { fatal: true }).decode(read(root, basename(recipe), 'json')));
  fields(input, ['schema', 'previews']);
  check(input.schema === 1 && Array.isArray(input.previews) && input.previews.length && input.previews.length <= 12,
    'Use schema 1 with one to twelve previews.');
  const files = new Map();
  let count = 0, remaining = 192 * MiB;
  function save(name, data) {
    check((remaining -= data.length) >= 0, 'Keep all preview media within 192 MiB.');
    files.set(name, data);
    return name;
  }
  const previews = input.previews.map(preview => {
    fields(preview, ['id', 'subjects'], ['inventory']);
    const { id, subjects, inventory } = preview;
    check(Array.isArray(subjects) && subjects.length && count + subjects.length <= 12,
      'Use at least one subject per preview and at most twelve in all.');
    return { id: assertId(id), inventory, subjects: subjects.map(row => {
      try { return subject(root, row, 'p' + ++count, save); }
      catch (error) { throw new Error(id + ', subject ' + count + ' — ' + error.message); }
    }) };
  });
  files.set('index.json', Buffer.from(JSON.stringify({ schema: 1, previews })));
  const created = [];
  mkdirSync(dir, { mode: 0o700 });
  try {
    for (const [name, bytes] of files) {
      const path = join(dir, name);
      const fd = openSync(path, 'wx', 0o600);
      created.push(path);
      try { writeFileSync(fd, bytes); }
      finally { closeSync(fd); }
    }
    files.clear();
    // Apply the same metadata and media validation as the host. The host
    // checks IDs again against its actual catalog at startup.
    readPreviews(dir, input);
    return dir;
  } catch (error) {
    for (const path of created.reverse()) unlinkSync(path);
    rmdirSync(dir);
    throw error;
  }
}

if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === import.meta.filename)) {
  try {
    const [command, ...args] = process.argv.slice(2);
    if (!command || command === '--help' || command === 'help') console.log(usage);
    else {
      const path = { type: 'string', multiple: true };
      const { values: { recipe, out } } = parseArgs({ args, options: { recipe: path, out: path } });
      check(command === 'pack' && recipe?.length === 1 && out?.length === 1 && recipe[0] && out[0], usage);
      const dir = packPreview(recipe[0], out[0]);
      console.log('Local preview ready. Start the JAFFM Outpost host with your matching catalog, public key and --local-previews directory.');
      console.log(dir);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
