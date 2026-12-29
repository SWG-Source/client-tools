import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { animatePainting, spaceBattle } from '../public/splash-motion.js';
import { gateway } from '../server.js';
import { fighterImage, modelIds } from '../lib/fighters.js';
import { boardingIds, boardingCrews, landmarks, paintingPath, paintings } from '../public/paintings.js';
import { destinationPainting, loadingArt, shuffledPaintings, signInArt } from '../public/splash.js';

test('sign-in shuffles a full deck without repeats and skips model-dependent scenes during setup', () => {
  const all = Object.keys(paintings);
  const draw = shuffledPaintings(() => 0.75);
  const first = all.map(() => draw(true));
  assert.deepEqual(new Set(first), new Set(all));
  assert.notEqual(draw(true), first.at(-1));
  const setup = shuffledPaintings(() => 0);
  const withoutFiles = all.map(() => setup(false));
  assert.ok(withoutFiles.includes('tatooine'));
  for (const key of ['ground-gcw','space-gcw','star-destroyer','deep-space','ig-88','corvette']) {
    assert.ok(!withoutFiles.includes(key));
  }
});

test('sign-in crossfades after 30 visible seconds and stops for the roster, world or reduced motion', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(Math, 'random', () => 0);
  const login = {hidden:false}, world = {hidden:true}, title = {}, region = {};
  const layers = new Set(), fades = [];
  const background = {append: layer => layers.add(layer), toggleAttribute(){}, removeAttribute(){}};
  const reduced = new EventTarget();
  reduced.matches = false;
  const doc = Object.assign(new EventTarget(), {
    hidden: false,
    getElementById: id => id === 'art-title' ? title : region,
    createElement: () => ({
      getContext: () => null, append(){}, remove(){layers.delete(this);},
      animate(frames, options) {
        fades.push([frames.opacity, options.duration]);
        return {finished:Promise.resolve(), finish(){}};
      },
    }),
  });
  let sync;
  const globals = {
    document:doc, matchMedia:() => reduced, Image:class {async decode(){}},
    MutationObserver:class {constructor(callback){sync=callback;} observe(){}},
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = globalThis[key];
    t.after(() => { if(old === undefined) delete globalThis[key]; else globalThis[key] = old; });
    globalThis[key] = value;
  }
  async function elapse(ms) {
    t.mock.timers.tick(ms);
    await Promise.resolve();
    await Promise.resolve();
  }
  signInArt(login, world, background, () => false);
  await elapse(0);
  assert.equal(title.textContent,'Corellia');
  await elapse(29999);
  assert.equal(fades.length,0);
  await elapse(1);
  assert.equal(title.textContent,'Dantooine');
  assert.deepEqual(fades,[[[0,1],1600]]);
  assert.equal(layers.size,1);
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  await elapse(60000);
  assert.equal(fades.length,1);
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange'));
  await elapse(30000);
  assert.equal(title.textContent,'Dathomir');
  reduced.matches = true;
  reduced.dispatchEvent(new Event('change'));
  await elapse(60000);
  assert.equal(fades.length,2);
  reduced.matches = false;
  reduced.dispatchEvent(new Event('change'));
  login.hidden = true;
  sync();
  await elapse(60000);
  assert.equal(fades.length,2);
  world.hidden = false;
  sync();
  assert.equal(layers.size,0);
});

test('all ground landmarks resolve to a single existing work at their world coordinates', async () => {
  const ids=new Set();
  for(const [planet,places] of Object.entries(landmarks)) {
    assert.doesNotMatch(planet,/^(space_|simple|dungeon)/);
    for(const [id,,x,z] of places) {
      assert.ok(!ids.has(id),id);
      ids.add(id);
      assert.equal(destinationPainting('terrain/'+planet+'.trn',[x,0,z]),id);
    }
  }
  assert.equal(ids.size,169);
  for(const id of Object.keys(paintings)) {
    assert.match(id,/^[a-z0-9-]+$/);
    const bytes=await readFile(new URL('../public/'+paintingPath(id),import.meta.url));
    if(id==='tatooine')assert.equal(bytes.toString('ascii',1,4),'PNG');
    else assert.equal(bytes.readUInt16BE(),0xffd8,id);
  }
});

