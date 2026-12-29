// Height-only port of sharedTerrain's TerrainGenerator: layers, boundaries,
// filters and the affectors that write the height map. Colour, shader, flora,
// environment, exclude and passable maps are parsed past and ignored.
import {MultiFractal} from './fractal.js';

const f=Math.fround;

// Terrain IFFs nest layers deeper than lib/iff.js permits, so build a tree.
const maxIffDepth = 512, maxIffChunks = 200_000;
export function iffTree(b,o=0,end=b?.length,depth=0,budget={left:maxIffChunks}){
  if(!(b instanceof Uint8Array))throw Error('Invalid terrain IFF');
  if(b instanceof Uint8Array && !Buffer.isBuffer(b)){
    try{b=Buffer.from(b.buffer,b.byteOffset,b.byteLength);}catch{throw Error('Invalid terrain IFF');}
  }
  if(depth>maxIffDepth)throw Error('Invalid terrain IFF nesting');
  if(!Number.isSafeInteger(o)||!Number.isSafeInteger(end)||o<0||end>b.length||o>end)throw Error('Truncated terrain IFF');
  const out=[];
  while(o+8<=end){
    if(--budget.left<0)throw Error('Invalid terrain IFF chunk limit');
    const next=o+8+b.readUInt32BE(o+4);
    if(next>end)throw Error('Truncated terrain IFF');
    if(b[o]===0x46&&b[o+1]===0x4f&&b[o+2]===0x52&&b[o+3]===0x4d){
      if(o+12>next)throw Error('Missing terrain IFF type');
      out.push({tag:b.toString('latin1',o+8,o+12),kids:iffTree(b,o+12,next,depth+1,budget)});
    }
    else out.push({tag:b.toString('latin1',o,o+4),data:b.subarray(o+8,next)});
    o=next;
  }
  return out;
}
export class Reader {
  constructor(data){
    this.b=Buffer.isBuffer(data)?data:Buffer.from(data.buffer,data.byteOffset,data.byteLength);
    this.o=0;
  }
  i32(){const v=this.b.readInt32LE(this.o);this.o+=4;return v;}
  u32(){const v=this.b.readUInt32LE(this.o);this.o+=4;return v;}
  f32(){const v=this.b.readFloatLE(this.o);this.o+=4;return v;}
  str(){const e=this.b.indexOf(0,this.o);if(e<0)throw Error('Unterminated terrain string');const s=this.b.toString('latin1',this.o,e);this.o=e+1;return s;}
}
export const child=(node,tag)=>node?.kids?.find(k=>k.tag===tag);
const chunk=(node,tag)=>new Reader(child(node,tag).data);
const clamp01=v=>Number.isFinite(v)?(v<0?0:v>1?1:v):0;
const sqr=v=>f(v*v);

// Feather.h, applied as feather(0,1,t).
function feather(fn,t){
  switch(fn){
    case 1:return f(t*t);
    case 2:return f(Math.sqrt(t));
    case 3:return f(f(f(3-f(2*t))*t)*t);
    default:return t;
  }
}
const intersects=(a,b)=>!(a.x1<b.x0||a.x0>b.x1||a.y1<b.y0||a.y0>b.y1);
const within=(r,x,y)=>x>=Math.min(r.x0,r.x1)&&x<=Math.max(r.x0,r.x1)&&y>=Math.min(r.y0,r.y1)&&y<=Math.max(r.y0,r.y1);
const emptyRect=()=>({x0:3.4028234663852886e38,y0:3.4028234663852886e38,x1:-3.4028234663852886e38,y1:-3.4028234663852886e38});
const expand=(r,x,y)=>{if(x<r.x0)r.x0=x;if(y<r.y0)r.y0=y;if(x>r.x1)r.x1=x;if(y>r.y1)r.y1=y;};

function header(item){
  // LayerItem IHDR: only the active flag matters here.
  const ihdr=child(item,'IHDR')?.kids?.[0], data=ihdr&&child(ihdr,'DATA')?.data;
  if(!data||data.length<4)throw Error('Invalid terrain layer header');
  return data.readInt32LE(0)!==0;
}
function points(r){
  const list=[], n=r.i32();
  if(n<0||n>Math.floor((r.b.length-r.o)/8))throw Error('Invalid terrain point count');
  for(let i=0;i<n;i++)list.push([r.f32(),r.f32()]);
  return list;
}

// --- Boundaries -----------------------------------------------------------
// scan() ports each Boundary::scanConvertGT, the path Layer::affect uses.

