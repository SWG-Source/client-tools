// Native linear coefficients in the original shader's working space.
// No display transfer function or Lambert / PI is applied to the raw arrays.
const vector = v => Array.isArray(v) && v.length===3 && [0,1,2].every(i=>Number.isFinite(v[i]));
const web = ([x,y,z]) => [x,y,-z];
const intensity = ([r,g,b]) => .30*Math.abs(r)+.59*Math.abs(g)+.11*Math.abs(b);

// One specular slot, then diffuse slots. Strict greater-than keeps ties in
// insertion order. A displaced specular candidate competes in diffuse slots.
function insert(slots,light,limit) {
  for (let i=0; i<limit; ++i) {
    if (!slots[i]) { slots.push(light); return; }
    const key = i===0 ? 'specular' : 'diffuse';
    if (intensity(light[key]) > intensity(slots[i][key])) {
      const old = slots[i];
      slots[i] = light;
      light = old;
    }
  }
}

// Local to a single building in Three axes. No building-to-world transform.
// Use for dynamic actors. Authored baked meshes exclude cell diffuse light.
export function cellUniformData(lights) {
  if (!Array.isArray(lights) || lights.length>256) return;
  const result = {ambient:[0,0,0],parallel:[],point:[]};
  for (const source of lights) {
    if (!vector(source?.diffuse) || !vector(source.specular)) return;
    const light = {diffuse:source.diffuse.slice(),specular:source.specular.slice()};
    if (source.kind==='ambient') {
      for (let i=0; i<3; ++i) result.ambient[i]+=light.diffuse[i];
    } else if (source.kind==='parallel') {
      if (!vector(source.direction) || Math.abs(Math.hypot(...source.direction)-1)>.01) return;
      light.direction=web(source.direction);
      insert(result.parallel,light,3);
    } else if (source.kind==='point') {
      if (!vector(source.position) || !vector(source.attenuation) ||
          source.attenuation.some(x=>x<0) || !source.attenuation.some(x=>x>0)) return;
      light.position=web(source.position);
      light.attenuation=source.attenuation.slice();
      insert(result.point,light,5);
    } else return;
  }
  // Diffuse-only slots have no specular contribution to a native shader.
  for (const slots of [result.parallel,result.point]) {
    for (let i=1; i<slots.length; ++i) slots[i].specular=[0,0,0];
  }
  return result;
}

// Optional approximation for ordinary Three Lambert actors only. Use raw
// uniforms instead for original encoded shading, specular and mixed falloff.
// This path supports the survey building's pure inverse-square points.
// It does not override fog or any material. Calling set(null) restores
// existing room lights and removes the temporary rig.
export function createCellLights(THREE,scene) {
  const saved=new Map();
  let root=null, previous=null, closed=false;
  function clear() {
    if (root) {
      scene.remove(root);
      root.traverse(node=>{ if (node.isLight) node.dispose?.(); });
      root=null;
    }
    for (const [light,visible] of saved) light.visible=visible;
    saved.clear();
    previous=null;
  }
  function set(room) {
    if (closed) return false;
    const source=room?.lights;
    if (root && previous===source) return true;
    const data=cellUniformData(source);
    clear();
    if (!data || !source.length || data.point.some(({attenuation:[a,b,c]})=>a!==0 || b!==0 || c<=0)) return false;
    // Hide the old setup only for a fully supported cell. Do not mutate
    // children in traverse(), nor create shadow maps for cell lights.
    scene.traverse(node=>{
      if (node.isLight) { saved.set(node,node.visible); node.visible=false; }
    });
    root=new THREE.Group();
    previous=source;
    const color=rgb=>new THREE.Color().setRGB(...rgb);
    root.add(new THREE.AmbientLight(color(data.ambient),Math.PI));
    for (const l of data.parallel) {
      const light=new THREE.DirectionalLight(color(l.diffuse),Math.PI);
      light.position.set(...l.direction);
      root.add(light,light.target);
    }
    for (const l of data.point) {
      const light=new THREE.PointLight(color(l.diffuse),Math.PI/l.attenuation[2],0,2);
      light.position.set(...l.position);
      root.add(light);
    }
    scene.add(root);
    return true;
  }
  return {set,dispose(){clear();closed=true;}};
}
