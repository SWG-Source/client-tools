import { chunks } from './iff.js';

const u8Proto = Object.getPrototypeOf(Uint8Array.prototype);
const u8Tag = Object.getOwnPropertyDescriptor(u8Proto, Symbol.toStringTag).get;
const u8Buf = Object.getOwnPropertyDescriptor(u8Proto, 'buffer').get;
const u8Off = Object.getOwnPropertyDescriptor(u8Proto, 'byteOffset').get;
const u8Len = Object.getOwnPropertyDescriptor(u8Proto, 'byteLength').get;
const asBuffer = v => {
  if (!ArrayBuffer.isView(v) || u8Tag.call(v) !== 'Uint8Array') return undefined;
  try { return Buffer.isBuffer(v) ? v : Buffer.from(u8Buf.call(v), u8Off.call(v), u8Len.call(v)); }
  catch { return undefined; }
};

// The observer stands upright on foot. Mounted, crouched and swimming
// posture overrides require a replicated state before they can be selected.
const cache = new WeakMap();
export function chaseData(assets) {
  if (typeof assets?.file !== 'function') return;
  if (!cache.has(assets)) cache.set(assets,readChase(assets.file('camera/freechasecamera.iff')));
  return cache.get(assets);
}

export function readChase(file) {
  file = asBuffer(file);
  if (!file || file.length < 24 || file.length > 65536 || file.readUInt32BE(4)!==file.length-8) return;
  const fields=new Map();
  try {
    chunks(file,(tag,data,parents,form)=>{
      if (form || parents.length!==2 || parents[0]!=='FCHS' || parents[1]!=='0000') return;
      if (fields.has(tag)) throw Error('Duplicate camera field');
      fields.set(tag,data);
    });
    const zoom=fields.get('ZOOM'), init=fields.get('INZM'), threshold=fields.get('FRST'), pivot=fields.get('DEFH');
    if (!zoom || zoom.length<8 || zoom.length>256 || zoom.length%4 ||
        init?.length!==4 || threshold?.length!==4 || pivot?.length!==20) return;
    const stops=Array.from({length:zoom.length/4},(_,i)=>zoom.readFloatLE(i*4));
    const start=init.readInt32LE(), first=threshold.readFloatLE();
    const anchor=[pivot.readFloatLE(0)+pivot.readFloatLE(12),pivot.readFloatLE(4),pivot.readFloatLE(8)];
    if (stops[0]!==0 || !stops.every((v,i)=>v<=100 && (!i || v>stops[i-1])) ||
        !(first>0 && stops[1]>=first) || start<0 || start>=stops.length ||
        !anchor.every(v=>Math.abs(v)<=5)) return;
    return { stops,start,first,anchor };
  } catch { return; }
}
