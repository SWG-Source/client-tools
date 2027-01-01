// Offline registration and navigation double. Does not load a browser or import the game.
import {startHost, sampleActivity, sharedPayload} from '../public/native/multi-host.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
const html = readFileSync(new URL('../public/native/multi.html', import.meta.url),'utf8');
const nodes = new Map();
class NodeDouble extends EventTarget {
  constructor(id='') {
    super(); this.id = id; this.dataset = {}; this.attrs = {}; this.children = [];
    this.open = false; this.disabled=false; this.hidden=false;
  }
  append(el){this.children.push(el); el.parent = this;}
  replaceChildren(){this.children=[];}
  focus(){this.focused=true;}
  setAttribute(name, val){this.attrs[name]=val;}
  getAttribute(name){return this.attrs[name];}
  scrollIntoView(){}
  showModal(){this.open=true;}
  close(){this.open=false;}
  querySelector(sel){if(sel==='[aria-current=true]') return this.children.find(el=>el.attrs['aria-current']==='true');}
  remove(){this.parent.children=this.parent.children.filter(other=>other!==this);}
}
class FrameDouble extends NodeDouble {
  constructor(parent) {
    super();
    const child=new EventTarget(), doc=new NodeDouble(), status=new NodeDouble('status');
    doc.getElementById=id=>({status,canvas,draw}[id]);
    child.parent=parent; child.document=doc; child.Event=Event;
    child.frameElement=this; child.HTMLCanvasElement=class extends NodeDouble {};
    const canvas = new child.HTMLCanvasElement('canvas'), draw=new child.HTMLCanvasElement('draw');
    canvas.ownerDocument=draw.ownerDocument=doc;
    child.location=new URL('http://127.0.0.1:8787/native/?sharedGpu=1');
    child.focus=()=>{child.focused=true;};
    this.contentWindow=child; this.contentDocument=doc;
  }
}
function run() {
  const document=new NodeDouble(),win=new EventTarget();
  document.title=html.match(/<title>([^<]+)<\/title>/)[1];
  const timers=new Set();
  win.setInterval=(fn,ms)=>{assert.equal(ms,1000); timers.add(fn); return fn;};
  win.clearInterval=fn=>timers.delete(fn);
  globalThis.document=document; globalThis.window=win;
  globalThis.MutationObserver=class{observe(){} disconnect(){}};
  globalThis.location=new URL('http://127.0.0.1:8787/native/multi.html');
  for (const [,id] of html.matchAll(/ id="([^"]+)"/g)) nodes.set(id,new NodeDouble(id));
  document.getElementById=id=>nodes.get(id);
  const roots=[];
  document.createElement=name=>{
    if(name==='iframe') return new FrameDouble(win);
    const item=new NodeDouble();
    if(name==='canvas'){
      item.getContext=()=>({isContextLost:()=>false,getExtension:()=>null});
      roots.push(item);
    }
    return item;
  };
  const handles=new Set();
  startHost(()=>({stats(){return {savedBytes:Math.max(0,handles.size-1)*163840};},attach(canvas){
    const activity={frames:0,draws:0};
    const session={context:{canvas},present(){activity.frames++;activity.draws+=3;return true;},
      dispose(){handles.delete(session);},setPlanet(){},stats(){return {...activity};}};
    handles.add(session);
    return session;
  }}));
  const open=()=>{
    nodes.get('add').onclick();
    const frame=nodes.get('stage').children.at(-1);
    assert.equal(frame.src,'/native/?sharedGpu=1');
    frame.onload();
    const client=frame.contentWindow, canvas=client.document.getElementById('canvas');
    return {frame,client,canvas,view:win.SWGClassicHost.acquire(client,canvas,{})};
  };
  return {open,win,roots,handles,timers,doc:document,tick:()=>{for(const fn of timers)fn();},
    click:id=>nodes.get(id).onclick(), node:id=>nodes.get(id)};
}
test('operator must opt in, only exact game URL + document + canvas claim a registered slot',()=>{
  const {open,win,roots,handles,click,node}=run();
  assert.equal(roots.length,0);
  assert.equal(node('stage').children.length,0);
  const a=open(), b=open();
  assert.equal(roots.length,1); assert.equal(handles.size,2);
  assert.equal(a.view.active,false); assert.equal(b.view.active,true);
  assert.equal(a.frame.inert,true); assert.equal(b.frame.inert,false);
  assert.throws(()=>win.SWGClassicHost.acquire(a.client,b.canvas,{}),/registered/);
  const child=a.client;
  for(const url of ['http://127.0.0.1:8787/native/','http://127.0.0.1:8787/native/?sharedGpu=1#other',
                   'http://127.0.0.1:8787/native/?sharedGpu=1&planet=one','http://127.0.0.1:8788/native/?sharedGpu=1']){
    child.location=new URL(url);
    assert.throws(()=>win.SWGClassicHost.acquire(child,a.canvas,{}),/registered/);
  }
  child.location=new URL('http://127.0.0.1:8787/native/?sharedGpu=1');
  click('switch'); assert.equal(node('choices').open,true);
  node('client-list').children[0].onclick();
  assert.equal(a.view.active,true); assert.equal(b.view.active,false);
  click('close'); click('cancel'); assert.equal(handles.size,2);
  click('close'); click('accept'); assert.equal(handles.size,1);
  assert.throws(()=>win.SWGClassicHost.acquire(child,a.canvas,{}),/registered/);
  assert.equal(a.view.present(),false);
  assert.equal(b.view.active,true); assert.equal(b.view.present(),true);
  win.dispatchEvent(new Event('pagehide')); assert.equal(handles.size,0);
});
test('loss, selective restart, retired client and keyboard switch',()=>{
  const {open,win,roots,handles,click,node}=run();
  const a=open(),b=open();
  const key=new Event('keydown',{cancelable:true});
  Object.assign(key,{altKey:true,shiftKey:true,code:'ArrowLeft'});
  b.client.dispatchEvent(key); assert.equal(key.defaultPrevented,true);
  assert.equal(a.view.active,true);
  roots[0].dispatchEvent(new Event('webglcontextlost',{cancelable:true}));
  assert.equal(node('notice').hidden,false); assert.equal(handles.size,0);
  click('retry'); click('accept');
  const frame=node('stage').children.at(-1);
  assert.notEqual(frame,a.frame);
  frame.onload();
  const c=frame.contentWindow, canvas=c.document.getElementById('draw');
  const view=win.SWGClassicHost.acquire(c,canvas,{});
  assert.equal(roots.length,2); assert.equal(handles.size,1);
  assert.equal(view.active,true);
  assert.throws(()=>win.SWGClassicHost.acquire(a.client,a.canvas,{}),/registered/);
  a.view.dispose(); assert.equal(handles.size,1);
  c.dispatchEvent(new Event('pagehide')); assert.equal(handles.size,0);
  win.dispatchEvent(new Event('pagehide')); assert.equal(node('tabs').children.length,0);
});