class Circle {
  constructor(v,r){
    if(v==='0001')r.f32();
    this.cx=r.f32();this.cz=r.f32();this.r=Math.abs(r.f32());
    this.fn=0;this.fd=0;
    if(v==='0002'){this.fn=r.i32();this.fd=clamp01(r.f32());}
  }
  expand(e){expand(e,f(this.cx-this.r),f(this.cz-this.r));expand(e,f(this.cx+this.r),f(this.cz+this.r));}
  scan(out,a,n){
    if(!(a.y1>a.y0&&Number.isFinite(this.cx)&&Number.isFinite(this.cz)&&Number.isFinite(this.r)))return;
    if(!intersects({x0:f(this.cx-this.r),y0:f(this.cz-this.r),x1:f(this.cx+this.r),y1:f(this.cz+this.r)},a))return;
    const s=f((n-1)/f(a.y1-a.y0));
    const cx=f(f(this.cx-a.x0)*s), cz=f(f(this.cz-a.y0)*s), r=f(this.r*s);
    const zmin=Math.max(0,Math.trunc(Math.ceil(f(cz-r)))), zmax=Math.min(n-1,Math.trunc(Math.floor(f(cz+r))));
    if(zmax<zmin)return;
    const r2=sqr(r), inner=sqr(f(r*f(1-this.fd))), span=f(r2-inner);
    for(let z=zmin;z<=zmax;z++){
      const dz=sqr(f(z-cz)), xr=f(Math.sqrt(Math.max(0,f(f(r*r)-dz))));
      const xmin=Math.max(0,Math.trunc(Math.ceil(f(cx-xr)))), xmax=Math.min(n-1,Math.trunc(Math.floor(f(cx+xr))));
      for(let x=xmin;x<=xmax;x++){
        const d=f(sqr(f(x-cx))+dz), i=z*n+x;
        if(d<=inner||!(span>0))out[i]=1;
        else{
          const v=feather(this.fn,clamp01(f(1-f(f(d-inner)/span))));
          if(v>out[i])out[i]=v;
        }
      }
    }
  }
}

class Rect {
  constructor(v,r){
    if(v==='0001')r.f32();
    let x0=r.f32(),y0=r.f32(),x1=r.f32(),y1=r.f32();
    if(x0>x1)[x0,x1]=[x1,x0];
    if(y0>y1)[y0,y1]=[y1,y0];
    Object.assign(this,{x0,y0,x1,y1,fn:0,fd:0});
    if(v>='0002'){this.fn=r.i32();this.fd=clamp01(r.f32());}
  }
  expand(e){expand(e,this.x0,this.y0);expand(e,this.x1,this.y1);}
  scan(out,a,n){
    if(!(a.y1>a.y0&&Number.isFinite(this.x0)&&Number.isFinite(this.y0)&&Number.isFinite(this.x1)&&Number.isFinite(this.y1)))return;
    if(!intersects(this,a))return;
    const s=f((n-1)/f(a.y1-a.y0));
    const x0=f(f(this.x0-a.x0)*s), y0=f(f(this.y0-a.y0)*s), x1=f(f(this.x1-a.x0)*s), y1=f(f(this.y1-a.y0)*s);
    const zmin=Math.max(0,Math.ceil(y0)), zmax=Math.min(n-1,Math.floor(y1));
    const xmin=Math.max(0,Math.ceil(x0)), xmax=Math.min(n-1,Math.floor(x1));
    if(zmax<zmin||xmax<xmin)return;
    const put=(i,v)=>{v=feather(this.fn,clamp01(v));if(v>out[i])out[i]=v;};
    if(this.fd===0){
      for(let z=zmin;z<=zmax;z++)for(let x=xmin;x<=xmax;x++)out[z*n+x]=1;
      return;
    }
    const maxFeather=f(f(.5*Math.min(f(x1-x0),f(y1-y0)))*this.fd);
    if(!(maxFeather>0&&Number.isFinite(maxFeather))){
      for(let z=zmin;z<=zmax;z++)for(let x=xmin;x<=xmax;x++)out[z*n+x]=1;
      return;
    }
    const xf=x=>Math.min(f(x-x0),f(x1-x));
    let z=zmin, change=Math.floor(f(y0+maxFeather));
    if(change>=zmin){
      if(change>zmax)change=zmax;
      for(;z<=change;z++){
        const zf=f(z-y0);
        for(let x=xmin;x<=xmax;x++)put(z*n+x,f(Math.min(xf(x),zf)/maxFeather));
      }
    }
    change=Math.min(zmax,Math.floor(f(y1-maxFeather)));
    for(;z<=change;z++)for(let x=xmin;x<=xmax;x++){
      const v=f(xf(x)/maxFeather);
      if(v>1)out[z*n+x]=1; else put(z*n+x,v);
    }
    for(;z<=zmax;z++){
      const zf=f(y1-z);
      for(let x=xmin;x<=xmax;x++)put(z*n+x,f(Math.min(xf(x),zf)/maxFeather));
    }
  }
}

