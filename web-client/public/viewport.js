import { createOriginalWalls } from './original-wall.js';
import { createCellLights } from './cell-lights.js';
import { createOriginalActorLighting } from './original-actor.js';
import * as THREE from './three.module.js';
import { sceneProfile, projectView, fallbackChase, nextChase, chaseZoom } from './visual-profile.js';
import { worldLandscape } from './world-landscape.js';
import { prepareRig, createActor } from './rig.js';
import { bindControls, movementInput } from './controls.js';
import { targeting } from './targeting.js';
import { MotionTrack } from './motion.js';
import { visualLoader, priority } from './visual-loader.js';
import { applyBasis, bindDye, screenTracks, textureCache } from './materials.js';
import { walk, floorAt } from './navigation.js';

const $ = id => document.getElementById(id);
const clamp = THREE.MathUtils.clamp;
const point = ([x,y,z]) => new THREE.Vector3(x,y,-z);
const bytes = text => Uint8Array.from(atob(text), ch => ch.charCodeAt(0));
const tau = Math.PI * 2;

function geometry(part,prelit=false) {
  const data = bytes(part.v);
  if (data.length % 24 !== 0) throw Error('Invalid geometry vertices');
  const src = new DataView(data.buffer, data.byteOffset, data.byteLength), n = data.length/24;
  const xyz = new Float32Array(n*3), uv = new Float32Array(n*2), light = new Float32Array(n*3);
  for (let i=0; i<n; i++) {
    const off=i*24;
    xyz[3*i] = src.getFloat32(off,true);
    xyz[3*i+1] = src.getFloat32(off+4,true);
    xyz[3*i+2] = -src.getFloat32(off+8,true);
    uv[i*2] = src.getFloat32(off+12,true);
    uv[i*2+1] = src.getFloat32(off+16,true);
    for (let k=0;k<3;k++) {
      if(prelit){light[3*i+k]=data[off+22-k]/255;continue;}
      const baked = data[off+22-k] / 100;
      light[3*i+k] = part.light ? 2.3 : clamp(0.22 + baked*1.12,0.28,2.25);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.BufferAttribute(xyz,3));
  g.setAttribute('uv',new THREE.BufferAttribute(uv,2));
  g.setAttribute('color',new THREE.BufferAttribute(light,3));
  if(part.skin){
    const skin=bytes(part.skin);
    if(skin.length<n*8)throw Error('Invalid geometry skin');
    const joints=new Uint8Array(n*4),weights=new Float32Array(n*4);
    for(let i=0;i<n;i++)for(let k=0;k<4;k++){
      joints[4*i+k]=skin[8*i+k];
      weights[4*i+k]=skin[8*i+4+k]/255;
    }
    g.setAttribute('skinIndex',new THREE.BufferAttribute(joints,4));
    g.setAttribute('skinWeight',new THREE.BufferAttribute(weights,4));
  }
  const idxBytes=bytes(part.i);
  if(idxBytes.byteLength%2!==0)throw Error('Invalid geometry indices');
  g.setIndex(new THREE.BufferAttribute(new Uint16Array(idxBytes.buffer,idxBytes.byteOffset,idxBytes.byteLength/2),1));
  return g;
}

function floorMesh(room) {
  const values = [];
  for (const tri of room.triangles) {
    if (!tri || tri.length < 9) continue;
    for (let k=0;k<9;k+=3) values.push(tri[k],tri[k+1],-tri[k+2]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(values,3));
  const mesh = new THREE.Mesh(geo,new THREE.MeshBasicMaterial({color:0x455664,side:THREE.DoubleSide}));
  mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo,12),new THREE.LineBasicMaterial({color:0x98c2c8})));
  mesh.userData.floorOnly=true;
  return mesh;
}

// Project a soft contact shadow onto the floor tangent beneath the boots.
function contactShadow(selected=false) {
  const geo = selected ? new THREE.RingGeometry(0.52,0.56,64) : new THREE.CircleGeometry(0.47,28);
  const rgba = new Float32Array(geo.attributes.position.count*4);
  if (selected) {
    for (let i=0;i<rgba.length;i+=4) rgba.set([1,0.66,0.24,0.96],i);
  } else rgba[3] = 0.64;
  geo.setAttribute('color',new THREE.BufferAttribute(rgba,4));
  geo.rotateX(-Math.PI/2);
  const shadow = new THREE.Mesh(geo,new THREE.MeshBasicMaterial({
    vertexColors:true,transparent:true,depthWrite:false,side:THREE.DoubleSide,
  }));
  const normal = new THREE.Vector3(), up = new THREE.Vector3(0,1,0);
  shadow.userData.place = (where,room) => {
    if (!room) { shadow.visible=false; return; }
    const {x,y,z}=where;
    const h=floorAt(room.triangles,x,y,-z);
    if(!Number.isFinite(h)){shadow.visible=false;return;}
    const hx=floorAt(room.triangles,x+0.08,y,-z), hz=floorAt(room.triangles,x,y,-z-0.08);
    const dx=Number.isFinite(hx)?hx-h:0;
    const dz=Number.isFinite(hz)?hz-h:0;
    normal.set(-dx,0.08,-dz).normalize();
    shadow.quaternion.setFromUnitVectors(up,normal);
    shadow.position.set(x,h+0.026,z);
  };
  return shadow;
}

