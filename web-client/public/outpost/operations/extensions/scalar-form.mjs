// The lane modules own the field order, membership and validation. The editor
// adds labels, structured cells and a reversible view of each native format.
import { grammar } from './ledger/configuration.mjs';
import { layouts } from './social/configuration.mjs';
import { profiles, externalMotion, needsMotionOwner } from './motion/configuration.mjs';
import { rules } from './personal/configuration.mjs';

const byteLimit = 96 * 1024;
const sources = {ledger:grammar, social:layouts, motion:profiles, personal:rules};
const network = 'Copy the exact positive decimal network ID, including all digits.';
const template = 'Use the installed lowercase object path including its final .iff extension.';
const utc = 'Use whole UTC epoch seconds. The deadline itself is excluded.';
const serverSeconds = 'Use whole seconds on the server calendar.';
const token = 'Copy the native lowercase key with underscores.';
const motionRange = 'Use a whole positive number in the stated units.';
const weapon = 'Use the zero-based native weapon station index from 0 to 99.';
const textFormat = 'Use a single plain line of NFC text approved for display in the game.';
const signed = 'Use a signed whole number of centimetres in the local frame.';
const roomCoordinate = 'Use the local cell coordinate from −100000 through 100000 centimetres.';
const actor = 'Use the actual character’s network ID.';
const label = name => name.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/^./, c => c.toUpperCase());
const own = (object, name) => Object.prototype.hasOwnProperty.call(object,name);

function expect(ok, message) {
  if (!ok) throw new Error(message);
}

// Help is independent of membership. Only keys in the imported grammar get
// cells. A revised source field still participates in the signed byte order.
const ledgerCopy = {
  artist: ['Artist ID',actor],
  print: ['Gallery print template','Use the physical print held by the edition register.'],
  limit: ['Limit','Use the approved maximum for one register.'],
  price: ['Price (credits)','Amount charged for one print.'],
  switch: ['Switch template','Use the provider from the bound owner-only power action.'],
  lamp: ['Lamp template','Choose the fixture template installed on this circuit.'],
  pack: ['Pilot card pack','Use the issued pack template.'],
  pool: ['Eligible card template','Choose a distinct physical card available inside the pack.'],
  card: ['Pass template','Use the original card that grants entry.'],
  gate: ['Gate template','Use the approved destination gate.'],
  until: ['Expires at (UTC seconds)',utc],
  fossil: ['Fossil template','Use the physical donation accepted at this display.'],
  slot: ['Collection slot','Copy the native slot that receives credit.'],
  relic: ['Loaned relic template','Use the item protected by the exhibition locker.'],
  duration: ['Duration (seconds)','The interval starts when the server reserves the action.'],
  slots: ['Equipment slot','Use a distinct native slot in wear order.'],
  wearables: ['Wearable template','Pair this item with its actual reversible equipment slot.'],
  robe: ['Loaned robe template','Use the exact robe protected by the wardrobe.'],
  weapon: ['Weapon template','Use the item held by the vault.'],
  prey: ['Prey template','Use the server object template of the actual spawned creature.'],
  cell: ['Power cell slot','Choose a cell slot separate from all sensor slots.'],
  cellType: ['Power cell template','Use the accepted native power cell.'],
  sensors: ['Sensor template','Match the installed sensor in this slot.'],
  draw: ['Sensor draw','Use the same power units as the live repair measurement.'],
  capacity: ['Cell capacity','Use the units of the native power reading.'],
  batch: ['Milk batch template','Identify the original batch tracked at production.'],
  lifetime: ['Shelf life (seconds)','Measured from registration of the batch.'],
  fresh: ['Fresh recipe','Choose the active recipe before the shelf life ends.'],
  sour: ['Sour recipe','Choose a different recipe for the expired batch.'],
  egg: ['Incubation egg template','Use the native beast incubation egg.'],
  beast: ['Beast control device','Copy the original control device path under object/intangible/beast/ from the beast table.'],
  enzymes: ['Enzyme template','Copy the native enzyme for this session and slot.'],
  colors: ['Hue index','Use the native hue index. Enter zero for an uncolored enzyme and for each fourth slot.'],
  traits: ['Permitted result','Choose a distinct native trait from aggression, beastial_resilience, cunning, hunters_instinct, intelligence and survival.'],
  metal: ['Metal resource ID','Use the resource type ID for this construction project.'],
  units: ['Resource units','Measure the total quantity across complete deposited stacks.'],
  support: ['Support template','Use the physical supports accepted at the project.'],
  pieces: ['Support pieces','Count the quantity of pieces in all accepted stacks.'],
  arch: ['Completed arch template','Use the pre-staged arch held for the project.'],
  lot: ['Auction lot template','Identify the pearl protected in the auction vault.'],
  minimum: ['Opening bid (credits)','Use the lowest permitted opening bid.'],
  close: ['Closes at (UTC seconds)',utc],
  steel: ['Steel resource ID','Use the exact resource type named in the order.'],
  offer: ['First item template','Item supplied by the trader paying the credits.'],
  exchange: ['Second item template','Item supplied by the receiving trader.'],
  fee: ['Fee (credits)','Use the disclosed fee added after the order limit.'],
  room: ['Suite ID','Use the exact native suite associated with this bank locker.'],
  period: ['Term length (seconds)',serverSeconds],
  terms: ['Number of terms','The agreement lasts for this many full terms.'],
  rent: ['Rent per term (credits)','Multiply by the number of terms for the total charge.'],
  rifle: ['Rifle template','Use the actual funded reward in the bank vault.'],
  device: ['Control device ID','Copy the specific control device assigned to this hold.'],
  resource: ['Resource type ID','Copy the approved native resource type.'],
  crawler: ['Crawler template','Use the actual summoned vehicle template.'],
  factory: ['Factory template','Use the approved accepting factory.'],
  station: ['Relay station template','Use the station assigned to this team and race.'],
  baton: ['Transponder template','Use the transponder held inside the station.'],
  legs: ['Relay legs','Include the final leg.'],
  chassis: ['Ship chassis','Use the native chassis key of the enrolled ship.'],
  parts: ['New component template','Use the physical component installed in this slot.'],
  originals: ['Original descriptor','Copy the existing component descriptor name for this slot.'],
  space: ['Displaced volume','Specify the measured upper bound on native storage volume needed for this part.'],
  ports: ['Arrival port ID','Use the surveyed port at the end of this leg.'],
  seats: ['Seat token ID','Choose a distinct physical seat token in the travel desk.'],
  fares: ['Leg fare (credits)','Enter the exact approved fare for this leg.']
};