// BoundaryPolygon and BoundaryPolyline use the generic per-pole scan.
class Poly {
  constructor(list,fn,fd){
    this.list=list;this.fn=fn;this.fd=fd;
    this.box=emptyRect();
    for(const [x,y] of list)expand(this.box,x,y);
  }
  expand(e){expand(e,this.box.x0,this.box.y0);expand(e,this.box.x1,this.box.y1);}
  scan(out,a,n){
    if(!intersects(a,this.box))return;
    const s=f(f(a.x1-a.x0)/(n-1));
    for(let z=0;z<n;z++){
      const wz=f(a.y0+f(z*s));
      for(let x=0;x<n;x++){
        const v=feather(this.fn,this.within(f(a.x0+f(x*s)),wz));
        if(v>out[z*n+x])out[z*n+x]=v;
      }
    }
  }
}
// Closest squared distance to the vertices and to the segment interiors.
function nearest(list,x,z,start,closed){
  const n=list.length;
  for(const [px,py] of list)start=Math.min(start,sqr(f(x-px))+sqr(f(z-py)));
  for(let i=closed?0:1,j=closed?n-1:0;i<n;j=i++){
    const [x1,y1]=list[j],[x2,y2]=list[i];
    const u=((x-x1)*(x2-x1)+(z-y1)*(y2-y1))/(sqr(x2-x1)+sqr(y2-y1));
    if(u>=0&&u<=1)start=Math.min(start,sqr(x-(x1+u*(x2-x1)))+sqr(z-(y1+u*(y2-y1))));
  }
  return start;
}
class Polygon extends Poly {
  constructor(v,r){
    if(v!=='0005'&&v!=='0006'&&v!=='0007')throw Error('Unsupported BPOL '+v);
    const list=points(r), fn=r.i32(), fd=r.f32();
    super(list,fn,Number.isFinite(fd)&&fd>=0?fd:0);
  }
  within(x,z){
    if(!within(this.box,x,z))return 0;
    const p=this.list,n=p.length;
    let inside=false;
    for(let i=0,j=n-1;i<n;j=i++){
      const [xi,yi]=p[i],[xj,yj]=p[j];
      if(((yi<=z&&z<yj)||(yj<=z&&z<yi))&&x<(xj-xi)*(z-yi)/(yj-yi)+xi)inside=!inside;
    }
    if(!inside)return 0;
    if(this.fd===0)return 1;
    const limit=sqr(this.fd), d=nearest(p,x,z,limit,true);
    return Math.abs(d-limit)<=.0001?1:Math.sqrt(d)/this.fd;
  }
}
class Polyline extends Poly {
  constructor(v,r){
    if(v!=='0001'&&v!=='0002'&&v!=='0003')throw Error('Unsupported BPLN '+v);
    const list=points(r);
    super(list,r.i32(),clamp01(r.f32()));
    const w=r.f32();
    this.width=Number.isFinite(w)&&w>=0?w:0;
    const b=this.box;
    b.x0-=this.width;b.x1+=this.width;b.y0-=this.width;b.y1+=this.width;
  }
  within(x,z){
    if(!within(this.box,x,z))return 0;
    const w2=sqr(this.width), d=nearest(this.list,x,z,w2,false);
    if(d>=w2)return 0;
    const inner=this.width*(1-this.fd), span=this.width-inner;
    if(d<inner*inner||!(span>0))return 1;
    return clamp01(1-(Math.sqrt(d)-inner)/span);
  }
}
const boundaries={BCIR:Circle,BREC:Rect,BPOL:Polygon,BPLN:Polyline};

// --- Filters ---------------------------------------------------------------

