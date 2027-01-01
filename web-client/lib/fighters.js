import { gunzipSync, deflateSync, crc32 } from 'node:zlib';
import { boarding } from './boarding.js';
import { skinParts } from './characters.js';
import { chunks, portalCells, textureName } from './assets.js';
import { decodeDDS } from '../public/dds.js';

import { views, capital, transports, sentries, army, boardingModels, modelIds } from './splash-models.js';
export { modelIds };

const mesh = name => 'appearance/mesh/'+name+'_l0.msh';

// A hardpoint is a row-major local 3x4 transform. The Lancer has port,
// starboard and ventral mounts in addition to the dorsal guns.
function mounts(assets,name) {
  const lod=assets.file('appearance/lod/'+name+'.lod'), mounts=new Map();
  if(lod)chunks(lod,(tag,b)=>{
    if(tag!=='HPNT' || b.length<49)return;
    mounts.set(b.toString('latin1',48).split('\0')[0],
      Array.from({length:12},(_,i)=>b.readFloatLE(4*i)));
  });
  return mounts;
}

function compose(a,b) {
  return b.map((_,i)=>{
    const row=i-i%4, col=i%4;
    return a[row]*b[col]+a[row+1]*b[col+4]+a[row+2]*b[col+8]+(col===3?a[row+3]:0);
  });
}

function* lancerGuns(assets) {
  const sockets=mounts(assets,'imperial_lancer');
  for(const type of ['turret','cannon']) {
    const stem='imperial_lancer_'+type;
    const pitch=mounts(assets,stem+'_base').get('turretpitch1');
    const body=mounts(assets,stem+'_body');
    for(const [slot,base] of sockets) {
      if(!slot.startsWith(type+'yaw'))continue;
      yield [mesh(stem+'_base'),base];
      if(!pitch)continue;
      const pivot=compose(base,pitch);
      yield [mesh(stem+'_body'),pivot];
      for(const [name,barrel] of body)if(name.startsWith('turretbarrel'))
        yield [mesh(stem+'_barrel'),compose(pivot,barrel)];
    }
  }
}

function* hulls(assets,id) {
  if(id==='cr90') {
    for(let i=0;i<4;i++)yield [mesh('corellian_corvette_l0_c'+i)];
  } else if(id==='nebulon') {
    yield [mesh('nebulon_frigate')];
  } else if(id==='lancer') {
    for(let i=0;i<3;i++)yield [mesh('imperial_lancer_l0_c'+i)];
    yield* lancerGuns(assets);
  } else if(id==='tie') {
    yield [mesh('tie_fighter')];
  } else if(id==='xwing') {
    yield [mesh('xwing_body')];
    for(const spar of ['pos','neg']) {
      const s=Math.sin(.225)*(spar==='pos'?1:-1), c=Math.cos(.225);
      const roll=[c,-s,0,0,s,c,0,0,0,0,1,0];
      yield [mesh('xwing_wing_'+spar),roll];
      for(const part of ['engine','weapon1'])yield [mesh('xwing_'+part+'_'+spar+'_s01'),roll];
    }
  } else if(transports.includes(id)) {
    const portal=assets.file('appearance/'+id+'.pob');
    const path=portal && portalCells(portal)[0]?.mesh;
    if(path)yield [path];
  } else if(Object.hasOwn(sentries,id)) {
    yield ['appearance/mesh/'+sentries[id]];
  } else if(Object.hasOwn(army,id)) {
    for(const mesh of army[id])yield ['appearance/mesh/'+mesh+'_l0.mgn'];
    if(id==='imperial')
      yield ['appearance/mesh/wp_carbine_e11_combined_l0.msh',[0,0,0,true]];
  } else if(id==='destroyer') {
    // Component meshes use hull coordinates. Mounted pieces use the ship's
    // hardpoints, including the two generators and the recessed hangar.
    const lod=assets.file('appearance/lod/'+capital+'_space.lod');
    if(!lod)return;
    const mounts=new Map();
    chunks(lod,(tag,b)=>{
      if(tag!=='HPNT' || b.length<49)return;
      const name=b.toString('latin1',48).split('\0')[0];
      if(/^star_destroyer_(bridge|hangar|shieldtower_[12])$/.test(name))
        mounts.set(name,[3,7,11].map(i=>b.readFloatLE(4*i)));
    });
    if(!mounts.has(capital+'_hangar'))return;
    for(let i=0;i<55;i++)yield ['appearance/mesh/'+capital+'_space_l0_c'+i+'_l0.msh'];
    mounts.set(capital+'_hangar_detail',mounts.get(capital+'_hangar'));
    for(const [name,pos] of mounts)yield ['appearance/mesh/'+name+'_l0.msh',pos];
  }
}

