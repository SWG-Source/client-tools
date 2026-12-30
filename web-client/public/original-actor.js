// Original opaque character and identified portal prop passes.
// Baked architecture, blended cutouts and vegetation use other routes.
import {cellUniformData} from './cell-lights.js';

const vertexShader = /* glsl */`
  #include <skinning_pars_vertex>
  #ifdef AK_ENV_MASK
    varying vec3 envNormal,envView;
  #elif !defined(USE_TANGENT)
    attribute vec4 tangent;
  #endif
  uniform vec3 roomAmbient, roomDirection[3], roomDiffuse[3], roomPoint[5], roomEnergy[5], roomFalloff[5];
  uniform vec3 roomShine, actorShine, actorEmission;
  uniform float actorPower, roomFogDensity;
  varying vec2 tc;
  varying vec3 fillLight, vertexShine, sourceT, halfT;
  varying float transmittance;
  vec3 unitOrZero(vec3 v) { return v*inversesqrt(max(dot(v,v),1.e-12)); }
  void main(){
    vec3 transformed=position;
    vec3 objectNormal=normal;
    #ifndef AK_ENV_MASK
      vec3 objectTangent=tangent.xyz;
    #endif
    #include <skinbase_vertex>
    #include <skinnormal_vertex>
    #if defined(USE_SKINNING) && !defined(AK_ENV_MASK)
      #ifndef USE_TANGENT
        objectTangent=mat3(skinMatrix)*objectTangent;
      #endif
    #endif
    #include <skinning_vertex>
    vec4 world=modelMatrix*vec4(transformed,1.);
    gl_Position=projectionMatrix*viewMatrix*world;
    tc=uv;
    vec3 normalW=unitOrZero(mat3(modelMatrix)*objectNormal);
    #ifdef AK_ENV_MASK
    mat3 basis=mat3(modelMatrix);
    #else
    vec3 tangentW=unitOrZero(mat3(modelMatrix)*objectTangent);
    mat3 basis=mat3(tangentW,cross(normalW,tangentW)*tangent.w,normalW);
    #endif
    vec3 ray=cameraPosition-world.xyz;
    transmittance=exp(-dot(ray,ray)*roomFogDensity*roomFogDensity);
    vec3 viewer=unitOrZero(ray);
    #ifdef AK_ENV_MASK
      envNormal=unitOrZero(objectNormal);
      envView=unitOrZero(viewer*basis);
      sourceT=unitOrZero(roomDirection[0]*basis);
    #else
      sourceT=roomDirection[0]*basis;
    #endif
    halfT=unitOrZero(roomDirection[0]+viewer)*basis;
    vec3 light=roomAmbient+actorEmission;
    for(int i=1;i<3;i++) light+=max(0.,dot(normalW,roomDirection[i]))*roomDiffuse[i];
    vertexShine=vec3(0.);
    for(int j=0;j<5;j++){
      vec3 offset=roomPoint[j]-world.xyz;
      float d2=max(1.e-10,dot(offset,offset));
      vec3 dir=offset*inversesqrt(d2);
      float att=1./max(.00001,dot(roomFalloff[j],vec3(1.,sqrt(d2),d2)));
      float incidence=dot(normalW,dir);
      light+=roomEnergy[j]*max(0.,incidence)*att;
      if(j==0 && incidence>0.){
        float h=clamp(dot(normalW,unitOrZero(dir+viewer)),0.,1.);
        vertexShine=actorShine*roomShine*pow(h,actorPower)*att;
      }
    }
    vertexShine=clamp(vertexShine,0.,1.);
    fillLight=clamp(light,0.,1.);
  }
`;
const fragmentShader = /* glsl */`
  varying vec2 tc;
  varying vec3 fillLight, vertexShine, sourceT, halfT;
  varying float transmittance;
  uniform vec3 roomDiffuse[3], roomKeyShine, roomFogTint;
  uniform vec3 actorHue,actorHue2,actorShine;
  uniform float actorPower;
  uniform sampler2D mainSheet, normalSheet;
  #ifdef AK_ENV_MASK
    varying vec3 envNormal,envView;
    uniform samplerCube cellEnvironment;
    uniform bool hasEnvironment;
  #endif
  #if AK_SPEC == 3
    uniform sampler2D specSheet;
  #endif
  void main(){
    vec4 paint=texture2D(mainSheet,tc);
    #ifdef AK_ENV_MASK
      vec3 n=envNormal;
    #else
    vec4 data=texture2D(normalSheet,tc);
    #if AK_COMPRESSED == 1
      vec2 xy=data.ag*2.-1.;
      vec3 n=vec3(xy,sqrt(max(0.,1.-dot(xy,xy))));
    #else
      vec3 n=data.rgb*2.-1.;
    #endif
    #endif
    vec3 hue=actorHue;
    #if AK_DUAL == 1
      hue=mix(actorHue,actorHue2,paint.a);
    #endif
    #if AK_SPEC != 0 || defined(AK_ENV_MASK)
      n*=inversesqrt(max(dot(n,n),1.e-10));
    #endif
    // Cell parallel lights have black tangent and back colors.
    vec3 diffuse=clamp(fillLight+max(dot(sourceT,n),0.)*roomDiffuse[0],0.,1.);
    vec3 value=paint.rgb*hue*diffuse;
    #if defined(AK_ENV_MASK)
      // The authored vertex program passes object-space vectors through.
      // Undo the browser's object-space Z reflection only at cube lookup.
      if(hasEnvironment){
        vec3 v=envView*inversesqrt(max(dot(envView,envView),1.e-10));
        vec3 ray=reflect(-v,n)*vec3(1.,1.,-1.);
        vec3 env=sRGBTransferOETF(textureCube(cellEnvironment,ray)).rgb;
        value=mix(value,env,paint.a);
      }
    #endif
    #if AK_SPEC != 0
      #if defined(AK_UNMASKED_SHINE)
        float mask=1.;
      #elif AK_SPEC == 1
        float mask=paint.a;
      #elif AK_SPEC == 2
        float mask=data.a;
      #else
        float mask=texture2D(specSheet,tc).a;
      #endif
      vec3 h=halfT*inversesqrt(max(dot(halfT,halfT),1.e-10));
      float shine=pow(clamp(dot(h,n),0.,1.),actorPower);
      // The original test uses the saturated dot product. Even a
      // back-facing light can contribute a grazing reflection.
      vec3 reflection=mask*(vertexShine+shine*roomKeyShine*actorShine);
      value+=reflection;
    #endif
    gl_FragColor=sRGBTransferEOTF(vec4(clamp(mix(roomFogTint,value,transmittance),0.,1.),1.));
    #include <colorspace_fragment>
  }
`;

