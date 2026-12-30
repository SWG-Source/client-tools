import { boardingCrews } from '../public/paintings.js';
import * as THREE from '../node_modules/three/build/three.core.js';
import { gunzipSync } from 'node:zlib';
import { skeleton, animation, skinParts, characterModel } from './characters.js';
import { textureName } from './assets.js';
import { prepareRig } from '../public/rig.js';
import { decodeDDS } from '../public/dds.js';

// Sample the same SWG skeleton transforms used by the live character rig.
// Bones are in renderer space (Z reversed), meshes are in archive space.
function pose(assets,joints,stance) {
  const name=stance==='ready' ? 'cbt_rifle_a_standing_ready_idl1'
    : 'cbt_rifle_a_'+stance+'_aimed_idle';
  const clip=animation(assets.file('appearance/animation/all_b_'+name+'.ans'),joints);
  if(!clip || !joints.some(j=>j.name==='hold_r'))return;
  const {boneData,actions}=prepareRig(THREE,{joints,clips:{idle:clip}});
  const root=new THREE.Group(), bones=[];
  for(const {parent,t,rest} of boneData) {
    const b=new THREE.Bone();
    b.name='joint_'+bones.length;
    b.position.fromArray(t);
    b.quaternion.copy(rest);
    (bones[parent]||root).add(b);
    bones.push(b);
  }
  root.updateMatrixWorld(true);
  const skin=new THREE.Skeleton(bones);
  const mixer=new THREE.AnimationMixer(root);
  mixer.clipAction(actions.idle.clip).play();
  mixer.update(.08);
  root.updateMatrixWorld(true);
  skin.update();
  const joint=name=>bones[joints.findIndex(j=>j.name===name)].matrixWorld;
  return {skin:skin.boneMatrices,hand:joint('hold_r')};
}

// All four groups see the same squad at the far end of the passage.
// The near survey crews are illustrations. The scouting party uses posed
// local characters with individual expedition outfits.
const patrol = [
  ['storm',1022,13.4,-.79,'standing'],
  ['storm',1087,14.25,-.56,'kneeling'],
  ['storm',1140,22.8,-.38,'ready'],
  ['storm',1192,16.9,-.15,'standing'],
  ['astromech_r5',949,6.45,-1.04],
  ['mouse_droid',1116,5.85,-.85],
];
function squad(id) {
  if(id!=='boarding-2')return patrol;
  const [left,center,right]=boardingCrews[id];
  return [
    [left,121,1.47,2.22,'standing'],
    [center,521,1.82,2.4,'kneeling'],
    [right,1558,1.69,-3.24,'standing'],
    ...patrol,
  ];
}

const expeditionGear={
  rodian:['shirt/shirt_s03_rebel','armor/rebel_assault/armor_rebel_spec_ops_chest_plate',
    'armor/rebel_assault/armor_rebel_spec_ops_bicep_r','backpack/backpack_s03'],
  sullustan:['shirt/shirt_s03_rebel','jacket/jacket_ace_rebel','goggles/goggles_s01','backpack/backpack_s05'],
  moncal:['shirt/shirt_s03_rebel','armor/rebel_assault/armor_rebel_spec_ops_chest_plate','armor/rebel_assault/armor_rebel_spec_ops_bicep_r',
    'armor/rebel_assault/armor_rebel_spec_ops_bracer_r','backpack/backpack_s01'],
};

function posed(v,j,skin,rig,weapon,item) {
  let x=v.readFloatLE(j),y=v.readFloatLE(j+4),z=-v.readFloatLE(j+8);
  // Leave clearance over the fabric at the shoulders and the back.
  if(item==='belt_s03'){x*=1.10;z*=1.11;}
  if(item==='shirt_s03' && Math.abs(x)<.22)z*=.85;
  if(weapon) {
    const p=new THREE.Vector3(x,y,z).applyMatrix4(rig.hand);
    return [p.x,p.y,-p.z];
  }
  if(!skin || !rig)return [x,y,-z];
  let a=0,b=0,d=0;
  const m=rig.skin;
  // 24-byte geometry and 8-byte skin weights describe the same vertex.
  for(let k=j/3;k<j/3+4;k++) {
    const w=skin[k+4]/255;
    if(!w)continue;
    const i=skin[k]*16;
    a+=w*(x*m[i]+y*m[i+4]+z*m[i+8]+m[i+12]);
    b+=w*(x*m[i+1]+y*m[i+5]+z*m[i+9]+m[i+13]);
    d-=w*(x*m[i+2]+y*m[i+6]+z*m[i+10]+m[i+14]);
  }
  return [a,b,d];
}

