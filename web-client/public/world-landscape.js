import {terrainBlend} from './terrain-blend.js';
import {worldSky} from './world-sky.js';

// The server owns movement. These are the native leaf poles used to draw
// terrain and to resolve the camera boom, radar, and contact shadows.
const requireGrid=ok=>{if(!ok)throw Error('Incomplete terrain data');};
const key=(x,z)=>x*65536+z;
const index=(x,w)=>Math.floor(Math.fround(x/w))||0;

export function landscapeGrid(input) {
  requireGrid(input&&typeof input==='object');
  const {chunkWidth:w,tilesPerChunk:t,size:n,chunks,surface,water}=input;
  requireGrid(Number.isFinite(w)&&w>0&&Number.isInteger(t)&&t>0&&t<=64&&n===2*t+1&&
    Array.isArray(chunks)&&chunks.length>0&&chunks.length<=65*65&&chunks.length*n*n<=1500000);
  const lookup=new Map();
  for(const c of chunks){
    requireGrid(c&&typeof c==='object'&&Number.isInteger(c.cx)&&Number.isInteger(c.cz)&&Math.abs(c.cx)<32768&&Math.abs(c.cz)<32768&&
      c.poles?.length===n*n&&c.poles.every(Number.isFinite)&&!lookup.has(key(c.cx,c.cz))&&
      (!c.excluded||c.excluded.length===t*t));
    lookup.set(key(c.cx,c.cz),c);
  }
  if(surface)requireGrid(surface.step===w/t&&
    Number.isFinite(surface.x0)&&Number.isFinite(surface.z0)&&
    Number.isInteger(surface.nx)&&surface.nx>0&&
    Number.isInteger(surface.nz)&&surface.nz>0&&
    surface.tiles?.length===surface.nx*surface.nz&&Array.isArray(surface.materials));
  const tile=w/t;
  function sample(x,y,z,tolerance=.4){
    const cx=index(x,w),cz=index(z,w),c=lookup.get(key(cx,cz));
    if(!c)return;
    const u=(x-cx*w)/tile, v=(z-cz*w)/tile;
    const i=Math.max(0,Math.min(t-1,Math.floor(u))),j=Math.max(0,Math.min(t-1,Math.floor(v)));
    if(c.excluded?.[j*t+i])return;
    const dx=2*(u-i)-1, dz=2*(v-j)-1;
    const sx=dx<0?-1:1,sz=dz<0?-n:n;
    const a=Math.min(1,Math.abs(dx)),b=Math.min(1,Math.abs(dz)),p=c.poles;
    const center=(2*j+1)*n+2*i+1;
    const h=(1-Math.max(a,b))*p[center]+Math.abs(a-b)*p[center+(a>=b?sx:sz)]+Math.min(a,b)*p[center+sx+sz];
    if(Math.abs(h-y)<=tolerance)return h;
  }
  function material(c,i,j){
    if(!surface)return -1;
    const tx=Math.round((c.cx*w-surface.x0)/tile)+i, tz=Math.round((c.cz*w-surface.z0)/tile)+j;
    if(!Number.isFinite(tx)||!Number.isFinite(tz)||tx<0||tz<0||tx>=surface.nx||tz>=surface.nz)return -1;
    const m=surface.tiles[tz*surface.nx+tx];
    return surface.materials[m]?.texture?m:-1;
  }
  return {sample,material,w,t,n,chunks,materials:surface?.materials||[],water};
}