const slots=new Map([['none',0],['main',1],['normal',2],['separate',3]]);
const rgb=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
function dye(THREE,value) {
  const c=Number.isInteger(value)?value:0xffffff;
  return new THREE.Vector3((c>>>16&255)/255,(c>>>8&255)/255,(c&255)/255);
}

export function createOriginalActorLighting(THREE) {
  if(!THREE?.Vector3)return;
  const vec=()=>({value:new THREE.Vector3()});
  const array=n=>({value:Array.from({length:n},()=>new THREE.Vector3())});
  const roomState={roomAmbient:vec(),roomKeyShine:vec(),roomShine:vec(),
    roomDirection:array(3),roomDiffuse:array(3),roomPoint:array(5),roomEnergy:array(5),
    roomFalloff:array(5),roomFogDensity:{value:0},roomFogTint:vec()};
  let active=false;
  // A late request for another room cannot overwrite its successor.
  let cellKey;
  const indoor={cellEnvironment:{value:null},hasEnvironment:{value:false}};
  function setCellEnvironment(map,key){
    if(!active || !cellKey || key!==cellKey)return false;
    const valid=!!map?.isCubeTexture && map.colorSpace===THREE.SRGBColorSpace;
    indoor.cellEnvironment.value=valid?map:null;
    indoor.hasEnvironment.value=valid;
    return valid;
  }
  function set(room) {
    const next=room?.environment;
    if(!next || next!==cellKey){
      indoor.cellEnvironment.value=null;
      indoor.hasEnvironment.value=false;
    }
    cellKey=next;
    const d=cellUniformData(room?.lights);
    active=!!d && !!room.lights.length;
    // Instances may share materials while crossing portals. Clear all stale
    // slots, including the previous specular and the last room's fog.
    const dark=[0,0,0];
    roomState.roomAmbient.value.fromArray(active?d.ambient:[1,1,1]);
    roomState.roomKeyShine.value.fromArray(d?.parallel[0]?.specular??dark);
    roomState.roomShine.value.fromArray(d?.point[0]?.specular??dark);
    for(let i=0;i<3;i++){
      roomState.roomDirection.value[i].fromArray(d?.parallel[i]?.direction??dark);
      roomState.roomDiffuse.value[i].fromArray(d?.parallel[i]?.diffuse??dark);
    }
    for(let i=0;i<5;i++){
      roomState.roomPoint.value[i].fromArray(d?.point[i]?.position??dark);
      roomState.roomEnergy.value[i].fromArray(d?.point[i]?.diffuse??dark);
      roomState.roomFalloff.value[i].fromArray(d?.point[i]?.attenuation??[1,0,0]);
    }
    const fog=room?.fog;
    const valid=active && fog?.enabled && rgb(fog.color) && Number.isFinite(fog.density) && fog.density>=0;
    roomState.roomFogDensity.value=valid?fog.density:0;
    roomState.roomFogTint.value.fromArray(valid?fog.color:dark);
    return active;
  }
  function material(part,map,detail,geo,separateSpec) {
    const a=part?.actor;
    if(!active || !a || a.exteriorOnly || !part.lit || part.light || part.blend || part.cutout || part.foliage ||
        !map?.isTexture || map.colorSpace!==THREE.NoColorSpace || !detail?.isTexture || detail.colorSpace!==THREE.NoColorSpace ||
        !geo?.hasAttribute || !geo.hasAttribute('tangent') || !geo.hasAttribute('normal') ||
        !slots.has(a.mask) || !rgb(a.specular) || !rgb(a.emissive) || !Number.isFinite(a.power))return null;
    if(a.mask==='separate' && (!separateSpec?.isTexture || separateSpec.colorSpace!==THREE.NoColorSpace))return null;
    return new THREE.ShaderMaterial({
      name:'Historical actor '+a.family,vertexShader,fragmentShader,side:THREE.DoubleSide,toneMapped:false,
      defines:{AK_SPEC:slots.get(a.mask),AK_COMPRESSED:a.compressed?1:0,AK_DUAL:a.dual?1:0},
      uniforms:{...roomState,mainSheet:{value:map},normalSheet:{value:detail},specSheet:{value:separateSpec??null},
        actorHue:{value:dye(THREE,part.color)},actorHue2:{value:dye(THREE,part.secondary)},
        actorShine:{value:new THREE.Vector3(...a.specular)},actorEmission:{value:new THREE.Vector3(...a.emissive)},
        actorPower:{value:Math.max(.0001,a.power)}}
    });
  }
  function prop(part,map,detail,geo){
    const a=part?.cellProp;
    if(!active || !a || part.actor || part.light || part.blend ||
       part.wall || part.cutout || part.foliage || part.screen ||
       !map?.isTexture || map.colorSpace!==THREE.NoColorSpace ||
       !geo?.hasAttribute('normal') || geo.hasAttribute('tangent')!==a.terminal ||
       !rgb(a.specular) || !Number.isFinite(a.power) || a.power<1 || a.power>128)return null;
    if(a.terminal){
      if(a.family!=='a_specmap_bump' || !detail?.isTexture || detail.colorSpace!==THREE.NoColorSpace)return null;
    }else if(a.family!=='a_envmask_spec' && a.family!=='a_envmask_specmap')return null;
    return new THREE.ShaderMaterial({
      name:'Historical prop '+a.family,vertexShader,fragmentShader,side:THREE.DoubleSide,toneMapped:false,
      defines:{AK_SPEC:1,AK_DUAL:0,AK_COMPRESSED:0,
        ...(!a.terminal && {AK_ENV_MASK:1}),...(a.family==='a_envmask_spec' && {AK_UNMASKED_SHINE:1})},
      uniforms:{...roomState,mainSheet:{value:map},...(a.terminal?{normalSheet:{value:detail}}:indoor),
        actorHue:{value:new THREE.Vector3(1,1,1)},actorShine:{value:new THREE.Vector3(...a.specular)},
        actorEmission:vec(),actorPower:{value:a.power}}
    });
  }
  return {set,setCellEnvironment,material,prop};
}
