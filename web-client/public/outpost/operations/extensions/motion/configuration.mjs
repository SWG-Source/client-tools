// Configuration files are complete operator records. No gameplay defaults.
const owners = {
  M377:'vehicle', M403:'vehicle', M405:'vehicle', M409:'vehicle',
  M420:'ship', M424:'transit', M431:'trajectory', M432:'trajectory',
  M433:'ship', M442:'trajectory', M491:'trajectory', M492:'trajectory', M494:'event'
};
const integer = (min = 1, max = 2147483647) => (text, insist) => {
  const number = Number(text);
  insist(Number.isSafeInteger(number) && String(number) === text && number >= min && number <= max,
    `use an integer from ${min} to ${max}`);
  return number;
};
const pos = integer(), signed = integer(-2147483648), weapon = integer(0,99);
const token = (rx, description, max = 259) => (text, insist) => {
  insist(text.length <= max && rx.test(text),description);
  return text;
};
const scene = token(/^[a-z][a-z0-9_]{0,62}$/, 'use the installed scene name');
const ship = token(/^object\/ship\/(?:[a-z0-9_]+\/)*[a-z0-9_]+\.iff$/, 'supply a server ship template');
const template = token(/^object\/(?:[a-z0-9_]+\/)+[a-z0-9_]+\.iff$/, 'supply the exact installed server template');
function curve(text, insist) {
  const points = text.split(',');
  insist(points.length >= 2 && points.length <= 64,'use 2–64 speed:rate knots');
  let last = -1;
  for (const point of points) {
    const [x,y,...rest] = point.split(':');
    insist(y && !rest.length,'use speed:rate with no spaces');
    const speed = integer(0,1000)(x,insist);
    pos(y,insist);
    insist((last < 0 && speed === 0) || (last >= 0 && speed > last),'start at 0 and keep speeds increasing');
    last = speed;
  }
  insist(last === 1000,'cover the full speed range through 1000');
  return text;
}
function debris(text, insist) {
  const rows = text.split(',');
  insist(rows.length <= 128 && rows.length === new Set(rows).size,'list 1–128 distinct fragment IDs');
  for (const row of rows) network(row, insist);
  return text;
}
function network(row, insist) {
  insist(/^[1-9][0-9]{0,18}$/.test(row) && BigInt(row) <= 9223372036854775807n,'use positive signed 64-bit object IDs');
  return row;
}
const ordinals = last => (text, insist) => {
  const numbers = text.split(',');
  insist(numbers.length <= last + 1,'use at most '+(last + 1)+' installed positions');
  let previous = -1;
  for (const value of numbers) {
    const ordinal = integer(0,last)(value,insist);
    insist(ordinal > previous,'list distinct installed positions in ascending order');
    previous = ordinal;
  }
  return text;
};

// Keep earlier, externally supplied observations readable. Do not assign a
// weapon, mechanical timing or protected hull to an older record by default.
export const externalMotion = Object.freeze({
  M420:{combatCms:pos, cruiseCms:pos},
  M432:{lockMs:pos, sampleMs:integer(2), rangeCm:pos},
  M442:{weapon, defenceRangeCm:pos}
});

export function needsMotionOwner(feature, text) {
  return Object.hasOwn(externalMotion,feature) && typeof text === 'string' && text.length > 0 &&
    text.split('\n').length === Object.keys(externalMotion[feature]).length + 3;
}