test('temporary profiles, native exit and focus recovery without sending input to another game', async()=>{
  const {open,node,handles,click,win,doc}=run();
  assert.equal(doc.title,'SWG Web Client · Multiple sessions');
  const a=open(), b=open();
  assert.equal(doc.title,'Client 2 · SWG Web Client · Multiple sessions');
  const key=code=>{
    const event=new Event('keydown',{cancelable:true});
    Object.assign(event,{altKey:true,shiftKey:true,code});
    b.client.dispatchEvent(event);
    assert.equal(event.defaultPrevented,true);
  };
  assert.match(html,/discards its temporary profile/);
  assert.match(node('state').textContent,/Temporary profile/);
  assert.equal(node('focus').disabled,false);
  b.canvas.focused=false;
  key('KeyF'); assert.equal(b.canvas.focused,true);
  key('KeyQ'); assert.equal(node('confirm').open,true);
  assert.equal(handles.size,2);
  const cancel=new Event('cancel',{cancelable:true});
  b.canvas.focused=false;
  node('confirm').dispatchEvent(cancel);
  assert.equal(cancel.defaultPrevented,true);
  assert.equal(node('confirm').open,false);
  assert.equal(b.canvas.focused,true);
  key('KeyS'); b.canvas.focused=false; click('cancel-list');
  assert.equal(b.canvas.focused,true);
  a.canvas.focused=false; b.view.dispose();
  await Promise.resolve();
  assert.equal(handles.size,1);
  assert.equal(node('focus').disabled,true);
  assert.equal(node('restart').hidden,false);
  assert.equal(node('restart').focused,true);
  assert.equal(a.canvas.focused,false);
  assert.equal(a.view.active,false);
  assert.equal(a.view.present(),true);
  assert.equal(b.view.present(),false);
  click('close'); click('accept');
  assert.equal(a.canvas.focused,true);
  assert.equal(a.view.active,true);
  click('close'); click('accept'); await Promise.resolve();
  assert.equal(handles.size,0);
  assert.equal(node('first').focused,true);
  win.dispatchEvent(new Event('pagehide'));
});