// The inner toes of each AT-AT foot extend across the centreline in
// bind pose. Use the mesh joint for each vertex, including toe tips.
function walkerParts(assets,path) {
  const file=assets.file(path);
  if(!file)return;
  const joints=[];
  chunks(file,(tag,b)=>{
    if(tag==='XFNM')for(const name of b.toString('latin1').split('\0')) {
      if(!name)continue;
      const side=/^(?:b|f)?([lr])(?:_|hip|leg|knee|shin|ankle|toe)/.exec(name)?.[1];
      joints.push({name,leg:/gun|turret/.test(name)?0:side==='l'?-1:side==='r'?1:0});
    }
  });
  const texture=name=>assets.register(textureName(assets.file(name)));
  return skinParts(file,texture,joints).map(part=>{
    if(!part.skin)return part;
    const skin=Buffer.from(part.skin,'base64');
    const legs=Int8Array.from({length:skin.length/8},(_,i)=>joints[skin[i*8]]?.leg??0);
    return {...part,legs};
  });
}

function camera(id,v,j,offset=[0,0,0],leg=0) {
  let x=v.readFloatLE(j),y=v.readFloatLE(j+4),z=v.readFloatLE(j+8);
  if(offset.length===12) {
    [x,y,z]=[0,4,8].map(i=>x*offset[i]+y*offset[i+1]+z*offset[i+2]+offset[i+3]);
  } else {
    x+=offset[0]; y+=offset[1]; z+=offset[2];
  }
  let u,w,d;
  if(Object.hasOwn(sentries,id)) {
    // Pose the armed model at the edge of the pit. Keep both soles level,
    // angle the rifles away from the shins, and turn the guards inward.
    if(id==='ig88') {
      const side=Math.sign(x);
      const spread=Math.min(.83,Math.max(0,1.24-y));
      if(offset[3]) {
        x+=side*(.089+(1.25-y)*(side>0?.56:.36));
        z+=.092+(1.25-y)*.18;
      } else if(Math.abs(x)>.18 && y>1.1) {
        const arm=Math.max(0,1.765-y);
        x+=side*arm*.16;
        z+=arm*.17;
      } else {
        x+=side*spread*.19;
        z-=side*spread*.15;
      }
    }
    const yaw=id==='ig88'?-.255:.818, pitch=id==='ig88'?-.059:.042;
    const ahead=z*Math.cos(yaw)-x*Math.sin(yaw);
    u=x*Math.cos(yaw)+z*Math.sin(yaw);
    w=-y*Math.cos(pitch)+ahead*Math.sin(pitch);
    d=y*Math.sin(pitch)+ahead*Math.cos(pitch);
  } else if(Object.hasOwn(views,id)) {
    const [yaw,pitch]=views[id], ahead=z*Math.cos(yaw)-x*Math.sin(yaw);
    u=x*Math.cos(yaw)+z*Math.sin(yaw);
    w=-y*Math.cos(pitch)+ahead*Math.sin(pitch);
    d=y*Math.sin(pitch)+ahead*Math.cos(pitch);
  } else if(id==='destroyer') {
    const a=.68*x+.733*(z+580),b=.68*(z+580)-.733*x;
    const h=-.925*y+.38*b;
    d=-.38*y-.925*b;
    const f=3900/(3900-d);
    u=(.952*a+.306*h)*f;
    w=(.952*h-.306*a)*f;
    d*=f;
  } else if(Object.hasOwn(army,id)) {
    // In this view +X is camera-side. Set those feet a short step back
    // while keeping all soles level and the pads rigid below the ankles.
    if(id==='atat')z-=leg*Math.min(1.32,Math.max(0,12-y)*.13);
    if(id==='atst')z-=leg*Math.min(.43,Math.max(0,4.7-y)*.11);
    if(id==='imperial') {
      // The trooper faces +Z in the bind pose. Bring the hands together
      // at chest height and widen the stance for the rifle.
      if(offset[3]) {
        x-=.12; y+=1.36; z+=.37;
      } else if(Math.abs(x)>.205 && y>.78 && y<1.54) {
        const arm=Math.min(1,(Math.abs(x)-.205)/.33);
        const s=Math.sign(x);
        z+=arm*(s>0 ? .55:.29);
        y+=arm*arm*.46;
        x=s*(.205+.09*Math.sin(Math.PI*arm))-(s>0 ? .32:.08)*arm;
      } else if(y<.91) {
        const sign=Math.sign(x);
        z+=sign*(.91-y)*.13;
        x+=sign*(.91-y)*.21;
      }
    }
    const yaw=id==='atat'?-1.017:id==='atst'?-.64:-.34;
    const f=z*Math.cos(yaw)-x*Math.sin(yaw);
    u=x*Math.cos(yaw)+z*Math.sin(yaw);
    if(id==='imperial') {
      w=-y*Math.cos(-.06)+f*Math.sin(-.06);
      d=f*Math.cos(-.06)+y*Math.sin(-.06);
    } else {
      // A low telephoto camera sees the underside of the hull and the
      // top of each foot. Nearer feet project lower on the same plane.
      const distance=id==='atat'?93:79;
      const scale=distance/(distance-f);
      u*=scale;
      const eye=id==='atat'?8.4:5.8;
      w=(eye-y)*scale-eye;
      d=f*scale;
    }
  } else {
    u=x;
    w=-.54*z-.842*y;
    d=-.842*z+.54*y;
  }
  return [u,w,d,v.readFloatLE(j+12),v.readFloatLE(j+16),leg<0];
}

