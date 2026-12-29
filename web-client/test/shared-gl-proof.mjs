// Offline browser proof for the physical WebGL owner only. No game, account,
// archive, gateway API, generated loader or mounted player asset is needed.
const target = document.getElementById('proof');
const side = 128, middle = side >> 1;
const attrs = {alpha:false, stencil:true, depth:true, premultipliedAlpha:false,
  antialias:false, preserveDrawingBuffer:true};
const vertices = new Float32Array(6 * 4096);
for (let i=0; i<vertices.length; i+=6) vertices.set([-1,-1, 3,-1, -1,3], i);
const base = [213,97,43,255], edit = [21,154,232,255], clear = [17,31,41,255];
const pixels = new Uint8Array(side * side * 4);
for (let i=0; i<pixels.length; i+=4) pixels.set(base, i);
const both = vertices.byteLength + pixels.byteLength;
const result = {
  ok:false, fixture:'classic-webgl2-engine-static-v2',
  bytes:{ mesh:vertices.byteLength, texture:pixels.byteLength, oneReplica:both },
  checkpoints:[], samples:[], retired:[], phase:'module import'
};
let owner;
const clients = new Set();
function require(ok, text) { if (!ok) throw Error(text); }
function canvas() {
  const c = document.createElement('canvas');
  c.width = c.height = side;
  c.hidden = true;
  document.body.append(c);
  return c;
}
function assertGl(g, name) {
  const err = g.getError();
  require(err === g.NO_ERROR, name + ' GL error 0x' + err.toString(16));
}
function checkpoint(label, saved, refs) {
  result.phase = label;
  const stats = owner.stats();
  const s = stats.pool ?? stats;
  const row = {label, live:clients.size, activeRefs:s.activeRefs, savedBytes:s.savedBytes,
    uniqueBytes:s.uniqueBytes, logicalBytes:s.logicalBytes, hits:s.hits, misses:s.misses,
    activeObjects:s.activeObjects, witnessBytes:s.witnessBytes};
  result.checkpoints.push(row);
  require(Number.isSafeInteger(s.savedBytes) && Number.isSafeInteger(s.activeRefs), 'missing owner pool counters');
  require(s.savedBytes === saved, 'expected ' + saved + ' saved bytes, saw ' + s.savedBytes);
  if (refs !== undefined) require(s.activeRefs === refs, 'expected ' + refs + ' active refs, saw ' + s.activeRefs);
  if (s.uniqueBytes !== undefined && s.logicalBytes !== undefined)
    require(s.logicalBytes - s.uniqueBytes === saved, 'physical and logical byte accounting disagree');
  return row;
}
function shader(g, kind, text) {
  const s = g.createShader(kind);
  g.shaderSource(s, text);
  g.compileShader(s);
  require(g.getShaderParameter(s, g.COMPILE_STATUS), g.getShaderInfoLog(s) || 'shader did not compile');
  return s;
}
function open(label, planet, swizzle) {
  result.phase = label + ' attach';
  const output = canvas(), session = owner.attach(output, {...attrs});
  const c = {label, session, output, swizzle, planet, g:session.context};
  clients.add(c);
  const g = c.g;
  session.setPlanet(planet);
  require(typeof g.swgMarkStatic === 'function', 'missing swgMarkStatic');
  const vs = shader(g, g.VERTEX_SHADER, '#version 300 es\nlayout(location=0) in vec2 position;\n' +
    'void main(){gl_Position=vec4(position,0.,1.);}');
  const fs = shader(g, g.FRAGMENT_SHADER, '#version 300 es\nprecision highp float;\n' +
    'uniform sampler2D tableColor; out vec4 frag;\n' +
    'void main(){ vec4 s = texelFetch(tableColor,ivec2(gl_FragCoord.xy),0); frag=vec4(s.' + swizzle + ',1.); }');
  c.program = g.createProgram();
  g.attachShader(c.program, vs);
  g.attachShader(c.program, fs);
  g.linkProgram(c.program);
  require(g.getProgramParameter(c.program, g.LINK_STATUS), g.getProgramInfoLog(c.program) || 'program did not link');
  g.deleteShader(vs); g.deleteShader(fs);
  g.useProgram(c.program);
  const loc = g.getUniformLocation(c.program,'tableColor');
  require(loc !== null, 'missing sampler');
  g.uniform1i(loc, 0);
  assertGl(g, label + ' shaders');

  result.phase = label + ' mesh upload';
  c.vao = g.createVertexArray();
  g.bindVertexArray(c.vao);
  c.buffer = g.createBuffer();
  g.bindBuffer(g.ARRAY_BUFFER, c.buffer);
  g.swgMarkStatic('buffer');
  g.bufferData(g.ARRAY_BUFFER, vertices.slice(), g.STATIC_DRAW);
  g.enableVertexAttribArray(0);
  g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0);
  assertGl(g, label + ' mesh');

  result.phase = label + ' complete texture upload';
  g.activeTexture(g.TEXTURE0);
  c.texture = g.createTexture();
  g.bindTexture(g.TEXTURE_2D, c.texture);
  g.swgMarkStatic('texture');
  g.texStorage2D(g.TEXTURE_2D, 1, g.RGBA8, side, side);
  for (const [key, value] of [
    [g.TEXTURE_MIN_FILTER,g.NEAREST], [g.TEXTURE_MAG_FILTER,g.NEAREST],
    [g.TEXTURE_WRAP_S,g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_T,g.CLAMP_TO_EDGE],
    [g.TEXTURE_BASE_LEVEL,0], [g.TEXTURE_MAX_LEVEL,0]
  ]) g.texParameteri(g.TEXTURE_2D, key, value);
  g.texSubImage2D(g.TEXTURE_2D, 0, 0, 0, side, side, g.RGBA, g.UNSIGNED_BYTE, pixels.slice());
  assertGl(g, label + ' texture');
  return c;
}
function outputColor(c, rgba) {
  return [...Array.from(c.swizzle, channel => rgba['rgb'.indexOf(channel)]), 255];
}
function rgba(g, x, y) {
  const p = new Uint8Array(4);
  g.readPixels(x, y, 1, 1, g.RGBA, g.UNSIGNED_BYTE, p);
  return Array.from(p);
}
function equal(actual, expected, where) {
  require(actual.length === 4 && actual.every((v, i) => Math.abs(v - expected[i]) <= 1),
    where + ' expected ' + expected + ', saw ' + actual);
}
const copy = canvas().getContext('2d', {willReadFrequently:true});
function screen(c, x, y) {
  copy.clearRect(0, 0, side, side);
  copy.drawImage(c.output, 0, 0);
  return Array.from(copy.getImageData(x, y, 1, 1).data);
}
async function draw(c, reason, {mutated=false, clipped=false, first=0}={}) {
  result.phase = c.label + ' ' + reason;
  const g = c.g;
  g.bindFramebuffer(g.FRAMEBUFFER, null);
  g.viewport(0,0,side,side);
  g.disable(g.SCISSOR_TEST);
  g.disable(g.DITHER);
  g.disable(g.BLEND);
  g.disable(g.DEPTH_TEST);
  require(g.getParameter(g.ALPHA_BITS) === 0, 'Classic default surface must be opaque');
  // The clipped mesh leaves this clear visible. RGBA readback must still
  // return 255 for alpha, even when the clear requests zero.
  g.clearColor(clear[0]/255,clear[1]/255,clear[2]/255,0);
  g.clear(g.COLOR_BUFFER_BIT);
  g.useProgram(c.program);
  g.bindVertexArray(c.vao);
  g.activeTexture(g.TEXTURE0);
  g.bindTexture(g.TEXTURE_2D,c.texture);
  g.drawArrays(g.TRIANGLES, first, 3);
  assertGl(g,result.phase);
  const center = rgba(g,middle,middle), edge = rgba(g,7,7);
  assertGl(g,result.phase + ' readback');
  const expected = clipped ? clear : outputColor(c, mutated ? edit : base);
  const outside = clipped ? clear : outputColor(c,base);
  const sample = {client:c.label, reason, center, edge, expected};
  result.samples.push(sample);
  equal(center, expected, 'shader output');
  equal(edge, outside, 'unmodified region');
  require(await c.session.present() !== false, 'presentation refused');
  sample.display = screen(c,middle,middle);
  equal(sample.display, expected, 'presented canvas');
  c.expected = expected;
}
function stillVisible(c) {
  equal(screen(c,middle,middle), c.expected, c.label + ' retained image');
}
function retire(c) {
  c.session.dispose();
  clients.delete(c);
  c.output.remove();
  result.retired.push(c.label);
}
async function run() {
  const { createSharedGl } = await import('../public/native/shared-gl.mjs');
  result.phase = 'physical WebGL2';
  const source = canvas(), gl = source.getContext('webgl2', attrs);
  require(gl && !gl.isContextLost() && copy,'requires WebGL 2 and canvas readback');
  result.webgl = gl.getParameter(gl.VERSION);
  owner = createSharedGl(gl);
  checkpoint('empty', 0, 0);
  const a = open('A','rori','rgb');
  await draw(a,'first');
  checkpoint('first owner', 0, 2);
  const b = open('B','rori','gbr');
  await draw(b,'same planet');
  checkpoint('same planet shares exactly both objects', both, 4);
  const c = open('C','tatooine','brg');
  await draw(c,'different planet');
  checkpoint('different planet reuses both identical static uploads', 2 * both, 6);
  stillVisible(a); stillVisible(b);
  require(new Set([a,b,c].map(x => x.expected.join(','))).size === 3, 'session colors must differ');

  result.phase = 'texture copy on write';
  const p = new Uint8Array([...edit,...edit,...edit,...edit]);
  a.g.activeTexture(a.g.TEXTURE0);
  a.g.bindTexture(a.g.TEXTURE_2D, a.texture);
  a.g.texSubImage2D(a.g.TEXTURE_2D,0,middle-1,middle-1,2,2,a.g.RGBA,a.g.UNSIGNED_BYTE,p);
  assertGl(a.g,result.phase);
  await draw(a,'texture modified',{mutated:true});
  await draw(b,'unchanged sibling after texture write');
  await draw(c,'other planet after texture write');
  checkpoint('texture detaches for A with B and C still sharing across planets', both + vertices.byteLength);
  retire(a);
  await draw(b,'survives first owner disposal');
  checkpoint('original remains shared between Rori and Tatooine', both, 4);

  const next = open('A2','rori','rgb');
  await draw(next,'replacement client');
  checkpoint('replacement shares identical resources across both planets', 2 * both, 6);
  result.phase = 'mesh copy on write';
  next.g.bindVertexArray(next.vao);
  next.g.bindBuffer(next.g.ARRAY_BUFFER,next.buffer);
  next.g.bufferSubData(next.g.ARRAY_BUFFER,0,new Float32Array([2,2, 3,2, 2,3]));
  assertGl(next.g,result.phase);
  await draw(next,'first triangle moved offscreen',{clipped:true});
  await draw(b,'unchanged sibling after mesh write');
  await draw(c,'other planet after mesh write');
  checkpoint('mesh detaches for A2 and texture stays shared across planets', both + pixels.byteLength);
  retire(b);
  await draw(next,'original geometry outside write survives owner disposal',{first:3});
  stillVisible(c);
  checkpoint('A2 and C share only the texture',pixels.byteLength);
  // A2 is still current. A sampler2D accepts uniform1i, never uniform1f.
  // Confirm the driver error once, then leave a second one pending at close.
  result.phase = 'active A2 program disposal';
  const g = next.g, sampler = g.getUniformLocation(next.program, 'tableColor');
  require(sampler && g.getParameter(g.CURRENT_PROGRAM) === next.program, 'A2 program not active');
  const physical = gl.getParameter(gl.CURRENT_PROGRAM);
  require(physical && gl.isProgram(physical), 'missing physical A2 program');
  assertGl(g, result.phase);
  g.uniform1f(sampler, 0);
  const controlError = g.getError();
  require(controlError === g.INVALID_OPERATION, 'sampler type mismatch did not raise INVALID_OPERATION');
  assertGl(g, 'A2 control error consumed');
  g.uniform1f(sampler, 0);
  retire(next);
  // A sibling activation would itself unbind the old program. Observe the
  // physical binding first, without consuming the next client's error.
  const unboundBeforeSwitch = gl.getParameter(gl.CURRENT_PROGRAM) === null;
  const siblingError = c.g.getError();
  const restored = c.g.getParameter(c.g.CURRENT_PROGRAM) === c.program;
  const released = !gl.isProgram(physical);
  result.programDisposal = {controlError, unboundBeforeSwitch, siblingError, restored, released};
  require(unboundBeforeSwitch && siblingError === gl.NO_ERROR && restored && released,
    'A2 disposal failed ' + JSON.stringify(result.programDisposal));
  await draw(c,'last remaining planet');
  checkpoint('one planet',0,2);
  retire(c);
  const final = checkpoint('last close',0,0);
  for (const key of ['uniqueBytes','logicalBytes','activeObjects','witnessBytes'])
    if (final[key] !== undefined) require(final[key] === 0, 'retained ' + key);
  result.phase='done';
  result.ok=true;
}
try {
  await run();
} catch (error) {
  result.error = String(error?.message ?? error);
  try { result.failureStats = owner?.stats(); } catch {}
} finally {
  for (const client of clients) { try { retire(client); } catch {} }
  try { owner?.dispose?.(); } catch {}
  target.append(document.createTextNode(JSON.stringify(result, (_,v) => typeof v === 'bigint' ? String(v) : v)));
  target.dataset.status = result.ok ? 'passed' : 'failed';
}