test('a late teardown cannot steal focus from a replacement frame',async()=>{
  const {open,node,handles,click,win}=run();
  const a=open();
  a.view.dispose();
  click('restart'); click('accept');
  const frame=node('stage').children.at(-1);
  frame.onload();
  const child=frame.contentWindow, draw=child.document.getElementById('draw');
  const session=win.SWGClassicHost.acquire(child,draw,{});
  await Promise.resolve();
  assert.equal(session.active,true);
  assert.equal(node('restart').hidden,true);
  assert.equal(node('restart').focused,undefined);
  assert.equal(handles.size,1);
  win.dispatchEvent(new Event('pagehide'));
});

test('sampled graphics evidence distinguishes the host hint, observed draws and shared payload',()=>{
  assert.equal(sharedPayload(undefined),'Estimate pending');
  assert.equal(sharedPayload(0),'Est. 0 B shared');
  assert.equal(sharedPayload(163840),'Est. 160 KiB shared');
  assert.equal(sharedPayload(7*163840),'Est. 1.1 MiB shared');
  const a=sampleActivity(null,{active:true,frames:1,draws:10},1000);
  const b=sampleActivity(a,{active:true,frames:61,draws:2500},2000);
  assert.equal(b.rate,'60 fps');
  assert.equal(b.detail,'Foreground · 60 fps · 2490 draws/s');
  assert.equal(b.load,'drawing');
  assert.equal(sampleActivity(b,{active:false,frames:62,draws:2540},3000).load,'pending');
  assert.equal(sampleActivity(b,{active:true,frames:0,draws:0},3000).load,'pending');
  assert.equal(sampleActivity(b,{active:true,frames:61,draws:2500},3000).load,'quiet');
  assert.equal(sampleActivity(null,{active:true},1000).rate,'No counters');
});

test('eight mock views use one cold timer, flag stray background draws and release on page hide',()=>{
  const {open,win,doc,tick,timers,handles,node,click}=run();
  assert.equal(timers.size,0);
  const views=Array.from({length:8},open);
  assert.equal(timers.size,1);
  tick();
  views[7].view.present();
  tick();
  assert.equal(node('drawing').textContent,'1/8 drawing');
  assert.equal(node('meter').dataset.warning,'false');
  assert.equal(node('shared').textContent,'Est. 1.1 MiB shared');
  views[1].view.present(); views[7].view.present();
  tick();
  assert.equal(node('drawing').textContent,'2/8 drawing');
  assert.equal(node('meter').dataset.warning,'true');
  assert.equal(node('tabs').children[1].dataset.load,'background');
  click('switch');
  assert.match(node('client-list').children[1].children[0].textContent,/Background/);
  click('cancel-list');
  assert.equal(node('client-list').children.length,0);
  doc.hidden=true; doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(timers.size,0);
  assert.equal(views[7].view.active,false);
  doc.hidden=false; doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(timers.size,1);
  views[7].view.present(); tick();
  assert.equal(node('drawing').textContent,'1/8 drawing');
  click('close');click('accept');tick();
  assert.equal(handles.size,7);
  assert.equal(node('drawing').textContent,'0/7 drawing');
  open(); tick(); tick();
  assert.equal(handles.size,8);
  assert.equal(node('drawing').textContent,'0/8 drawing');
  assert.equal(timers.size,1);
  win.dispatchEvent(new Event('pagehide'));
  assert.equal(timers.size,0);
  assert.equal(handles.size,0);
});
