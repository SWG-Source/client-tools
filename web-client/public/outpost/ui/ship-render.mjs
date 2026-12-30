// Imported only for a private ship gallery. The local host supplies the exact
// Three.js version installed by this checkout, on the gallery's own origin.
import * as T from '../preview-media/three.module.js';
import { createCabinFloor } from './cabin-floor.mjs';

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const radians = degrees => degrees * Math.PI / 180;
const world = ([x, y, z]) => new T.Vector3(x, y, -z);
const color = rgb => new T.Vector3(...rgb);
const insideViews = {
  bridge: [[-.65, 2.35, 2.48], [0, 1.91, 5.35], 70],
  pilot: [[0, 2.22, 3.92], [0, 1.96, 5.2], 72],
  ramp: [[1.06, 1.55, -3.9], [.94, 1.50, 2.7], 66],
  aft: [[-.65, 2.35, 2.7], [0, 1.1, -3.4], 68],
  terminal: [[1.23, 1.55, -4.45], [1.50, 2.18, -5.51], 50]
};
const outsideViews = {
  bow: [-50, 20], side: [-90, 3], stern: [155, 15], top: [180, 89.98], belly: [-22, -63]
};

const vertexShader = `
varying vec3 vPosition;
varying vec3 vNormal;
varying vec2 vUV;
void main() {
  vPosition = (modelMatrix * vec4(position, 1.)).xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vUV = uv;
  gl_Position = projectionMatrix * viewMatrix * vec4(vPosition, 1.);
}`;

// Use the original diffuse / specular atlas and the material's emissive color.
// The cabin's three directional lights point toward the source. Its three
// point lights use the constant, linear and quadratic terms from the POB.
const fragmentShader = `
uniform sampler2D atlas;
uniform vec3 emission, gloss, ambient;
uniform float power;
uniform vec3 direct[3], tint[3], glint[3];
uniform vec3 lamp[3], glow[3], sparkle[3], falloff[3];
varying vec3 vPosition;
varying vec3 vNormal;
varying vec2 vUV;
vec3 lit(vec3 n, vec3 v, vec3 l, vec3 d, vec3 s, vec3 base) {
  float cosTheta = max(0., dot(n,l));
  float shine = pow(max(0., dot(n,normalize(l+v))), max(2.,power));
  return cosTheta * (base*d + gloss * s * shine * (.17 + .65*base));
}
void main() {
  vec3 n = normalize(vNormal);
  vec3 v = normalize(cameraPosition-vPosition);
  vec3 base = texture2D(atlas,vUV).rgb;
  vec3 result = base*ambient;
  for (int i = 0; i < 3; i++) {
    result += lit(n,v,direct[i],tint[i],glint[i],base);
    #ifdef CABIN
      vec3 ray = lamp[i] - vPosition;
      float distanceToLamp = max(length(ray),.0001);
      float k = dot(falloff[i], vec3(1., distanceToLamp, distanceToLamp*distanceToLamp));
      result += lit(n,v,ray/distanceToLamp,glow[i],sparkle[i],base) / max(.01,k);
    #endif
  }
  #ifndef CABIN
    float rim = pow(1.-clamp(dot(n,v),0.,1.),3.);
    result += vec3(.08,.115,.155) * rim;
  #endif
  #ifdef SCREEN
    result = base;
  #else
    result += emission * (.36 + base);
  #endif
  gl_FragColor = vec4(result,1.);
  #include <colorspace_fragment>
}`;

function lightRig(lights, cabin) {
  if (!cabin) {
    // Neutral studio key, cool fill and edge light for the unlit exterior cell.
    return {
      ambient: color([.28,.32,.38]),
      direct: [[-.45,.84,.45], [.88,.21,.48], [.25,.65,-1]].map(v=>world(v).normalize()),
      tint: [[.94,.86,.77], [.37,.5,.66], [.82,.88,1]].map(color),
      glint: [[1,.89,.78], [.34,.45,.56], [.78,.88,1]].map(color)
    };
  }
  const parallel = lights.filter(l=>l.kind === 'parallel'), points = lights.filter(l=>l.kind === 'point');
  return {
    ambient: color(lights.find(l=>l.kind === 'ambient').diffuse),
    direct: parallel.map(l=>world(l.direction).normalize()),
    tint: parallel.map(l=>color(l.diffuse)), glint: parallel.map(l=>color(l.specular)),
    lamp: points.map(l=>world(l.position)), glow: points.map(l=>color(l.diffuse)),
    sparkle: points.map(l=>color(l.specular)), falloff: points.map(l=>color(l.attenuation))
  };
}