// ClientChunk draws eight triangles around a tile centre. Reflecting SWG
// north into Three's -Z also reverses the triangle winding. The texture V
// axis is zero on the north edge, one on the south edge at leaf scale.
export function groundGeometry(THREE,grid) {
  const {chunks,w,t,n}=grid, d=w/(2*t);
  const positions=[],uvs=[],groups=new Map(),points=new Map();
  const ring=[-1,n-1,n,n+1,1,1-n,-n,-n-1,-1];
  const ids=new Uint32Array(n*n);
  for(const c of chunks){
    for(let j=0;j<n;j++)for(let i=0;i<n;i++){
      const gx=c.cx*2*t+i,gz=c.cz*2*t+j, k=j*n+i;
      const id=gx*16777216+gz, height=Math.fround(c.poles[k]);
      let vertex=points.get(id);
      if(vertex==null||positions[vertex*3+1]!==height){
        vertex=positions.length/3;
        points.set(id,vertex);
        const x=gx*d,z=gz*d;
        positions.push(x,height,-z);
        uvs.push(x*.25,-z*.25);
      }
      ids[k]=vertex;
    }
    for(let j=0;j<t;j++)for(let i=0;i<t;i++){
      if(c.excluded?.[j*t+i])continue;
      const m=grid.material(c,i,j);
      if(!groups.has(m))groups.set(m,[]);
      const out=groups.get(m),center=(2*j+1)*n+2*i+1;
      for(let q=0;q<8;q++)out.push(ids[center],ids[center+ring[q+1]],ids[center+ring[q]]);
    }
  }
  const geo=new THREE.BufferGeometry(),slots=[];
  geo.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geo.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));
  const count=[...groups.values()].reduce((sum,g)=>sum+g.length,0);
  const indices=positions.length/3>=65535 ? new Uint32Array(count) : new Uint16Array(count);
  let offset=0;
  for(const [m,faces] of groups){
    geo.addGroup(offset,faces.length,slots.length);
    slots.push(m);
    indices.set(faces,offset);
    offset+=faces.length;
  }
  geo.setIndex(new THREE.BufferAttribute(indices,1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return {geo,slots};
}

function positionKey(o){
  return o.model+'@'+o.position.map(v=>Math.round(v*100)).join(',');
}

// A window stays usable while its successor streams. The gateway still
// receives the ordinary move/stop requests independently of this queue.
export function worldLandscape({THREE,scene,sun,hemi,ambient,action,texture,resource,anisotropy,model,place,priority,signal,redraw,warning}) {
  const root=new THREE.Group();
  const sky=worldSky({THREE,scene,sun,hemi,ambient,texture:key=>texture(key,priority.room),redraw});
  let skyRevision=0,skyPosition,lastSky=-Infinity;
  // A small clock/weather response must not rebuild or replace the ground.
  async function refreshSky(){
    if(disposed||signal.aborted||!requested)return;
    const [x,,z]=requested;
    const version=++skyRevision;
    try{
      const packet=await action({kind:'world',x,z,skyOnly:true});
      if(disposed||signal.aborted||version!==skyRevision)return;
      skyPosition=[x,z];
      sky.set(packet.sky);
      redraw();
    }catch{ /* Retain the previous clock until the next region or weather update. */ }
  }
  function animate(now){
    if(disposed||!Number.isFinite(now)||now-lastSky<100)return;
    lastSky=now;
    if(sky.step())redraw();
  }
  const active=new Map();
  let ground,grid,center,pending,requested,disposed=false,retry=0,revision=0;
  let dynamic=new Set(),notice='';
  scene.add(root);
  function releaseGround(g){
    if(!g)return;
    root.remove(g);
    g.geometry.dispose();
    if(Array.isArray(g.material))for(const material of g.material)material.dispose();
    else g.material.dispose();
  }
  function sync(items){
    dynamic=new Set((Array.isArray(items)?items:[]).filter(o=>o?.model&&Array.isArray(o.position)).map(positionKey));
    for(const [id,item] of active)if(item.node)item.node.visible=!dynamic.has(id);
  }
  function surroundings(rows,x,z,rev){
    const retained=new Set();
    const queue=[];
    for(const item of (Array.isArray(rows)?rows:[])){
      if(!item?.model||!Array.isArray(item.position)||item.position.length<3||!item.position.every(Number.isFinite))continue;
      const id=positionKey(item);
      if(retained.has(id))continue;
      retained.add(id);
      if(!active.has(id))queue.push({id,item,d:Math.hypot(item.position[0]-x,item.position[2]-z)});
    }
    for(const [id,entry] of active)if(!retained.has(id)||!entry.node){
      if(entry.node){root.remove(entry.node);entry.node.release?.();}
      active.delete(id);
    }
    queue.sort((a,b)=>a.d-b.d);
    let cursor=0;
    async function worker(){
      while(rev===revision&&!disposed&&!signal.aborted&&cursor<queue.length){
        const {id,item}=queue[cursor++];
        let node;
        try{node=await model(item.model,priority.prop);}catch{continue;}
        if(!node)continue;
        if(rev!==revision||disposed||signal.aborted){node.release?.();return;}
        place(node,item);
        node.visible=!dynamic.has(id);
        root.add(node);
        active.set(id,{node});
        redraw();
      }
    }
    for(let i=0;i<Math.min(queue.length,6);i++)void worker();
  }
  async function request(x,z){
    const version=++skyRevision;
    const packet=await action({kind:'world',x,z,chunks:16});
    if(disposed||signal.aborted)return;
    const next=landscapeGrid(packet.terrain);
    const {geo,slots}=groundGeometry(THREE,next);
    let blend,maps,mesh;
    try{
      blend=await terrainBlend({THREE,surface:packet.terrain.surface,resource,signal,rank:priority.room,anisotropy});
      maps=blend?[]:await Promise.all(slots.map(async id=>{
        const key=next.materials[id]?.texture;
        try{return key&&await texture(key,priority.room);}catch{return null;}
      }));
      if(disposed||signal.aborted){geo.dispose();blend?.dispose();return;}
      const materials=blend||maps.map(map=>new THREE.MeshLambertMaterial({map:map||null,color:map?0xffffff:0x888888}));
      mesh=new THREE.Mesh(geo,materials);
    }catch(error){
      geo.dispose();
      blend?.dispose();
      throw error;
    }
    mesh.receiveShadow=true;
    releaseGround(ground);
    if(version===skyRevision){
      sky.set(packet.sky);
      skyPosition=[x,z];
    }
    ground=mesh;
    grid=next;
    center=[x,z];
    root.add(mesh);
    surroundings(packet.statics||[],x,z,++revision);
    const message=maps.some(map=>!map)?'Some terrain surfaces are unavailable.':
      !blend && packet.terrain.surface?.blend?'Terrain blending could not load. Showing base materials.':'';
    if(message!==notice){notice=message;warning(notice);}
    redraw();
  }
  function step(position){
    if(disposed||signal.aborted||!Array.isArray(position)||!Number.isFinite(position[0])||!Number.isFinite(position[2]))return;
    const [x,,z]=position;
    requested=position;
    if(pending)return pending;
    if(center&&Math.max(Math.abs(x-center[0]),Math.abs(z-center[1]))<40){
      if(skyPosition && Math.max(Math.abs(x-skyPosition[0]),Math.abs(z-skyPosition[1]))>=8){
        void refreshSky();
      }
      return;
    }
    if(performance.now()<retry)return;
    pending=request(x,z).catch(err=>{
      if(disposed||signal.aborted)return;
      retry=performance.now()+1500;
      if(!ground)throw err;
      notice='Terrain refresh failed. Retrying as you move.';
      warning(notice);
    }).finally(()=>{
      pending=undefined;
      if(requested!==position&&ground)step(requested);
    });
    return pending;
  }
  function dispose(){
    if(disposed)return;
    disposed=true;
    revision++;
    releaseGround(ground);
    for(const {node} of active.values())node?.release?.();
    active.clear();
    scene.remove(root);
    sky.dispose();
    grid=undefined;
  }
  return {step,sync,dispose,refreshSky,animate,get notice(){return notice;},sample:(...args)=>grid?.sample(...args)};
}
