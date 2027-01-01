// Validation of signed Outpost geography data. Match the Java geography readers.
// Product inventories, scene occupancy and actor checks stay on the server.
const limit = 100000000;
// The release resolver validates the actual owner and supplies its family
// with the original entry ID. Data-only bindings expose only approved fields.
const families = new Map();
for (const [type, features] of Object.entries({
  terrain: [218,463,466,476,477,478,496],
  instance: [465],
  atmosphere: [482,483,484,485],
  transit: [495,498],
  world: [480,500]
})) for (const n of features) families.set('M' + n, 'galaxy.' + type + '/1');

function insist(condition, message) {
  if (!condition) throw new Error(message);
}

function number(raw, lo, hi) {
  const n = Number(raw);
  insist(Number.isSafeInteger(n) && String(n) === raw && n >= lo && n <= hi,
    'Use an integer between ' + lo + ' and ' + hi + ' without leading zeroes.');
  return n;
}

function objectId(raw) {
  insist(/^[1-9][0-9]{0,18}$/.test(raw) && BigInt(raw) <= 9223372036854775807n,
    'Use a positive decimal network object ID in the signed 64-bit range.');
  return raw;
}

function label(name) {
  insist(typeof name === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(name), 'Expected a lowercase geography label up to 64 characters.');
  return name;
}

function scene(name) {
  insist(typeof name === 'string' && /^[a-z][a-z0-9_]{0,62}$/.test(name), 'Expected a lowercase scene up to 63 characters.');
  return name;
}

function digest(value) {
  insist(/^[a-f0-9]{64}$/.test(value), 'Use a lowercase SHA-256 digest of the reviewed bytes.');
}

function unique(set, key, subject) {
  insist(!set.has(key), 'Repeated ' + subject + '.');
  set.add(key);
}

const cm = x => number(x, -limit, limit);
const size = x => number(x, 1, limit);
const units = x => number(x, 0, 10000);
const slope = x => number(x, 0, 100000);
const ids = rows => new Set(rows.map(row => row.split(':')[0]));

class Reader {
  constructor(bytes) {
    insist(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= 96 * 1024 &&
      bytes.at(-1) === 10, 'Provide up to 96 KiB of LF-terminated geography records.');
    for (const b of bytes) insist(b === 10 || (b >= 32 && b <= 126), 'Use printable ASCII and LF only.');
    this.rows = new TextDecoder().decode(bytes.subarray(0, -1)).split('\n');
    this.index = 0;
    insist(this.rows.length <= 4096, 'Geography policies support at most 4096 rows.');
  }

  read(tag, count) {
    const line = this.rows[this.index++];
    insist(line && line.length <= 2048, 'Expected a ' + tag + ' record up to 2048 bytes.');
    const [key, ...fields] = line.split(' ');
    insist(key === tag && count <= 256 && fields.length === count && fields.every(Boolean),
      'Expected ' + tag + ' with ' + count + ' fields and single spaces.');
    return fields;
  }

  count(tag, min, max) {
    return number(this.read(tag, 1)[0], min, max);
  }
}