const ledgerSpecific = {
  M005: {limit:['Edition size','Use the number of pre-stocked prints, up to 32.']},
  M017: {limit:['Fixture count','Use the number of independently pinned lamps, up to 24.']},
  M064: {slot:['Robe slot','Use the native equipment slot for the loaned robe.']},
  M087: {slots:['Sensor slot','Use a distinct equipment slot separate from the cell.']},
  M124: {duration:['Channel window (seconds)','Use the exclusive validity interval for this transfer.'],
    limit:['Force units per channel','Use the approved donor limit for a single transfer.']},
  M188: {units:['Requested quantity','Use the total quantity of steel requested.'],
    price:['Unit price (credits)','Price per resource unit. The total must fit the game credit limit.']},
  M190: {limit:['Credit allowance','Maximum additional credits paid by the first trader.']},
  M198: {limit:['Order limit (credits)','Maximum order value before the disclosed fee.']},
  M272: {limit:['Funded credits','Use the amount the author supplies in addition to the rifle.']},
  M430: {slots:['Native slot index','Choose a distinct slot from 0 through 7, reactor through booster.']}
};

const ledgerTypes = {
  t:template, k:token, o:network,
  n:'Use a positive integer through 2147483647.',
  z:'Use a nonnegative integer of up to nine digits.'
};

