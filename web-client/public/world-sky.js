// Static outdoor ramp + directional lights for the connected world. The
// clock is the server's game time, never the user's system clock.
const f=Math.fround;
const rgb=(r,g,b)=>[r/255,g/255,b/255];
const scale=(v,s)=>v.map(c=>c*s);
const sum=(u,v,s=1)=>u.map((c,i)=>c+s*v[i]);
const normalize=v=>scale(v,1/Math.max(1,...v));

export function environmentFrame(env,rgba,elapsed=0){
  if(!env || rgba?.length!==10240 || !Number.isFinite(elapsed) ||
    !(env.cycle>0 && Number.isFinite(env.cycle)) || !Number.isFinite(env.seconds) || env.seconds<0)return;
  // GroundEnvironment::computeNormalizedTimeRatio and getTime. Native time
  // allocates 70% to daylight but exactly half the palette to each phase.
  const sumTime=env.seconds+(env.locked?0:Math.max(0,elapsed));
  if(!Number.isFinite(sumTime))return;
  const t=f((sumTime%env.cycle)/env.cycle);
  const day=t<f(.7);
  let u=day ? f(.5*f(t/f(.7))) : f(.5+.5*f(f(t-f(.7))/f(1-f(.7))));
  if(u===1)u=0;
  const index=Math.min(255,Math.floor(256*u));
  const rows=Array.from({length:10},(_,i)=>{
    const j=4*(i*256+index);
    return {rgb:rgb(rgba[j],rgba[j+1],rgba[j+2]),alpha:rgba[j+3]};
  });
  const light=i=>scale(rows[i].rgb,(rows[i].alpha-128)/32);
  const yaw=2*Math.PI*u-(day?.5:1.5)*Math.PI, pitch=3*Math.PI/8;
  // Toward -K, with native +Z reflected into the renderer.
  const main=[-Math.sin(yaw),Math.sin(pitch)*Math.cos(yaw),Math.cos(pitch)*Math.cos(yaw)];
  const raw={ambient:rows[0].rgb,key:light(1),specular:light(2),fill:light(3),
    bounce:light(4),back:light(8),tangent:light(9)};
  // GroundEnvironment::apply non-hemi branch, including its original
  // _normalizeColor rule. Keep signed contributions until after the mix.
  const diffuse={ambient:normalize(sum(raw.ambient,raw.tangent,.35)),key:raw.key,
    fill:normalize(sum(raw.fill,raw.tangent,.65)),bounce:normalize(sum(raw.bounce,raw.back))};
  return {t,u,index,rows,raw,diffuse,clear:rows[5].rgb,fog:rows[6].rgb,
    main,fill:[0,Math.SQRT1_2,-Math.SQRT1_2],bounce:scale(main,-1)};
}

// GradientSkyAppearance + gradient_sky.vsh. The stock sampler is an
// authored 256 x 32 gradient. Clamp inside edge texel centres without
// altering wrap, mip or color-space state on a shared texture.
function dome(THREE){
  const geometry=new THREE.SphereGeometry(1,48,24);
  const material=new THREE.ShaderMaterial({
    uniforms:{gradient:{value:null},phase:{value:0}},
    side:THREE.BackSide,depthWrite:false,depthTest:false,toneMapped:false,fog:false,
    vertexShader:`varying vec3 skyRay;
      void main(){
        skyRay=position;
        vec3 ray=position*vec3(1.,.5,1.);
        vec4 clip=projectionMatrix*vec4(mat3(viewMatrix)*ray,1.);
        gl_Position=clip.xyww;
      }`,
    fragmentShader:`varying vec3 skyRay;
      uniform sampler2D gradient;
      uniform float phase;
      void main(){
        float v=1.-clamp(normalize(skyRay).y,0.,1.);
        vec2 halfTexel=.5/vec2(256.,32.);
        vec2 uv=clamp(vec2(phase,v),halfTexel,1.-halfTexel);
        gl_FragColor=vec4(texture2D(gradient,uv).rgb,1.);
        #include <colorspace_fragment>
      }`
  });
  const mesh=new THREE.Mesh(geometry,material);
  mesh.name='world-gradient';
  mesh.frustumCulled=false;
  mesh.renderOrder=-10000;
  mesh.visible=false;
  return mesh;
}
function bytes(env){
  if(!env || typeof env.lights!=='string' || env.lights.length!==13656 ||
    !Number.isFinite(env.fog)||env.fog<0 || !Number.isFinite(env.cycle) || env.cycle<=0 ||
    !Number.isFinite(env.seconds)||env.seconds<0||env.seconds>env.cycle)return;
  try {
    const s=atob(env.lights);
    if(s.length===10240)return Uint8Array.from(s,c=>c.charCodeAt(0));
  }catch{ /* A damaged lighting packet cannot change the previous scene. */ }
}