// Orthographic rasterization, with per-face key and reflected planet light.
function triangle(a,b,c,map,depth,pixels,size,height,id) {
  const bx=b[0]-a[0], by=b[1]-a[1], bz=b[2]-a[2];
  const cx=c[0]-a[0], cy=c[1]-a[1], cz=c[2]-a[2];
  const det=bx*cy-by*cx;
  if (Math.abs(det)<.001) return;
  const nx=by*cz-bz*cy, ny=bz*cx-bx*cz;
  const norm=Math.hypot(nx,ny,det)*Math.sign(det);
  const light=Math.max(0,((id==='nebulon' ? .57:-.57)*nx-ny*.78+det*.17)/norm);
  const fill=Math.max(0,(.13*nx+.95*ny+.14*det)/norm);
  const left=Math.max(0,Math.ceil(Math.min(a[0],b[0],c[0]))), right=Math.min(size-1,Math.floor(Math.max(a[0],b[0],c[0])));
  const top=Math.max(0,Math.ceil(Math.min(a[1],b[1],c[1]))), bottom=Math.min(height-1,Math.floor(Math.max(a[1],b[1],c[1])));
  for(let y=top;y<=bottom;y++) for(let x=left;x<=right;x++) {
    const f=((x-a[0])*cy-(y-a[1])*cx)/det;
    const g=((y-a[1])*bx-(x-a[0])*by)/det;
    if(f<0 || g<0 || f+g>1) continue;
    const i=y*size+x, z=a[2]+bz*f+cz*g;
    if (z<depth[i]) continue;
    const u=Math.floor((a[3]*(1-f-g)+b[3]*f+c[3]*g)*map.width)&(map.width-1);
    const v=Math.floor((a[4]*(1-f-g)+b[4]*f+c[4]*g)*map.height)&(map.height-1);
    const p=(u+v*map.width)*4;
    if(map.cutout && map.pixels[p+3]<128)continue;
    depth[i]=z;
    if(Object.hasOwn(sentries,id)) {
      // Steel in warm backlight with a cold edge from the containment field.
      const guard=id==='droideka';
      const rim=(1-Math.abs(det/norm))**2, sheen=light**8*(guard?.52:1);
      const tone=.28+light*(guard?.93:1.25)+fill*.20;
      pixels[i*4]=map.pixels[p]*tone*1.14+sheen*88+rim*(guard?58:211)+12;
      pixels[i*4+1]=map.pixels[p+1]*tone+sheen*81+rim*(guard?130:145)+8;
      pixels[i*4+2]=map.pixels[p+2]*tone*.95+sheen*69+rim*(guard?218:73)+12;
      pixels[i*4+3]=255;
      continue;
    }
    if(Object.hasOwn(army,id)){
      const value=.27*map.pixels[p]+.55*map.pixels[p+1]+.18*map.pixels[p+2];
      const sun=Math.max(0,(-nx*.71-ny*.66+det*.19)/norm);
      const base=value*(.39+.67*sun)*(a[5] ? .62 : 1);
      pixels[i*4]=base*1.04+32;
      pixels[i*4+1]=base*.85+23;
      pixels[i*4+2]=base*.67+21;
      pixels[i*4+3]=255;
      continue;
    }
    if(!Object.hasOwn(views,id)) {
      // Warm grazing sunlight and cooler light reflected by the planet.
      const sun=Math.max(0,(-.84*nx-.51*ny+.09*det)/norm);
      const bounce=Math.max(0,(.24*nx+.96*ny+.14*det)/norm);
      const tone=map.pixels[p]*.32+map.pixels[p+1]*.51+map.pixels[p+2]*.17;
      const base=Math.max(0,tone-36);
      const lamps=map.lit && tone>160 ? 125 : 0;
      pixels[i*4]=(base*.82+.18*map.pixels[p])*(.24+sun*.92+bounce*.28)+lamps+3;
      pixels[i*4+1]=(base*.82+.18*map.pixels[p+1])*(.3+sun*.82+bounce*.39)+lamps+6;
      pixels[i*4+2]=(base*.82+.18*map.pixels[p+2])*(.36+sun*.68+bounce*.51)+lamps+10;
      pixels[i*4+3]=255;
      continue;
    }
    if(id==='tie' || id==='xwing') {
      // A narrow rim keeps small silhouettes legible after downsampling.
      const edge=58*(1-Math.abs(det/norm))**2;
      pixels[i*4]=map.pixels[p]*(.71+1.42*light)+edge;
      pixels[i*4+1]=map.pixels[p+1]*(.82+1.25*light)+edge;
      pixels[i*4+2]=map.pixels[p+2]*(1.02+light)+edge;
      pixels[i*4+3]=255;
      continue;
    }
    pixels[i*4]=map.pixels[p]*(.21+1.47*light+.13*fill);
    pixels[i*4+1]=map.pixels[p+1]*(.24+1.12*light+.32*fill);
    pixels[i*4+2]=map.pixels[p+2]*(.34+.8*light+.61*fill);
    pixels[i*4+3]=255;
  }
}