const socialCopy = {
  host: ['Responsible object ID','Use the single authoritative host carrying this feature’s entry and fingerprint. ' + network],
  founder: ['Founding player ID',actor],
  hall: ['Guild hall ID','The registered hall must be distinct from the exhibit and founder. ' + network],
  guild: ['Guild number','Use the native guild number from the organization record.'],
  volume: ['Trigger volume','Copy the exact installed trigger volume name, including its capitalization.'],
  seconds: ['Duration (seconds)','Use a positive whole duration measured by the live galaxy clock.'],
  left: ['First participant ID',network], right: ['Second participant ID',network],
  leader: ['Band leader ID',actor],
  track: ['Lead track','Use the native performance table row for the current song.'],
  instrument: ['Instrument audio ID','Use the accompanying instrument’s native audio ID.'],
  measureSeconds: ['Measure length (seconds)','Use the reviewed whole-second duration for the current song.'],
  role: ['Joining role','Use a music role from the bound activity. A second music role is required for the lead.'],
  limit: ['Queue capacity','Use the number of waiting tickets, up to 256. The service itself has one place.'],
  destination: ['Destination space scene','Copy the exact installed scene name starting with space_.'],
  city: ['City number','Use the organization number from the approved city.'],
  clerk: ['Clerk ID',actor],
  permit: ['Public permit reference','Use letters, digits, dots, underscores or hyphens. Leave owner details private.'],
  zone: ['Public zone','Enter the approved zone visible at the kiosk. ' + textFormat],
  use: ['Permitted use','Describe the authorized public use. ' + textFormat],
  ends: ['Ends at (UTC seconds)',utc],
  organizer: ['Organizer ID','Use the approved organizer’s character ID in the sponsoring guild.'],
  title: ['Published event title',textFormat],
  chronicler: ['Chronicler ID',actor],
  publication: ['Chronicle digest','Use the 64 lowercase SHA-256 hex digits for the reviewed holocron text and ordered objectives, encoded as specified in the Social guide.'],
  ratings: ['Rating','Enter a permitted positive whole rating in increasing order.'],
  director: ['Director ID',actor],
  pit: ['Combat pit','Copy the exact installed combat trigger volume. Keep it separate from the spectator volume.'],
  starts: ['Starts at (UTC seconds)','Use the inclusive start time in whole UTC epoch seconds.'],
  source: ['Supply source','Use the installed gcw_region category where the route begins, distinct from the destination front.'],
  allies: ['Allied guild number','Use each eligible allied guild once and omit both principal guilds.'],
  bands: ['Rating difference','Use increasing whole differences. Zero is permitted for the first band.'],
  scene: ['Ground scene','Use the installed lowercase planet scene outside the space_ family.']
};
const socialSpecific = {
  M008:{host:['Exhibit ID','Use the exhibit in the registered guild hall. ' + network]},
  M049:{host:['Venue display ID','Use the registered display in the performance venue. ' + network],
    seconds:['Alias lifetime (seconds)','Use the approved time limit for the current performer and act.']},
  M059:{host:['Designer ID','Use the actual Image Designer hosting the consultation. ' + network],
    seconds:['Quote lifetime (seconds)','The customer’s approval binds one current native offer.']},
  M082:{host:['Engraving registry ID',network],left:['First ring ID',network],right:['Second ring ID',network],
    seconds:['Proposal lifetime (seconds)','Time allowed for the other holder to review the inscription.']},
  M126:{host:['Stage ID','Use the exact bound performance activity. ' + network]},
  M178:{host:['Factory controller ID','Use the single factory service from the reservation. ' + network]},
  M214:{host:['Launch terminal ID','Use the reserved native launch terminal. ' + network]},
  M229:{host:['City hall kiosk ID',network]},
  M231:{host:['Chapter registrar ID','Use the shared registrar for every chapter. ' + network]},
  M236:{host:['Calendar kiosk ID','Use the actual kiosk bound to the event. ' + network]},
  M237:{host:['Stage controller ID','Use the approved signup station for the reserved stage. ' + network]},
  M244:{host:['Card author ID',actor],
    seconds:['Introduction lifetime (seconds)','Set the permitted lifetime of one private introduction.']},
  M275:{host:['Chronicle board ID','Use the registered publication board for this holocron. ' + network]},
  M279:{host:['Spotlight board ID','Use the station on the approved stage. ' + network],
    seconds:['Spotlight duration (seconds)','Use the accepted time limit for this spotlight.']},
  M359:{volume:['Viewing area','Use the installed spectator trigger volume.'],
    left:['First combatant ID',actor],right:['Second combatant ID',actor]},
  M366:{host:['Supply service ID','Use the actual provider on the bound faction front. ' + network],
    seconds:['Supply decision lifetime (seconds)','Maximum age of a confirmed connection before the route must be checked again.']},
  M393:{left:['First guild number','One side must match the sponsoring organization.'],
    right:['Second guild number','Choose a different guild from the first side.']},
  M397:{host:['Arena controller ID','Use the arena service named in the reservation. ' + network],
    limit:['Arena queue capacity','Use 2–256 waiting tickets to include both entrants.']},
  M488:{host:['Participant character ID','Create one entry per sender and recipient in the same ground scene. Each controls their own badge.'],
    seconds:['Camp invitation lifetime (seconds)','Use the maximum lifetime of the shared camp ticket.']}
};