const uniformColor={
  pants_s01:[.4,.36,.34],belt_s03:[.32,.28,.24],
};
const skinColor = {
  moncal:[1.12,.73,.47],rodian:[.48,.79,.56],sullustan:[.87,.64,.55],
};

const W=3344,H=1882,F=2160,eye=1.29,horizon=958;
const project=([x,y,z,u,v,nx,ny,nz])=>[W/2+F*x/z,horizon+F*(eye-y)/z,1/z,u/z,v/z,nx/z,ny/z,nz/z];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const unit=v=>{const d=Math.hypot(...v)||1;return v.map(n=>n/d)};

// Average normals at coincident garment vertices, including texture seams.
// Retain sharp edges at recesses, armor plates, panel lines and barrels.
function surfaces(vertices,indices,round) {
  const groups=new Map(),faces=[];
  const adjacent=vertices.map(([x,y,z])=>{
    const key=Math.round(x*1e4)+','+Math.round(y*1e4)+','+Math.round(z*1e4);
    if(!groups.has(key))groups.set(key,[]);
    return groups.get(key);
  });
  for(let i=0;i<indices.length;i+=6){
    const ids=[0,2,4].map(k=>indices.readUInt16LE(i+k));
    const [a,b,c]=ids.map(k=>vertices[k]);
    const x=b[0]-a[0],y=b[1]-a[1],z=b[2]-a[2],u=c[0]-a[0],v=c[1]-a[1],w=c[2]-a[2];
    const n=unit([y*w-z*v,z*u-x*w,x*v-y*u]);
    faces.push([ids,n]);
    for(const k of ids)adjacent[k].push(n);
  }
  // Across a crease use distinct lighting normals but a single geometric
  // normal, or the independently curved triangles will split at the seam.
  const bend=new Map();
  for(const group of groups.values()) {
    const total=[0,0,0];
    for(const n of group)for(let j=0;j<3;j++)total[j]+=n[j];
    const normal=unit(total);
    bend.set(group,group.every(n=>dot(n,normal)>(round ? .15 : .55))?normal:[0,0,0]);
  }
  return faces.map(([ids,n])=>ids.map(k=>{
    const avg=[0,0,0];
    for(const other of adjacent[k])if(round || dot(n,other)>.44) {
      for(let j=0;j<3;j++)avg[j]+=other[j];
    }
    return [...vertices[k],...unit(avg),...bend.get(adjacent[k])];
  }));
}

// Project edge midpoints onto both endpoint tangent planes. One extra
// subdivision is enough to round a close helmet without erasing its visor.
function midpoint(a,b) {
  const p=a.map((v,i)=>(v+b[i])*.5);
  const na=a.slice(8),nb=b.slice(8);
  const delta=[b[0]-a[0],b[1]-a[1],b[2]-a[2]];
  const u=dot(na,delta),v=dot(nb,delta);
  for(let i=0;i<3;i++)p[i]-=.19*(u*na[i]-v*nb[i]);
  return p;
}