test('separate a landmark from its town, named instances from utility terrain, and unknown scenes from paths', () => {
  assert.equal(destinationPainting('NABOO',[-5568,8,0]),'lake-retreat');
  assert.equal(destinationPainting('Corellia',[6788,0,-5654]),'bela-vistal');
  assert.equal(destinationPainting('corellia',[6761,0,-5619]),'crystalfountain');
  assert.equal(destinationPainting('Bella Vistal'),'bela-vistal');
  assert.equal(destinationPainting('Lake House'),'lake-retreat');
  assert.equal(destinationPainting('dungeon1',[-7630,0,5892]),'star-destroyer');
  assert.equal(destinationPainting('dungeon1',[0,0,-420]),undefined);
  assert.equal(destinationPainting('dungeon1'),undefined);
  assert.equal(destinationPainting('corellian_corvette'),'corvette');
  assert.equal(destinationPainting('dungeon1',[750,0,252]),'corvette');
  assert.equal(destinationPainting('space_naboo'),undefined);
  assert.equal(destinationPainting('space_heavy1'),'deep-space');
  assert.equal(destinationPainting('naboo',[NaN,0,0]),'naboo');
  assert.equal(destinationPainting('__proto__'),undefined);
  assert.equal(paintingPath('../settings'),undefined);
});

test('ready or abort cancels an image arriving from the previous scene', t => {
  const controller=new AbortController(),world={dataset:{}};
  const layer={hidden:true,append(image){this.image=image;image.parentNode=this;},
    replaceChildren(){if(this.image)this.image.parentNode=null;}};
  const old=globalThis.Image;
  globalThis.Image=class {};
  t.after(()=>{if(old)globalThis.Image=old;else delete globalThis.Image;});
  const update=loadingArt(world,layer,controller.signal);
  update({phase:'loading',scene:'naboo',position:[-5568,0,0]});
  const image=layer.image;
  assert.equal(image.src,'/splashes/lake-retreat.jpg');
  update({phase:'ready'});
  image.onload();
  assert.ok(layer.hidden);
  assert.equal(world.dataset.painting,undefined);
  update({phase:'loading',scene:'tatooine'});
  assert.equal(world.dataset.painting,'tatooine');
  controller.abort();
  assert.equal(world.dataset.painting,undefined);
});