const motionCopy = {
  scene:['Scene','Read the exact installed scene name. Use lowercase letters, digits and underscores.'],
  gunner:['Gunner seat','Use an approved physical passenger seat named rider followed by its positive index.'],
  opens:['Assault starts (UTC seconds)','Use the inclusive opening time in whole UTC epoch seconds.'],
  closes:['Assault ends (UTC seconds)',utc],
  exitCm:['Maximum exit distance (cm)','Use the farthest approved dismount point measured from the vehicle.'],
  invitationMs:['Invitation window (ms)','Use the permitted lifetime of a bench invitation.'],
  halfLengthCm:['Hull half length (cm)','Measure from hull center to either end.'],
  landTurnMdeg:['Land turning rate (millidegrees/s)',motionRange],
  waterTurnMdeg:['Water turning rate (millidegrees/s)',motionRange],
  wadeCm:['Wading depth (cm)','Use the approved nonnegative depth, including zero where applicable.'],
  heatMs:['Full boost heating time (ms)','Time to reach full heat at maximum boost.'],
  coolMs:['Idle cooling time (ms)','Time to cool from full to empty while idle.'],
  cutMs:['Power cut duration (ms)','Use the same cut interval across the device.'],
  limitPermille:['Power ceiling during cut (per thousand)','Use a whole value from 0 through 999.'],
  combatTravelMs:['Time to combat lock (ms)','Measure uninterrupted travel from cruise to the deployed position.'],
  cruiseTravelMs:['Time to cruise lock (ms)','Measure uninterrupted travel from combat to the folded position.'],
  combatSlots:['Combat lock components','Add the required non-weapon chassis slots in ascending order from 0 to 14.'],
  cruiseSlots:['Cruise lock components','Use installed slots 0 through 14. A component may be required for both directions.'],
  movingWeapons:['Weapons on moving parts','Add each affected weapon station once in ascending order. Count from zero.'],
  protectedHull:['Protected ship ID','Copy the live protected hull’s decimal network ID. The countermeasure ship must be different.'],
  combatCms:['Combat speed limit (cm/s)','Use the approved deployed-wing speed within the native maximum.'],
  cruiseCms:['Cruise speed limit (cm/s)','Use a speed above combat and within the native maximum.'],
  departureHull:['Departure hull','Use the installed server template under object/ship/ ending in .iff.'],
  arrivalHull:['Arrival hull','Use the destination server template under object/ship/ ending in .iff.'],
  departureCell:['Departure airlock','Copy the native cell name in the source ship.'],
  maxGapCm:['Maximum airlock gap (cm)','Use the surveyed safe separation between the two hulls.'],
  headingPermille:['Minimum alignment (per thousand)','Enter the minimum facing cosine in thousandths, 1 through 1000.'],
  entryCm:['Entry radius (cm)','Measure the boarding radius inside the cabin.'],
  transferMs:['Transfer window (ms)','Use the permitted interval for one docking transfer.'],
  weapon:['Weapon station',weapon],
  muzzleXcm:['Local muzzle X (cm)',signed], muzzleYcm:['Local muzzle Y (cm)',signed], muzzleZcm:['Local muzzle Z (cm)',signed],
  freshMs:['Maximum sample age (ms)','Use at least 2 ms and at most the approved trajectory lifetime.'],
  lockMs:['Seeker lock time (ms)','Must be shorter than the bound shot lifetime.'],
  sampleMs:['Sampling deadline (ms)','Use at least 2 ms and less than the bound shot lifetime.'],
  rangeCm:['Acquisition range (cm)','Use the approved seeker range.'],
  maxStepMs:['Maximum turn step (ms)','Use the approved interval for each flight update.'],
  defenceRangeCm:['Protection range (cm)','Measure from the defending ship to the protected hull. Native weapon range still applies.'],
  tractor:['Tractor station',weapon],
  accelMm:['Acceleration per tug (mm/s²)','Use the approved acceleration in millimetres per second squared.'],
  limitMs:['Maximum integration step (ms)','Keep this at or below the bound trajectory lifetime.'],
  maximumCms:['Towing speed limit (cm/s)',motionRange],
  firstPilot:['First pilot ID',actor], secondPilot:['Second pilot ID','Choose a different pilot. ' + actor],
  fragments:['Debris fragment ID','Use a distinct, installed fragment. ' + network],
  maxFlightMs:['Final approach interval (ms)','Use at most the bound trajectory lifetime.'],
  probe:['Probe template',template], marker:['Navigation marker template','Use a different marker. ' + template],
  deployCm:['Deployment reach (cm)','Use the approved distance from the probe.'],
  departure:['Departure (UTC seconds)','Use the whole UTC epoch second after admissions close.']
};
const personalCopy = {
  stat:['Skill modifier','Use the exact additive modifier key from the live equipment system.'],
  cap:['Modifier cap','Match the effective native stacking cap for this modifier.'],
  slots:['Equipment slot','Use each contributing wearable slot once.'],
  windowSec:['Reaction window (seconds)','Use the permitted time after a qualifying combat event.'],
  rangeCm:['Targeting range (cm)','Use the approved reach. The native ability range still applies.'],
  radiusCm:['Target clearance (cm)','Use the required clearance around the final point.'],
  riseCm:['Vertical correction (cm)','Maximum difference between the selection and valid terrain point.'],
  presets:['Build slots','Choose the permitted number of saved expertise builds.'],
  counselorRangeCm:['Counselor reach (cm)','Maximum server-approved distance to the native counselor.'],
  station:['Incubator ID','Use the enrolled native station. ' + network],
  maxAgeSec:['Maximum contact age (seconds)','Use the expiry interval for the latest confirmed probe observation.'],
  entries:['Field record count','Choose the number of prospecting entries a player may retain.'],
  pageSize:['Results per page','Choose the page size for an authorized bazaar snapshot.'],
  properties:['Search property','Copy a permitted native market property key.'],
  history:['History depth','Use the number of reversible furnishing placements retained by the room.'],
  gatherCm:['Gathering range (cm)','Use the maximum joining distance from the guide.'],
  maxGuests:['Guest limit','Choose the maximum number of guests for one tour.'],
  building:['Tour building ID','Use the building containing every tour stop. ' + network],
  rooms:['Cell name','Use a distinct installed cell in the chosen building.'],
  legTimeoutSec:['Time per leg (seconds)','Use the maximum wait to reach the next stop.'],
  offerSec:['Handoff expiry (seconds)','Choose how long a target offer remains available.'],
  rangeMeters:['Wingman range (m)','Measure separation in world metres.'],
  useRangeCm:['Station reach (cm)','Maximum distance for using the lookout.'],
  cameraRadiusCm:['Camera radius (cm)','Keep camera movement within the surveyed clearance.'],
  yawLimitDeg:['Yaw limit (degrees)','Use the approved horizontal angle from the station direction.'],
  pitchLimitDeg:['Pitch limit (degrees)','Use the approved vertical angle.'],
  fieldOfViewDeg:['Field of view (degrees)','Use the approved viewing angle.'],
  durationSec:['Viewing period (seconds)','Use the maximum session length.'],
  scene:['Surface scene','Copy the native world name for this survey projection.'],
  originXCm:['West edge (cm)','Use the world X coordinate of the grid origin.'],
  originZCm:['South edge (cm)','Use the world Z coordinate of the grid origin.'],
  cellCm:['Cell spacing (cm)','Use the square cell edge length.'],
  columns:['Columns','Count cells east from the origin.'],
  rows:['Rows','Count cells north from the origin.'],
  migrateFrom:['Prior release fingerprint','Use none for a new map or the approved earlier feature fingerprint in 64 lowercase hexadecimal digits.']
};

