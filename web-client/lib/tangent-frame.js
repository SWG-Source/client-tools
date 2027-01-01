// Tangent frames as the files store them, seven signed bytes per vertex.
const asBuffer = v => {
  if (!(v instanceof Uint8Array)) return undefined;
  try {
    return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  } catch { return undefined; }
};
const validCount = n => Number.isInteger(n) && n >= 1 && n <= 65535;
// Signed normalized bytes, seven per vertex. The Three scene reflects Z.
// The cross product changes sign under this reflection, so negate w as well.
function write(out,i,n,a,t,b) {
  if(a+12>n.length || b+16>t.length)return false;
  const x=n.readFloatLE(a), y=n.readFloatLE(a+4), z=n.readFloatLE(a+8);
  const u=t.readFloatLE(b), v=t.readFloatLE(b+4), r=t.readFloatLE(b+8), w=t.readFloatLE(b+12);
  if(!(Math.abs(w)===1 && Math.abs(x*x+y*y+z*z-1)<0.05 && Math.abs(u*u+v*v+r*r-1)<0.05 &&
      Math.abs(x*u+y*v+z*r)<0.1))return false;
  const snorm=k=>Math.max(-127,Math.min(127,Math.round(k*127)));
  out.set([snorm(x),snorm(y),snorm(-z),snorm(u),snorm(v),snorm(-r),-w*127],i*7);
  return true;
}

export function skinFrame(fields,section,count) {
  if(!fields || typeof fields!=='object' || !section || typeof section!=='object' || !validCount(count))return;
  const n=asBuffer(fields.NORM), t=asBuffer(fields.DOT3);
  const ni=asBuffer(section.NIDX), ti=asBuffer(section.DOT3), info=asBuffer(section.TXCI);
  if(!n || !t || t.length<4 || n.length%12 || t.length!==4+16*t.readUInt32LE(0) ||
      ni?.length!==count*4 || ti?.length!==count*4 || info?.length!==8 ||
      info.readUInt32LE(0)!==1 || info.readUInt32LE(4)!==2)return;
  const out=Buffer.alloc(count*7);
  for(let i=0;i<count;i++)if(!write(out,i,n,12*ni.readUInt32LE(i*4),t,4+16*ti.readUInt32LE(i*4)))return;
  return out.toString('base64');
}

// These prop layouts have no baked vertex color. The chest has only N and
// UV0, so it sends three signed bytes and never invents a tangent.
export function propFrame(vertices,count,terminal) {
  vertices=asBuffer(vertices);
  const stride=terminal?48:32;
  if(!vertices || !validCount(count) || vertices.length!==count*stride)return;
  const out=Buffer.alloc(count*(terminal?7:3));
  for(let i=0;i<count;i++){
    const start=i*stride+12;
    if(terminal){
      if(!write(out,i,vertices,start,vertices,(i+1)*stride-16))return;
    }else{
      const x=vertices.readFloatLE(start),y=vertices.readFloatLE(start+4),z=vertices.readFloatLE(start+8);
      if(!(Math.abs(x*x+y*y+z*z-1)<0.05))return;
      const snorm=k=>Math.max(-127,Math.min(127,Math.round(k*127)));
      out.set([snorm(x),snorm(y),snorm(-z)],i*3);
    }
  }
  return out.toString('base64');
}
