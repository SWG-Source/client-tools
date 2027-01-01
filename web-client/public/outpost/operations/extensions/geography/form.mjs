// Forms for the private operator editor. Keep the signed byte representation
// separate from the display model. Runtime values never appear as defaults.
// Both concrete operations and data-only entries arrive with the reviewed
// family and the exact identity used in the signed header.
const families = {
  M218: 'terrain', M463: 'terrain', M465: 'instance', M466: 'terrain',
  M476: 'terrain', M477: 'terrain', M478: 'terrain', M480: 'world',
  M482: 'atmosphere', M483: 'atmosphere', M484: 'atmosphere', M485: 'atmosphere',
  M495: 'transit', M496: 'terrain', M498: 'transit', M500: 'world'
};
const opposite = new Map([['n','s'],['s','n'],['w','e'],['e','w'],['u','d'],['d','u']]);
const extent = 100000000;
const validScene = value => typeof value === 'string' && /^[a-z][a-z0-9_]{0,62}$/.test(value);
const validName = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(value);
const integer = (value, min, max) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && String(n) === value && n >= min && n <= max;
};

function requireValue(ok, message) {
  if (!ok) throw new Error(message);
}

function column(name, label, help, accepts, many = false) {
  return {name, label, help, accepts, many};
}

function numeric(name, label, min, max, hint = '') {
  const range = (min === 0 ? 'Use 0' : 'Use ' + min) + ' through ' + max + ' as whole numbers.';
  return column(name, label, hint ? hint + ' ' + range : range, value => integer(value, min, max));
}

const cm = (name, label, hint) => numeric(name, label + ' (cm)', -extent, extent, hint);
const size = (name, label, hint) => numeric(name, label + ' (cm)', 1, extent, hint);
const grade = () => numeric('grade', 'Maximum grade', 0, 100000,
  'Rise per thousand horizontal units across either triangular face.');
const bp = (name, label, min = 0) => numeric(name, label + ' (basis points)', min, 10000, '10,000 is 100 percent.');
const key = (name, label, hint = 'Use the exact reviewed name.') =>
  column(name, label, hint + ' Start with a lowercase letter and use up to 64 letters, digits, underscores or hyphens.', validName);
const scene = (label, hint) => column('scene', label, hint +
  ' Use the native scene name with lowercase letters, digits or underscores.', validScene);
const objectId = (name, label, hint) => column(name, label, hint +
  ' Copy the positive decimal network ID exactly.', value => /^[1-9][0-9]{0,18}$/.test(value) &&
    BigInt(value) <= 9223372036854775807n);
const hash = (name, label, hint) => column(name, label, hint +
  ' Use the lowercase 64-character SHA-256 digest of the exact reviewed bytes.', value => /^[0-9a-f]{64}$/.test(value));
const x = () => cm('x', 'East coordinate');
const z = () => cm('z', 'North coordinate');
const y = () => cm('y', 'Elevation');
const col = (name = 'col', label = 'Column') => numeric(name, label, 0, 63, 'Count east from zero.');
const row = (name = 'row', label = 'Row') => numeric(name, label, 0, 63, 'Count north from zero.');
const width = () => numeric('width', 'Width in cells', 1, 64);
const height = () => numeric('height', 'Height in cells', 1, 64);
const words = (name, label, choices, hint) => {
  const options = choices.length <= 8 ? ' Choose from ' + choices.join(', ') + '.' :
    ' Choose one of the ' + choices.length + ' values in the bound entry.';
  return column(name, label, hint + options, value => choices.includes(value));
};
const bounds = () => [cm('west','West edge'), cm('south','South edge'), cm('east','East edge'), cm('north','North edge')];
const parts = rows => rows.map(value => value.split(':')[0]);
const only = options => options.length === 1 ? options[0] : '';
const fieldsForPort = () => [
  key('name','Landing name','Use the approved name for this stop.'),
  scene('Surface scene','Read the scene at this marker.'),
  key('layer','Layer','Use the layer from the landing survey.'),
  objectId('marker','Marker ID','Use the persistent exterior landing beacon.'),
  x(), cm('y','Dry ground elevation','Use the surveyed native terrain height.'), z(),
  size('radius','Arrival radius','Both the traveler and marker must lie within this distance.')
];