// A structured list occupies one wire field even when it has several editable
// columns. The separators are generated here and cannot be typed into a cell.
const composite = {
  waypoints: [':', [
    ['localX','Local X (cm)',roomCoordinate],['localY','Local Y (cm)',roomCoordinate],['localZ','Local Z (cm)',roomCoordinate]
  ]],
  turn: [':', [
    ['speed','Speed (per thousand)','Start at 0, increase strictly and end at 1000.'],
    ['rate','Turn rate (millidegrees/s)','Use a whole positive rate at this speed.']
  ]],
  chapters: ['@', [
    ['chapter','Chapter name','Use a unique lowercase chapter key from the guild.'],
    ['facility','Facility ID','Choose a distinct facility separate from the central host. ' + network]
  ]],
  links: ['>', [
    ['from','Supply origin','Copy an installed gcw_region category name.'],
    ['to','Supply destination','Copy a different installed gcw_region category reached by this link.']
  ]],
  periods: ['/', [
    ['start','Starts at (UTC seconds)','Use the inclusive start time in whole UTC epoch seconds.'],
    ['stop','Ends at (UTC seconds)',utc]
  ]]
};
const groupCopy = {
  M033:['Pilot cards','Add 3–24 different card templates in the approved pool.'],
  M062:['Wear order','Pair one distinct slot and wearable per row in native equip order.'],
  M087:['Sensors','Match the target slot, sensor and power draw in each row.'],
  M134:['Incubation sessions','Use three sessions in time order, four slots per session. In each group of four, enter the enzyme template and its exact native color index.'],
  M430:['Installed components','Match each native slot with its replacement, current descriptor and displaced volume.'],
  M468:['Journey legs','Start at the departure port above. Each row adds a destination, one distinct seat token and its fare. Use at least two legs.'],
  M248:['Tour stops','Use at least two distinct native cells in visit order. Positions are local to the room and lie on the walkable floor.'],
  M433:['Turn curve','Use 2–64 speed and rate pairs ordered from stationary to full speed.'],
  M492:['Debris','Enter 1–128 distinct native fragment IDs.'],
  M231:['Guild chapters','Link at least two chapters to their facilities for transfers.'],
  M366:['Directed supply routes','Start at the source and connect all depots to the approved faction front. Each row is one directed edge.']
};
const sectionCopy = {
  traits:['Permitted traits','Include at least one distinct result trait approved for this beast.'],
  ratings:['Rating choices','List the permitted rating values in strictly increasing order.'],
  allies:['Allied guilds','List each eligible ally once, excluding the two principal guilds.'],
  periods:['Treaty periods','Use increasing, non-overlapping periods. End each period after it begins.'],
  bands:['Arena bands','List increasing native rating differences. Only the first entry may be zero.'],
  properties:['Searchable properties','Include every allowed search field once.'],
  slots:['Wearable slots','List the distinct equipment slots contributing to this comparison.']
};