// Filter.cpp computeFeatheredInterpolant: open interval, linear ramps.
function interpolant(lo,v,hi,fd){
  if(!(v>lo&&v<hi))return 0;
  const w=f(f(fd*f(hi-lo))*.5);
  if(v<f(lo+w))return f(f(v-lo)/w);
  if(v>f(hi-w))return f(f(hi-v)/w);
  return 1;
}
function filter(tag,v,body,g,layer){
  const parm=()=>chunk(child(body,'DATA'),'PARM');
  if(tag==='FHGT'){
    const r=chunk(body,'DATA');
    if(v==='0001')r.f32();
    const lo=r.f32(),hi=r.f32();
    const fn=v==='0002'?r.i32():0, fd=v==='0002'?clamp01(r.f32()):0;
    return {fn,within:(x,z,i,c)=>interpolant(lo,c.height[i],hi,fd)};
  }
  if(tag==='FFRA'&&v==='0005'){
    const r=parm(), family=g.fractal(r.i32()), fn=r.i32(), fd=clamp01(r.f32());
    const lo=r.f32(),hi=r.f32(),scale=r.f32();
    return {fn,within:(x,z)=>interpolant(lo,f(scale*family.value(x,z)),hi,fd)};
  }
  if(tag==='FBIT'&&v==='0001'){
    const r=parm(), image=g.bitmap(r.i32()), fn=r.i32(), fd=clamp01(r.f32());
    const lo=r.f32(),hi=r.f32(),gain=r.f32();
    return {fn,within:(x,z)=>bitmapValue(image,layer.extent,x,z,lo,hi,fd,gain)};
  }
  if(tag==='FSLP'&&(v==='0001'||v==='0002')){
    // FilterSlope: angles in degrees, compared as the normal's Y component.
    const r=chunk(body,'DATA');
    if(v==='0001')r.f32();
    const half=f(Math.PI/2), rad=d=>f(f(f(d*f(Math.PI))/180));
    const limit=a=>f(Math.sin(f(half-Math.min(Math.max(a,0),half))));
    const sinMin=limit(rad(r.f32())), sinMax=limit(rad(r.f32()));
    const fn=v==='0002'?r.i32():0, fd=v==='0002'?clamp01(r.f32()):0;
    return {fn,normals:true,within:(x,z,i,c)=>interpolant(sinMax,c.normalY[i],sinMin,fd)};
  }
  // Direction and shader filters need the normal and shader maps. Only one
  // stock layer (taanab, shader) gates a height affector; record and pass.
  g.unsupported.add(tag+'/'+v);
  return {fn:0,within:()=>1};
}
function bitmapValue(image,e,x,z,lo,hi,fd,gain){
  if(!image||!(e.x1>e.x0&&e.y1>e.y0))return 1;
  const {width:w,height:h,pixels,bpp}=image;
  const sx=Math.max(0,Math.min(f(f(f(x-e.x0)*w)/f(e.x1-e.x0)),w-1)), sy=Math.max(0,Math.min(f(f(f(z-e.y0)*h)/f(e.y1-e.y0)),h-1));
  const x0=Math.trunc(sx),y0=Math.trunc(sy),x1=Math.min(x0+1,w-1),y1=Math.min(y0+1,h-1);
  const at=(px,py)=>pixels[((h-1-py)*w+px)*bpp]/255;
  const dx=f(sx-x0),dy=f(sy-y0);
  let v=at(x0,y0)*(1-dx)*(1-dy)+at(x1,y0)*dx*(1-dy)+at(x0,y1)*(1-dx)*dy+at(x1,y1)*dx*dy;
  v=f(v+gain);
  if(!Number.isFinite(v))return 0;
  v=v<0?0:v>=1?.99999:v;
  return f(interpolant(lo,v,hi,fd)*v);
}
// TargaFormat, uncompressed only: memory rows are stored top first.
export function decodeTga(b){
  if(!(b instanceof Uint8Array)||b.length<18)return;
  if(!Buffer.isBuffer(b))b=Buffer.from(b.buffer,b.byteOffset,b.byteLength);
  const type=b[2], w=b.readUInt16LE(12), h=b.readUInt16LE(14), bpp=b[16]>>3, top=!!(b[17]&0x20);
  if(type!==3&&type!==2||!w||!h||!bpp)return;
  const src=18+b[0]+b.readUInt16LE(5)*(b[7]>>3), row=w*bpp;
  if(src+row*h>b.length)return;
  const pixels=new Uint8Array(row*h);
  for(let y=0;y<h;y++)pixels.set(b.subarray(src+y*row,src+(y+1)*row),(top?y:h-1-y)*row);
  return {width:w,height:h,bpp,pixels};
}

// TerrainGenerator::generatePlaneAndVertexNormals, keeping only Y. Each quad
// adds two face normals to its corners; edge poles see fewer quads.
function normals(c){
  const {n,dist:d,height:h}=c, total=n*n;
  const nx=c._nx?.length===total?(c._nx.fill(0),c._nx):(c._nx=new Float32Array(total));
  const ny=c._ny?.length===total?(c._ny.fill(0),c._ny):(c._ny=new Float32Array(total));
  const nz=c._nz?.length===total?(c._nz.fill(0),c._nz):(c._nz=new Float32Array(total));
  const nd=f(-d), d2=f(d*d);
  for(let z=0;z<n-1;z++)for(let x=0;x<n-1;x++){
    const a=z*n+x, b=a+n, a1=a+1, b1=b+1;
    const y20=f(h[b]-h[a1]), y01=f(h[b1]-h[b]), y32=f(h[a1]-h[a]);
    const y20d=f(y20*d);
    const ux=f(-f(d*y01)), uz=f(f(nd*y01)-y20d);
    nx[b]=f(nx[b]+ux);ny[b]=f(ny[b]+d2);nz[b]=f(nz[b]+uz);
    nx[b1]=f(nx[b1]+ux);ny[b1]=f(ny[b1]+d2);nz[b1]=f(nz[b1]+uz);
    nx[a1]=f(nx[a1]+ux);ny[a1]=f(ny[a1]+d2);nz[a1]=f(nz[a1]+uz);
    const lx=f(-f(d*y32)), lz=f(f(nd*y32)-y20d);
    nx[a1]=f(nx[a1]+lx);ny[a1]=f(ny[a1]+d2);nz[a1]=f(nz[a1]+lz);
    nx[a]=f(nx[a]+lx);ny[a]=f(ny[a]+d2);nz[a]=f(nz[a]+lz);
    nx[b]=f(nx[b]+lx);ny[b]=f(ny[b]+d2);nz[b]=f(nz[b]+lz);
  }
  const out=c.normalY?.length===total?c.normalY:(c.normalY=new Float32Array(total));
  for(let i=0;i<total;i++){
    const m=f(Math.sqrt(f(f(f(nx[i]*nx[i])+f(ny[i]*ny[i]))+f(nz[i]*nz[i]))));
    out[i]=m>0?f(ny[i]*f(1/m)):0;
  }
}

