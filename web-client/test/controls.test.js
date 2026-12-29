import test from 'node:test';
import assert from 'node:assert/strict';
import {walk} from '../public/navigation.js';
import {bindControls,movementInput,mouseAngles} from '../public/controls.js';

function controls(t) {
  const handlers=new Map(),keys=new Set(),taps=[],turns=[];
  let stops=0;
  const canvas={dataset:{},getBoundingClientRect:()=>({left:100,top:40,width:1000,height:500}),focus(){},setPointerCapture(){},closest(){return null;}};
  const button={dataset:{key:'KeyW'},setPointerCapture(){}};
  const elements={world:{querySelectorAll:()=>[button]},'stop-moving':{}};
  const savedWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
  const savedDocument=Object.getOwnPropertyDescriptor(globalThis,'document');
  globalThis.window={};
  globalThis.document={getElementById:id=>elements[id],exitPointerLock(){this.pointerLockElement=null;}};
  const ui=(el,type,callback)=>{
    if (!handlers.has(el)) handlers.set(el,{});
    handlers.get(el)[type]=callback;
  };
  const {reset}=bindControls({keys,ui,canvas,targeting:{dismiss(){},selectAt:tap=>taps.push(tap),escape:()=>false},
    ready:()=>true,turn:delta=>turns.push(delta),stop:()=>stops++});
  t.after(()=>{
    reset();
    if (savedWindow) Object.defineProperty(globalThis,'window',savedWindow); else delete globalThis.window;
    if (savedDocument) Object.defineProperty(globalThis,'document',savedDocument); else delete globalThis.document;
  });
  function fire(el,type,data={}) {
    handlers.get(el)[type]({target:el,preventDefault(){},...data});
  }
  return {taps,turns,canvas,stops:()=>stops,input:(yaw=0)=>movementInput(keys,yaw),
    locked(value=true) { document.pointerLockElement=value ? canvas : null; fire(document,'pointerlockchange'); },
    relative:(movementX,movementY)=>fire(document,'mousemove',{movementX,movementY}),
    move:(movementX,movementY)=>fire(canvas,'pointermove',{pointerType:'mouse',pointerId:12,buttons:0,clientX:780,clientY:150,movementX,movementY}),
    key:(code,down=true,repeat=false)=>fire(window,down?'keydown':'keyup',{target:canvas,code,repeat}),
    mouse:(type,button,buttons,clientX=20)=>fire(canvas,type,{pointerId:12,pointerType:'mouse',clientX,clientY:20,button,buttons}),
    touch:(type,pointerType='touch')=>fire(button,type,{button:0,pointerId:2,pointerType}),stop:()=>fire(elements['stop-moving'],'click'),
    blur:()=>fire(window,'blur'),hide:()=>fire(document,'visibilitychange')};
}

test('default run, either Shift to walk, last direction release, Escape, focus loss and Stop',t=>{
  const c=controls(t);
  c.key('KeyW');
  assert.deepEqual(c.input(),{kind:'move',forward:1,right:0,yaw:0,run:true});
  c.key('ShiftRight');
  assert.equal(c.input().run,false);
  c.key('ShiftLeft');
  c.key('ShiftRight',false);
  assert.equal(c.input().run,false);
  c.key('ShiftLeft',false);
  assert.equal(c.input().run,true);
  c.key('KeyD');
  c.key('KeyW',false);
  assert.equal(c.stops(),0);
  c.key('KeyD',false);
  assert.equal(c.stops(),1);
  for (const clear of [()=>c.key('Escape'),c.stop,c.blur,c.hide]) {
    c.key('KeyW');
    clear();
    c.key('KeyW',true,true);
    assert.equal(c.input().forward,0);
    c.key('KeyW',false);
  }
  c.touch('pointerdown');
  assert.equal(c.input().forward,1);
  c.touch('pointercancel');
  assert.equal(c.input().forward,0);
});

test('mouse buttons, double clicks, the mouse on the touch pad and arrow keys never walk',t=>{
  const c=controls(t);
  for (const [first,second] of [[0,2],[2,0]]) {
    c.mouse('pointerdown',first,first===0?1:2);
    c.mouse('pointermove',second,3);
    c.mouse('pointermove',-1,3,700);
    assert.equal(c.input().forward,0);
    c.mouse('pointermove',second,first===0?1:2);
    c.mouse('pointerup',first,0);
  }
  assert.equal(c.taps.length,0);
  for (const button of [0,0,2]) {
    c.mouse('pointerdown',button,button===0?1:2);
    c.mouse('pointerup',button,0);
    assert.equal(c.input().forward,0);
  }
  assert.deepEqual(c.taps.map(t=>t.menu),[false,false,true]);
  c.touch('pointerdown','mouse');
  for (const code of ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight']) {
    c.key(code);
    assert.deepEqual(c.input(),{kind:'move',forward:0,right:0,yaw:0,run:true});
    c.key(code,false);
  }
});