const RADAR_RINGS = [70, 136];

function radar(rooms, pose, heading, objects, selected, ctx) {
  if(!ctx || !Array.isArray(pose?.position) || !Number.isFinite(pose.position[0]) || !Number.isFinite(pose.position[2]) || !Number.isFinite(heading))return;
  const [x,,z]=pose.position;
  ctx.clearRect(0,0,288,288);
  ctx.save(); ctx.translate(144,144);
  ctx.beginPath(); ctx.arc(0,0,138,0,tau); ctx.clip();
  ctx.fillStyle='#071522b8'; ctx.fill();
  ctx.save(); ctx.rotate(-heading); ctx.scale(6,6);
  ctx.translate(-x,z);
  ctx.fillStyle='#719aab9c';
  ctx.beginPath();
  for(const room of rooms){
    if(!room?.triangles)continue;
    if(room.triangles.sample){
      const grid=room.triangles;
      for(let i=-23;i<=23;i++)for(let j=-23;j<=23;j++){
        const px=Math.floor(x)+i,pz=Math.floor(z)+j;
        if(grid.sample(px,0,pz,Infinity)!=null)ctx.rect(px,-pz,1,1);
      }
      continue;
    }
    for(const tri of room.triangles){
      if(!tri || tri.length<9)continue;
      ctx.moveTo(tri[0],-tri[2]); ctx.lineTo(tri[3],-tri[5]); ctx.lineTo(tri[6],-tri[8]); ctx.closePath();
    }
  }
  ctx.fill();
  for(const item of objects){
    if(!Array.isArray(item?.position)||!Number.isFinite(item.position[0])||!Number.isFinite(item.position[2]))continue;
    if(item===selected){
      ctx.strokeStyle='#ffcf78';ctx.lineWidth=0.47;
      ctx.beginPath();ctx.arc(item.position[0],-item.position[2],1.5,0,tau);ctx.stroke();
    }
    if(item.kind==='prop'&&item!==selected)continue;
    ctx.fillStyle=item===selected?'#ffcf78':'#9ee9c8'; ctx.beginPath();ctx.arc(item.position[0],-item.position[2],0.88,0,tau);ctx.fill();
  }
  ctx.restore();
  for(let r=0;r<RADAR_RINGS.length;r++){
    const radius=RADAR_RINGS[r];
    ctx.beginPath();ctx.arc(0,0,radius,0,tau);ctx.strokeStyle=radius===70?'#bcecff29':'#f8dfacb5';ctx.lineWidth=2;ctx.stroke();
  }
  ctx.fillStyle='#f8d48d';ctx.beginPath();ctx.moveTo(0,-17);ctx.lineTo(-13,13);ctx.lineTo(0,8);ctx.lineTo(13,13);ctx.closePath();ctx.fill();
  ctx.rotate(-heading);ctx.translate(0,-113);ctx.rotate(heading);
  ctx.fillStyle='#fff6df';ctx.font='bold 23px Segoe UI';ctx.textAlign='center';ctx.fillText('N',0,7);
  ctx.restore();
}