function source(text) {
  requireValue(typeof text === 'string', 'A geography policy must be text.');
  if (!text) return null;
  requireValue(text.length <= 96 * 1024 && text.endsWith('\n') && !/[^\x20-\x7e\n]/.test(text),
    'Use printable ASCII with LF line endings and a final LF, up to 96 KiB.');
  const lines = text.slice(0, -1).split('\n');
  requireValue(lines.length <= 4096, 'The geography policy has more than 4,096 lines.');
  let index = 0;
  function read(tag, n) {
    const line = lines[index++];
    requireValue(line && line.length <= 2048, 'Missing or oversized ' + tag + ' at line ' + index + '.');
    const [key, ...values] = line.split(' ');
    requireValue(key === tag && values.length === n && values.every(Boolean),
      'Line ' + index + ' must be ' + tag + ' with ' + n + ' values and single spaces.');
    return values;
  }
  function count(tag, min, max) {
    const [value] = read(tag, 1);
    requireValue(integer(value, min, max), 'Check the ' + tag + ' count at line ' + index + '.');
    return Number(value);
  }
  return {
    read, count,
    more() { return index < lines.length; },
    end() { requireValue(index === lines.length, 'Unexpected policy row at line ' + (index + 1) + '.'); }
  };
}

// Every generated record has a fixed tag. A single value cannot inject extra
// columns. Only elevation rows contain several space-separated integer samples.
function editor(input) {
  const blocks = [], schema = [];
  function add(key, label, help, fields, rows, min, max, write, repeat = true) {
    requireValue(!schema.some(s => s.key === key), 'Repeated geography block ' + label + '.');
    const clean = rows.map(row => fields.map((f, i) => row[i] ?? ''));
    blocks.push({key, label, help, repeat, fields: fields.map(({name,label,help}) => ({name,label,help})), rows: clean});
    schema.push({key, label, fields, min, max, write});
  }

  function fixed(tag, label, help, fields, initial = [], options = {}) {
    const data = input ? input.read(tag, fields.length) : initial;
    add(options.key || tag, label, help, fields, [data], 1, 1, rows => [[tag, ...rows[0]]], false);
  }

  function repeated(countTag, tag, label, help, fields, min, max, options = {}) {
    const count = input ? input.count(countTag, min, max) : min;
    const read = options.read || (() => input.read(tag, fields.length));
    const write = options.write || (row => [[tag, ...row]]);
    const rows = input ? Array.from({length: count}, () => read()) :
      (options.initial || Array.from({length: min}, () => []));
    add(countTag, label, help, fields, rows, min, max, values => [
      [countTag, String(values.length)], ...values.flatMap(row => write(row))
    ]);
  }

  function series(countTag, tag, label, help, field, max) {
    const rows = input ? input.read(tag, input.count(countTag, 1, max)).map(name => [name]) : [['']];
    add(countTag, label, help, [field], rows, 1, max, values => [
      [countTag, String(values.length)], [tag, ...values.map(row => row[0])]
    ]);
  }

  function compose(edited, prefix, world) {
    requireValue(Array.isArray(edited) && edited.length === schema.length, 'Restore all geography sections before saving.');
    const values = new Map();
    for (let i = 0; i < schema.length; i++) {
      const spec = schema[i], block = edited[i];
      requireValue(block?.key === spec.key && Array.isArray(block.rows), 'Restore the section for ' + spec.label + '.');
      requireValue(block.rows.length >= spec.min && block.rows.length <= spec.max,
        spec.label + ' needs ' + (spec.min === spec.max ? spec.min : spec.min + ' to ' + spec.max) + ' rows.');
      for (let j = 0; j < block.rows.length; j++) {
        const row = block.rows[j];
        const where = spec.label + (spec.max === 1 ? '' : ', row ' + (j + 1)) + '. ';
        requireValue(Array.isArray(row) && row.length === spec.fields.length, where + 'Restore the expected columns.');
        for (let k = 0; k < spec.fields.length; k++) {
          const value = row[k], field = spec.fields[k];
          requireValue(typeof value === 'string' && value.length, where + 'Enter ' + field.label + '.');
          requireValue(value.length <= 2048 && (field.many ? /^[\x20-\x7e]+$/ : /^[\x21-\x7e]+$/).test(value)
            && field.accepts(value), where + 'Check ' + field.label + '. ' + field.help);
        }
      }
      values.set(spec.key, block.rows);
    }
    const lines = [prefix + ' ' + world(values)];
    let size = lines[0].length + 1;
    for (const spec of schema) {
      for (const record of spec.write(values.get(spec.key), values)) {
        const line = record.join(' ');
        requireValue(line.length <= 2048, spec.label + ' has a line over 2,048 bytes.');
        lines.push(line);
        size += line.length + 1;
        requireValue(size <= 96 * 1024 && lines.length <= 4096, 'Split this policy into smaller reviewed releases.');
      }
    }
    return lines.join('\n') + '\n';
  }
  return {input, blocks, add, fixed, repeated, series, compose};
}