function grid(p) {
  const row = p.read('grid', 5);
  const west = cm(row[0]), south = cm(row[1]), pitch = number(row[2], 1, 1000000);
  const width = number(row[3], 1, 64), height = number(row[4], 1, 64);
  const east = west + width * pitch, north = south + height * pitch;
  insist(east <= limit && north <= limit, 'The patch exceeds scene coordinates.');
  const cells = width * height;
  const tiles = ids(p.values.geometry);
  const mask = new Uint8Array(cells);
  const bed = new Array((width + 1) * (height + 1));
  const count = p.count('tiles', 1, 256);
  insist(count === tiles.size, 'Provide every tile in the bound terrain revision.');
  for (let i = 0; i < count; i++) {
    const [id, x, z, w, h] = p.read('tile', 5);
    insist(tiles.delete(label(id)), 'Unknown or repeated terrain tile.');
    const col = number(x, 0, width - 1), line = number(z, 0, height - 1);
    const nx = number(w, 1, width - col), nz = number(h, 1, height - line);
    for (let j = 0; j <= nz; j++) {
      const heights = p.read('heights', nx + 1).map(cm);
      for (let k = 0; k <= nx; k++) {
        const v = col + k + (j + line) * (width + 1);
        insist(bed[v] === undefined || bed[v] === heights[k], 'Tile edge heights disagree.');
        bed[v] = heights[k];
        if (k < nx && j < nz) {
          const cell = col + k + (j + line) * width;
          insist(!mask[cell], 'Terrain tile cells overlap.');
          mask[cell] = 1;
        }
      }
    }
  }
  insist(!mask.includes(0), 'Every cell needs a terrain tile.');
  const cell = (x, z) => number(x, 0, width - 1) + number(z, 0, height - 1) * width;
  const inside = (x, z, r) => x - r >= west && z - r >= south && x + r < east && z + r < north;
  const walkable = (i, grade) => {
    const a = i + Math.floor(i / width), c = a + width + 1;
    const maximum = BigInt(pitch * grade) ** 2n / 1000000n;
    const square = delta => BigInt(delta) ** 2n;
    return square(bed[c + 1] - bed[c]) + square(bed[c] - bed[a]) <= maximum &&
      square(bed[a + 1] - bed[a]) + square(bed[c + 1] - bed[a + 1]) <= maximum;
  };
  return { west, south, pitch, width, height, cells, bed, cell, inside, walkable };
}

function connected(g, walk, start) {
  insist(walk[start], 'The starting cell must be accessible.');
  const reached = new Uint8Array(g.cells);
  const queue = [start];
  reached[start] = 1;
  function add(i) {
    if (walk[i] && !reached[i]) {
      reached[i] = 1;
      queue.push(i);
    }
  }
  for (const i of queue) {
    if (i % g.width > 0) add(i - 1);
    if (i % g.width + 1 < g.width) add(i + 1);
    add(i + g.width);
    add(i - g.width);
  }
  return reached;
}

function passages(p, g) {
  const grade = p.count('grade', 0, 100000);
  const routes = [];
  const walk = Array.from({length: g.cells}, (_, i) => g.walkable(i, grade));
  const n = p.count('passages', 1, 64);
  for (let i = 0; i < n; i++) {
    const [x,z,u,v] = p.read('pass', 4);
    const a = g.cell(x,z), b = g.cell(u,v);
    insist(a !== b && connected(g, walk, a)[b], 'The required passage is disconnected or empty.');
    routes.push([a,b]);
  }
  const blocked = p.count('walls', 0, g.cells), seen = new Set();
  for (let i = 0; i < blocked; i++) {
    const k = g.cell(...p.read('wall', 2));
    unique(seen, k, 'wall cell');
    insist(!walk[k], 'The required wall allows passage.');
  }
  return {walk, routes};
}

function flatten(a, b, c, d, points, depth) {
  const linear = (x, y, z) => x.reduce((sum, n, i) => sum + (3 * y[i] - 2 * n - z[i]) ** 2, 0) <= 9;
  if (linear(a,b,d) && linear(d,c,a)) {
    insist(points.length < 513 && (a[0] !== d[0] || a[2] !== d[2]),
      'The road degenerates or exceeds 512 chords.');
    points.push(d);
    return;
  }
  insist(depth < 12, 'The road needs a smaller reviewed patch.');
  const mid = (s,t) => s.map((v, i) => (v + t[i]) / 2);
  const ab = mid(a,b), bc = mid(b,c), cd = mid(c,d);
  const left = mid(ab,bc), right = mid(bc,cd), m = mid(left,right);
  flatten(a,ab,left,m,points,depth + 1);
  flatten(m,right,cd,d,points,depth + 1);
}