function surface(material, texture, lights, cabin) {
  const values = { ...lights, atlas: texture, gloss: color(material.specular),
    emission: color(material.emission), power: material.power };
  return new T.ShaderMaterial({
    vertexShader, fragmentShader,
    uniforms: Object.fromEntries(Object.entries(values).map(([k,value])=>[k,{value}])),
    defines: { ...(cabin && { CABIN: 1 }), ...(material.additive && { SCREEN: 1 }) },
    transparent: material.additive, depthWrite: !material.additive,
    blending: material.additive ? T.AdditiveBlending : T.NormalBlending,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1
  });
}

function atlas(dds, anisotropy) {
  const levels = dds.levels.map(({ width, height, pixels }) => ({
    width, height, data: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength)
  }));
  const first = levels[0];
  const map = new T.DataTexture(first.data, first.width, first.height);
  map.colorSpace = T.SRGBColorSpace;
  map.wrapS = map.wrapT = T.RepeatWrapping;
  map.magFilter = T.LinearFilter;
  map.minFilter = T.LinearFilter;
  map.anisotropy = anisotropy;
  if (levels.length > 1 && levels.at(-1).width === 1 && levels.at(-1).height === 1) {
    map.mipmaps = levels;
    map.minFilter = T.LinearMipmapLinearFilter;
  }
  map.needsUpdate = true;
  return map;
}

function geometry({ v, i }) {
  const unpack = str => (Uint8Array.fromBase64
    ? Uint8Array.fromBase64(str) : Uint8Array.from(atob(str), c => c.charCodeAt(0))).buffer;
  const data = new Float32Array(unpack(v)), indices = new Uint16Array(unpack(i));
  // Reflect SWG's forward axis once, including normals and triangle winding.
  // Preserve the authored UV seams, tile offsets and DDS row order.
  for (let j = 0; j < data.length; j += 8) { data[j+2] *= -1; data[j+5] *= -1; }
  for (let j = 0; j < indices.length; j += 3) {
    const a = indices[j+1];
    indices[j+1] = indices[j+2];
    indices[j+2] = a;
  }
  const buffer = new T.InterleavedBuffer(data, 8);
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.InterleavedBufferAttribute(buffer, 3, 0));
  geo.setAttribute('normal', new T.InterleavedBufferAttribute(buffer, 3, 3));
  geo.setAttribute('uv', new T.InterleavedBufferAttribute(buffer, 2, 6));
  return geo.setIndex(new T.BufferAttribute(indices, 1));
}

// Fit the same near-hull vertices for both levels. In camera space a point
// fits horizontally when |x - centerX| <= (distance - z) * tan(halfAngle).
// Intersect those bounds in one pass, including depth, so turning from the
// side to the top never crops the tail. Lens zoom keeps the eye outside.
const halfAngle = Math.tan(radians(31 / 2));
function frameHull(group, focus) {
  const xyz = [];
  for (const part of group.children) {
    if (part.material.wireframe) continue;
    const p = part.geometry.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      xyz.push(p.getX(i)-focus.x, p.getY(i)-focus.y, p.getZ(i)-focus.z);
    }
  }
  const points = new Float32Array(xyz), basis = new T.Matrix4();
  return (camera, center) => {
    const m = basis.makeRotationFromQuaternion(camera.quaternion).elements;
    const hy = halfAngle * .84, hx = hy * camera.aspect;
    let right = -Infinity, left = Infinity, top = -Infinity, bottom = Infinity;
    for (let i = 0; i < points.length; i += 3) {
      const a = points[i], b = points[i+1], c = points[i+2];
      const x = a*m[0] + b*m[1] + c*m[2];
      const y = a*m[4] + b*m[5] + c*m[6];
      const z = a*m[8] + b*m[9] + c*m[10];
      right = Math.max(right, x + z*hx);
      left = Math.min(left, x - z*hx);
      top = Math.max(top, y + z*hy);
      bottom = Math.min(bottom, y - z*hy);
    }
    center.set((right+left)/2, (top+bottom)/2, 0).applyQuaternion(camera.quaternion);
    return Math.max((right-left)/(2*hx), (top-bottom)/(2*hy));
  };
}