// Downsample with premultiplied alpha to avoid dark silhouettes on engine glows.
function png(pixels,size,height) {
  const side=size/2;
  const rows=Buffer.alloc(height/2*(side*4+1));
  for(let y=0;y<height/2;y++) for(let x=0;x<side;x++) {
    const i=(y*size+x)*8, j=i+4*size, out=y*(side*4+1)+1+4*x;
    const count=(pixels[i+3]+pixels[i+7]+pixels[j+3]+pixels[j+7])/255;
    if(!count)continue;
    for(let k=0;k<3;k++) rows[out+k]=(pixels[i+k]+pixels[i+4+k]+pixels[j+k]+pixels[j+4+k])/count;
    rows[out+3]=Math.round(count*255/4);
  }
  function chunk(name,data) {
    const buffer=Buffer.alloc(12+data.length);
    buffer.writeUInt32BE(data.length);
    buffer.write(name,4);
    data.copy(buffer,8);
    buffer.writeUInt32BE(crc32(buffer.subarray(4,-4)),buffer.length-4);
    return buffer;
  }
  const header=Buffer.alloc(13);
  header.writeUInt32BE(side); header.writeUInt32BE(height/2,4);
  header[8]=8; header[9]=6;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    chunk('IDAT',deflateSync(rows,{level:1})),chunk('IEND',Buffer.alloc(0))]);
}