function route(p, road) {
  const g = grid(p);
  let radius = 0, grade = 100000;
  const travelers = new Set(), n = p.count('travelers', 1, 32);
  for (let i = 0; i < n; i++) {
    const [id, clearance, height, max] = p.read('traveler', 4);
    unique(travelers, label(id), 'traveler class');
    radius = Math.max(radius, size(clearance));
    size(height);
    grade = Math.min(grade, slope(max));
  }
  const blend = road ? p.count('blend', 1, limit) : 0;
  const count = p.count('points', road ? 4 : 2, 64);
  insist(!road || (count - 1) % 3 === 0, 'Use three controls per cubic after the first point.');
  const points = [], controls = [], reach = radius + blend + (road ? 1 : 0);
  for (let i = 0; i < count; i++) {
    const point = p.read('point', road ? 3 : 2).map(cm);
    if (!road) point.splice(1, 0, 0);
    insist(g.inside(point[0], point[2], reach), 'Include the entire corridor and both shoulders.');
    controls.push(point);
    if (!i || !road) {
      insist(!i || point[0] !== points[i-1][0] || point[2] !== points[i-1][2], 'Repeated corridor waypoint.');
      points.push(point);
    } else if (i % 3 === 0) flatten(...controls.slice(-4), points, 0);
  }
  function nearest(x, z) {
    let distance = Infinity, y = 0;
    for (let j = 1; j < points.length; j++) {
      const [a,b,c] = points[j - 1], [u,v,w] = points[j];
      const dx = u-a, dz = w-c;
      const t = Math.min(1, Math.max(0, ((x-a)*dx + (z-c)*dz)/(dx*dx + dz*dz)));
      const candidate = Math.hypot(x-a-t*dx, z-c-t*dz);
      if (candidate < distance) {
        distance = candidate;
        y = b + t*(v-b);
      }
    }
    return {distance, y};
  }
  if (road) {
    for (let k = 0; k < g.bed.length; k++) {
      const x = g.west + (k % (g.width+1))*g.pitch;
      const z = g.south + Math.floor(k/(g.width+1))*g.pitch;
      const {distance,y} = nearest(x,z);
      const t = Math.max(0, Math.min(1, (distance-radius-1)/blend));
      g.bed[k] = Math.round(y + (g.bed[k]-y)*(t*t*(3-2*t)));
    }
  } else {
    let previous = -1;
    for (const angle of p.read('yaw', p.count('orientations', 1, 64))) previous = number(angle, previous + 1, 359);
  }
  for (let i = 0; i < g.cells; i++) {
    const x = g.west + (i % g.width + 0.5)*g.pitch;
    const z = g.south + (Math.floor(i/g.width) + 0.5)*g.pitch;
    if (nearest(x,z).distance <= reach + Math.SQRT1_2*g.pitch)
      insist(g.walkable(i,grade), 'A corridor or shoulder exceeds a traveler slope limit.');
  }
}

function reached(initial, open, links) {
  const found = new Set(initial);
  for (const node of found) {
    for (const [a,b] of links) {
      if (node === a && open.has(b)) found.add(b);
      if (node === b && open.has(a)) found.add(a);
    }
  }
  return found;
}

function vault(p) {
  const [building, initial] = p.read('vault', 2);
  objectId(building);
  const rooms = new Map(), exits = new Set();
  const n = p.count('rooms', 2, 128);
  for (let i = 0; i < n; i++) {
    const [name, floor, mode] = p.read('floor', 3);
    insist(!rooms.has(label(name)) && (mode === 'exit' || mode === 'room'),
      'Use a distinct room name and mark it room or exit.');
    rooms.set(name, cm(floor));
    if (mode === 'exit') exits.add(name);
  }
  insist(exits.size && exits.size < n, 'Provide both a room and an independent dry exit.');
  const links = [], pairs = new Set(), m = p.count('doors', n - 1, 256);
  for (let i = 0; i < m; i++) {
    const [a,b] = p.read('door', 2);
    insist(rooms.has(a) && rooms.has(b) && a < b, 'Name two known rooms in ascending order.');
    unique(pairs, a + '/' + b, 'door');
    links.push([a,b]);
  }
  const levels = new Set(), count = p.count('levels', 2, 32);
  let prior = -Infinity;
  for (let i = 0; i < count; i++) {
    const [name,surface,depth] = p.read('level', 3);
    unique(levels, label(name), 'water level');
    const elevation = cm(surface), wade = number(depth, 0, limit);
    insist(elevation > prior, 'List levels from lowest to highest water line.');
    prior = elevation;
    const open = new Set();
    for (const [room, floor] of rooms) {
      if (exits.has(room)) insist(elevation <= floor, 'An exit would be submerged.');
      if (elevation - floor <= wade) open.add(room);
    }
    insist((i || open.size === rooms.size) && reached(exits, open, links).size === open.size,
      'The lowest level must open all rooms and every open room needs a dry exit.');
  }
  insist(levels.has(initial), 'Use a listed initial water level.');
}