export const profiles = {
  M377:{gunner:token(/^rider[1-9][0-9]?$/, 'name a physical passenger seat'), opens:pos, closes:pos, exitCm:pos},
  M403:{invitationMs:pos, exitCm:pos},
  M405:{halfLengthCm:pos, landTurnMdeg:pos, waterTurnMdeg:pos, wadeCm:integer(0), exitCm:pos},
  M409:{heatMs:pos, coolMs:pos, cutMs:pos, limitPermille:integer(0,999)},
  M420:{...externalMotion.M420, combatTravelMs:pos, cruiseTravelMs:pos,
    combatSlots:ordinals(14), cruiseSlots:ordinals(14), movingWeapons:ordinals(99)},
  M424:{departureHull:ship, arrivalHull:ship, departureCell:token(/^[a-z][a-z0-9_]{0,62}$/, 'use the source airlock cell'),
    maxGapCm:pos, headingPermille:integer(1,1000), entryCm:pos, transferMs:pos},
  M431:{weapon, muzzleXcm:signed, muzzleYcm:signed, muzzleZcm:signed, freshMs:integer(2)},
  M432:{...externalMotion.M432, weapon},
  M433:{turn:curve, maxStepMs:pos},
  M442:{...externalMotion.M442, protectedHull:network},
  M491:{tractor:weapon, accelMm:pos, limitMs:pos, maximumCms:pos, firstPilot:network, secondPilot:network},
  M492:{fragments:debris, maxFlightMs:pos},
  M494:{probe:template, marker:template, deployCm:pos, departure:pos}
};

export function checkMotion(feature, bytes, binding) {
  const check = (ok, message) => { if (!ok) throw new Error(feature + ' · ' + message + '.'); };
  check(Object.hasOwn(profiles, feature), 'choose an installed motion feature');
  check(binding?.capability === 'galaxy.'+owners[feature]+'/1' && binding.values, 'bind a matching '+owners[feature]+' entry');
  check(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= 96*1024, 'supply 1–98304 UTF-8 bytes');
  const text = new TextDecoder('utf-8',{fatal:true, ignoreBOM:true}).decode(bytes);
  check(!/[^\x20-\x7e\n]/.test(text) && text.endsWith('\n'), 'use plain ASCII and one LF at the end of each line');
  const lines = text.slice(0,-1).split('\n');
  const terms = Object.entries({scene,...(needsMotionOwner(feature,text) ? externalMotion[feature] : profiles[feature])});
  check(lines.length === terms.length + 1 && lines[0] === 'feature='+feature,
    'start with feature='+feature+' then supply '+terms.map(([name]) => name).join(', ')+' in order');
  const p = {};
  for (const [i,[name,parse]] of terms.entries()) {
    const [key,value,...extra] = lines[i+1].split('=');
    check(key === name && value && !extra.length, `line ${i+2} needs ${name}= followed by its value`);
    p[name] = parse(value,(ok,message) => check(ok,name+' · '+message));
  }
  const v = binding.values;
  if (feature === 'M377') {
    check(v.seats.includes(p.gunner), 'bind an installed gunner seat');
    check(p.closes > p.opens,'close the assault after its opening second');
  }
  if (feature === 'M403') check(v.seats.length >= 2,'reserve at least one physical bench');
  if (feature === 'M405') check(v.surfaces.includes('water') && v.surfaces.includes('land'),'approve both land and water');
  if (feature === 'M420') check(p.cruiseCms > p.combatCms,'set cruise speed above the combat limit');
  if (feature === 'M431' || feature === 'M442') check(v.collision === 'server-sweep','use a server-sweep projectile');
  if (feature === 'M442') check(v.guidance === 'targeted','bind the incoming targeted torpedo');
  if (feature === 'M431') check(v.guidance === 'direct' && p.freshMs <= v.lifetime,'use direct fire and cap sample age at the shot lifetime');
  if (feature === 'M432') check(v.guidance === 'targeted' && p.lockMs < v.lifetime && p.sampleMs < v.lifetime,
    'use a targeted seeker with acquisition and sampling intervals shorter than its lifetime');
  if (feature === 'M491') {
    check(p.limitMs <= v.lifetime,'keep the maximum integration step within the binding lifetime');
    check(p.firstPilot !== p.secondPilot,'name two distinct pilots');
  }
  if (feature === 'M492') check(p.maxFlightMs <= v.lifetime,'keep the collision horizon within the binding lifetime');
  if (feature === 'M494') {
    check(p.departure > Number(v.window.split('/')[1]),'close admissions before departure');
    check(p.marker !== p.probe,'use distinct probe and navigation marker templates');
  }
  return true;
}
