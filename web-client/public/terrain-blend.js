// Draw the existing indexed leaf fans with one Lambert material, including
// its scene lights, fog and shadow receiver. No extra coplanar draw passes.
import {decodeDDSMipmaps} from './dds.js';

const key=k=>typeof k==='string'&&/^[0-9a-f]{24}$/.test(k);
const expect=ok=>{if(!ok)throw Error('Unsupported terrain blend');};

function records(s){
  const {nx,nz,x0,z0,tiles,materials,blend}=s;
  expect(blend?.v===1&&s.step===4&&[nx,nz].every(n=>Number.isInteger(n)&&n>0&&n<=512)&&
    [x0,z0].every(x=>Number.isFinite(x)&&x%4===0)&&tiles?.length===nx*nz&&
    Array.isArray(materials)&&materials.length&&materials.length<=64&&
    Array.isArray(blend.masks)&&blend.masks.length===3&&
    new Set(blend.masks).size===3&&typeof blend.cells==='string'&&blend.cells.length===4*Math.ceil(nx*nz*8/3));
  for(let i=0;i<materials.length;i++)expect(materials[i]&&key(materials[i].texture)&&(materials[i].normal==null||key(materials[i].normal)));
  for(let i=0;i<3;i++)expect(key(blend.masks[i]));
  const bytes=Uint8Array.from(atob(blend.cells),v=>v.charCodeAt(0));
  expect(bytes.length===nx*nz*8);
  let any=false;
  for(let i=0,p=0;i<tiles.length;i++,p+=8){
    expect(bytes[p]===tiles[i]+1&&bytes[p]>0&&bytes[p+4]===2);
    for(let j=0;j<=3;j++){
      const id=bytes[p+j], turn=bytes[p+j+4];
      expect(id<=materials.length);
      if(j){
        expect(id?bytes[p+j-1]&&turn<16&&(turn&3)!==0:turn===0);
        if(id)any=true;
      }
      // No normal for a_simple. Carry an explicit no-detail bit so its
      // contribution uses the interpolated geometry basis without a read.
      if(id&&!materials[id-1].normal)bytes[p+j]|=128;
    }
  }
  expect(any);
  return bytes;
}

const declarations=`
varying vec2 surfaceXZ;
uniform vec2 surfaceOrigin;
uniform highp sampler2DArray surfacePigment;
uniform highp sampler2DArray surfaceRelief;
uniform sampler2D surfaceIndex;
uniform sampler2D surfaceMask;
vec2 surfaceTurn(vec2 p,int r){
  if(r==1)return vec2(-p.y,p.x);
  if(r==2)return -p;
  if(r==3)return vec2(p.y,-p.x);
  return p;
}
void readLayer(int id,vec2 uv,vec2 dx,vec2 dy,out vec3 color,out vec3 slopes){
  vec3 q=vec3(uv,float((id&127)-1));
  color=textureGrad(surfacePigment,q,dx,dy).rgb;
  slopes=vec3(0.,0.,1.);
  if((id&128)==0)slopes=2.*textureGrad(surfaceRelief,q,dx,dy).rgb-1.;
}`;

const paint=`
vec2 tileXZ=(surfaceXZ-surfaceOrigin)*.25;
ivec2 extent=textureSize(surfaceIndex,0)/ivec2(2,1);
ivec2 texel=clamp(ivec2(floor(tileXZ)),ivec2(0),extent-1);
vec2 local=tileXZ-vec2(texel);
local.y=1.-local.y;
texel.x*=2;
ivec4 ids=ivec4(texelFetch(surfaceIndex,texel,0)*255.+.5);
ivec4 turns=ivec4(texelFetch(surfaceIndex,texel+ivec2(1,0),0)*255.+.5);
vec2 paintUV=surfaceXZ*vec2(.25,-.25);
vec2 paintDx=dFdx(paintUV),paintDy=dFdy(paintUV);
vec3 groundPaint,groundSlope;
readLayer(ids.x,paintUV,paintDx,paintDy,groundPaint,groundSlope);
for(int k=1;k<4;k++){
  if(ids[k]==0)break;
  int r=turns[k]>>2;
  vec2 tc=surfaceTurn(local-.5,r)+.5;
  float a=textureGrad(surfaceMask,tc,surfaceTurn(paintDx,r),surfaceTurn(paintDy,r))[(turns[k]&3)-1];
  vec3 over,relief;
  readLayer(ids[k],paintUV,paintDx,paintDy,over,relief);
  groundPaint=mix(groundPaint,over,a);
  groundSlope=mix(groundSlope,relief,a);
}
diffuseColor.rgb*=groundPaint;`;

// Project +X onto the terrain tangent plane. Native J is cross(N,I)
// before the SWG +Z to Three -Z reflection, so the reflected cross flips.
const perturb=`
vec3 groundEast=mat3(viewMatrix)*vec3(1.,0.,0.);
vec3 terrainB=cross(groundEast,normal);
if(dot(terrainB,terrainB)>1e-8){
  terrainB=normalize(terrainB);
  vec3 terrainT=cross(normal,terrainB);
  vec3 reliefVector=mat3(terrainT,terrainB,normal)*groundSlope;
  if(dot(reliefVector,reliefVector)>1e-8)normal=normalize(reliefVector);
}`;