function definition(lane, feature, binding, text) {
  expect(own(sources,lane) && own(sources[lane],feature), 'Choose an available operation for this editor.');
  expect(typeof binding?.id === 'string' && /^[\x21-\x7e]+$/.test(binding.id) && binding.values,
    'Select the approved owner operation first.');
  const source = sources[lane][feature];
  let header, fields;
  switch (lane) {
    case 'ledger': {
      const [owner, pattern] = source;
      expect(binding.capability === owner, 'Select the bound ' + owner + ' operation.');
      header = feature;
      fields = pattern.split(' ').map(term => {
        const [name, type] = term.split(':');
        return {name, type:type[0], list:type.endsWith('+')};
      });
      break;
    }
    case 'social': {
      const [kind, names] = source;
      expect(binding.capability === 'galaxy.' + kind + '/1', 'Select the matching ' + kind + ' operation.');
      header = '';
      fields = ['host', ...names.split(' ')].map(name => ({
        name, list:['chapters','ratings','links','allies','periods','bands'].includes(name)
      }));
      break;
    }
    case 'motion':
      header = 'feature=' + feature;
      fields = ['scene',...Object.keys(needsMotionOwner(feature,text) ? externalMotion[feature] : source)].map(name => ({
        name, list:['turn','fragments','combatSlots','cruiseSlots','movingWeapons'].includes(name)
      }));
      break;
    case 'personal':
      header = 'outpost-personal/1 ' + feature + ' ' + binding.id;
      fields = Object.entries(source).map(([name,type]) => ({
        name, type, list:['tokens','slots','points'].includes(type)
      }));
      break;
  }
  expect(fields.length && new Set(fields.map(f => f.name)).size === fields.length,
    'The operation needs distinct field names.');
  return {header, fields};
}

function guidance(lane,feature,{name,type}) {
  let copy, extra = '';
  if (lane === 'ledger') {
    copy = ledgerSpecific[feature]?.[name] || ledgerCopy[name];
    extra = ledgerTypes[type] || '';
  } else if (lane === 'social') copy = socialSpecific[feature]?.[name] || socialCopy[name];
  else if (lane === 'motion') {
    copy = motionCopy[name];
    if (name === 'weapon' && feature === 'M432') copy = ['Launcher station',weapon];
    if (name === 'weapon' && feature === 'M442') copy = ['Defensive weapon station',weapon];
  } else {
    copy = personalCopy[name];
    if (name === 'windowSec' && feature === 'M095') copy = ['Comparison lifetime (seconds)','Allow enough time to read the projected skill total. Equipment or modifier changes end the offer early.'];
    if (name === 'radiusCm' && feature === 'M210') copy = ['Furnishing clearance (cm)','Use the required clearance at the restored placement.'];
    if (name === 'station' && feature === 'M453') copy = ['Lookout station ID','Use the registered observation point. ' + network];
    if (Array.isArray(type)) extra = 'Use a whole number from ' + type[0] + ' through ' + type[1] + '.';
    else if (['token','tokens','slots'].includes(type)) extra = token;
  }
  const [title, help] = copy || [label(name),'Use the approved value from the bound operation.'];
  return {name, label:title, help:extra && !help.includes(extra) ? help + ' ' + extra : help};
}