function raster(frame,tri,material) {
  const [a,b,c]=tri.map(project);
  const bx=b[0]-a[0],by=b[1]-a[1],cx=c[0]-a[0],cy=c[1]-a[1];
  const det=bx*cy-by*cx;
  if(Math.abs(det)<.001)return;
  const x0=Math.max(0,Math.ceil(Math.min(a[0],b[0],c[0]))),x1=Math.min(W-1,Math.floor(Math.max(a[0],b[0],c[0])));
  const y0=Math.max(0,Math.ceil(Math.min(a[1],b[1],c[1]))),y1=Math.min(H-1,Math.floor(Math.max(a[1],b[1],c[1])));
  const {depth,pixels}=frame;
  const {map,tint,gloss,cutout}=material;
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++) {
    const f=((x-a[0])*cy-(y-a[1])*cx)/det;
    const g=((y-a[1])*bx-(x-a[0])*by)/det;
    if(f<0||g<0||f+g>1)continue;
    const i=y*W+x,h=1-f-g;
    const z=h*a[2]+f*b[2]+g*c[2];
    if(z<depth[i])continue;
    const d=1/z;
    const tu=(h*a[3]+f*b[3]+g*c[3])*d*map.width-.5;
    const tv=(h*a[4]+f*b[4]+g*c[4])*d*map.height-.5;
    const u=Math.floor(tu),v=Math.floor(tv),s=tu-u,t=tv-v;
    const xA=u&(map.width-1),xB=(u+1)&(map.width-1);
    const yA=(v&(map.height-1))*map.width,yB=((v+1)&(map.height-1))*map.width;
    const tex=map.pixels;
    if(cutout && tex[4*(xA+yA)+3]<100)continue;
    depth[i]=z;
    let nx=h*a[5]+f*b[5]+g*c[5],ny=h*a[6]+f*b[6]+g*c[6],nz=h*a[7]+f*b[7]+g*c[7];
    const px=(x-W/2)/F,py=(y-horizon)/F;
    const inv=(nx*px-ny*py+nz>0?-1:1)/(Math.sqrt(nx*nx+ny*ny+nz*nz)||1);
    nx*=inv;ny*=inv;nz*=inv;
    const key=Math.max(0,.82*ny+.54*nx-.18*nz);
    const rim=Math.max(0,.55*ny-.78*nx+.30*nz);
    const spec=gloss*(98*Math.pow(Math.max(0,.25*nx+.59*ny-.76*nz),18)+47*rim**8);
    // Cool overhead strips and warm bounce from the service hatch.
    const edge=material.crew ? Math.max(0,1-Math.abs(nx*px-ny*py+nz))**3 : 0;
    const fog=Math.min(.49,Math.max(0,(d-5.1)*.036));
    for(let k=0;k<3;k++) {
      const albedo=(1-t)*((1-s)*tex[4*(xA+yA)+k]+s*tex[4*(xB+yA)+k])
        +t*((1-s)*tex[4*(xA+yB)+k]+s*tex[4*(xB+yB)+k]);
      const base=albedo*(tint?.[k]??1);
      const intensity=base*(.26+.054*k+(.95-.06*k)*key)+spec+(81-25*k)*rim**4
        +edge*(82+26*k)+(material.crew?Math.max(0,-ny)*(29-k*8):0);
      const lit=intensity<192 ? intensity : 255-63*Math.exp((192-intensity)/63);
      pixels[4*i+k]=lit*(1-fog)+(163+18*k)*fog;
    }
    pixels[4*i+3]=255;
    const yy=Math.round(2*(horizon+F*eye*z)-y);
    if(yy>=0 && yy<H){
      const j=yy*W+x;
      if(z>frame.reflected[j]){
        frame.reflected[j]=z;
        frame.mirror[j]=frame.colors[i];
      }
    }
  }
}

// Blend a vertically scattered reflection and a soft contact shadow into
// transparent areas of the layer. png() expects premultiplied samples.
function deck({pixels,depth,reflected,mirror,contact},party) {
  // Bright deck under the guard squad. Only the near droids touch this pass.
  const patches=party.filter(member=>!member[4]).map(([name,x,z])=>{
    const scale=F/z;
    const size=name==='mouse_droid' ? .36 : .64;
    return [x*2,horizon+scale*eye,size*scale,.17*scale];
  });
  const samples=new Uint8Array(mirror.buffer);
  for(let y=horizon;y<H;y++)for(let x=0;x<W;x++) {
    const i=y*W+x;
    if(depth[i])continue;
    let shadow=contact[i]/255;
    for(const [cx,cy,rx,ry] of patches) {
      if(Math.abs(y-cy)>ry*2.5 || Math.abs(x-cx)>rx*2)continue;
      const q=((x-cx)/rx)**2+((y-cy)/ry)**2;
      shadow=Math.max(shadow,.32*Math.exp(-q*1.7));
    }
    let alpha=0;
    for(let offset=-28;offset<=28;offset+=4) {
      const j=i+offset*W,z=reflected[j];
      if(!z)continue;
      const delta=Math.max(0,y-horizon-F*eye*z);
      const weight=(1-shadow)*(z<.1 ? .014 : .038)*Math.exp(-delta*.0045)*(1-Math.abs(offset)/36);
      for(let k=0;k<3;k++)pixels[i*4+k]+=weight*samples[j*4+k];
      alpha+=weight;
    }
    for(let k=0;k<3;k++)pixels[i*4+k]+=shadow*(16+k*4);
    pixels[i*4+3]=(shadow+alpha)*255;
  }
}