function lattice(form, values) {
  const {input, fixed, add} = form;
  fixed('grid','Terrain extent','Use one matching lattice for visual terrain, collision and navigation. Columns run east and rows run north.',
    [cm('west','West edge'),cm('south','South edge'),numeric('pitch','Cell spacing (cm)',1,1000000),width(),height()]);
  const names = parts(values.geometry);
  requireValue(names.length >= 1 && names.length <= 256 && names.every(validName),
    'Bind the approved terrain tiles first.');
  const remaining = new Set(names);
  if (input) input.count('tiles', names.length, names.length);
  for (let i = 0; i < names.length; i++) {
    const tile = input ? input.read('tile', 5) : [names[i]];
    const [name, a, b, w, h] = tile;
    requireValue(remaining.delete(name), 'Every grid tile must match one distinct bound geometry resource.');
    const key = 'tile-' + i;
    const one = names.length === 1;
    const data = input ? [a,b,w,h] : [one ? '0' : '', one ? '0' : '', '', ''];
    add(key, 'Tile ' + name, 'Place this approved tile in the grid. Adjacent tiles share all elevations along their common edge.',
      [col(),row(),width(),height()], [data], 1, 1, rows => [
        ...(i ? [] : [['tiles', String(names.length)]]), ['tile', name, ...rows[0]]
      ], false);
    if (input) requireValue(integer(w,1,64) && integer(h,1,64), 'Check the dimensions of tile ' + name + '.');
    const elevations = input ? Array.from({length:Number(h)+1}, () => [input.read('heights', Number(w)+1).join(' ')]) :
      [[''],['']];
    const samples = column('elevations','Vertex heights (cm)',
      'Enter one signed whole elevation per vertex, west to east, separated by single spaces.',
      v => v.split(' ').every(token => integer(token, -extent, extent)), true);
    add('heights-' + i, 'Elevations for ' + name,
      'Begin at the south edge. Use one more row than the tile height and one more value per row than the tile width.',
      [samples], elevations, 2, 65, (rows, data) => {
        const [, , w, h] = data.get(key)[0];
        requireValue(rows.length === Number(h) + 1, 'Tile ' + name + ' needs ' + (Number(h) + 1) + ' elevation rows.');
        return rows.map(([line], j) => {
          const values = line.split(' ');
          requireValue(values.length === Number(w) + 1, 'Tile ' + name + ', row ' + (j + 1) +
            ' needs ' + (Number(w) + 1) + ' vertex heights.');
          return ['heights', ...values];
        });
      });
  }
}

function protectedRoutes(form) {
  form.fixed('grade','Walkable terrain','Use the approved slope limit for travelers and companions.',[grade()]);
  form.repeated('passages','pass','Required passages',
    'Name the two ends of each required walking route in grid cells. Connectivity is checked across seams.',
    [col('fromCol','Start column'),row('fromRow','Start row'),col('toCol','End column'),row('toRow','End row')],1,64);
  form.repeated('walls','wall','Impassable faces',
    'Add each cell that must remain blocked. Leave the list empty when no wall needs to be protected.',
    [col(),row()],0,4096);
}

function travelRoute(form, road) {
  form.repeated('travelers','traveler','Travelers',
    'Include every supported class. The widest radius, tallest clearance and strictest slope apply throughout.',
    [key('traveler','Traveler class'),size('radius','Clear radius','Measure the widest swept turn.'),
      size('headroom','Headroom','Use the required vertical clearance.'),grade()],1,32);
  if (road) form.fixed('blend','Road shoulders','Allow the bed to blend back into the terrain outside the protected width.',
    [size('blend','Shoulder width')]);
  form.repeated('points','point',road ? 'Road controls' : 'Corridor waypoints',
    road ? 'Begin with one point, then add three controls per cubic segment in travel order.' :
      'Follow the route in walking order, including the bends near buildings.',
    road ? [x(),y(),z()] : [x(),z()],road ? 4 : 2,64);
  if (!road) form.series('orientations','yaw','Permitted rotations',
    'Include every allowed structure orientation once in ascending order.',
    numeric('angle','Yaw in degrees',0,359),64);
}