export function viewport({signal,preview,action,interact,bubbles,errors}) {
  const profile=sceneProfile, {simpleCamera}=profile;
  const stage=$('stage'), notice=$('scene-notice'), toggle=$('camera-mode');
  const radarEl=$('radar'), coordinatesEl=$('coordinates'), stopMoving=$('stop-moving');
  let radarCtx=null, lastCoordsText='';
  const canvas=document.createElement('canvas');
  canvas.setAttribute('aria-label','3D scene. WASD moves relative to the camera. Shift walks. Move the mouse to turn. Alt toggles the cursor. Click to target, right-click for actions. Tab cycles targets. E examines. I opens inventory. Escape stops movement and releases the mouse.');
  canvas.tabIndex=0;
  stage.replaceChildren(canvas);
  const ui = (target,event,fn,capture=false) => target.addEventListener(event,fn,{signal,capture});
  const scene=new THREE.Scene(), camera=new THREE.PerspectiveCamera(71,1,simpleCamera?.045:.25,simpleCamera?280:8192);
  scene.background=new THREE.Color(0x1b252c);
  scene.fog=new THREE.FogExp2(0x24303a,0.014);
  const player=new THREE.Group(), sun=new THREE.DirectionalLight(0xffdbb0,2.1);
  sun.position.set(15,25,14);
  const shadow=profile.contactShadow?contactShadow():null;
  const hemi=new THREE.HemisphereLight(0xc5ddff,0x766655,1.85);
  const ambient=new THREE.AmbientLight(0xfff2df,0.85);
  scene.add(hemi,ambient,sun,player);
  const cellLights=createCellLights(THREE,scene);
  const originalWalls=createOriginalWalls(THREE);
  const actorLights=createOriginalActorLighting(THREE);
  let hasOriginalLights=false;
  if(shadow)scene.add(shadow);
  let landscape;
  let renderer, phase, walking, pose, frame, yaw=0, facing=0, pitch=0, third=true, animation=0, stride=0;
  let last=performance.now(), nextRadar=0, sequence=0, lastMove=0, lastInput='', lastYaw, held=false, pending=false, inputId=0;
  let lens=fallbackChase, chase=lens.start, cameraDistance=simpleCamera?3.1:lens.stops[chase], dirty=true;
  let zoom=cameraDistance;
  const maxPitch=Math.PI/2-Math.PI/64;
  const tiltRange=value=>simpleCamera ? clamp(value,-1.29,1.29) : clamp(value,-maxPitch,third?1:maxPitch);
  let rooms=[], walkRooms=[], objects=[], hasDynamicObjects=false, target=new THREE.Vector3(), here=new THREE.Vector3();
  const keys=new Set(), loaded=new Map(), models=new Map(), actors=new Map();
  const ring=contactShadow(true);
  scene.add(ring);
  const targets=targeting({THREE,ui,signal,canvas,camera,actors,loaded,here,ring,preview,send:action,interact,bubbles,
    redraw(){dirty=true;nextRadar=0;},
    look(obj) {
      const x=obj.position.x-here.x, z=here.z-obj.position.z;
      const y=obj.position.y+(obj.labelHeight||1.75)*0.6-here.y-1.62;
      if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z))return;
      yaw=Math.atan2(x,z);
      pitch=simpleCamera ? clamp(Math.atan2(y-(third?0.45:0),Math.hypot(x,z)+(third?cameraDistance:0))+(third?0.26:0),-1.28,1.28)
        : tiltRange(Math.atan2(y+1.62-lens.anchor[1],Math.hypot(x,z)));
      dirty=true;
    },
  });
  const context=canvas.getContext('webgl2',{antialias:!!profile.antialias,alpha:false});
  if (context) {
    renderer = new THREE.WebGLRenderer({canvas,context,antialias:profile.antialias});
    renderer.setPixelRatio(Number.isFinite(devicePixelRatio)&&devicePixelRatio>0?Math.min(devicePixelRatio,1.6):1);
  }
  let paused='',lastNotice='';
  let lastResizeW=-1,lastResizeH=-1;
  function resize(force=false) {
    if(paused||signal.aborted)return;
    const {clientWidth:w,clientHeight:h}=stage;
    if(force!==true && w===lastResizeW && h===lastResizeH)return;
    lastResizeW=w;lastResizeH=h;
    dirty=true;
    const valid=Number.isFinite(w)&&Number.isFinite(h)&&w>0&&h>0;
    projectView(camera,valid?w/h:1,profile);
    if(valid && renderer){
      const max=renderer.capabilities?.maxTextureSize;
      const rawRatio=renderer.getPixelRatio?.();
      const ratio=Number.isFinite(rawRatio)&&rawRatio>0?rawRatio:1;
      const scale=Number.isFinite(max)&&max>0?Math.min(1,max/(Math.max(w,h)*ratio)):1;
      renderer.setSize(Math.max(1,Math.floor(w*scale)),Math.max(1,Math.floor(h*scale)),false);
    }
  }
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  ui(window,'resize',resize);
  const status = msg => {
    if(signal.aborted || phase==='leaving')return;
    lastNotice=msg;
    notice.textContent=paused||msg;
  };
  const resource=visualLoader(signal);
  const textures=textureCache(THREE,resource);
  const {texture}=textures;
  const screens=screenTracks(texture);
  async function model(key,rank=priority.prop) {
    if(!key)return;
    if(!models.has(key))models.set(key,(async()=>{
      const data=await resource(key,'model',rank);
      const parts=data.parts||data;
      if(!parts.length)return;
      const rig=prepareRig(THREE,data);
      const settled=await Promise.allSettled(parts.map(async part=>{
        if(part.wall){
          const [main,detail]=await Promise.all([texture(part.texture,rank,'encoded'),
            part.wall.detail && texture(part.wall.detail,rank,'encoded')]);
          const wallGeo=geometry(part,true);
          const wall=originalWalls.material(part.wall,wallGeo,main,detail);
          if(wall)return new THREE.Mesh(wallGeo,wall);
          wallGeo.dispose();
        }
        if(hasOriginalLights && part.basis && part.cellProp){
          const [pigment,normal]=await Promise.all([
            texture(part.texture,rank,'encoded'),
            part.cellProp.terminal && part.normal ? texture(part.normal,rank,'actor') : null
          ]);
          const stockGeo=geometry(part);
          if(pigment && applyBasis(THREE,stockGeo,part)){
            const authored=actorLights.prop(part,pigment,normal,stockGeo);
            if(authored)return new THREE.Mesh(stockGeo,authored);
          }
          stockGeo.dispose();
        }
        const originalActor=hasOriginalLights && part.actor && part.lit && part.normal && part.basis;
        let map=await texture(part.texture,rank,originalActor?'encoded':false);
        const geo=geometry(part);
        if(originalActor && map) {
          const a=part.actor;
          const normal=await texture(part.normal,rank,a.compressed?'actorCompressed':'actor');
          const spec=a.specMap?await texture(a.specMap,rank,'actorCompressed'):null;
          if(normal && (!a.specMap || spec) && applyBasis(THREE,geo,part)){
            const native=actorLights.material(part,map,normal,geo,spec);
            if(native)return new THREE.Mesh(geo,native);
          }
          map=await texture(part.texture,rank);
        }
        if(map && part.screen){
          const display=new THREE.MeshBasicMaterial({map,side:THREE.DoubleSide});
          screens.add(display,part.screen,rank);
          return new THREE.Mesh(geo,display);
        }
        const Material=part.lit ? THREE.MeshLambertMaterial : THREE.MeshBasicMaterial;
        const material=new Material({vertexColors:true,side:THREE.DoubleSide,map,
          color: part.color ?? (map ? 0xffffff : 0x877d70), alphaTest:part.cutout ? 0.42 : 0});
        bindDye(THREE,material,part);
        if(part.lit)geo.computeVertexNormals();
        return new THREE.Mesh(geo,material);
      }));
      const failed=settled.some(r=>r.status==='rejected');
      const meshes=settled.map(r=>r.status==='fulfilled'?r.value:null);
      if(failed){
        for(const mesh of meshes)dispose(mesh);
        return null;
      }
      if(meshes.some(m=>!m)){
        for(const mesh of meshes)dispose(mesh);
        return;
      }
      const group=new THREE.Group();
      group.add(...meshes);
      return {group,rig};
    })().catch(()=>null));
    const source=await models.get(key);
    if(!source||signal.aborted)return;
    return source.rig ? createActor(THREE,source.group.children,source.rig) : source.group.clone();
  }

  function place(node,item) {
    if(!Array.isArray(item?.position)||item.position.length<3||!item.position.every(Number.isFinite))return;
    const [px,py,pz]=item.position;
    node.position.set(px,py,-pz);
    const [x,y,z,w]=Array.isArray(item.rotation)&&item.rotation.length>=4&&item.rotation.every(Number.isFinite)?item.rotation:[0,0,0,1];
    node.quaternion.set(-x,-y,z,w);
    if(Number.isFinite(item.scale)&&item.scale>0)node.scale.setScalar(item.scale);
  }

  function dress(obj,key) {
    if(!key || obj.modelKey===key)return;
    obj.modelKey=key;
    const rank=obj===player ? priority.player : obj.entity?.kind==='prop' ? priority.prop : priority.actor;
    model(key,rank).then(body=>{
      if(signal.aborted || obj.modelKey!==key || !obj.parent){body?.release?.();return;}
      if(!body){
        if(obj===player)status('Character model unavailable. Check your local client archives.');
        return;
      }
      obj.body?.release?.();
      obj.clear().add(body);
      obj.body=body;
      dirty=true;
    },()=>{});
  }

  let previewKey;
  function nearby(items,playerKey) {
    if(!Array.isArray(items))return;
    dirty=true;
    const now=performance.now();
    dress(player,previewKey || playerKey);
    const valid=items.filter(o=>o && typeof o==='object');
    objects=valid;
    hasDynamicObjects=valid.some(o=>o.kind!=='prop');
    landscape?.sync(valid);
    const seen=new Map(valid.map(o=>[o.id,o.life]));
    for(const [id,obj] of actors)if(!seen.has(id) || seen.get(id)!==obj.entity.life){
      obj.body?.release?.();
      if(obj.shadow){scene.remove(obj.shadow);dispose(obj.shadow);}
      scene.remove(obj);
      actors.delete(id);
    }
    for(const item of valid){
      let obj=actors.get(item.id);
      if(!obj){
        obj=new THREE.Group();
        actors.set(item.id,obj);
        place(obj,item);
        scene.add(obj);
        if(item.kind!=='prop')obj.motion=new MotionTrack();
        if(preview && item.route)obj.patrol={route:item.route,start:now,next:now+200};
        if(profile.contactShadow&&item.kind==='actor'){
          obj.shadow=contactShadow();
          scene.add(obj.shadow);
        }
      }
      obj.entity=item;
      if(obj.motion)obj.motion.push(item,now);
      else place(obj,item);
      dress(obj,item.model);
    }
    targets.reconcile();
  }

  function animateActors(now,dt) {
    for(const item of objects){
      const obj=actors.get(item.id);
      if(!obj)continue;
      if(!obj.motion){
        if(obj.shadow){
          obj.shadow.visible=!!obj.body;
          if(obj.shadow.visible)obj.shadow.userData.place(obj.position,walkRooms[item.room??pose.room]);
        }
        continue;
      }
      const patrol=obj.patrol;
      if(patrol && now>=patrol.next){
        // Simulate discrete 5 Hz packets on the offline ramp.
        const t=(now-patrol.start)%10000/5000;
        const [a,b]=patrol.route;
        const position=a.map((n,i)=>n+(b[i]-n)*(t<1?t:2-t));
        obj.motion.push({position,rotation:t<1?[0,0,0,1]:[0,1,0,0],speed:1.6},now);
        patrol.next=now+200;
      }
      const sample=obj.motion.sample(now,dt);
      place(obj,sample);
      obj.body?.animate?.(dt,sample.speed);
      if(obj.shadow){
        obj.shadow.visible=Boolean(obj.body) && obj.position.distanceToSquared(here)<225;
        if(obj.shadow.visible)obj.shadow.userData.place(obj.position,walkRooms[item.room??pose.room]);
      }
      item.position=sample.position; // radar follows the rendered position
    }
  }

  function setPose(value,world) {
    if(!Array.isArray(value?.position)||value.position.length<3||!value.position.slice(0,3).every(Number.isFinite))return;
    dirty=true;
    pose=held ? value : {...value,speed:0};
    target.copy(point(pose.position));
    const position=Array.isArray(world) ? world : pose.position;
    const coordsText=position.map(n=>Number.isFinite(n)?n.toFixed(1):'—').join(' / ');
    if(coordsText!==lastCoordsText){lastCoordsText=coordsText;coordinatesEl.textContent=coordsText;}
  }
  async function view(event) {
    if(!event?.pose || !Array.isArray(event.rooms))return;
    resize();
    const version=++sequence;
    const initial=!pose, first=initial || event.corrected;
    const exterior=event.outdoors && event.pose.room===0;
    if(!exterior && landscape){landscape.dispose();landscape=undefined;}
    const far=simpleCamera?280:8192;
    const near=simpleCamera ? .045 : .25;
    if(camera.far!==far || camera.near!==near){
      camera.far=far;
      camera.near=near;
      camera.updateProjectionMatrix();
    }
    setPose(event.pose,event.world);
    if(first){
      if(initial && !simpleCamera){
        lens=event.chase||fallbackChase;
        chase=lens.start||1;
        third=lens.start>0;
        cameraDistance=lens.stops[chase];
        zoom=third?cameraDistance:0;
        toggle.textContent=third?'First person':'Third person';
      }
      here.copy(target);facing=yaw=Number.isFinite(pose.yaw)?pose.yaw:0;
      pitch=simpleCamera?.14:0;
    }
    rooms=event.rooms.filter(room=>room && typeof room==='object').map(room=>Array.isArray(room.triangles) && room.triangles.some(t=>!Array.isArray(t)||t.length<9)
      ? {...room,triangles:room.triangles.filter(t=>Array.isArray(t)&&t.length>=9)} : room);
    walkRooms=[];
    for(const room of rooms)if(Number.isInteger(room?.index)&&room.index>=0)walkRooms[room.index]=room;
    walking=false;
    $('room-name').textContent=event.area;
    status('Loading '+event.area+'…');
    for(const [id,obj] of loaded) if(!rooms.some(r=>r?.index===id)){
      scene.remove(obj);
      if(obj.userData?.floorOnly)dispose(obj);
      loaded.delete(id);
    }
    if (!renderer) {
      status('3D graphics unavailable. Enable WebGL 2 in this browser.');
      return;
    }
    // Start the occupied room before fan-out from nearby actors. Its
    // textures inherit the same priority when the mesh finishes loading.
    const current=rooms.find(room=>room?.index===pose.room);
    const interior=exterior?undefined:current;
    cellLights.set(interior);
    originalWalls.set(interior);
    hasOriginalLights=actorLights.set(interior);
    if(hasOriginalLights && interior?.environment){
      const key=interior.environment;
      textures.stockEnvironment(key,priority.room).then(cube=>{
        if(!signal.aborted && version===sequence && actorLights.setCellEnvironment(cube,key))dirty=true;
      }).catch(()=>{});
    }
    if(interior){
      const fog=interior.fog;
      const validFog=fog?.enabled && Array.isArray(fog.color) && fog.color.length>=3 && fog.color.slice(0,3).every(Number.isFinite) && Number.isFinite(fog.density) && fog.density>=0;
      scene.fog=validFog ? new THREE.FogExp2(new THREE.Color().setRGB(fog.color[0],fog.color[1],fog.color[2],THREE.SRGBColorSpace),fog.density) : null;
    }
    if(exterior && current){
      landscape??=worldLandscape({THREE,scene,sun,hemi,ambient,action,model,texture,resource,place,priority,signal,
        anisotropy:1,
        redraw(){dirty=true;nextRadar=0;},warning:status});
      current.triangles={sample:landscape.sample};
    }
    const ready=current && (exterior ? landscape.step(event.pose.position) : loadRoom(current,priority.room));
    nearby(event.objects,event.player);
    if (!current) {
      status('No walkable room for this location. Showing nearby objects.');
      return;
    }
    await ready;
    if(signal.aborted||version!==sequence)return;
    walking=preview||event.walkable;
    status(!walking ? errors.noFloor : exterior && landscape.notice ? landscape.notice : loaded.get(current.index)?.userData.floorOnly ?
      'Showing collision geometry. Check the full SWG client folder.' :
      event.corrected ? 'Position updated by the game server.' : '');
    for(const room of rooms) {
      if(signal.aborted||version!==sequence)return;
      if(room!==current)await loadRoom(room,priority.adjacent);
    }

    async function loadRoom(room,rank) {
      if(loaded.has(room.index))return;
      const mesh=await model(room.model,rank);
      if(signal.aborted||version!==sequence)return;
      const obj=mesh||floorMesh(room);
      obj.userData.floorOnly=!mesh;
      loaded.set(room.index,obj);scene.add(obj);
      dirty=true;
      (room.props||[]).filter(prop=>prop && typeof prop==='object').map(prop=>model(prop.model,priority.prop).then(item=>{
        if(!item||signal.aborted||(loaded.get(room.index)!==obj))return;
        const a=prop.matrix;
        if(!Array.isArray(a)||a.length<12||!a.slice(0,12).every(Number.isFinite))return;
        item.matrixAutoUpdate=false;
        item.matrix.set(a[0],a[1],-a[2],a[3], a[4],a[5],-a[6],a[7], -a[8],-a[9],a[10],-a[11], 0,0,0,1);
        obj.add(item);
        dirty=true;
        return item;
      }).catch(()=>undefined));
    }
  }

  function switchCamera(){
    targets.dismiss();third=!third;facing=yaw;toggle.textContent=third?'First person':'Third person';
    dirty=true;
    canvas.focus({preventScroll:true});
  }
  toggle.textContent='First person';
  ui(toggle,'click',switchCamera);
  function stop() {
    const moving=held;
    if (moving) facing=yaw;
    held=false;
    lastInput='';
    pending=false;
    $('stop-moving').hidden=true;
    if (pose?.speed) { pose={...pose,speed:0}; dirty=true; }
    if (moving && !preview && phase==='ready' && !signal.aborted) {
      // Do not queue a stop behind a slow movement POST.
      const serial=++inputId;
      action({kind:'move',forward:0,right:0,run:false,yaw,inputId:serial}).catch(()=>{
        if (!signal.aborted && serial===inputId) status('Stop not confirmed. Movement input has expired.');
      });
    }
  }
  const {reset:resetKeys}=bindControls({ui,canvas,keys,targeting:targets,switchCamera,stop,
    ready:()=>!paused && phase==='ready' && Boolean(pose),
    turn({pan,tilt,turnPlayer}) {
      if(!Number.isFinite(pan)||!Number.isFinite(tilt))return;
      targets.interrupt();
      dirty=true;
      yaw=(yaw+pan)%tau;
      if(turnPlayer||!third)facing=yaw;
      pitch=tiltRange(pitch+tilt);
    },
    zoom(delta) {
      if(!Number.isFinite(delta))return;
      if (!simpleCamera) {
        const next=nextChase(third?chase:0,delta,lens.stops);
        if(next)chase=next;
        if(Boolean(next)!==third)switchCamera();
        cameraDistance=lens.stops[chase];
      } else {
        if (!third) return;
        cameraDistance=clamp(cameraDistance+delta*0.005,1.3,5);
      }
      dirty=true;
    },
  });

  if(renderer){
    ui(canvas,'webglcontextlost',event=>{
      event.preventDefault();
      paused='Graphics paused. Wait for recovery or reload the page.';
      status(lastNotice);
      resetKeys();
    });
    ui(canvas,'webglcontextrestored',()=>{
      paused='';
      status(lastNotice);
      resize(true);
    });
  }

  function controls(now,dt) {
    const input=movementInput(keys,yaw);
    if (!input.forward && !input.right) { if (held || pose.speed) stop(); return; }
    targets.interrupt();
    facing=input.yaw;
    held=true;
    if(stopMoving.hidden)stopMoving.hidden=false;
    if(preview){
      const next=walk(walkRooms,pose,input,dt);
      if(next.room!==pose.room){
        const version=sequence;
        let expected=version;
        walking=false;
        fetch('/api/preview',{
          method:'POST',
          mode:'same-origin',
          credentials:'same-origin',
          cache:'no-store',
          redirect:'error',
          headers:{'Content-Type':'application/json'},
          body:JSON.stringify({room:next.room}),
          signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),
        }).then(async res=>{
            const rawType=res.headers?.get?.('content-type');
            const mime=typeof rawType==='string'?rawType.split(';',1)[0].trim().toLowerCase():null;
            if(res.status!==200||(mime!==null&&mime!=='application/json')){
              try{await res.body?.cancel?.();}catch{}
              throw Error('Preview room unavailable');
            }
            const data=await res.json();
            if(!data || typeof data!=='object' || Array.isArray(data))throw Error('Preview room unavailable');
            if(signal.aborted || sequence!==version || phase!=='ready')return;
            expected=version+1;
            await view({...data,pose:next});
          }).catch(()=>{
            if(signal.aborted || phase!=='ready' || (sequence!==version && sequence!==expected))return;
            walking=true;
            status('Could not load the next room.');
          });
      }
      setPose(next);
      return;
    }
    // Draw every turn immediately. While changing direction, send the
    // latest heading without waiting for the straight-line keepalive.
    const signature=[input.forward,input.right,input.run].join();
    const interval=input.yaw===lastYaw ? 145 : 32;
    if(pending || (signature===lastInput && now-lastMove<interval))return;
    lastMove=now;lastInput=signature;lastYaw=input.yaw;pending=true;
    const serial=++inputId;
    action({...input,inputId:serial}).then(()=>{
      if(!signal.aborted && serial===inputId && notice.textContent===errors.clock)status('');
    }).catch(error=>{
      if(serial!==inputId || signal.aborted)return;
      status(error && Object.hasOwn(errors,error.message)?errors[error.message]:'Movement interrupted. Check your connection.');
      resetKeys();
    }).finally(()=>{if(serial===inputId)pending=false;});
  }
  function render(now){
    if(signal.aborted)return;
    frame=requestAnimationFrame(render);
    const rawDt=(now-last)/1000;
    const dt=Number.isFinite(rawDt)?clamp(rawDt,0,0.1):0;last=now;
    if(paused||!pose||!renderer)return;
    landscape?.animate(now);
    if(screens.advance(dt))dirty=true;
    if(phase==='ready'&&walking)controls(now,dt);
    const speed=Number.isFinite(pose.speed)?pose.speed:0;
    if(!third&&!targets.active&&!hasDynamicObjects&&!dirty&&!keys.size&&!speed&&stride<0.001&&here.distanceToSquared(target)<0.000001)return;
    dirty=false;
    here.lerp(target,preview || !held ? 1 : 1-Math.exp(-dt*15));
    stride+=(speed>0 ? 1-stride : -stride)*Math.min(1,dt*10);
    animation+=dt*(speed>2?11:7);
    player.position.copy(here);
    player.rotation.y=-facing;
    if(third)player.body?.animate?.(dt,speed);
    animateActors(now,dt);
    targets.beforeCamera(walkRooms[targets.selected?.entity.room??pose.room]);
    player.visible=third;
    camera.position.copy(here);
    pitch=tiltRange(pitch);
    if(simpleCamera)camera.position.y+=1.62+0.017*stride*Math.sin(animation*2);
    camera.rotation.set(pitch,-yaw,0,'YXZ');
    if(!simpleCamera){
      zoom=third?chaseZoom(zoom,Math.max(pitch,cameraDistance)):0;
      const cosYaw=Math.cos(yaw), sinYaw=Math.sin(yaw);
      const cosPitch=Math.cos(pitch), sinPitch=Math.sin(pitch);
      const anchorR=lens.anchor[0], anchorH=lens.anchor[1], anchorF=lens.anchor[2];
      // The browser exposes walkable floors in this cell, so shorten the
      // boom before leaving a floor or passing beneath it. Preserve the
      // final partial step when the whole boom is clear.
      if(third && rooms.length){
        let safe=0;
        for(let step=.15;safe<zoom;step+=.15){
          const d=Math.min(step,zoom);
          const back=d*cosPitch-anchorF;
          const dx=anchorR*cosYaw-back*sinYaw;
          const dy=anchorH-d*sinPitch;
          const dz=anchorR*sinYaw+back*cosYaw;
          const search=d*.8+.5;
          let aboveFloor=false;
          for(let i=0;i<rooms.length;i++){
            const r=rooms[i];
            if(!r?.triangles)continue;
            const h=floorAt(r.triangles,here.x+dx,here.y,-here.z-dz,search);
            if(h!=null && here.y+dy>h+.25){aboveFloor=true;break;}
          }
          if(!aboveFloor)break;
          safe=d;
        }
        zoom=safe;
      }
      player.visible=third&&zoom>=lens.first&&Boolean(player.body);
      if(player.visible){
        const back=zoom*cosPitch-anchorF;
        camera.position.x+=anchorR*cosYaw-back*sinYaw;
        camera.position.y+=anchorH-zoom*sinPitch;
        camera.position.z+=anchorR*sinYaw+back*cosYaw;
      }else{
        camera.position.y+=anchorH;
      }
    }else if(third){
      let follow=rooms.length?0:cameraDistance;
      const lift=clamp(0.26-pitch*0.7,0,0.48);
      const sinYaw=Math.sin(yaw), cosYaw=Math.cos(yaw);
      for(let d=0.2;rooms.length && d<cameraDistance;d+=0.15){
        const x=here.x-sinYaw*d, z=-here.z-cosYaw*d;
        const search=d*0.8+0.5;
        let hasFloor=false;
        for(let i=0;i<rooms.length;i++){
          const r=rooms[i];
          if(r?.triangles && floorAt(r.triangles,x,here.y,z,search)!=null){hasFloor=true;break;}
        }
        if(!hasFloor)break;
        follow=d;
      }
      player.visible=follow>0.6&&Boolean(player.body);
      camera.position.x-=sinYaw*follow;
      camera.position.z+=cosYaw*follow;
      camera.position.y+=lift*follow;
      camera.rotation.x=clamp(pitch-0.26,-1.2,1.2);
    }
    if(shadow){
      shadow.visible=player.visible;
      if(shadow.visible)shadow.userData.place(here,walkRooms[pose.room]);
    }
    if(now>nextRadar){radarCtx??=radarEl?.getContext('2d')??null;radar(rooms,pose,yaw,objects,targets.selected?.entity,radarCtx);nextRadar=now+65;}
    renderer.render(scene,camera);
    targets.afterRender(now);
  }
  frame=requestAnimationFrame(render);
  function dispose(obj){
    obj?.traverse(shape=>{
      shape.geometry?.dispose();
      if(Array.isArray(shape.material))for(const mat of shape.material)mat?.dispose();
      else shape.material?.dispose();
    });
  }
  signal.addEventListener('abort',()=>{
    resetKeys();
    observer.disconnect();
    cancelAnimationFrame(frame);
    player.body?.release?.();
    for(const obj of actors.values())obj.body?.release?.();
    if(cellLights)cellLights.dispose();
    landscape?.dispose();
    dispose(scene);
    screens.dispose();
    textures.dispose();
    for(const value of models.values())value.then(source=>dispose(source?.group)).catch(()=>{});
    renderer?.dispose();renderer?.forceContextLoss();
    stage.replaceChildren();
    $('radar').getContext('2d')?.clearRect(0,0,288,288);
  },{once:true});
  return {
    model,
    previewOutfit(key) {
      if (signal.aborted) return;
      if (preview && key) { previewKey=key; dress(player,key); }
    },
    pause() { resetKeys(); targets.dismiss(); targets.interrupt(); },
    phase(value) {
      if(signal.aborted)return;
      phase=value;
      if(value!=='ready'){ resetKeys(); targets.reset(); }
      if(value==='loading'){
        ++sequence;
        landscape?.dispose();landscape=undefined;
        for(const obj of loaded.values()){
          scene.remove(obj);
          if(obj.userData?.floorOnly)dispose(obj);
        }
        loaded.clear();
        nearby([]);
        pose=undefined;
      }
      if(value==='leaving')notice.textContent='Logging out… Keep this tab open until the server confirms.';
      else status(value==='ready'?'Loading 3D view…':'Connecting to the scene…');
    },
    environment() { if(!signal.aborted)void landscape?.refreshSky(); },
    receive(event) {
      if(signal.aborted)return;
      if(!event || typeof event!=='object')return;
      if(event.type==='view'){
        const before=sequence;
        view(event).catch(()=>{
          if(!signal.aborted && (sequence===before || sequence===before+1))
            status('Could not load this room. Check the local client data.');
        });
      }
      if(event.type==='nearby')nearby(event.objects,event.player);
      if(event.type==='pose'){
        setPose(event.pose,event.world);
        if(landscape && pose?.room===0){
          const current=landscape;
          current.step(pose.position)?.catch(()=>{
            if(!signal.aborted && landscape===current)status('Could not refresh outdoor terrain.');
          });
        }
      }
    },
  };
}