export function createShipView(canvas, info, { models, textures }, signal, onMove, failure, onPosition) {
  const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(31, 1, .025, 600);
  const resources = new Set();
  const keep = value => { resources.add(value); return value; };
  const walk = createCabinFloor(info);
  let frame = 0, width = 0, height = 0, visible = true, broken = false;
  let cabin = false, seated = false, detail = 'near', split = .5;
  const presets = { exterior: 'bow', interior: 'ramp' };
  const poses = new Map();
  let eye, yaw, pitch, distance, zoom = 1, fov, refit = true;
  const focus = new T.Vector3(), pan = new T.Vector3(), direction = new T.Vector3(), center = new T.Vector3();
  const observe = new ResizeObserver(request);
  function release() {
    cancelAnimationFrame(frame);
    observe.disconnect();
    for (const value of resources) value.dispose();
    resources.clear();
    renderer.dispose();
    if (!renderer.getContext().isContextLost()) renderer.forceContextLoss();
  }
  signal.addEventListener('abort', release, { once:true });
  canvas.addEventListener('webglcontextlost', () => {
    broken = true;
    failure('The graphics context was interrupted. Reload the viewer to reconnect.');
  }, { signal });

  const surfaces = new Map(), images = new Map(), bindings = new Map(), wires = [];
  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const rigs = [lightRig(info.lights, false), lightRig(info.lights, true)];
  const outline = keep(new T.MeshBasicMaterial({
    color:0xffda91, wireframe:true, transparent:true, opacity:.67, depthWrite:false
  }));
  const maps = new WeakMap();
  function makeGroup(mesh, interior) {
    const group = new T.Group();
    for (const part of mesh?.parts || []) {
      const key = part.material + '/' + interior;
      if (!surfaces.has(key)) {
        const def = info.materials[part.material];
        if (!images.has(def.map)) {
          images.set(def.map, keep(atlas(textures.get(def.map), anisotropy)));
          bindings.set(def.map, []);
        }
        const shader = keep(surface(def, images.get(def.map), rigs[Number(interior)], interior));
        bindings.get(def.map).push(shader.uniforms.atlas);
        surfaces.set(key, shader);
      }
      const geo = keep(geometry(part)), overlay = new T.Mesh(geo, outline);
      overlay.visible = false;
      overlay.renderOrder = 1;
      wires.push(overlay);
      const body = new T.Mesh(geo, surfaces.get(key));
      maps.set(body, info.materials[part.material].map);
      group.add(body, overlay);
    }
    scene.add(group);
    return group;
  }
  const near = makeGroup(models.near, false), far = makeGroup(models.far, false);
  const interior = makeGroup(models.cabin, true);
  const reference = models.near ? near : models.far ? far : interior;
  new T.Box3().setFromObject(reference).getCenter(focus);
  const fit = frameHull(reference, focus);
  renderer.setClearColor(0x000000, 0);
  renderer.autoClear = false;

  // One atlas can drive several materials and both hull meshes. Keep the
  // original loaded so comparing a repaint only swaps sampler references.
  let replacement;
  function repaint(file, image, mine) {
    if (signal.aborted || broken) return;
    if (image && !bindings.has(file)) throw Error('Choose a texture used on this ship.');
    if (replacement?.image !== image || replacement?.file !== file) {
      const next = image && { file, image, map: keep(atlas(image, anisotropy)) };
      if (replacement) {
        for (const slot of bindings.get(replacement.file)) slot.value = images.get(replacement.file);
        resources.delete(replacement.map);
        replacement.map.dispose();
      }
      replacement = next;
    }
    if (replacement) {
      const map = mine ? replacement.map : images.get(file);
      for (const slot of bindings.get(file)) slot.value = map;
    }
    request();
  }

  // Cast only on request. Exclude wire overlays, include the cabin seen
  // through open panels, and choose the actual side of the LOD comparison.
  function surfaceAt(x, y) {
    if (!visible || broken || signal.aborted || !width || !height) return;
    const low = !cabin && (detail === 'far' || (detail === 'compare' && x < split));
    const ray = new T.Raycaster();
    ray.setFromCamera(new T.Vector2(x * 2 - 1, 1 - y * 2), camera);
    ray.near = camera.near;
    ray.far = camera.far;
    const parts = [...(low || !models.near ? far : near).children, ...interior.children].filter(mesh=>maps.has(mesh));
    const hit = ray.intersectObjects(parts, false)[0];
    if (!hit?.uv) return;
    // Repeat in texture space after interpolation, just like the atlas sampler.
    return {
      file: maps.get(hit.object), low,
      uv: [hit.uv.x - Math.floor(hit.uv.x), hit.uv.y - Math.floor(hit.uv.y)]
    };
  }

  function orient() {
    camera.aspect = width/height;
    camera.fov = cabin ? fov : 2 * Math.atan(halfAngle / zoom) * 180 / Math.PI;
    camera.updateProjectionMatrix();
    const c = Math.cos(pitch);
    direction.set(Math.sin(yaw)*c, Math.sin(pitch), -Math.cos(yaw)*c);
    if (cabin) {
      camera.position.copy(world(eye));
      onPosition?.(eye, yaw);
      camera.lookAt(direction.clone().add(camera.position));
    } else {
      const target = focus.clone().add(pan);
      camera.position.copy(target).add(direction);
      camera.lookAt(target);
      if (refit) {
        distance = fit(camera, center);
        refit = false;
      }
      camera.position.copy(target).add(center).addScaledVector(direction, distance);
    }
  }
  function draw(w = canvas.clientWidth, h = canvas.clientHeight) {
    frame = 0;
    if (!visible || broken || signal.aborted) return;
    try {
      if (!w || !h) return;
      if (w !== width || h !== height) {
        width = w; height = h;
        renderer.setPixelRatio(canvas.isConnected
          ? Math.min(devicePixelRatio || 1, 2, Math.sqrt(4_500_000 / (w*h))) : 1);
        renderer.setSize(w, h, false);
        refit = true;
      }
      orient();
      const part = isNear => {
        near.visible = isNear && !!models.near;
        far.visible = !isNear || !models.near;
        renderer.render(scene, camera);
      };
      renderer.clear();
      if (cabin || detail !== 'compare') part(cabin || detail === 'near');
      else {
        renderer.setScissorTest(true);
        const edge = Math.round(width*split);
        try {
          if (edge > 0) { renderer.setScissor(0,0,edge,height); part(false); }
          if (edge < width) { renderer.setScissor(edge,0,width-edge,height); part(true); }
        } finally { renderer.setScissorTest(false); }
      }
    } catch {
      broken = true;
      failure('Could not draw the selected mesh. Try reloading the viewer.');
    }
  }
  function request() {
    if (!frame && visible && !signal.aborted && !broken) frame = requestAnimationFrame(() => draw());
  }
  function visit(name) {
    cabin = Object.hasOwn(insideViews, name);
    seated = name === 'pilot';
    if (cabin) {
      presets.interior = name;
      const [start, end, degrees] = insideViews[name];
      eye = start.slice();
      fov = degrees;
      const [x,y,z] = end.map((v,i)=>v-eye[i]);
      yaw = Math.atan2(x,z);
      pitch = Math.atan2(y, Math.hypot(x,z));
    } else {
      presets.exterior = name;
      [yaw, pitch] = outsideViews[name].map(radians);
      pan.set(0,0,0);
      zoom = 1;
      refit = true;
    }
    request();
  }
  // Keep the hull and cabin cameras independent when switching tabs.
  // Choosing a viewpoint or Reset deliberately restores a preset.
  function enter(inside) {
    if (inside === cabin) return;
    poses.set(cabin, { eye, yaw, pitch, fov, seated, zoom, pan: pan.clone() });
    if (!poses.has(inside)) return visit(inside ? presets.interior : presets.exterior);
    cabin = inside;
    const pose = poses.get(cabin);
    ({ eye, yaw, pitch, fov, seated, zoom } = pose);
    pan.copy(pose.pan);
    refit = true;
    request();
  }
  observe.observe(canvas);
  visit('bow');
  return {
    // A detached canvas can supply a one-off catalog cover. Capture it in
    // the draw turn, before WebGL clears its drawing buffer.
    cover() {
      cancelAnimationFrame(frame);
      draw(1000, 600);
      return broken ? '' : canvas.toDataURL('image/png');
    },
    visit, enter, repaint, surfaceAt, inside: () => cabin,
    show(value) { visible = value; request(); },
    detail(value, fraction) { detail = value; split = fraction; request(); },
    wireframe(value) { for (const mesh of wires) mesh.visible = value; request(); },
    reset() { visit(cabin ? presets.interior : presets.exterior); },
    look(dx,dy) {
      const scale = cabin ? radians(fov) / Math.max(1,height) : .006;
      yaw += dx * scale;
      if (!cabin) refit = true;
      pitch = clamp(pitch + dy * scale * (cabin ? -1 : 1), -1.568, 1.568);
      onMove(); request();
    },
    zoom(factor) {
      if (cabin) fov = clamp(fov / factor, 28, 94);
      else zoom = clamp(zoom * factor, .48, 7);
      request();
    },
    pan(dx,dy) {
      if (cabin || !height || !distance) return;
      const units = 2 * distance * halfAngle / (height * zoom);
      pan.add(new T.Vector3(-dx * units, dy * units, 0).applyQuaternion(camera.quaternion));
      pan.clampLength(0, 22);
      onMove(); request();
    },
    move(right,forward) {
      if (!cabin) return;
      if (seated) {
        // Leave the separate chair object onto the clear deck behind it.
        eye = [0,2.35,3.04];
        seated = false;
      }
      const s = Math.sin(yaw), c = Math.cos(yaw);
      eye = walk(eye, c*right+s*forward, -s*right+c*forward);
      onMove(); request();
    }
  };
}
