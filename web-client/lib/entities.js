import { mergePool } from './status.js';

// One index per connection. Keep NetworkIds as signed decimal strings throughout.
// Every creation gets a new lifetime, including across zone changes.
export class EntityIndex {
  #items = new Map();
  #children = new Map();
  #life = 0;
  #resolve;
  #count = 0;

  constructor(resolve = value => value) { this.#resolve = resolve; }
  get size() { return this.#count; }
  get(id) { return this.#items.get(id); }
  values() { return this.#items.values(); }
  children(id) { return this.#children.get(id)?.values() ?? []; }

  clear() {
    this.#items.clear();
    this.#children.clear();
    this.#count = 0;
  }

  #unlink(item) {
    const group = this.#children.get(item.parent);
    if (group?.delete(item.id) && !group.size) this.#children.delete(item.parent);
  }

  #remove(item) {
    this.#unlink(item);
    for (const child of this.children(item.id)) child.parent = null;
    this.#children.delete(item.id);
    this.#items.delete(item.id);
    if (item.present) this.#count--;
  }

  apply(event, at = performance.now()) {
    if (!event || typeof event !== 'object') return false;
    const { id, type } = event;
    if (id == null || typeof id === 'symbol' || typeof type !== 'string') return false;
    let item = this.get(id);
    if (type === 'object' && !event.present) {
      if (item) this.#remove(item);
      return true;
    }
    if (type === 'transform' && !(event.sequence >= 0 && Number.isFinite(event.sequence))) return false;
    if (type === 'motion' && event.sequence != null && (!Number.isFinite(event.sequence) || event.sequence < 0)) return false;
    if (type === 'details' && (!event.fields || typeof event.fields !== 'object' || Array.isArray(event.fields))) return false;
    if (event.position != null) {
      if (!Array.isArray(event.position) || event.position.length < 3 ||
          !event.position.slice(0, 3).every(Number.isFinite)) return false;
      if (event.rotation != null && (!Array.isArray(event.rotation) || event.rotation.length < 4 ||
          !event.rotation.slice(0, 4).every(Number.isFinite))) return false;
    }
    if (type === 'object' && item?.present) {
      this.#remove(item);
      item = undefined;
    }
    if (!item) {
      if (this.#items.size >= 50000) return false;
      item = { id, life: ++this.#life, parent: '0', present: false, ready: false };
      this.#items.set(id, item);
    }
    if (type === 'object') {
      item.present = true;
      item.template = this.#resolve(event.template);
      this.#count++;
    }
    if (type === 'motion' && event.sequence != null) {
      // Ignore duplicate or reordered samples, including across a uint32 wrap.
      const delta = (event.sequence - item.sequence) >>> 0;
      if (item.sequence != null && (!delta || delta >= 0x80000000)) return false;
      item.sequence = event.sequence;
      item.speed = event.speed;
    } else if (event.position) {
      item.sequence = item.speed = undefined;
    }
    if (event.position != null) {
      item.sampleAt = at;
      item.position = event.position;
      item.rotation = event.rotation ?? item.rotation;
    }
    if (event.parent != null && typeof event.parent !== 'symbol' && event.parent !== id) {
      if (event.parent!==item.parent || event.arrangement!=null) item.arrangement=event.arrangement;
    }
    if (event.parent != null && typeof event.parent !== 'symbol' && event.parent !== item.parent && event.parent !== id) {
      this.#unlink(item);
      item.parent = event.parent;
      if (item.parent !== '0') {
        if (!this.#children.has(item.parent)) this.#children.set(item.parent, new Map());
        this.#children.get(item.parent).set(id, item);
      }
    }
    if (type === 'baselines') item.ready = true;
    if (type === 'cell') item.index = event.index;
    if (type === 'appearance') item.values = event.values;
    if (type === 'details') {
      for (const [field,value] of Object.entries(event.fields)) {
        if (field === '__proto__' || field === 'constructor' || field === 'prototype') continue;
        item[field]=field==='attributes' || field==='maxAttributes' ? mergePool(item[field],value) : value;
      }
    }
    return true;
  }
}