export function fighterImage(assets,id) {
  if(!modelIds.includes(id))return;
  if(boardingModels.includes(id))return boarding(assets,png,id);
  const destroyer=id==='destroyer', frigate=id==='nebulon' || id==='lancer';
  const size=destroyer?3344:frigate?2048:1024, height=destroyer?1882:frigate?1280:1024;
  const groups=[], maps=new Map();
  let l=Infinity,r=-Infinity,t=Infinity,b=-Infinity;
  for(const [path,offset] of hulls(assets,id)) {
    const walker=id==='atat'||id==='atst';
    const model=!walker && assets.resource(assets.register(path));
    const parts=walker ? walkerParts(assets,path) : model && JSON.parse(gunzipSync(model.bytes));
    if(!parts?.length) {
      if((id==='lancer' || id==='cr90') && path.includes('_l0_c'))return;
      if(id==='xwing' && /body|wing_wing/.test(path))return;
      if(destroyer && /_c0_l0|_bridge_|_hangar_l0/.test(path))return;
      continue;
    }
    for(const part of parts) {
      // The display mesh has both blasters in hand. Omit its separate plinth.
      const material=id==='ig88' ? assets.sourceFor(part.texture) : '';
      if(material==='texture/frn_statue_ig88.dds')continue;
      const pose=id==='ig88'?[0,0,0,/dlt20a|carbinea/.test(material)]:offset;
      if(!maps.has(part.texture)){
        const texture=assets.resource(part.texture);
        if(!texture)continue;
        const map=decodeDDS(Uint8Array.from(texture.bytes).buffer);
        if(!map)continue;
        map.lit=/windows|lights/i.test(assets.sourceFor(part.texture));
        map.cutout=/alpha|grate/i.test(assets.sourceFor(part.texture));
        maps.set(part.texture,map);
      }
      const v=Buffer.from(part.v,'base64'), indices=Buffer.from(part.i,'base64');
      const vertices=Array.from({length:v.length/24},(_,i)=>camera(id,v,i*24,pose,part.legs?.[i]));
      for(const [x,y] of vertices){
        l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);
      }
      groups.push({vertices,indices,map:maps.get(part.texture)});
    }
  }
  if(!groups.length || !(l<r && t<b))return;
  const depth=new Float32Array(size*height).fill(-Infinity);
  const pixels=new Uint8ClampedArray(size*height*4);
  const scale=Math.min(size*.89/(r-l),height*(destroyer ? .66:.9)/(b-t));
  for(const {vertices,indices,map} of groups) {
    for(const v of vertices) {
      v[0]=size*.5+(v[0]-(l+r)/2)*scale;
      v[1]=height*(destroyer ? .396:.5)+(v[1]-(t+b)/2)*scale;
      v[2]*=scale;
    }
    const at=i=>vertices[indices.readUInt16LE(i)];
    for(let i=0;i<indices.length;i+=6)triangle(at(i),at(i+2),at(i+4),map,depth,pixels,size,height,id);
  }
  if(!pixels.some(Boolean))return;
  return {type:'image/png',bytes:png(pixels,size,height)};
}