export function boarding(assets,encode,id) {
  const party=squad(id);
  const joints=skeleton(assets.file('appearance/skeleton/all_b.skt'));
  if(!joints.some(j=>j.name==='hold_r'))return;
  const pixels=new Uint8ClampedArray(W*H*4);
  const frame={pixels,contact:new Uint8Array(W*H),colors:new Uint32Array(pixels.buffer),depth:new Float32Array(W*H),
    reflected:new Float32Array(W*H),mirror:new Uint32Array(W*H)};
  const maps=new Map(),poses=new Map();
  const texture=(name,shader)=>assets.register(textureName(shader || assets.file(name)));
  for(const [kind,center,d,yaw,stance] of party) {
    const [species]=kind.split('_');
    const scale=species==='sullustan' ? .92 : 1;
    const crew=stance && kind!=='storm';
    const parts=[];
    let bones=joints;
    if(crew) {
      const outfit=[...expeditionGear[species],'pants/pants_s01','belt/belt_s03'].map(name=>{
        const split=name.lastIndexOf('/');
        return 'object/tangible/wearables/'+name.slice(0,split)+'/shared_'+name.slice(split+1)+'.iff';
      });
      const model=characterModel(n=>assets.file(n),texture,'object/creature/player/shared_'+kind+'.iff',outfit);
      if(!model?.parts.length)return;
      bones=model.joints;
      parts.push(...model.parts);
    }
    if(!crew){
      const item=stance?'stormtrooper':kind;
      const mesh=assets.file('appearance/mesh/'+item+'_l0.mgn');
      if(!mesh)return;
      parts.push(...skinParts(mesh,texture,stance?bones:[]));
    }
    let rig;
    if(stance) {
      const key=stance;
      if(!poses.has(key))poses.set(key,pose(assets,bones,stance));
      rig=poses.get(key);
      if(!rig)return;
    }
    if(stance){
      const arm=crew?'carbine_dh17':'carbine_e11';
      const raw=assets.resource(assets.register('appearance/mesh/wp_'+arm+'_combined_l0.msh'));
      if(!raw)return;
      for(const part of JSON.parse(gunzipSync(raw.bytes)))parts.push({...part,weapon:true});
    }
    let drawn=false;
    for(const part of parts) {
      if(!maps.has(part.texture)) {
        const tex=assets.resource(part.texture);
        if(!tex)continue;
        const map=decodeDDS(Uint8Array.from(tex.bytes).buffer);
        if(!map)continue;
        map.name=assets.sourceFor(part.texture).split('/').pop().split('.')[0];
        maps.set(part.texture,map);
      }
      const v=Buffer.from(part.v,'base64'),indices=Buffer.from(part.i,'base64');
      const skin=part.skin&&Buffer.from(part.skin,'base64'),map=maps.get(part.texture);
      const tint=uniformColor[map.name] || (/^(rod|mon|sul)_/.test(map.name)?skinColor[species]:null);
      const gloss=crew && !part.weapon ? .22 : 1;
      const fabric=crew && /^(jacket|backpack|shirt)_/.test(map.name);
      const cloth=species==='moncal'?[.89,.54,.29]:species==='rodian'?[.45,.58,.67]:[.9,.46,.3];
      const material={map,tint:fabric?cloth:tint,gloss,cutout:part.cutout,crew};
      const vertices=Array.from({length:v.length/24},(_,i)=>{
        const [a,b,localZ]=posed(v,i*24,skin,rig,part.weapon,map.name);
        const z=localZ+Math.max(0,b-1)*(stance==='kneeling' ? .08 : .135);
        const y=b;
        return [(center*2-W/2)*d/F+scale*(a*Math.cos(yaw)+z*Math.sin(yaw)),y*scale,
          d+scale*(a*Math.sin(yaw)-z*Math.cos(yaw)),v.readFloatLE(i*24+12),v.readFloatLE(i*24+16)];
      });
      // Only droids are near enough to cast a visible contact shadow.
      for(const [x,y,z] of vertices) {
        if(stance || y>.082)continue;
        const cx=W/2+F*x/z,cy=horizon+F*eye/z;
        const rx=F*.116/z,ry=rx*.39;
        for(let row=Math.max(0,Math.floor(cy-ry));row<=cy+ry && row<H;row++){
          for(let col=Math.max(0,Math.floor(cx-rx));col<=cx+rx && col<W;col++){
            const index=row*W+col;
            const w=1-((col-cx)/rx)**2-((row-cy)/ry)**2;
            if(w>0)frame.contact[index]=Math.max(frame.contact[index],w*w*220);
          }
        }
      }
      for(const tri of surfaces(vertices,indices,/^(sul|mon|rod)_/.test(map.name))){
        if(d<5 && stance && !part.weapon && !['shirt_s03','vest_s03','pants_s01'].includes(map.name)) {
          const [a,b,c]=tri,ab=midpoint(a,b),ac=midpoint(a,c),bc=midpoint(b,c);
          for(const sub of [[a,ab,ac],[b,bc,ab],[c,ac,bc],[ab,bc,ac]])raster(frame,sub,material);
        } else raster(frame,tri,material);
      }
      drawn=true;
    }
    if(!drawn)return;
  }
  deck(frame,party);
  return {type:'image/png',bytes:encode(pixels,W,H)};
}