function hive(p) {
  const [entry, exit] = p.read('hive', 2);
  const rooms = new Set(), n = p.count('rooms', 2, 64);
  for (let i = 0; i < n; i++) {
    const [name,hash] = p.read('room', 2);
    unique(rooms, label(name), 'room name');
    digest(hash);
  }
  insist(entry !== exit && rooms.has(entry) && rooms.has(exit), 'Identify distinct entry and extraction rooms.');
  const sockets = new Set(), links = [], count = p.count('links', n - 1, 256);
  for (let i = 0; i < count; i++) {
    const row = p.read('link', 12);
    const [a,s,profile,face,width,height,b,t,profileB,opposite,w,h] = row;
    insist(rooms.has(a) && rooms.has(b) && a !== b, 'Join two different approved rooms.');
    unique(sockets, a + '.' + label(s), 'socket');
    unique(sockets, b + '.' + label(t), 'socket');
    insist(label(profile) === profileB && size(width) === size(w) && size(height) === size(h) &&
      ['ns','sn','ew','we','ud','du'].includes(face + opposite),
      'Portal profiles and dimensions must agree and the two faces must oppose one another.');
    links.push([a,b]);
  }
  insist(reached([entry], rooms, links).size === n, 'The entry must reach every room and the exit.');
}

function water(p) {
  const [west,south,east,north] = p.read('water', 5).map(cm);
  const metres = x => Math.fround(Math.fround(x)/100);
  insist(metres(west) < metres(east) && metres(south) < metres(north), 'Water bounds must enclose native positions.');
  const movers = new Set(), count = p.count('movers', 1, 64);
  for (let i = 0; i < count; i++) {
    const [path, enter, leave] = p.read('mover', 3);
    insist(path.length <= 259 && /^object\/(?:[a-z0-9_]+\/)+[a-z0-9_]+\.iff$/.test(path),
      'Expected a native mover template.');
    unique(movers, path, 'mover template');
    number(leave, 0, size(enter)-1);
  }
}

function canopy(p) {
  grid(p);
  const [seed,density,radius,spacing,margin,grade,asset] = p.read('canopy', 7);
  label(seed);
  units(density);
  insist(size(spacing) >= 2*size(radius), 'Trunks would overlap at this spacing.');
  number(margin, 0, limit);
  slope(grade);
  insist(asset.length <= 259 && /^appearance\/(?:[a-z0-9_]+\/)*[a-z0-9_]+\.(?:apt|lod|msh|sat)$/.test(asset),
    'Select a supported native appearance.');
  const details = new Set();
  for (const name of p.read('lod', p.count('details', 1, 16)))
    unique(details, label(name), 'detail level');
}

// A threshold-only policy remains valid for an independently supplied provider.
// Offer the station only with a complete deployment manifest on a validated policy.
export function hasHabitatSurvey(text) {
  return typeof text === 'string' && /\nsurvey [a-z][a-z0-9_-]{0,63} (?:[1-9]|[1-5][0-9]|6[0-4])(?: [a-f0-9]{64}){5}\n$/.test(text);
}