test('relative motion rotates immediately once, with no drift or edge steering at rest',t=>{
  const c=controls(t);
  c.key('KeyW');
  c.locked();
  c.move(250,125);
  c.relative(250,125);
  assert.deepEqual(c.turns,[{pan:Math.PI/4,tilt:-Math.PI/10,turnPlayer:true}]);
  c.relative(0,0);
  for (let i=0;i<300;i++) assert.equal(c.input(Math.PI/4).yaw,Math.PI/4);
  assert.equal(c.turns.length,1);
  c.key('KeyW',false);
  c.relative(-250,-125);
  assert.equal(c.turns.length,2);
  assert.equal(c.turns[1].pan,-c.turns[0].pan);
  assert.equal(c.turns[1].tilt,-c.turns[0].tilt);
  assert.equal(c.input().forward,0);
  c.key('AltLeft');
  c.key('AltLeft',false);
  c.relative(250,125);
  c.move(250,125);
  assert.equal(c.turns.length,2);
  assert.equal(document.pointerLockElement,null);
});

test('native viewport scaling is independent of event count, resolution and cursor position',()=>{
  for(const [width,height] of [[800,600],[1280,720],[2560,1440]]) {
    for(const steps of [1,30,60,144]) {
      let yaw=0,pitch=0;
      for(let i=0;i<steps;i++) {
        const d=mouseAngles(width/steps,-height/steps,{width,height});
        yaw+=d.pan;pitch+=d.tilt;
      }
      assert.ok(Math.abs(yaw-Math.PI)<1e-12);
      assert.ok(Math.abs(pitch-Math.PI*0.4)<1e-12);
    }
  }
  assert.equal(mouseAngles(0,0,{width:800,height:600}),undefined);
  assert.equal(mouseAngles(1,1,{width:0,height:600}),undefined);
});

test('WASD rotates the travel vector with the camera and preserves speed on diagonals',t=>{
  const c=controls(t);
  const rooms=[{index:0,links:[],triangles:[[-10,0,-10,10,0,-10,0,0,10]]}];
  for (const [code,x,z] of [['W',1,0],['S',-1,0],['A',0,1],['D',0,-1],['WD',Math.SQRT1_2,-Math.SQRT1_2]]) {
    for (const k of code) c.key('Key'+k);
    const input=c.input(Math.PI/2);
    const pose=walk(rooms,{position:[0,0,0],room:0},input,0.1);
    assert.ok(Math.abs(pose.position[0]-x*0.38)<1e-7);
    assert.ok(Math.abs(pose.position[2]-z*0.38)<1e-7);
    assert.ok(Math.abs(Math.sin(pose.yaw)-x)<1e-7);
    assert.ok(Math.abs(Math.cos(pose.yaw)-z)<1e-7);
    for (const k of code) c.key('Key'+k,false);
  }
  c.key('KeyW');c.key('KeyS');
  assert.equal(c.input().forward,0);
  c.key('KeyD');
  assert.equal(c.input(Math.PI*1.9).yaw,Math.PI*0.4);
});

test('cursor mode retains drags and mouse look picks at the center when locked',t=>{
  const c=controls(t);
  c.mouse('pointerdown',0,1);
  c.mouse('pointermove',-1,1,40);
  c.mouse('pointerup',0,0,40);
  assert.equal(c.turns[0].turnPlayer,false);
  c.mouse('pointerdown',2,2);
  c.mouse('pointermove',-1,2,40);
  c.mouse('pointerup',2,0,40);
  assert.equal(c.turns[1].turnPlayer,true);
  assert.equal(c.taps.length,0);
  c.key('AltLeft');
  c.key('AltLeft',false);
  c.locked();
  c.mouse('pointerdown',2,2,700);
  c.mouse('pointerup',2,0,700);
  assert.deepEqual(c.taps,[{x:600,y:290,menu:true}]);
});

test('declined capture uses button-free motion over the canvas and never repeats the last delta',async t=>{
  const c=controls(t);
  c.canvas.requestPointerLock=()=>Promise.reject(new Error('unavailable'));
  c.key('KeyW');
  await Promise.resolve();
  c.move(5,0);
  c.relative(5,0);
  c.move(0,0);
  assert.equal(c.turns.length,1);
  assert.equal(c.turns[0].pan,Math.PI*5/1000);
  c.key('Escape');
  c.move(5,0);
  assert.equal(c.turns.length,1);
});

test('capture loss, Escape, blur, hidden tab and Stop clear movement and camera input',t=>{
  const c=controls(t);
  for (const cancel of [()=>c.locked(false),()=>c.key('Escape'),c.blur,c.hide,c.stop]) {
    c.key('KeyW');
    c.locked();
    cancel();
    c.move(210,20);
    c.relative(210,20);
    assert.equal(c.input().forward,0);
    assert.equal(c.turns.length,0);
    assert.equal(document.pointerLockElement,null);
  }
});

test('a missed key release still expires even with mouse motion',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const c=controls(t);
  c.key('KeyW');
  t.mock.timers.tick(1500);
  c.key('KeyW',true,true);
  t.mock.timers.tick(900);
  assert.equal(c.input().forward,1);
  c.move(20,10);
  t.mock.timers.tick(1500);
  assert.equal(c.input().forward,0);
});