// --- Height affectors ------------------------------------------------------

const lerp=(a,b,t)=>f(f(f(b-a)*t)+a);
function operate(op,old,value,amount){
  switch(op){
    case 1:return f(old+f(amount*value));
    case 2:return f(old-f(amount*value));
    case 3:return lerp(old,f(old*value),amount);
    default:return null;
  }
}

// HeightData::Segment::find: walk the baked spline along its dominant axis.
function segmentHeight(seg,px,pz){
  if(!seg.length)return 0;
  const a=seg[0],b=seg[seg.length-1];
  px=Math.min(Math.max(px,Math.min(a[0],b[0])),Math.max(a[0],b[0]));
  pz=Math.min(Math.max(pz,Math.min(a[2],b[2])),Math.max(a[2],b[2]));
  const width=f(b[0]-a[0]), height=f(b[2]-a[2]);
  const axis=Math.abs(width)>=Math.abs(height)?0:2, p=axis?pz:px;
  const list=(axis?height:width)>=0?seg:[...seg].reverse();
  let i=0;
  while(i<list.length&&list[i][axis]<p)i++;
  // The native walk divides by zero at the first point; stay on that point.
  if(i===0)return list[0][1];
  if(i===list.length)return list[i-1][1];
  const prev=list[i-1],cur=list[i],denom=f(cur[axis]-prev[axis]);
  if(!(denom!==0&&Number.isFinite(denom)))return prev[1];
  return lerp(prev[1],cur[1],f(f(p-prev[axis])/denom));
}
class Spline {
  constructor(body){
    const data=child(body,'DATA');
    this.segments=[];
    const roadHeader=child(data,'HDTA')??child(data,'ROAD');
    if(roadHeader){
      const v=roadHeader.kids[0];
      const raw=v.tag==='0000'?[v.data]:v.kids.filter(k=>k.tag==='SGMT').map(k=>k.data);
      for(const d of raw){
        const seg=[];
        for(let o=0;o+12<=d.length;o+=12)seg.push([d.readFloatLE(o),d.readFloatLE(o+4),d.readFloatLE(o+8)]);
        this.segments.push(seg);
      }
    }
    this.r=chunk(data,'DATA');
  }
  finish(list,width){
    this.list=list;this.width=width;
    const e=emptyRect();
    for(const [x,y] of list)expand(e,x,y);
    e.x0=f(e.x0-width);e.y0=f(e.y0-width);e.x1=f(e.x1+width);e.y1=f(e.y1+width);
    this.extent=e;
    this.lengths=[0];this.totals=[0];
    for(let i=1;i<list.length;i++){
      this.lengths.push(f(Math.hypot(list[i][0]-list[i-1][0],list[i][1]-list[i-1][1])));
      this.totals.push(f(this.lengths[i]+this.totals[i-1]));
    }
  }
  // AffectorBoundaryPoly::find.
  find(x,z,width){
    const p=this.list,n=p.length,seg=this.segments;
    if(!n)return;
    const limit=sqr(width);
    let best=limit,height=0,t=0,index=0,rx=0,rz=0,search=false;
    for(let i=0;i<n;i++){
      const d=f(sqr(f(x-p[i][0]))+sqr(f(z-p[i][1])));
      if(d<best){
        best=d;t=this.totals[i];
        const s=i!==n-1?seg[i]?.[0]:seg[i-1]?.at(-1);
        height=s?s[1]:0;
      }
    }
    for(let i=0;i<n-1;i++){
      const [sx,sy]=p[i],[ex,ey]=p[i+1];
      const u=f(f(f(f(x-sx)*f(ex-sx))+f(f(z-sy)*f(ey-sy)))/f(sqr(f(ex-sx))+sqr(f(ey-sy))));
      if(u>=0&&u<=1){
        const lx=f(f(f(ex-sx)*u)+sx), lz=f(f(f(ey-sy)*u)+sy);
        const d=f(sqr(f(x-lx))+sqr(f(z-lz)));
        if(d<best){best=d;index=i;rx=lx;rz=lz;search=true;t=f(this.totals[i]+f(u*this.lengths[i+1]));}
      }
    }
    if(best>=limit)return;
    if(search)height=seg[index]?segmentHeight(seg[index],rx,rz):0;
    return {distance:f(Math.sqrt(best)),height,t};
  }
}
class Road extends Spline {
  constructor(v,body){
    super(body);
    if(v!=='0005'&&v!=='0006')throw Error('Unsupported AROA '+v);
    const r=this.r, list=points(r);
    this.heights=[];
    if(v==='0006'){
      const hn=r.i32();
      if(hn<0||hn>Math.floor((r.b.length-r.o)/4))throw Error('Invalid road height count');
      for(let i=0;i<hn;i++)this.heights.push(r.f32());
    }
    const width=r.f32();
    r.i32();
    this.fn=r.i32();this.fd=clamp01(r.f32());
    r.i32();r.f32();
    this.fixed=v==='0006'&&r.i32()!==0;
    this.finish(list,width);
  }
  affect(x,z,i,amount,c){
    if(!(amount>0)||!within(this.extent,x,z))return;
    const half=f(this.width*.5);
    if(!(half>0&&Number.isFinite(half)))return;
    const old=c.height[i], hit=this.find(x,z,half);
    if(!hit)return;
    if(this.fixed){c.height[i]=this.ramped(x,z,old);return;}
    const d=Math.abs(hit.distance);
    c.height[i]=d>=0&&d<=f(half*f(1-this.fd))?hit.height:lerp(hit.height,old,f(d/half));
  }
  // AffectorRoad::getRampedHeight, for roads with hand-set point heights.
  ramped(x,z,terrain){
    const p=this.list,n=p.length,half=f(this.width/2),limit=sqr(half);
    let best=limit,found=-1;
    for(let i=0;i<n;i++){
      const d=f(sqr(f(x-p[i][0]))+sqr(f(z-p[i][1])));
      if(d<best){best=d;found=i;}
    }
    for(let i=0;i<n-1;i++){
      const [x1,y1]=p[i],[x2,y2]=p[i+1];
      const u=((x-x1)*(x2-x1)+(z-y1)*(y2-y1))/(sqr(x2-x1)+sqr(y2-y1));
      if(u>=0&&u<=1){
        const d=f(sqr(f(x-(x1+u*(x2-x1))))+sqr(f(z-(y1+u*(y2-y1)))));
        if(d<best){best=d;found=i;}
      }
    }
    if(best>=limit)return -100;
    let scale=1;
    const inner=f(half*f(1-this.fd)), span=f(half-inner);
    if(best>=sqr(inner))scale=span>0?feather(this.fn,clamp01(f(1-f(f(f(Math.sqrt(best))-inner)/span)))):0;
    const start=this.heights[found]??0;
    let height=start;
    if(found!==n-1){
      const [ax,ay]=p[found],[bx,by]=p[found+1];
      const total=Math.hypot(bx-ax,by-ay);
      // Line2d distance is to the infinite line through both control points.
      const line=total?Math.abs((by-ay)*(x-ax)-(bx-ax)*(z-ay))/total:0;
      const d1=Math.sqrt(Math.max(0,(x-ax)**2+(z-ay)**2-line*line));
      const d2=Math.sqrt(Math.max(0,(x-bx)**2+(z-by)**2-line*line));
      if(total!==0&&d1<=total&&d2<=total)height=f(start+(d1/total)*f((this.heights[found+1]??0)-start));
    }
    return f(terrain+f(f(height-terrain)*scale));
  }
}
class River extends Spline {
  constructor(v,body){
    super(body);
    if(v!=='0005'&&v!=='0006')throw Error('Unsupported ARIV '+v);
    const r=this.r, list=points(r), width=r.f32();
    r.i32();r.i32();
    this.fn=r.i32();this.fd=clamp01(r.f32());
    this.trench=r.f32();
    this.finish(list,width);
    // AffectorRiver's constructor: three octaves, gain 0.9, normalized for two.
    this.fractal=new MultiFractal({octaves:3,totalOctaves:2,useGain:true,gain:f(.9)});
  }
  affect(x,z,i,amount,c){
    if(!(amount>0)||!within(this.extent,x,z))return;
    const half=f(this.width*.5);
    if(!(half>0&&Number.isFinite(half)))return;
    const old=c.height[i], hit=this.find(x,z,half);
    if(!hit)return;
    const d=Math.abs(hit.distance), desired=f(hit.height-this.trench);
    const sub=f(half*this.fractal.value1(hit.t)), edge=f(sub*f(1-this.fd));
    if(d<=edge)c.height[i]=desired;
    else if(d<=sub)c.height[i]=lerp(desired,old,sqr(f(d/sub)));
  }
}
function affector(tag,v,body,g){
  if(tag==='AHCN'){
    const r=chunk(body,'DATA'), op=r.i32(), h=r.f32();
    return {affect(x,z,i,a,c){
      if(!(a>0))return;
      const old=c.height[i];
      const next=operate(op,old,h,a)??f(f(a*h)+f(f(1-a)*old));
      if(Number.isFinite(next))c.height[i]=next;
    }};
  }
  if(tag==='AHFR'){
    if(v!=='0003')throw Error('Unsupported AHFR '+v);
    const r=chunk(child(body,'DATA'),'PARM'), family=g.fractal(r.i32()), op=r.i32(), scale=r.f32();
    return {affect(x,z,i,a,c){
      if(!(a>0))return;
      const old=c.height[i], h=f(scale*family.value(x,z));
      if(!Number.isFinite(h))return;
      const next=operate(op,old,h,a)??lerp(old,h,a);
      if(Number.isFinite(next))c.height[i]=next;
    }};
  }
  if(tag==='AHTR'){
    const r=chunk(body,'DATA');
    if(v!=='0004')throw Error('Unsupported AHTR '+v);
    const fraction=r.f32(), h=r.f32();
    return {affect(x,z,i,a,c){
      if(!(a>0&&h>0&&Number.isFinite(h)&&Number.isFinite(fraction)))return;
      const old=c.height[i];
      if(!Number.isFinite(old))return;
      const rem=old%h;
      const low=f(old-(old<0&&rem!==0?f(h+rem):f(rem))), mid=f(low+f(h*fraction)), high=f(low+h), denom=f(high-mid);
      const next=old>mid&&denom>0&&Number.isFinite(denom)?lerp(low,high,f(f(old-mid)/denom)):low;
      c.height[i]=lerp(old,next,a);
    }};
  }
  if(tag==='AROA')return new Road(v,body);
  if(tag==='ARIV')return new River(v,body);
}
const affectorTags=new Set(['AHCN','AHFR','AHTR','AROA','ARIV','ACCN','ACRF','ACRH','AENV','AEXC',
  'AFDF','AFDN','AFSC','AFSN','ARCN','AFCN','ASCN','ASRP','APAS','ARIB','AHSM','AHBM','ACBM','ASBM','AFBM']);