function vault(form) {
  form.fixed('vault','Archive building','Use its persistent controller and the water level already installed.',
    [objectId('building','Building ID','Use the surveyed building itself.'),key('initial','Initial water level','Use one of the level names below.')]);
  form.repeated('rooms','floor','Galleries and exits',
    'List every native cell in survey order. All designated exits must remain dry at every water level.',
    [key('cell','Cell name','Use an exact native cell name.'),cm('floor','Floor height','Measure in the building frame.'),
      words('use','Cell use',['room','exit'],'Mark at least one of each.')],2,128);
  form.repeated('doors','door','Passages between cells',
    'Use one row per surveyed door. Put the two cell names in ascending order and avoid duplicate pairs.',
    [key('first','First cell'),key('second','Second cell')],1,256);
  form.repeated('levels','level','Water levels',
    'Order levels from low to high. At the lowest level all rooms must be accessible. Every open room needs a route to a dry exit.',
    [key('name','Level name'),cm('level','Waterline','Use the same frame as the floors.'),
      numeric('wade','Wading depth (cm)',0,extent,'The greatest depth that stays accessible.')],2,32);
}

function hive(form) {
  form.fixed('hive','Expedition endpoints','Use two different approved rooms.',
    [key('entry','Entry room'),key('exit','Extraction room')]);
  form.repeated('rooms','room','Room descriptors',
    'Keep the exact installed room descriptors available until the active instance closes.',
    [key('cell','Room name'),hash('digest','Descriptor digest','Hash this room’s native descriptor.')],2,64);
  form.repeated('links','link','Compatible portals',
    'Connect all rooms. A socket belongs to one link. Both endpoints share the dimensions and profile and face in opposite directions.',
    [key('a','Room A'),key('socketA','Socket in A'),key('b','Room B'),key('socketB','Socket in B'),
      key('profile','Socket profile'),words('facing','Face from A',['n','s','e','w','u','d'],
        'Use the initial for north, south, east, west, up or down. The opposite face is filled automatically.'),
      size('width','Clear width'),size('height','Clear height')],1,256,{
      read() {
        const [a,sa,kind,face,w,h,b,sb,other,back,width,height] = form.input.read('link',12);
        requireValue(kind === other && w === width && h === height && opposite.get(face) === back,
          'A hive portal has incompatible profiles, dimensions or facing directions.');
        return [a,sa,b,sb,kind,face,w,h];
      },
      write([a,sa,kindB,sb,kind,face,w,h]) {
        return [['link',a,sa,kind,face,w,h,kindB,sb,kind,opposite.get(face),w,h]];
      }
    });
}

function ford(form) {
  form.fixed('water','Surveyed crossing','Measure the review area and surface in the same world coordinates.',
    [...bounds(), cm('surface','Water surface')]);
  form.repeated('movers','mover','Swimming thresholds',
    'Enter swimming at the higher depth and leave at the lower depth. The native movement service supplies the current state.',
    [column('template','Traveler template','Copy the exact lowercase object path ending in .iff from native game data.',
      t => t.length <= 259 && /^object\/(?:[a-z0-9_]+\/)+[a-z0-9_]+\.iff$/.test(t)),
      size('enter','Enter depth'),numeric('leave','Leave depth (cm)',0,extent-1,'Must be less than the enter depth.')],1,64);
}

function trees(form) {
  form.fixed('canopy','Tree placement',
    'Each accepted tree must have the same owner, position and blocking radius across every detail level.',
    [key('seed','Stable scatter seed','Keep this reviewed label unchanged to preserve the distribution.'),
      bp('density','Candidate density'),size('radius','Trunk radius'),
      size('spacing','Minimum center spacing','Allow at least two trunk radii.'),
      numeric('margin','Extra trail clearance (cm)',0,extent),grade(),
      column('appearance','Root appearance','Copy the installed appearance path ending in .apt, .lod, .msh or .sat.',
        v => v.length <= 259 && /^appearance\/(?:[a-z0-9_]+\/)*[a-z0-9_]+\.(?:apt|lod|msh|sat)$/.test(v))]);
  form.series('details','lod','Visual detail levels','List each installed level exactly once.',
    key('lod','Detail level','Use the name read by the native renderer.'),16);
}