function habitat(p) {
  const count = p.count('habitats', 1, 64);
  let last = '';
  for (let i = 0; i < count; i++) {
    const [name,lo,peak,hi,dry,ideal,wet] = p.read('habitat', 7);
    insist(label(name) > last, 'List unique habitat labels in ascending order.');
    last = name;
    insist(cm(lo) < cm(peak) && cm(peak) < cm(hi) && units(dry) < units(ideal) && units(ideal) < units(wet),
      'Both elevation and moisture require increasing low, peak and high values.');
  }
  if (p.index === p.rows.length) return;
  const [dataset, sites, ...pins] = p.read('survey', 7);
  label(dataset);
  insist(!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(dataset), 'Choose a portable dataset directory name.');
  number(sites, 1, 64);
  for (const pin of pins) digest(pin);
  insist(new Set(pins).size === pins.length, 'Supply the separate digest of each of the five installed survey tables.');
  insist(p.values.discovery === 'public' && p.values.objects?.length > 0 && p.values.spawns?.length > 0,
    'An in-world survey needs a public world with a marker template and an approved wildlife template.');
}

function clock(p) {
  const [region, epoch] = p.read('clock', 2);
  insist(p.values.regions.includes(label(region)) && number(epoch, 0, 2147483647000) % 1000 === 0,
    'Select a bound region and a whole-second phase start in UTC milliseconds.');
  return region;
}

function storm(p) {
  const region = clock(p);
  const [phase,inside,outside,intensity,lag,budget] = p.read('storm', 6);
  const override = p.values.overrides.find(text => text.startsWith(region + ':'));
  insist(ids(p.values.fronts).has(phase) && (!override || override === region + ':' + phase),
    'Bind the weather front to a phase that occurs in this region.');
  number(outside, number(inside, 0, limit-1) + 1, limit);
  number(intensity, 1, 10000);
  number(lag, 1000, 2147483647);
  number(budget, 0, limit);
  let prior = -1, first;
  const count = p.count('track', 2, 256);
  for (let i = 0; i < count; i++) {
    const [t,x,z] = p.read('knot', 3);
    const instant = number(t, prior + 1, p.values.dayLength);
    const key = cm(x) + '/' + cm(z);
    if (!i) {
      insist(instant === 0, 'Start the track at day offset zero.');
      first = key;
    }
    if (i === count-1)
      insist(instant === p.values.dayLength && first === key, 'Close the track at the starting coordinates after one day.');
    prior = instant;
  }
}

function lake(p) {
  const region = clock(p);
  insist(!ids(p.values.overrides).has(region), 'A permanent phase override prevents the seasonal crossing.');
  const [controller, x, z, sizeCm, w, h, level, clearance] = p.read('lake', 8);
  objectId(controller);
  const pitch = number(sizeCm, 1, 1000000), margin = number(clearance, 1, pitch);
  const west = cm(x), south = cm(z), east = west + pitch*number(w, 1, 32), north = south + pitch*number(h, 1, 32);
  cm(level);
  insist(east <= limit && north <= limit, 'The seasonal patch exceeds scene coordinates.');
  const phases = ids(p.values.calendar);
  for (const phase of p.read('phases', p.count('frozen', 1, phases.size-1)))
    insist(phases.delete(phase), 'Select distinct approved frozen phases and leave a thaw period.');
  let prior = '';
  const count = p.count('shores', 1, 32);
  for (let i = 0; i < count; i++) {
    const [name, a, b] = p.read('shore', 3);
    const u = cm(a), v = cm(b);
    insist(label(name) > prior && (u < west-margin || u >= east+margin || v < south-margin || v >= north+margin),
      'Order distinct shore names and place them beyond the lake clearance.');
    prior = name;
  }
}

