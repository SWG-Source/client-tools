// The server checks this fixed grammar again before opening a journal.
export const grammar = Object.freeze({
  M005: ['galaxy.grant/1','artist:o print:t limit:n price:n'],
  M017: ['galaxy.interaction/1','switch:t lamp:t limit:n'],
  M033: ['galaxy.grant/1','pack:t pool:t+'],
  M035: ['galaxy.custody/1','card:t gate:t until:n'],
  M036: ['galaxy.custody/1','fossil:t slot:k'],
  M040: ['galaxy.custody/1','relic:t duration:n'],
  M062: ['galaxy.equipment/1','slots:k+ wearables:t+'],
  M064: ['galaxy.custody/1','robe:t slot:k until:n'],
  M072: ['galaxy.equipment/1','weapon:t prey:t'],
  M087: ['galaxy.equipment/1','cell:k cellType:t slots:k+ sensors:t+ draw:n+ capacity:n'],
  M098: ['galaxy.schematic/1','batch:t lifetime:n fresh:k sour:k'],
  M124: ['galaxy.ability/1','duration:n limit:n'],
  M134: ['galaxy.companion/1','egg:t beast:t enzymes:t+ colors:z+ traits:k+'],
  M164: ['galaxy.assembly/1','metal:o units:n support:t pieces:n arch:t'],
  M187: ['galaxy.economy/1','lot:t minimum:n close:n'],
  M188: ['galaxy.economy/1','steel:o units:n price:n close:n'],
  M190: ['galaxy.economy/1','offer:t exchange:t limit:n'],
  M198: ['galaxy.economy/1','limit:n fee:n'],
  M204: ['galaxy.custody/1','room:o period:n terms:n rent:n'],
  M271: ['galaxy.rules/1','slot:k duration:n'],
  M272: ['galaxy.custody/1','rifle:t limit:n'],
  M404: ['galaxy.custody/1','device:o resource:o crawler:t factory:t'],
  M408: ['galaxy.contest/1','station:t baton:t legs:n'],
  M430: ['galaxy.ship/1','chassis:k slots:z+ parts:t+ originals:k+ space:n+'],
  M468: ['galaxy.transit/1','ports:o+ seats:o+ fares:n+'],
});

export function checkLedger(feature, bytes, binding) {
  const fail = text => { throw Error(feature + ' · ' + text); };
  if (!Object.hasOwn(grammar,feature)) fail('Choose a registered ledger feature.');
  const [owner,spec] = grammar[feature];
  if (binding?.capability !== owner || typeof binding.id !== 'string' || !binding.id)
    fail('Select an approved ' + owner + ' entry for this operation.');
  if (!(bytes instanceof Uint8Array) || bytes.length > 96*1024 || bytes.some(b => b !== 10 && (b < 33 || b > 126)))
    fail('Use plain ASCII with LF line endings and no spaces.');
  const lines = new TextDecoder().decode(bytes).split('\n');
  const cols = spec.split(' ');
  if (lines.length !== cols.length + 2 || lines.shift() !== feature || lines.pop() !== '')
    fail('Start with the feature ID, put one field per line in the documented order, and end with LF.');
  const values = Object.create(null);
  for (const [i,col] of cols.entries()) {
    const [key,kind] = col.split(':');
    const line = lines[i];
    if (!line.startsWith(key+'=')) fail('Expected ' + key + ' on line ' + (i+2) + '.');
    const list = line.slice(key.length+1).split(',');
    if (list.length > (kind.endsWith('+') ? 24 : 1)) fail('Too many values for ' + key + '.');
    for (const v of list) {
      const valid = kind[0] === 't' ? v.length <= 259 && /^object\/(?:[a-z0-9_]+\/)+[a-z0-9_]+\.iff$/.test(v) :
        kind[0] === 'k' ? /^[a-z][a-z0-9_]{0,62}$/.test(v) :
        kind[0] === 'o' ? /^[1-9][0-9]{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n :
        kind[0] === 'n' ? /^[1-9][0-9]{0,9}$/.test(v) && Number(v) <= 2147483647 :
        kind[0] === 'z' && /^(?:0|[1-9][0-9]{0,8})$/.test(v);
      if (!valid) fail('Invalid ' + key + ' on line ' + (i+2) + '. Use the documented ledger type.');
    }
    if (['slots','pool','traits','seats'].includes(key) && list.length !== new Set(list).size)
      fail('Choose distinct values for ' + key + '.');
    values[key] = list;
  }
  const n = key => Number(values[key][0]);
  const sizes = (a,b) => {
    if (values[a].length !== values[b].length) fail('Provide matching lists of ' + a + ' and ' + b + '.');
  };
  const amount = total => { if (total > 2147483647) fail('The total exceeds the game integer limit.'); };
  switch (feature) {
    case 'M005': if (n('limit') > 32) fail('Use a run of up to 32 prints per register.'); break;
    case 'M017':
      if (n('limit') > 24) fail('A switch supports up to 24 fixtures.');
      if (binding.values?.verb !== 'set-power' || binding.values?.parameters !== 'owner-only' ||
          binding.values?.provider !== values.switch[0]) fail('Use the same approved owner-only power switch as the base interaction.');
      break;
    case 'M033': if (values.pool.length < 3) fail('A pack needs at least three different pilot card templates.'); break;
    case 'M062': sizes('slots','wearables'); break;
    case 'M087':
      sizes('slots','sensors');
      sizes('slots','draw');
      if (values.slots.includes(values.cell[0])) fail('The cell must have its own slot.');
      break;
    case 'M098': if (values.fresh[0] === values.sour[0]) fail('Use distinct milk recipes.'); break;
    case 'M134': {
      sizes('enzymes','colors');
      if (values.egg[0] !== 'object/tangible/item/beast/bm_egg.iff' ||
          !values.beast[0].startsWith('object/intangible/beast/'))
        fail('Choose the native incubation egg and the original beast control device template.');
      if (values.enzymes.length !== 12) fail('Use four real enzyme slots per session for three sessions.');
      if (values.colors.some((v,i) => i % 4 === 3 && v !== '0'))
        fail('Use zero for the uncolored skill enzyme in the fourth slot of each session.');
      const traits = ['aggression','beastial_resilience','cunning','hunters_instinct','intelligence','survival'];
      if (values.traits.some(v => !traits.includes(v))) fail('Select native incubation traits from ' + traits.join(', ') + '.');
      break;
    }
    case 'M188': amount(n('units') * n('price')); break;
    case 'M198': amount(n('fee') + n('limit')); break;
    case 'M204': amount(n('period') * n('terms')); amount(n('rent') * n('terms')); break;
    case 'M430':
      sizes('slots','parts'); sizes('slots','originals'); sizes('slots','space');
      if (values.slots.some(v => Number(v) > 7)) fail('Choose reactor through booster slots only.');
      break;
    case 'M468':
      sizes('seats','fares');
      if (values.seats.some(seat=>values.ports.includes(seat)))
        fail('A port and a seat in the counter cannot be the same object.');
      if (values.ports.length !== values.seats.length+1 || values.fares.length < 2)
        fail('Use at least two legs with one more stop than leg.');
      amount(values.fares.reduce((total,fare) => total + Number(fare), 0));
      break;
  }
  return true;
}