function habitats(form) {
  form.repeated('habitats','habitat','Habitat ranges',
    'Use ascending habitat names to break ties. Both elevation and moisture must rise from low through ideal to high.',
    [key('name','Habitat name'),cm('low','Low elevation'),cm('peak','Ideal elevation'),cm('high','High elevation'),
      bp('dry','Dry limit'),bp('ideal','Ideal moisture'),bp('wet','Wet limit')],1,64);
  const source = form.input?.more() ? [form.input.read('survey',7)] : [];
  form.add('survey','Live survey stations',
    'Add one row to enable in-game surveys on a public world. Use the five reviewed table digests for this revision. Leave this section empty for a separate provider.',
    [key('dataset','Survey directory','Use the immutable deployment directory under datatables/outpost/habitat.'),
      numeric('sites','Station count',1,64,'Each table must list the same sites in ascending object ID order.'),
      hash('moisture','Moisture survey','Pin the measured moisture at each station.'),
      hash('material','Surface materials','Pin the terrain surface assignments.'),
      hash('vegetation','Vegetation','Pin the collidable flora assignments.'),
      hash('spawns','Wildlife','Pin the active spawn region and creature assignments.'),
      hash('resources','Resources','Pin the resource classes and concentration bands.')],
    source,0,1,rows => rows.map(row=>['survey',...row]));
}

function clock(form, values) {
  form.fixed('clock','Regional clock','Use the same approved phase-zero time as the other services in this region.',
    [words('region','Weather region',values.regions,'Read the bound region name.'),
      column('epoch','Phase zero (UTC milliseconds)',
        'Use the agreed Unix time in milliseconds, on a whole second, through 2147483647000.',
        n => integer(n,0,2147483647000) && Number(n)%1000 === 0)],[only(values.regions),'']);
}

function storm(form, values) {
  const phases = parts(values.fronts);
  requireValue(phases.length, 'Bind at least one named weather front before configuring a storm.');
  form.fixed('storm','Storm boundary','The server pauses exposure until the player receives the current front within both uncertainty limits.',
    [words('phase','Storm phase',phases,'Choose a phase with a weather front.'),
      numeric('inner','Full intensity radius (cm)',0,extent-1),size('outer','Outer radius','Must exceed the inner radius.'),
      bp('intensity','Peak intensity',1),numeric('lag','Maximum acknowledgment age (ms)',1000,2147483647,
        'Include one second of server clock uncertainty.'),
      numeric('error','Maximum position error (cm)',0,extent,'Use the approved bound for storm edge drift.')],
    [only(phases)]);
  form.repeated('track','knot','Storm path',
    'Follow the front over one day. Start at zero, use increasing times, then close the path at the original position after ' +
      values.dayLength + ' ms.',
    [numeric('offset','Day offset (ms)',0,values.dayLength),x(),z()],2,256,
    {initial:[['0'],[String(values.dayLength)]]});
}

function lake(form, values) {
  const phases = parts(values.calendar);
  requireValue(phases.length >= 2, 'Bind both a frozen phase and a thaw phase to the calendar.');
  form.fixed('lake','Seasonal ice survey','Use the entire affected lake and the controller responsible for changing collision.',
    [objectId('controller','Controller ID','Use the installed lake controller.'),
      cm('west','West edge'),cm('south','South edge'),numeric('pitch','Cell spacing (cm)',1,1000000),
      numeric('width','Columns',1,32),numeric('height','Rows',1,32),
      cm('level','Waterline'),size('margin','Shore clearance','Use up to one cell of clearance around the lake.')]);
  form.series('frozen','phases','Frozen seasons','Leave at least one scheduled phase available for thaw.',
    words('phase','Frozen phase',phases,'Choose a distinct calendar phase.'),phases.length-1);
  form.repeated('shores','shore','Safe shore points',
    'List surveyed dry returns beyond the lake and margin. Put names in ascending order to resolve equal distances.',
    [key('name','Shore name'),x(),z()],1,32);
}

