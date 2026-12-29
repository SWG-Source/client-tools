// Offline host checks. The renderer and documents below are test doubles.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionPool } from '../public/native/multi-host.mjs';
const harness = () => {
  let owner, focus, alive = 0, controllers = 0, lostCount = 0, freed = 0, reset = 0;
  const statuses = new Map(), latest = new Map(), slots = new Map();
  const pool = createSessionPool({
    identify: (child, canvas) => slots.get(child) === canvas ? child : null,
    active: slot => slot === focus, changed(slot, status) { statuses.set(slot, status); },
    makeCanvas() {
      const canvas = new EventTarget();
      canvas.getContext = (name, opts) => {
        assert.equal(name, 'webgl2');
        assert.deepEqual(opts, {alpha:false, depth:true, stencil:true, antialias:false,
          premultipliedAlpha:false, preserveDrawingBuffer:true});
        owner = { canvas, lost:false, isContextLost() { return this.lost; },
          getExtension(name) {
            assert.equal(name, 'WEBGL_lose_context');
            return { loseContext() { reset++; } };
          } };
        return owner;
      };
      return canvas;
    },
    createSharedGl(gl) {
      controllers++;
      assert.equal(gl, owner);
      return {
        attach(canvas) {
          if (canvas.block) throw Error('no graphics');
          const session = {
            gl, context: { canvas }, planet: null, count:0, released:false,
            present() { if (canvas.bad) throw Error('view failed'); this.count++; return true; },
            setPlanet(id) { this.planet = id; },
            stats() { return this.count; },
            dispose() {
              assert.equal(this.released, false);
              this.released = true; alive--; freed++;
              if (canvas.dirty) throw Error('stale task');
            }
          };
          latest.set(canvas, session);
          alive++;
          return session;
        },
        stats: () => ({alive}),
        dispose() { assert.equal(alive, 0); }
      };
    },
    lost(views) { lostCount++; for (const v of views) statuses.set(v.slot, 'lost'); }
  });
  function open() {
    const canvas = {}, win = {};
    slots.set(win, canvas);
    return {canvas, win, view:pool.acquire(win,canvas,{})};
  }
  return {pool,open,latest,statuses,focus(slot) { focus=slot; }, get owner() {return owner;},
    read:() => ({alive,controllers,freed,lostCount,reset})};
};

test('independent views share exactly one root and do not accept foreign canvas owners', () => {
  const h = harness();
  const many = Array.from({length:24}, () => h.open());
  h.focus(many[18].win);
  assert.equal(h.read().controllers,1);
  assert.equal(h.pool.count,24);
  assert.equal(many.filter(i=>i.view.active).length,1);
  for (const [i,item] of many.entries()) {
    assert.equal(h.pool.acquire(item.win,item.canvas,{}),item.view);
    assert.equal(h.latest.get(item.canvas).gl,h.owner);
    assert.throws(() => h.pool.acquire(item.win,many[(i+1)%many.length].canvas,{}), /registered/);
    assert.equal(h.latest.get(item.canvas).planet,null);
    item.view.setPlanet('world-'+i);
    assert.equal(h.latest.get(item.canvas).planet,'world-'+i);
    assert.equal(item.view.present(),true);
    assert.equal(h.statuses.get(item.win),'presented');
  }
  many[18].view.dispose();
  assert.equal(h.pool.count,23);
  assert.equal(many[18].view.present(),false);
  assert.equal(many[1].view.present(),true);
  h.pool.shutdown(); h.pool.shutdown();
  assert.deepEqual(h.read(),{alive:0,controllers:1,freed:24,lostCount:0,reset:1});
});

test('ordinary client failure and delayed callbacks cannot retire a sibling or replacement', () => {
  const h=harness(), a=h.open(), b=h.open();
  a.canvas.dirty = true;
  a.canvas.bad = true;
  assert.throws(() => a.view.present(), /view failed/);
  assert.equal(h.statuses.get(a.win),'failed');
  assert.equal(b.view.present(), true);
  a.canvas.bad = false;
  const replacement = h.pool.acquire(a.win,a.canvas,{});
  assert.notEqual(replacement,a.view);
  a.view.dispose();
  assert.equal(a.view.setPlanet('stale'),false);
  assert.equal(replacement.present(),true);
  assert.equal(h.latest.get(a.canvas).planet,null);
  assert.equal(h.pool.count,2);
  h.pool.shutdown();
  assert.equal(h.read().freed,3);
});

test('loss drains only the affected generation, later events cannot tear down a fresh root', () => {
  const h=harness(), a=h.open(), b=h.open(), gl=h.owner;
  const event = new Event('webglcontextlost',{cancelable:true});
  gl.canvas.dispatchEvent(event);
  assert.equal(event.defaultPrevented,true);
  assert.equal(h.pool.count,0);
  assert.equal(h.read().lostCount,1);
  assert.equal(h.statuses.get(a.win),'lost');
  assert.equal(b.view.stats(),null);
  const c=h.open();
  assert.notEqual(h.owner,gl);
  gl.canvas.dispatchEvent(new Event('webglcontextlost'));
  assert.equal(h.pool.count,1);
  assert.equal(c.view.present(),true);
  h.owner.lost=true;
  assert.equal(c.view.present(),false);
  assert.equal(h.read().lostCount,2);
  assert.equal(h.read().freed,3);
});
