import {
  CREATURE_STATES,
  CREATURE_STATE_NAMES,
  decodeStateBitmask,
} from './parity/combat-state-rules.js';

// WhiteNGold CreatureObject packages 1, 3 and 6. AutoDeltaVector counts
// SETALL and every replacement entry as separate sequence positions.
export function readPool(r,delta) {
  if (!r || typeof r!=='object') throw Error('attribute reader');
  const count=r.u32(), revision=r.u32();
  const read=n=>{
    if (n>32) throw Error('attribute count');
    return Array.from({length:n},()=>r.int());
  };
  if (!delta) return {revision,values:read(count)};
  if (count>128) throw Error('attribute changes');
  const changes=[];
  for (let i=0;i<count;i++) {
    const code=r.byte();
    if (code>4) throw Error('attribute operation');
    const index=code===4 ? 0 : r.u16();
    const change={code,index,at:i};
    if (code===1 || code===2) change.value=r.int();
    if (code===3) {
      i+=index;
      if (i>=count) throw Error('attribute replacement');
      change.values=read(index);
    }
    changes.push(change);
  }
  return {revision,count,changes};
}

export function mergePool(current,update) {
  if (!update || typeof update!=='object') return current;
  if (Array.isArray(update.values)) {
    return update.values.length<=32 && update.values.every(Number.isInteger)
      ? update
      : current;
  }
  const {revision,count,changes}=update;
  if (!Number.isInteger(revision) || !Number.isInteger(count) || count<0 || !Array.isArray(changes)) return current;
  const ahead=(revision-(current?.revision ?? 0))>>>0;
  if (current && (!ahead || ahead>0x7fffffff)) return current;
  // A missing delta invalidates individual indices until a complete
  // replacement arrives. Never splice an unknown list or duplicate an insert.
  let values=ahead<=count && Array.isArray(current?.values) ? current.values.slice() : undefined;
  for (const change of changes) {
    if (!change || typeof change!=='object') { values=undefined; continue; }
    const {at,code,index,value}=change;
    if (!Number.isInteger(at) || !Number.isInteger(index) || index<0) { values=undefined; continue; }
    if (at<count-ahead && current) continue;
    if (code===3 && Array.isArray(change.values)) {
      values=change.values.length<=32 && change.values.every(Number.isInteger) ? change.values.slice() : undefined;
    }
    else if (code===4) values=[];
    else if (!values || index>values.length || (code!==1 && index===values.length)) values=undefined;
    else if (code===0) values.splice(index,1);
    else if (code===1 && values.length<32 && Number.isInteger(value)) values.splice(index,0,value);
    else if (code===2 && Number.isInteger(value)) values[index]=value;
    else values=undefined;
  }
  return {revision,values};
}

const postures=['Upright','Crouched','Prone','Sneaking','Blocking','Climbing','Flying','Lying down',
  'Sitting','Performing a skill','Driving','Riding','Knocked down','Incapacitated','Dead'];
const effects={0:'In cover',1:'In combat',4:'Meditating',12:'Stunned',13:'Blinded',14:'Dizzy',15:'Intimidated',
  16:'Immobilized',17:'Frozen',18:'Swimming',20:'Crafting',23:'Poisoned',24:'Bleeding',25:'Diseased',
  26:'On fire',27:'Riding',29:'Piloting',35:'Disguised'};

const MAX_STATE_MASK = 0xffffffffffffffffn;

function toStateMask(value) {
  let mask = 0n;
  if (typeof value === 'bigint') mask = value;
  else if (typeof value === 'number') mask = Number.isSafeInteger(value) ? BigInt(value) : 0n;
  else if (typeof value === 'string' && /^\d{1,64}$/.test(value)) {
    try { mask = BigInt(value); } catch { return 0n; }
  } else {
    return 0n;
  }
  return mask >= 0n && mask <= MAX_STATE_MASK ? mask : 0n;
}

export function statusOf(actor={}) {
  const safeActor = actor && typeof actor === 'object' && !Array.isArray(actor) ? actor : {};
  const states=toStateMask(safeActor.states);
  const active=Object.entries(effects).filter(([index])=>(states & (1n<<BigInt(index)))!==0n)
    .map(([,name])=>name);
  if (safeActor.inCombat && !active.includes('In combat')) active.push('In combat');
  const currentVals=Array.isArray(safeActor.attributes?.values) ? safeActor.attributes.values : undefined;
  const maxVals=Array.isArray(safeActor.maxAttributes?.values) ? safeActor.maxAttributes.values : undefined;
  const pools=['Health','Action','Mind'].map((name,i)=>({name,
    current:currentVals?.[2*i], maximum:maxVals?.[2*i]}));
  return {posture:Number.isInteger(safeActor.posture) ? postures[safeActor.posture] : undefined,
    level:Number.isFinite(safeActor.level) && safeActor.level>0 ? safeActor.level : undefined,
    cash:safeActor.cash,bank:safeActor.bank,pools,active};
}

// Full 41-state States.def lookup reused from lib/parity/combat-state-rules.js.
// Legacy `effects` labels above remain unchanged for existing statusOf() callers.
export const ALL_CREATURE_STATES = Object.freeze(
  Object.fromEntries(CREATURE_STATE_NAMES.map((name, bit) => [bit, name])),
);

export function decodeAllStates(mask) {
  if (typeof mask === 'string' && !/^\d{1,64}$/.test(mask)) {
    return { raw: 0n, bits: [], names: [], hasUnknownBits: false, unknownMask: 0n };
  }
  try {
    return decodeStateBitmask(mask);
  } catch {
    return { raw: 0n, bits: [], names: [], hasUnknownBits: false, unknownMask: 0n };
  }
}

export { CREATURE_STATES };