function eclipse(form) {
  for (const name of ['sun','moon']) {
    const fields = [numeric('radius','Angular radius',1,89999),numeric('phase','Starting angle',0,359999),
      numeric('tilt','Orbital tilt',-90000,90000)];
    if (name === 'moon') fields.push(column('period','Orbital period (ms)',
      'Use whole seconds expressed in milliseconds from 1000 through 2147483647000.',
      raw => integer(raw,1000,2147483647000) && Number(raw)%1000 === 0));
    form.fixed(name, name === 'sun' ? 'Sun' : 'Moon',
      'Use thousandths of a degree. Measure the starting angle at the approved phase zero.',fields);
  }
  form.fixed('ambient','Readable lighting','The minimum must remain positive even in total coverage. Daylight must meet or exceed that floor.',
    [bp('floor','Minimum ambient',1),bp('daylight','Daylight',1)]);
}

function market(form,values) {
  const services = parts(values.consumers);
  form.fixed('market','Market service','Only the pinned controller records phase changes. The schedule and lighting use its clock.',
    [objectId('controller','Market controller ID','Use the single persistent authority for this schedule.'),
      words('consumer','Service name',services,'Use the service assigned to the market phase.')],['',only(services)]);
}

function moons(form) {
  form.fixed('sector','Shared orbit','The two moons must have different surface scenes in the same sector.',
    [scene('Orbital scene','Use the sector that contains both flight paths.')]);
  form.fixed('pad','First moon','This surface sets the policy scene. Use a signed exterior departure marker.',
    fieldsForPort(),[],{key:'firstPad'});
  form.fixed('pad','Second moon','Choose a distinct surface, landing name and marker. The flight controller keeps both addresses.',
    fieldsForPort(),[],{key:'secondPad'});
}

function lifts(form) {
  form.repeated('stations','station','Lift stations',
    'Pair each surveyed stop with its address bounds. Include the primary surface. Regions in a layer must have disjoint interiors.',
    [...fieldsForPort(),...bounds()],2,64,{
      read: () => [...form.input.read('station',8), ...form.input.read('bounds',4)],
      write: values => [['station',...values.slice(0,8)],['bounds',...values.slice(8)]]
    });
  form.repeated('lifts','lift','Direct lift connections',
    'List each two-way connection once. Endpoints must be on distinct layers and scenes. Every station needs a return route.',
    [key('a','First station','Use a landing name above.'),key('b','Second station','Use a different landing name above.')],1,256);
}

function rebuild(form,values) {
  const roads = parts(values.access);
  form.fixed('road','Town road','Every final doorway must reach this point after the terrain and parcel changes.',
    [words('name','Road access name',roads,'Select an approved terrain access point.')],[only(roads)]);
  form.repeated('parcels','parcel','Occupied lots',
    'Enter each occupied home once. Keep its original owner, identity and footprint size. The saved return and door use one exterior cell along a footprint edge.',
    [key('name','Parcel name','Copy the approved land inventory key.'),
      objectId('house','Home ID','Use the original structure from the housing inventory.'),
      objectId('owner','Owner ID','Use the original owner from the same inventory.'),
      width(),height(),col('oldCol','Old lot column'),row('oldRow','Old lot row'),
      col('newCol','New lot column'),row('newRow','New lot row'),
      col('oldDoorCol','Old door column'),row('oldDoorRow','Old door row'),
      col('newDoorCol','New door column'),row('newDoorRow','New door row')],1,256);
}