// --- Layers ----------------------------------------------------------------

class Layer {
  constructor(node,g,depth=0){
    if(depth>128)throw Error('Invalid terrain layer depth');
    const body=node?.kids?.[0], v=body?.tag;
    if(!['0001','0002','0003','0004'].includes(v))throw Error('Unsupported LAYR '+v);
    this.active=header(body);
    const adta=child(body,'ADTA')?.data;
    if(!adta||adta.length<8)throw Error('Invalid terrain layer data');
    const r=new Reader(adta);
    this.invertBoundaries=r.i32()!==0;
    this.invertFilters=r.i32()!==0;
    Object.assign(this,{boundaries:[],filters:[],affectors:[],layers:[],otherAffectors:0});
    const filters=[];
    for(const item of body.kids){
      const tag=item.tag;
      if(tag==='LAYR'){this.layers.push(new Layer(item,g,depth+1));continue;}
      if(!item.kids||tag==='IHDR')continue;
      const iv=item.kids[0], active=header(iv);
      if(boundaries[tag]){if(active)this.boundaries.push(new boundaries[tag](iv.tag,chunk(iv,'DATA')));}
      else if(tag[0]==='F'){if(active)filters.push([tag,iv]);}
      else if(affectorTags.has(tag)){
        if(!active)continue;
        const a=affector(tag,iv.tag,iv,g);
        if(a)this.affectors.push(a); else this.otherAffectors++;
      }
    }
    // Layer::calculateExtent, only from non-inverted boundaries.
    this.useExtent=!this.invertBoundaries&&this.boundaries.length>0;
    this.extent=emptyRect();
    for(const b of this.boundaries)b.expand(this.extent);
    for(const [tag,iv] of filters)this.filters.push(filter(tag,iv.tag,iv,g,this));
    this.layers=this.layers.filter(l=>l.active);
    this.hasAffectors=this.affectors.length+this.otherAffectors>0;
    this.onlyLayers=!this.boundaries.length&&!this.filters.length&&!this.hasAffectors;
    this.normals=this.filters.some(fl=>fl.normals);
  }
  // Layer::prune, reduced to the height map.
  prune(extent){
    this.pruned=true;
    if(!this.hasAffectors&&!this.layers.length)return true;
    if(this.useExtent&&!intersects(this.extent,extent))return true;
    let open=this.affectors.length>0;
    for(let i=this.layers.length-1;i>=0;i--)if(!this.layers[i].prune(extent))open=true;
    return this.pruned=!open;
  }
  affect(prev,c){
    const {n,dist}=c, layers=this.layers;
    if(this.normals&&c.normalsDirty){normals(c);c.normalsDirty=false;}
    if(this.onlyLayers){
      for(const l of layers)if(!l.pruned)l.affect(prev,c);
      return;
    }
    let map;
    if(this.boundaries.length){
      map=new Float32Array(n*n);
      for(const b of this.boundaries)b.scan(map,c.extent,n);
    }
    const amount=layers.length?new Float32Array(n*n):undefined;
    const filters=this.filters, affectors=this.affectors;
    let deeper=false;
    // Heights are per pole, so skipping poles nobody reads changes nothing.
    for(let z=c.lo;z<=c.hi;z++){
      const wz=f(c.z0+f(z*dist));
      for(let x=c.lo,i=z*n+x;x<=c.hi;x++,i++){
        const wx=f(c.x0+f(x*dist));
        let t=map?map[i]:1;
        if(this.invertBoundaries)t=f(1-t);
        if(t>0){
          for(const fl of filters){
            t=Math.min(t,feather(fl.fn,fl.within(wx,wz,i,c)));
            if(t===0)break;
          }
          if(this.invertFilters)t=f(1-t);
          if(t>0){
            deeper=true;
            const a=f(t*prev[i]);
            for(const af of affectors)af.affect(wx,wz,i,a,c);
            if(affectors.length)c.normalsDirty=true;
          }
        }
        if(amount)amount[i]=f(t*prev[i]);
      }
    }
    if(deeper)for(const l of layers)if(!l.pruned)l.affect(amount,c);
  }
}