function eclipse(p) {
  clock(p);
  for (const body of ['sun','moon']) {
    const [radius,angle,tilt,period] = p.read(body, body === 'sun' ? 3 : 4);
    number(radius, 1, 89999);
    number(angle, 0, 359999);
    number(tilt, -90000, 90000);
    if (period) insist(number(period, 1000, 2147483647000) % 1000 === 0, 'Use a whole-second orbital period.');
  }
  const [floor, day] = p.read('ambient', 2);
  number(day, number(floor, 1, 10000), 10000);
}

function market(p) {
  const region = clock(p);
  const [host, service] = p.read('market', 2);
  objectId(host);
  const active = p.values.consumers.find(pair => pair.startsWith(label(service) + ':'));
  const override = p.values.overrides.find(pair => pair.startsWith(region + ':'));
  insist(active && (!override || override.split(':')[1] === active.split(':')[1]),
    'The bound service must have an available phase in this region.');
}

function address(p, tag) {
  const [name, world, layer, marker, x, y, z, radius] = p.read(tag, 8);
  return {name: label(name), scene: scene(world), layer: label(layer), marker: objectId(marker),
    x: cm(x), y: cm(y), z: cm(z), radius: size(radius)};
}

function surfaces(p) {
  const sector = scene(p.read('sector', 1)[0]);
  const a = address(p, 'pad'), b = address(p, 'pad');
  insist(p.scene === a.scene && a.scene !== b.scene && a.name !== b.name && a.marker !== b.marker &&
    sector !== a.scene && sector !== b.scene, 'Identify two distinct surface ports and a shared orbital sector.');
}

function apart(a,b) {
  return Math.hypot(a.x-b.x, a.z-b.z) > a.radius + b.radius;
}

function lifts(p) {
  const stops = new Map(), markers = new Set();
  const n = p.count('stations', 2, 64);
  for (let i = 0; i < n; i++) {
    const stop = address(p, 'station');
    unique(markers, stop.marker, 'station marker');
    const [w,s,e,north] = p.read('bounds', 4).map(cm);
    insist(w <= stop.x && stop.x < e && s <= stop.z && stop.z < north,
      'Place the station inside its half-open region.');
    for (const other of stops.values()) {
      insist(other.layer !== stop.layer || w >= other.e || other.w >= e || s >= other.north || other.s >= north,
        'A position on this layer resolves to multiple stations.');
      insist(other.scene !== stop.scene || apart(other, stop), 'Station arrival areas overlap.');
    }
    insist(!stops.has(stop.name), 'Use unique lift station names.');
    stops.set(stop.name, {...stop, w, s, e, north});
  }
  insist([...stops.values()].some(stop => stop.scene === p.scene), 'Include the surface scene in the lift network.');
  const m = p.count('lifts', 1, 256), pairs = new Set(), covered = new Set();
  for (let i = 0; i < m; i++) {
    const [a,b] = p.read('lift', 2);
    const left = stops.get(a), right = stops.get(b);
    insist(left && right && left.scene !== right.scene && left.layer !== right.layer,
      'Each lift must join known stations in two different scene layers.');
    unique(pairs, [a,b].sort().join('/'), 'lift pair');
    covered.add(a);
    covered.add(b);
  }
  insist(covered.size === n, 'Every lift station needs a return route.');
}