function pyramid(depth){
  const levels=[];
  for(let w=256;w;w>>=1)levels.push({width:w,height:w,data:new Uint8Array(w*w*4*depth)});
  return levels;
}

// Reuse only data already owned by a still-resident material on this
// request function. Releasing it also retires its lookup record. No cache
// survives the final terrain draw or crosses sessions.
const resident=new WeakMap();

// Optional. A missing member, stale request, unsupported chain or no blend
// hands the caller back its ordinary per-material base draw.
export async function terrainBlend({THREE,surface,resource,signal,rank,anisotropy=1}){
  if(!surface?.blend||typeof resource!=='function'||signal?.aborted)return;
  const owned=[];
  try{
    const index=records(surface), {nx,nz,x0,z0,materials,blend}=surface;
    const count=materials.length, paintMaps=pyramid(count), normalMaps=pyramid(count), mask=pyramid(1);
    const prior=resident.get(resource);
    const handoff=new Map();
    async function load(id,levels,slot,coverage=false){
      handoff.set(id,{levels,slot,coverage});
      const cached=prior?.get(id);
      if(cached&&cached.coverage===coverage){
        for(let i=0;i<levels.length;i++){
          const {data,width}=levels[i],src=cached.levels[i].data,n=width*width*4;
          if(coverage){
            for(let k=0;k<n;k+=4)data[k+slot]=src[k+cached.slot];
          }else data.set(src.subarray(cached.slot*n,(cached.slot+1)*n),slot*n);
        }
        return;
      }
      expect(!signal?.aborted);
      const bytes=await resource(id,'texture',rank);
      expect(bytes&&!signal?.aborted);
      const view=ArrayBuffer.isView(bytes)?new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength):new DataView(bytes);
      expect(view.byteLength>=128);
      const w=view.getUint32(16,true),skip=Math.log2(w/256);
      expect(view.getUint32(12,true)===w&&Number.isInteger(skip)&&skip>=0&&skip<=4&&view.getUint32(112,true)===0);
      const chain=decodeDDSMipmaps(bytes,skip);
      expect(chain.length===levels.length);
      for(let i=0;i<chain.length;i++){
        const {data,width}=levels[i],{pixels}=chain[i];
        expect(pixels.length===4*width*width);
        if(coverage){
          for(let k=0;k<pixels.length;k+=4)data[k+slot]=pixels[k+3];
        }else data.set(pixels,slot*pixels.length);
      }
    }
    // Bound concurrent decode, reuse the request cache for overlapping grids.
    let cursor=0;
    async function worker(){
      while(cursor<count+3){
        const i=cursor++;
        if(i<count){
          await load(materials[i].texture,paintMaps,i);
          if(materials[i].normal)await load(materials[i].normal,normalMaps,i);
        }else await load(blend.masks[i-count],mask,i-count,true);
      }
    }
    try{await Promise.all([worker(),worker(),worker()]);}catch(e){cursor=count+3;throw e;}
    expect(!signal?.aborted);
    function own(map){owned.push(map);map.needsUpdate=true;return map;}
    function linear(map){
      map.minFilter=THREE.LinearMipmapLinearFilter;
      map.magFilter=THREE.LinearFilter;
      map.anisotropy=Math.max(1,Math.min(16,Number.isFinite(anisotropy)?anisotropy:1));
      return own(map);
    }
    function atlas(chain,srgb){
      // RGBAFormat uses Three's uncompressed array upload with supplied
      // per-level bytes (DataArrayTexture would upload just level zero).
      const map=new THREE.CompressedArrayTexture(chain,256,256,count,THREE.RGBAFormat);
      map.wrapS=map.wrapT=THREE.RepeatWrapping;
      if(srgb)map.colorSpace=THREE.SRGBColorSpace;
      return linear(map);
    }
    const maskTexture=new THREE.DataTexture(mask[0].data,256,256);
    maskTexture.mipmaps=mask;
    const uniforms={
      surfaceOrigin:{value:new THREE.Vector2(x0,z0)},
      surfaceIndex:{value:own(new THREE.DataTexture(index,2*nx,nz))},
      surfaceMask:{value:linear(maskTexture)},
      surfacePigment:{value:atlas(paintMaps,true)},
      surfaceRelief:{value:atlas(normalMaps,false)},
    };
    const material=new THREE.MeshLambertMaterial();
    material.customProgramCacheKey=()=> 'native-leaf-blend-v1';
    material.onBeforeCompile=shader=>{
      Object.assign(shader.uniforms,uniforms);
      shader.vertexShader='varying vec2 surfaceXZ;\n'+shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\nsurfaceXZ=position.xz*vec2(1.,-1.);');
      shader.fragmentShader=declarations+'\n'+shader.fragmentShader
        .replace('#include <map_fragment>',paint)
        .replace('#include <normal_fragment_maps>',perturb);
    };
    resident.set(resource,handoff);
    material.addEventListener('dispose',()=>{
      if(resident.get(resource)===handoff)resident.delete(resource);
      handoff.clear();
      for(const t of owned.splice(0))t.dispose();
    });
    return material;
  }catch{
    for(const t of owned)t.dispose();
  }
}