export function worldSky({THREE,scene,sun,hemi,ambient,texture,redraw,now=()=>performance.now()}){
  const original={fog:scene.fog,background:scene.background};
  const saved=[sun,hemi,ambient].filter(Boolean).map(l=>[l,l.color.clone(),l.position.clone(),l.intensity]);
  const fill=new THREE.DirectionalLight(), bounce=new THREE.DirectionalLight();
  const lamps=!!(sun && hemi && ambient);
  const mesh=dome(THREE);
  let current,rgba,start,key,revision=0,disposed=false,last=-1;
  function reset(){
    ++revision;
    current=rgba=key=undefined;
    mesh.visible=false;
    mesh.material.uniforms.gradient.value=null;
    scene.remove(mesh,fill,bounce);
    scene.fog=original.fog;
    scene.background=original.background;
    for(const [l,c,p,i] of saved){
      l.color.copy(c);l.position.copy(p);l.intensity=i;
    }
  }
  function step(){
    if(disposed||!current)return;
    const q=environmentFrame(current,rgba,(now()-start)*.001);
    if(!q)return;
    mesh.material.uniforms.phase.value=q.u;
    // These directional transforms move continuously between the stepped
    // ramp samples. Offsets are relative to the current target for shadows.
    if(lamps){
      if(sun.target?.position)sun.position.fromArray(q.main).multiplyScalar(100).add(sun.target.position);
      bounce.position.fromArray(q.bounce);
    }
    if(q.index!==last){
      last=q.index;
      scene.background.setRGB(...q.clear,THREE.SRGBColorSpace);
      scene.fog.color.setRGB(...q.fog,THREE.SRGBColorSpace);
      if(lamps){
        // Three Lambert expects linear irradiance / pi. This conversion
        // bridges its material model; it does not emulate native specular.
        for(const [l,c] of [[sun,q.diffuse.key],[ambient,q.diffuse.ambient],[fill,q.diffuse.fill],[bounce,q.diffuse.bounce]]){
          l.color.setRGB(...c.map(v=>Math.max(0,v)),THREE.SRGBColorSpace);
          l.intensity=Math.PI;
        }
        fill.position.fromArray(q.fill);
        hemi.intensity=0;
      }
    }
    return q;
  }
  function set(env){
    if(disposed)return;
    const data=bytes(env);
    if(!data){ if(current)reset();return; }
    if(!current){
      scene.background=new THREE.Color();
      scene.fog=new THREE.FogExp2(0,env.fog);
      scene.add(mesh);
      if(lamps)scene.add(fill,bounce);
    }
    current=env;rgba=data;start=now();last=-1;
    scene.fog.density=env.fog;
    step();
    const requested=typeof env.gradient==='string' && /^[0-9a-f]{24}$/.test(env.gradient)?env.gradient:undefined;
    if(key===requested)return;
    const id=++revision;
    key=requested;
    mesh.visible=false;
    mesh.material.uniforms.gradient.value=null;
    if(!key||!texture)return;
    // Texture is borrowed from the existing view cache. Never dispose it
    // here and never resurrect a previous scene when a late read completes.
    return Promise.resolve().then(()=>!disposed && id===revision && texture(requested)).then(map=>{
      if(disposed||id!==revision||!map)return;
      mesh.material.uniforms.gradient.value=map;
      mesh.visible=true;
      redraw?.();
    }).catch(()=>{ /* Clear color and lighting still apply without a map. */ });
  }
  return {set,step,dispose(){
    if(disposed)return;
    if(current)reset();
    disposed=true;
    mesh.geometry.dispose();
    mesh.material.dispose();
  }};
}