function planet(form,values) {
  form.fixed('products','Release inventories','Hash the loaded inventories together for the approved ground, orbital sector and character-save migration.',
    [hash('ground','Ground inventory','Use the mounted surface manifest.'),
      hash('orbit','Orbit inventory','Use the mounted orbital manifest.'),
      hash('save','Save inventory','Use the active character schema and migration inventory.')]);
  form.fixed('origin','Independent safe port','This return world must remain available if the new release fails.',
    fieldsForPort());
  form.fixed('orbit','Orbital boundary','The original pilot crosses this area in the same ship both ways.',
    [scene('Orbital scene','Use the approved space scene.'),x(),cm('y','Vertical coordinate'),z(),size('radius','Boundary radius')]);
  const stops = new Map(values.access.map(value => {
    const [name,a,b] = value.split(':');
    return [name,[a,b]];
  }));
  const keys = [...stops.keys()];
  requireValue(stops.size >= 1 && stops.size <= 64 && stops.size === values.access.length,
    'Bind unique world access points before building a planetary survey.');
  form.repeated('visits','visit','Surface itinerary',
    'Use every approved access point once in visit order. The scene and horizontal coordinates follow the bound name. Reconnect at the final stop.',
    [words('name','Access point',keys,'Choose a listed settlement or resource stop.'),
      key('layer','Surface layer'),objectId('marker','Marker ID','Use the persistent exterior beacon for this stop.'),
      cm('y','Ground elevation','Use the surveyed dry ground height.'),size('radius','Arrival radius')],
    keys.length,keys.length,{
      initial: keys.map(name => [name]),
      read() {
        const [name,world,layer,marker,a,b,c,radius] = form.input.read('visit',8);
        const position = stops.get(name);
        requireValue(position && world === values.world && a === position[0] && c === position[1],
          'The visited surface or coordinates differ from the bound world access point.');
        return [name,layer,marker,b,radius];
      },
      write([name,layer,marker,elevation,radius]) {
        const [a,b] = stops.get(name);
        return [['visit',name,values.world,layer,marker,a,elevation,b,radius]];
      }
    });
}

/**
 * Return editable rows plus a lossless serializer. Header is the immutable
 * portion. M465 and M498 supply the final scene through a dedicated field,
 * M495 through its first pad. The caller runs checkGeography on composed bytes
 * for cross-row geometry, release compatibility and other semantic checks.
 */
export function geographyForm(feature, binding, text) {
  const kind = Object.hasOwn(families, feature) ? families[feature] : null;
  requireValue(kind && binding?.capability === 'galaxy.' + kind + '/1' && binding.values &&
    typeof binding.values === 'object' && !Array.isArray(binding.values) &&
    typeof binding.id === 'string' && /^[a-z][a-z0-9_.-]*$/.test(binding.id),
    'Select a matching reviewed geography entry before editing.');
  const values = binding.values;
  const input = source(text);
  const prefix = 'outpost-geography/1 ' + feature + ' ' + binding.id;
  const original = input?.read('outpost-geography/1',3);
  if (original) requireValue(original[0] === feature && original[1] === binding.id && validScene(original[2]),
    'This policy has a different feature, binding or scene.');
  const form = editor(input);
  let world, header = prefix;
  if (feature === 'M495') {
    world = rows => rows.get('firstPad')[0][1];
  } else if (feature === 'M465' || feature === 'M498') {
    const hiveScene = feature === 'M465';
    form.add('scene', hiveScene ? 'Instance scene' : 'Primary scene',
      hiveScene ? 'Read the actual game scene hosting this instance manager.' :
        'Use the primary exterior scene in the lift network.',
      [scene('Game scene',hiveScene ? 'A zone may differ from its scene.' : 'Use the scene of a listed station.')],
      [[original?.[2] || '']],1,1,() => [],false);
    world = rows => rows.get('scene')[0][0];
  } else {
    const fixedScene = values.world;
    requireValue(validScene(fixedScene) && (!original || original[2] === fixedScene),
      'The policy must use the world named by the bound entry.');
    header += ' ' + fixedScene;
    world = () => fixedScene;
  }

  if (['M218','M466','M476','M478','M496'].includes(feature)) lattice(form,values);
  if (feature === 'M476' || feature === 'M496') protectedRoutes(form);
  if (kind === 'atmosphere') clock(form,values);

  switch (feature) {
    case 'M218': travelRoute(form,false); break;
    case 'M463': vault(form); break;
    case 'M465': hive(form); break;
    case 'M466': travelRoute(form,true); break;
    case 'M476': break;
    case 'M477': ford(form); break;
    case 'M478': trees(form); break;
    case 'M480': habitats(form); break;
    case 'M482': storm(form,values); break;
    case 'M483': lake(form,values); break;
    case 'M484': eclipse(form); break;
    case 'M485': market(form,values); break;
    case 'M495': moons(form); break;
    case 'M496': rebuild(form,values); break;
    case 'M498': lifts(form); break;
    case 'M500': planet(form,values); break;
    default: throw new Error('Unknown geography form.');
  }
  input?.end();
  const compose = blocks => form.compose(blocks,prefix,world);
  if (input) requireValue(compose(form.blocks) === text,
    'This policy cannot be edited without changing its exact bytes. Keep the original text.');
  return {header, blocks:form.blocks, compose};
}