function defaults(feature, owner, field) {
  const values = owner.values;
  let value;
  if (field === 'host') {
    if (owner.capability === 'galaxy.reservation/1' && values.resources?.length === 1) value = values.resources[0];
    if (feature === 'M126') value = values.activity;
    if (feature === 'M236') value = values.objects;
  }
  if (feature === 'M017' && field === 'switch') value = values.provider;
  if (feature === 'M134' && field === 'egg') value = 'object/tangible/item/beast/bm_egg.iff';
  if (feature === 'M430' && field === 'chassis') value = values.chassisKey;
  if (feature === 'M229' && field === 'city' || feature === 'M231' && field === 'guild') value = values.organization;
  if (feature === 'M490' && field === 'scene') value = values.world;
  if (typeof value === 'string' || Number.isSafeInteger(value)) return String(value);
  return '';
}

function recordBytes(text) {
  expect(typeof text === 'string' && text.length <= byteLimit && new TextEncoder().encode(text).length <= byteLimit,
    'The signed policy must fit in 96 KiB.');
  expect(!/[\r\u0000\u000b\u000c\u0085\u2028\u2029\ufeff]/.test(text) &&
    !/[\ud800-\udfff]/u.test(text), 'Use valid text with LF line endings and no byte order mark.');
}

function readSettings(lane, text, header, fields) {
  recordBytes(text);
  if (!text) return null;
  expect(text.endsWith('\n'),'The signed policy needs a final LF.');
  const lines = text.slice(0,-1).split('\n');
  if (header) expect(lines.shift() === header, 'The policy header must match this feature and binding.');
  expect(lines.length === fields.length, 'Provide every signed field once without extra lines.');
  const remaining = new Set(fields.map(field => field.name));
  const saved = new Map();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], eq = line.indexOf('=');
    const name = line.slice(0,eq);
    expect(eq > 0 && remaining.delete(name), 'Unexpected or repeated field on line ' + (i + (header ? 2 : 1)) + '.');
    if (lane !== 'social') expect(name === fields[i].name, 'Expected ' + fields[i].name + ' in the original field order.');
    saved.set(name,line.slice(eq+1));
  }
  return saved;
}

function editable(lane, feature, fields, saved, owner) {
  const fixed = [], repeats = new Map();
  const startsAtPort = feature === 'M468' && fields.some(f => f.name === 'ports' && f.list);
  if (startsAtPort) {
    fixed.push({
      name:'firstPort', columns:[{name:'firstPort',label:'Departure port ID',help:'Use the first port in the ordered itinerary. ' + network}],
      data: [[saved ? saved.get('ports').split(',')[0] : '']]
    });
  }
  for (const field of fields) {
    const {name,list} = field;
    const compound = list && own(composite,name) ? composite[name] : null;
    const separator = compound?.[0];
    const columns = compound ? compound[1].map(([name,label,help]) => ({name,label,help})) : [guidance(lane,feature,field)];
    let data;
    if (saved) {
      const raw = saved.get(name);
      const values = list ? raw.split(',') : [raw];
      if (name === 'ports' && startsAtPort) values.shift();
      data = values.map(value => {
        const parts = separator ? value.split(separator) : [value];
        expect(parts.length === columns.length, 'Check the signed component count in ' + name + '.');
        return parts;
      });
    } else {
      // Only mechanically required cells and exact owner values are populated.
      let count = 1;
      if (list) {
        if (feature === 'M033' && name === 'pool') count = 3;
        if (feature === 'M134' && ['enzymes','colors'].includes(name)) count = 12;
        if (['M468','M248','M433','M231'].includes(feature)) count = 2;
      }
      data = Array.from({length:count}, (_, index) => {
        if (feature === 'M134' && name === 'colors' && index%4 === 3) return ['0'];
        if (feature === 'M433' && name === 'turn') return [index === 0 ? '0' : '1000',''];
        return columns.map(() => defaults(feature,owner,name));
      });
    }
    const part = {name,separator,columns,data};
    if (!list) fixed.push(part);
    else {
      // Parallel vectors share one row so inserting a record preserves its
      // relationships. Independent lists keep their own add/remove controls.
      const parallel = lane === 'ledger' && name !== 'traits' || feature === 'M248';
      const key = parallel ? 'records' : name;
      if (!repeats.has(key)) repeats.set(key,[]);
      repeats.get(key).push(part);
    }
  }
  const groups = [];
  if (fixed.length) groups.push({
    key:'settings', label:'Signed settings',
    help:'Use the approved native records and units for this operation. Keep network IDs as exact decimal text.',
    parts:fixed, repeat:false
  });
  for (const [key,parts] of repeats) {
    const first = parts[0].name;
    const copy = sectionCopy[first] && parts.length === 1 ? sectionCopy[first] :
      groupCopy[feature] || [label(first),'Use one row per approved entry in its intended order.'];
    groups.push({key,label:copy[0],help:copy[1],parts,repeat:true});
  }
  for (const group of groups) {
    const count = group.parts[0].data.length;
    expect(count && group.parts.every(part => part.data.length === count),
      group.label + ' needs one value in each column for every row.');
    group.columns = group.parts.flatMap(part => part.columns);
    group.rows = Array.from({length:count}, (_,i) => group.parts.flatMap(part => part.data[i]));
  }
  return {groups,startsAtPort};
}