test('the gateway only renders the fixed set of models and serves named paintings without a game session',async t=>{
  const rendered=[];
  const server=gateway(undefined,{assets:{fighter(id){rendered.push(id);}}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const get=path=>fetch('http://127.0.0.1:'+server.address().port+'/'+path);
  for(const id of modelIds) assert.equal((await get('fighters/'+id+'.png')).status,404);
  assert.equal((await get('fighters/unknown.png')).status,404);
  assert.equal(fighterImage({},'unknown'),undefined);
  assert.deepEqual(rendered,modelIds);
  for(const path of ['splash-motion.js','splash-scenery.js','splash-landmarks.js']) {
    const response=await get(path);
    assert.match(response.headers.get('content-type'),/javascript/);
    await response.body.cancel();
  }
  for(const path of ['splashes/corvette.jpg','splashes/orbit.jpg','splashes/ground-gcw.jpg','splashes/bela-vistal.jpg']) {
    const res=await get(path);
    assert.equal(res.headers.get('content-type'),'image/jpeg');
    await res.body.cancel();
  }
  for(const id of ['boarding','boarding-3','boarding-4']) {
    const res=await get('splashes/'+id+'.png');
    assert.equal(res.status,200);
    assert.equal(res.headers.get('content-type'),'image/png');
    const png=Buffer.from(await res.arrayBuffer());
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[1672,941]);
    assert.equal(png[25],6,'crew layer must have alpha');
  }
  assert.equal((await get('splashes/boarding-2.png')).status,404);
  assert.equal((await get('splashes/unknown.jpg')).status,404);
});

test('GCW draws both frigates with small escorts and tolerates an incomplete installation',()=>{
  const models=Object.fromEntries(['nebulon','lancer','xwing','tie'].map(id=>[id,{id,naturalWidth:512}]));
  for (const name of Object.keys(models)) assert.ok(modelIds.includes(name));
  assert.ok(!modelIds.includes('rebel'));
  const widths=new Map(), stack=[];
  let scale=1;
  const c={
    save(){stack.push(scale);},restore(){scale=stack.pop();},
    translate(){},rotate(){},scale(x){scale*=x;},
    createRadialGradient(){return {addColorStop(){}};},
    beginPath(){},moveTo(){},lineTo(){},stroke(){},fillRect(){},
    drawImage({id},x,y,w){widths.set(id,Math.max(widths.get(id)||0,w*scale));},
  };
  spaceBattle(c,0,{});
  assert.equal(widths.size,0);
  for(const t of [0,1,7.5,16,30]){
    widths.clear();
    spaceBattle(c,t,models);
    assert.equal(stack.length,0);
    assert.equal(widths.size,4);
    const shortest=Math.min(widths.get('nebulon'),widths.get('lancer'));
    assert.ok(shortest>600);
    assert.ok(widths.get('xwing')<shortest/20);
    assert.ok(widths.get('tie')<shortest/25);
  }
});

function reducedPainting(t,unavailable){
  const drawn=[];
  const context=new Proxy({
    clearRect(){drawn.length=0;},
    drawImage(image){if(image instanceof Image)drawn.push(image.src);},
    createRadialGradient(){return {addColorStop(){}};},
  },{get:(obj,key)=>obj[key]??(()=>{})});
  const canvas={getContext:()=>context};
  const listeners={addEventListener(){},removeEventListener(){}};
  const globals={document:{...listeners,createElement:()=>canvas},
    matchMedia:()=>({...listeners,matches:true}),cancelAnimationFrame(){},
    requestAnimationFrame(){assert.fail('animation scheduled in reduced motion');},
    Image:class{set src(url){this.url=url;if(url===unavailable)return this.onerror();this.naturalWidth=1672;this.onload();}get src(){return this.url;}},
  };
  for(const [key,value] of Object.entries(globals)) {
    const old=globalThis[key];
    t.after(()=>{if(old===undefined)delete globalThis[key];else globalThis[key]=old;});
    globalThis[key]=value;
  }
  return (key,crew)=>{
    const stop=animatePainting(canvas,key,undefined,crew);
    stop();
    return drawn.slice();
  };
}

test('IG-88 guards all four doors and the ground battle keeps both walker pairs in reduced motion',t=>{
  const render=reducedPainting(t);
  const units=key=>render(key).map(url=>{
    const id=url.match(/^\/fighters\/([a-z0-9]+)\.png$/)?.[1];
    assert.ok(modelIds.includes(id),url);
    return id;
  });
  assert.deepEqual(units('ig-88').sort(),['droideka','droideka','droideka','droideka','ig88']);
  assert.deepEqual(units('ground-gcw').sort(),['atat','atat','atst','atst','imperial']);
});

test('Corvette cycles through the playable crews and keeps the tableau in reduced motion',t=>{
  const species=Object.values(boardingCrews).flat().map(name=>name.split('_')[0]);
  assert.deepEqual([...new Set(species)].sort(),[
    'bothan','human','ithorian','moncal','rodian','sullustan','trandoshan','twilek','wookiee','zabrak',
  ]);
  const render=reducedPainting(t);
  for(const id of [...boardingIds,boardingIds[0]]){
    const model=id==='boarding-2' ? id : 'boarding';
    assert.ok(modelIds.includes(model));
    const expected=['/fighters/'+model+'.png'];
    if(id!=='boarding-2')expected.push('/splashes/'+id+'.png');
    assert.deepEqual(render('corvette'),expected);
  }
});

test('a missing local Corvette scout model falls back to a visible survey team',t=>{
  const render=reducedPainting(t,'/fighters/boarding-2.png');
  assert.deepEqual(render('corvette',1),['/splashes/boarding.png']);
});
