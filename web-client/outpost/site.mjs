import { readFile } from 'node:fs/promises';
import { extname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = new URL('../public/outpost/', import.meta.url);
const names = new Map();
const types = {
  '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.md': 'text/plain',
};

function allow(directory, files) {
  for (const name of files.split(' ')) {
    const path = directory + name;
    names.set('/outpost/' + path, new URL(path, site));
  }
}
allow('', 'mark.svg index.html index.mjs style.css client.mjs model.mjs parse.mjs updates.mjs resolve.mjs github.mjs icons.mjs');
allow('adapters/', 'index.mjs presentation.mjs resources.mjs');
allow('operations/', 'contracts.mjs extension-hosts.mjs release.mjs desk.mjs fields.mjs world.mjs items.mjs systems.mjs table.mjs decoration-items.mjs');
allow('ui/', 'adapter-editor.mjs adapter-editor.css definitions-editor.mjs definitions-editor.css release-editor.mjs release-editor.css decoration-editor.mjs decoration-editor.css');
allow('ui/', 'interfaces.mjs interfaces.css extension-editor.mjs extension-editor.css typography.mjs typography.css accent.mjs accent.css');
allow('operations/', 'extensions.mjs extensions/scalar-form.mjs extensions/geography/form.mjs');
for (const lane of ['ledger','geography','motion','personal','social'])
  allow('operations/extensions/'+lane+'/', 'configuration.mjs');
allow('ui/', 'registries.mjs registries.css browser-shelf.mjs view-link.mjs captures.mjs captures.css map-inspector.mjs map-inspector.css ship-repaint.mjs ship-repaint.css');
allow('ui/', 'catalog.mjs catalog.css preview.mjs comparison.mjs preview.css mesh-view.mjs ship.mjs ship-render.mjs ship-input.mjs ship.css cabin-floor.mjs collections.mjs collections.css compose.mjs compose.css library.mjs library.css palette.mjs palette.css share.mjs share.css updates.mjs studio.mjs studio.css guides.mjs guides.css community.mjs community.css galaxy.mjs galaxy.css hud.mjs hud.css');
allow('tools/', 'painting.mjs painting.css painting-format.mjs dds.mjs texture.mjs texture.css iff-format.mjs iff.mjs iff.css table.mjs table-format.mjs table.css stf.mjs stf-format.mjs stf.css tre.mjs tre-format.mjs tre.css');
allow('resources/', 'colors.json ice.json kit-index.json interfaces.json');
for (const id of ['dusk','amber','ice','glacier','orbit','canopy','copper','dock']) allow('art/', id + '.svg');
for (const id of ['common','pack-items','pack','content','manifest','delivery','client','palette','accent','hud','typography','adapters','definitions','extensions','painting','project','collection','profile','catalog','collection-file','setup'])
  allow('schemas/', id + '.schema.json');
for (const title of [
  'Accents','Client-adapters','Resource-settings','Table-api','Definitions','Release-editor','Extensions','Personal','Ledger','Motion','Geography','Social','Required-assets','Operations','World-api','Travel-api','Items-api','Systems-api',
  'Appearance','Content','Packs','Decoration-editor','Pack-release','Interface-browser','Review-set','Surface','Typography',
  'Hosting','Interfaces','Toolbox','Textures','Paintings','Previews','Archives','IFF','Strings','Datatables','Getting-started','Community','Galaxy-files','Verified-files','Registries']) {
  names.set('/outpost/guides/' + title + '.md', new URL('../../docs/outpost/' + title + '.md', site));
}
names.set('/outpost/', new URL('index.html', site));
names.set('/dds.js', new URL('../dds.js', site));

// The portable client uses the same allowlist as the gateway. The shared
// DDS reader already travels with the rest of the Web Client.
export function outpostSiteFiles() {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const files = new Set();
  for (const [route, url] of names) {
    if (route.startsWith('/outpost/'))
      files.add(relative(root, fileURLToPath(url)).split(sep).join('/'));
  }
  return [...files].sort();
}

export async function serveSite(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const path = req.url.split('?', 1)[0];
  if (path === '/outpost') {
    res.writeHead(308, { Location: '/outpost/' });
    res.end();
    return true;
  }
  const file = names.get(path);
  if (!file) return false;
  const bytes = await readFile(file);
  res.writeHead(200, {
    'Content-Type': types[extname(file.pathname)] + '; charset=utf-8',
    'Content-Length': bytes.length,
    'Cache-Control': 'no-cache',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://api.github.com; worker-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(req.method === 'HEAD' ? undefined : bytes);
  return true;
}