function parcels(p) {
  const g = grid(p), {walk, routes} = passages(p, g);
  const [name] = p.read('road', 1);
  const access = p.values.access.find(entry => entry.startsWith(name + ':'));
  insist(access, 'Select a road from the bound terrain access points.');
  const [,x,z] = access.split(':').map(Number);
  insist(g.inside(x,z,0), 'The named road must land inside the reconstruction patch.');
  const start = Math.floor((x-g.west)/g.pitch) + Math.floor((z-g.south)/g.pitch)*g.width;
  const before = new Set(), after = new Set(), names = new Set(), buildings = new Set();
  const doors = [], n = p.count('parcels', 1, 256);
  function mark(cells, col, row, width, height, door) {
    const x = number(col, 0, g.width - width), z = number(row, 0, g.height - height);
    const u = door % g.width, v = Math.floor(door / g.width);
    const gap = Math.max(0, x-u, u-x-width+1) + Math.max(0, z-v, v-z-height+1);
    insist(gap === 1, 'A house return must open immediately outside a footprint edge.');
    for (let j = z; j < z + height; j++)
      for (let i = x; i < x + width; i++) unique(cells, i + j*g.width, 'occupied cell');
  }
  for (let i = 0; i < n; i++) {
    const [key, house, owner, w, h, oldX, oldZ, x, z, a, b, u, v] = p.read('parcel', 13);
    unique(names, label(key), 'parcel');
    unique(buildings, objectId(house), 'home');
    objectId(owner);
    const width = number(w, 1, g.width), height = number(h, 1, g.height);
    const oldDoor = g.cell(a,b), newDoor = g.cell(u,v);
    mark(before, oldX, oldZ, width, height, oldDoor);
    mark(after, x, z, width, height, newDoor);
    doors.push([oldDoor, newDoor]);
  }
  for (const i of after) {
    insist(walk[i], 'A replacement footprint crosses unwalkable terrain.');
    walk[i] = false;
  }
  for (const [a,b] of routes)
    insist(connected(g,walk,a)[b], 'A replacement parcel closes a protected route.');
  const road = connected(g,walk,start);
  for (const [a,b] of doors) insist(!before.has(a) && road[b],
    'The previous doorway is obstructed or the new return has no route to the road.');
}

function planet(p) {
  p.read('products', 3).forEach(digest);
  const home = address(p, 'origin');
  const [sector,x,y,z,radius] = p.read('orbit', 5);
  scene(sector);
  [x,y,z].forEach(cm);
  size(radius);
  insist(home.scene !== p.scene && sector !== home.scene && sector !== p.scene,
    'Select distinct scenes for the safe return, orbit and new surface.');
  const markers = new Set([home.marker]), access = new Set(p.values.access), stops = [];
  const n = p.count('visits', 1, 64);
  insist(n === access.size, 'Include all access points on the survey.');
  for (let i = 0; i < n; i++) {
    const stop = address(p, 'visit');
    unique(markers, stop.marker, 'planetary beacon');
    insist(stop.scene === p.scene && access.delete([stop.name,stop.x,stop.z].join(':')),
      'Use the exact name and coordinates of a different published access point.');
    insist(stops.every(other => apart(other,stop)), 'Planetary visit areas overlap.');
    stops.push(stop);
  }
}

const readFeature = {
  M218: p => route(p, false), M463: vault, M465: hive, M466: p => route(p, true),
  M476: p => passages(p, grid(p)), M477: water, M478: canopy, M480: habitat,
  M482: storm, M483: lake, M484: eclipse, M485: market,
  M495: surfaces, M496: parcels, M498: lifts, M500: planet
};

/** Resolve the same exact binding, scene, record order, limits and geometry
 * used by the Java hooks before signing or assembling any native deployment. */
export function checkGeography(feature, bytes, binding) {
  let p;
  try {
    insist(families.has(feature) && binding?.capability === families.get(feature)
        && typeof binding.id === 'string' && /^[a-z][a-z0-9_.-]*$/.test(binding.id)
        && binding.values && typeof binding.values === 'object' && !Array.isArray(binding.values),
      'Select a reviewed entry in the correct geography family.');
    p = new Reader(bytes);
    const [key, owner, world] = p.read('outpost-geography/1', 3);
    insist(key === feature && owner === binding.id, 'The file header must name this feature and exact bound entry.');
    p.scene = scene(world);
    p.values = binding.values;
    if (['galaxy.terrain/1','galaxy.world/1','galaxy.atmosphere/1'].includes(binding.capability))
      insist(p.scene === scene(p.values.world), 'The policy belongs to another world.');
    readFeature[feature](p);
    insist(p.index === p.rows.length, 'Remove unexpected trailing records.');
    return true;
  } catch (error) {
    const at = p ? ' after reading row ' + p.index : '';
    throw new Error('Geography ' + feature + at + '. ' + error.message);
  }
}