// TerrainGenerator: the fractal and bitmap families plus the layer list.
export class Generator {
  constructor(tgen,bitmaps=new Map()){
    const body=child(tgen,'0000');
    if(!body)throw Error('Unsupported TGEN version');
    const groups=body.kids.filter(k=>k.tag==='MGRP');
    this.fractals=new Map();
    for(const fam of groups[0]?.kids?.[0]?.kids??[]){
      const famData=child(fam,'DATA')?.data, mfrc=child(fam,'MFRC')?.kids?.[0], mfrcData=mfrc&&child(mfrc,'DATA')?.data;
      if(!famData||!mfrcData)throw Error('Invalid fractal family');
      const id=new Reader(famData).i32(), r=new Reader(mfrcData);
      const o={seed:r.u32(),useBias:r.i32()!==0,bias:r.f32(),useGain:r.i32()!==0,gain:r.f32(),
        octaves:r.i32(),frequency:r.f32(),amplitude:r.f32(),scaleX:r.f32(),scaleY:r.f32()};
      if(mfrc.tag==='0001'){o.offsetX=r.f32();o.offsetY=r.f32();}
      o.rule=r.i32();
      this.fractals.set(id,new MultiFractal(o));
    }
    this.bitmaps=bitmaps;
    this.unsupported=new Set();
    const lyrs=child(body,'LYRS');
    this.layers=(lyrs?.kids??[]).map(l=>new Layer(l,this)).filter(l=>l.active);
  }
  // Bitmap names must be resolved by the caller before construction.
  static bitmapNames(tgen){
    const groups=child(tgen,'0000')?.kids.filter(k=>k.tag==='MGRP')??[];
    return (groups[1]?.kids?.[0]?.kids??[]).map(fam=>{
      const r=chunk(fam,'DATA'), id=r.i32();
      r.str();
      return [id,r.str()];
    });
  }
  fractal(id){
    const m=this.fractals.get(id);
    if(!m)throw Error('Missing fractal family '+id);
    return m;
  }
  bitmap(id){return this.bitmaps.get(id);}
  // TerrainGenerator::generateChunk, height map only. Poles are laid out
  // row by row from (x0, z0) at the given spacing. Every affector reads and
  // writes only its own pole, so [lo, hi] may skip the normal-only pad rows;
  // the scan extent still spans all n poles, as boundary rounding depends on it.
  generate(x0,z0,n,dist,lo=0,hi=n-1){
    if(!Number.isInteger(n)||n<=0||n>4096||!Number.isFinite(dist)||!Number.isFinite(x0)||!Number.isFinite(z0)||
       !Number.isInteger(lo)||!Number.isInteger(hi)||lo<0||hi>=n||lo>hi)throw Error('Invalid terrain grid');
    const span=f((n-1)*dist);
    const c={x0,z0,n,dist,lo,hi,height:new Float32Array(n*n),
      extent:{x0,y0:z0,x1:f(x0+span),y1:f(z0+span)}};
    const ones=new Float32Array(n*n).fill(1);
    for(let i=this.layers.length-1;i>=0;i--)this.layers[i].prune(c.extent);
    // Slope filters read normals built from every pole, pads included.
    const slope=l=>!l.pruned&&(l.normals||l.layers.some(slope));
    if(this.layers.some(slope)){c.lo=0;c.hi=n-1;}
    c.normalsDirty=true;
    for(const l of this.layers)if(!l.pruned)l.affect(ones,c);
    return c.height;
  }
}