function composeValue(lane, group, row, i) {
  const start = group.label + (group.repeat ? ', row ' + (i + 1) : '') + '. ';
  expect(Array.isArray(row) && row.length === group.columns.length, start + 'Restore every field.');
  const values = new Map();
  let at = 0;
  for (const part of group.parts) {
    const pieces = [];
    for (const field of part.columns) {
      const text = row[at++];
      const where = start + field.label + '. ';
      expect(typeof text === 'string' && text.length > 0, start + 'Enter ' + field.label + '.');
      expect(text.length <= byteLimit && text.trim() === text && !/[\r\n\u0000\u000b\u000c\u0085\u2028\u2029\ufeff]/.test(text),
        where + 'Use one value without line breaks or surrounding spaces.');
      if (lane !== 'social' || !['title','zone','use'].includes(part.name))
        expect(!/[\s,=]/u.test(text), where + 'Supply one value without spaces, commas or equals signs.');
      if (part.separator) expect(!text.includes(part.separator), where + 'The editor inserts the separator.');
      pieces.push(text);
    }
    values.set(part.name,pieces.join(part.separator || ''));
  }
  return values;
}

function composePolicy(lane,header,order,view,edited) {
  const {groups,startsAtPort} = view;
  expect(Array.isArray(edited) && edited.length === groups.length, 'Restore all signed settings before saving.');
  const output = new Map();
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i], block = edited[i];
    expect(block?.key === group.key && Array.isArray(block.fields) && block.fields.length === group.columns.length &&
      group.columns.every((field,j) => field.name === block.fields[j]?.name),
      'Restore the approved fields and order in ' + group.label + '.');
    expect(Array.isArray(block.rows) && block.rows.length && (group.repeat || block.rows.length === 1),
      group.label + (group.repeat ? ' needs at least one complete row.' : ' needs exactly one row.'));
    const columns = new Map(group.parts.map(part => [part.name,[]]));
    for (let j = 0; j < block.rows.length; j++) {
      for (const [name,value] of composeValue(lane,group,block.rows[j],j))
        columns.get(name).push(value);
    }
    for (const [name,values] of columns) {
      expect(!output.has(name), 'Repeated field ' + name + '.');
      output.set(name,values.join(','));
    }
  }
  if (startsAtPort) {
    output.set('ports',output.get('firstPort') + ',' + output.get('ports'));
    output.delete('firstPort');
  }
  expect(output.size === order.length && order.every(name => output.has(name)), 'Restore every signed policy key.');
  const lines = header ? [header] : [];
  for (const name of order) lines.push(name + '=' + output.get(name));
  const text = lines.join('\n') + '\n';
  recordBytes(text);
  return text;
}

/** Preserve imported social order, exact headers, delimiter spelling and
 * integer text. Always pass the resulting UTF-8 bytes to the lane validator. */
export function scalarForm(lane,feature,binding,text) {
  const {header,fields} = definition(lane,feature,binding,text);
  const saved = readSettings(lane,text,header,fields);
  const order = saved ? [...saved.keys()] : fields.map(field => field.name);
  const view = editable(lane,feature,fields,saved,binding);
  const blocks = view.groups.map(group => ({
    key:group.key, label:group.label, help:group.help, repeat:group.repeat,
    fields:group.columns.map(column => ({...column})), rows:group.rows.map(row => row.slice())
  }));
  const compose = edited => composePolicy(lane,header,order,view,edited);
  if (saved) expect(compose(blocks) === text,
    'This policy cannot be edited without changing its exact bytes. Keep the original text.');
  // Preserve the exact bytes on opening an existing approval. Carry over
  // only shared fields when the operator explicitly requests the new form.
  const upgrade = lane === 'motion' && needsMotionOwner(feature,text) ? () => {
    const next = scalarForm(lane,feature,binding,'');
    const previous = blocks.find(group=>group.key==='settings');
    const current = next.blocks.find(group=>group.key==='settings');
    for (const [index,field] of previous.fields.entries()) {
      const target = current.fields.findIndex(other=>other.name===field.name);
      expect(target>=0,'No matching setting for '+field.label+'.');
      current.rows[0][target]=previous.rows[0][index];
    }
    return next;
  } : null;
  return {header,blocks,compose,upgrade};
}
