import { LoginError } from './login.js';
import { menuRequest, attributeRequest, notifyMenu } from './world-messages.js';

const defaults = [{ item:1, parent:0, type:7, flags:1, label:'' }];

// The returned list replaces the defaults. The server can rename, disable,
// reparent or remove entries. Do not turn a server label into an action.
export function menuItems(entries, strings, target) {
  if (!Array.isArray(entries) || entries.length > 256 || typeof strings?.radial !== 'function') return [];
  const nodes = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || !entry.item || nodes.has(entry.item)) return [];
    nodes.set(entry.item, entry);
  }
  const items = [];
  for (const entry of entries) {
    let parent = entry, depth = 0, blocked = false;
    while (parent?.parent && depth++ < 12) {
      parent = nodes.get(parent.parent);
      if (parent && (!(parent.flags & 1) || (parent.flags & 4))) blocked = true;
    }
    if (!parent || parent.parent) continue;
    const { item, type, flags } = entry;
    const notify = Boolean(flags & 2);
    let action;
    if (type === 7 && !notify) action = 'examine';
    if (type === 26 && ['Creature','Droid'].includes(target?.category)) action = 'converse';
    if (type === 21 && notify && target?.category === 'Terminal') action = 'use';
    const near = action === 'converse' || action === 'use';
    const reason = flags & 4 ? 'Out of range' : blocked || !(flags & 1) ? 'Disabled by server' :
      near && !(target.range <= 6) ? 'Move within 6 m' : action ? '' : 'Not available in this version';
    items.push({ item, parent:entry.parent, type, notify, label:strings.radial(type,entry.label),
      reason, action:reason ? undefined : action });
  }
  for (const entry of items) {
    if (items.some(child => child.parent === entry.item) && entry.reason === 'Not available in this version') {
      entry.reason = '';
    }
  }
  return items;
}

// Carried items: examine stays local, every enabled notify entry is a choice.
export function ownedItems(entries, strings) {
  if (!Array.isArray(entries) || entries.length > 256 || typeof strings?.radial !== 'function') return [];
  const valid = entries.filter(e => e && typeof e === 'object');
  const nodes = new Map(valid.filter(e => e.item).map(e => [e.item, e]));
  return valid.filter(e => {
    if (!e.item) return false;
    let parent = e, depth = 0;
    const seen = new Set([e.item]);
    while (parent?.parent && depth++ < 12) {
      if (seen.has(parent.parent)) return false;
      parent = nodes.get(parent.parent);
      if (parent) seen.add(parent.item);
    }
    return Boolean(parent && !parent.parent);
  }).map(({ item, parent, type, flags, label }) => {
    const notify = Boolean(flags & 2);
    const action = type === 7 && !notify ? 'examine' : notify ? 'select' : undefined;
    const reason = flags & 4 ? 'Out of range' : !(flags & 1) ? 'Disabled by server' : action ? '' : 'Not available in this version';
    return { item, parent, type, notify, label:strings.radial(type, label), reason, action:reason ? undefined : action };
  });
}

// The browser owns its selection. Each HTTP reply stays bound to its own
// promise. Only the game gateway knows controller/command sequence numbers.
export class Interactions {
  #actor;
  #scene;
  #send;
  #number;
  #menu;
  #sequence = 0;
  #ticket = 0;
  #recent = new Map();
  #pending = new Map();
  #cache = new Map();
  #retired = new Map();
  #choices;

  constructor(actor, scene, send, number) {
    this.#actor = actor;
    this.#scene = scene;
    this.#send = send;
    this.#number = number;
  }

  #finish(task, result) {
    if (task === this.#menu) this.#menu = undefined;
    else this.#pending.delete(task.id);
    task.resolve(result);
  }

  #current(task) {
    return task.owned ? this.#scene.owned?.(task.life) : this.#scene.target(task.id, task.life);
  }

  // Consume exactly one enabled server-returned action, then check the live
  // target again. The browser never supplies a command name or menu type.
  consume(action, now) {
    if (!action || typeof action !== 'object' || !Number.isFinite(now)) throw new LoginError('target');
    const { kind, id, life, item } = action, menu = this.#choices;
    if (!menu || menu.id !== id || menu.life !== life || menu.ticket !== action.menu ||
        now >= menu.due || !['converse','use'].includes(kind)) throw new LoginError('target');
    const choice = menu.entries.find(e=>e.item === item && e.action === kind && !e.reason);
    const target = this.#scene.contact(id,life);
    if (!target || !choice || (kind === 'use' && target.category !== 'Terminal') ||
        (kind === 'converse' && !choice.notify && menu.conversable && !target.conversable)) {
      throw new LoginError('target');
    }
    if (!(target.range <= 6)) throw new LoginError('range');
    this.#choices = undefined;
    return {target, choice};
  }

  request(action, now = performance.now()) {
    if (!action || typeof action !== 'object' || !Number.isFinite(now)) throw new LoginError('target');
    const { id, life, kind } = action;
    const target = this.#current(action);
    if (!target) throw new LoginError('target');
    if (kind === 'menu') {
      if (this.#menu) this.#finish(this.#menu, { status:'expired' });
      this.#choices = undefined;
      const sequence = this.#sequence % 255 + 1;
      // Never reuse a byte while its previous reply could still be in flight.
      if (this.#recent.get(sequence) > now) throw new LoginError('busy');
      const conversable = this.#scene.contact?.(id,life)?.conversable;
      const packet = menuRequest(this.#actor, id, sequence, conversable);
      this.#sequence = sequence;
      this.#recent.set(sequence, now + 10000);
      const pending = Promise.withResolvers();
      const task = { id, life, sequence, conversable, due:now+3500, resolve:pending.resolve };
      this.#menu = task;
      try {
        this.#send(packet);
      } catch (error) {
        if (this.#menu === task) this.#menu = undefined;
        throw error;
      }
      return pending.promise;
    }
    if (kind !== 'examine') throw new LoginError('invalidMessage');
    const menu = this.#choices;
    if (action.menu != null && (!menu || menu.life !== life || menu.id !== id ||
        menu.ticket !== action.menu || now >= menu.due || !menu.available)) throw new LoginError('target');
    if (menu?.life === life && now < menu.due && !menu.available) throw new LoginError('target');

    // AttributeListMessage has no request sequence. Coalesce same-lifetime
    // requests and quarantine old IDs during replacement or a zone change.
    const pending = this.#pending.get(id);
    if (pending?.life === life) return pending.promise;
    if (pending || this.#retired.get(id) > now || this.#pending.size >= 8) throw new LoginError('busy');
    const cached = this.#cache.get(id);
    if (!action.refresh && cached?.life === life && now < cached.until) return cached.result;
    const seq = this.#number();
    const packet = attributeRequest(this.#actor, id, seq);
    const { promise, resolve } = Promise.withResolvers();
    const task = { id, life, seq, due:now+5500, promise, resolve };
    this.#pending.set(id, task);
    try {
      this.#send(packet);
    } catch (error) {
      if (this.#pending.get(id) === task) this.#pending.delete(id);
      throw error;
    }
    return task.promise;
  }

  // Radial menus on carried items. Like the native radial, entries the server
  // marks for notification are sent back as ObjectMenuSelectMessage; the
  // server's script decides what the selection does.
  item(action, now = performance.now()) {
    if (!action || typeof action !== 'object' || !Number.isFinite(now)) throw new LoginError('target');
    if (action.kind === 'itemMenu') {
      const item = this.#scene.owned?.(action.key);
      if (!item) throw new LoginError('target');
      if (this.#menu) this.#finish(this.#menu, { status:'expired' });
      this.#choices = undefined;
      const sequence = this.#sequence % 255 + 1;
      if (this.#recent.get(sequence) > now) throw new LoginError('busy');
      const packet = menuRequest(this.#actor, item.id, sequence, false, true);
      this.#sequence = sequence;
      this.#recent.set(sequence, now + 10000);
      const pending = Promise.withResolvers();
      const task = { id:item.id, life:item.life, sequence, owned:true, due:now+3500, resolve:pending.resolve };
      this.#menu = task;
      try {
        this.#send(packet);
      } catch (error) {
        if (this.#menu === task) this.#menu = undefined;
        throw error;
      }
      return pending.promise;
    }
    if (action.kind !== 'itemSelect') throw new LoginError('invalidMessage');
    const menu = this.#choices;
    if (!menu?.owned || menu.ticket !== action.menu || now >= menu.due ||
        typeof action.key === 'symbol' || typeof menu.life === 'symbol' || String(menu.life) !== String(action.key))
      throw new LoginError('target');
    const choice = menu.entries.find(e => e.item === action.item && e.action === 'select' && !e.reason);
    if (!choice || !this.#scene.owned?.(action.key)) throw new LoginError('target');
    this.#choices = undefined;
    this.#send(notifyMenu(menu.id, choice.type));
    return { status:'sent' };
  }

  receive(event, now = performance.now()) {
    if (!event || typeof event !== 'object' || !Number.isFinite(now)) return;
    this.tick(now);
    if (event.type === 'menu') {
      const task = this.#menu;
      if (!task || task.sequence !== event.sequence || task.id !== event.id) return;
      const entries = task.owned ? ownedItems(event.entries, this.#scene.strings)
        : menuItems(event.entries, this.#scene.strings, this.#scene.contact?.(task.id,task.life));
      this.#choices = { id:task.id, life:task.life, owned:task.owned, ticket:++this.#ticket, due:now+30000,
        entries, conversable:task.conversable, available:entries.some(e=>e.action === 'examine') };
      this.#finish(task, { status:'live', entries, menu:this.#ticket });
    } else if (event.type === 'attributes') {
      const { id, revision } = event;
      const task = this.#pending.get(id);
      const old = this.#cache.get(id);
      if (!task) {
        if (old && old.result.revision !== revision) this.#cache.delete(id);
        return;
      }
      const rows = this.#scene.strings.attributes(event.rows);
      const result = { status:'live', rows, revision };
      if (this.#cache.size >= 128) this.#cache.delete(this.#cache.keys().next().value);
      this.#cache.set(id, { life:task.life, result, until:now+10000 });
      this.#finish(task, result);
    } else if (event.type === 'result' && event.kind === 'say' && event.result !== 0) {
      for (const task of this.#pending.values()) {
        if (task.seq === event.sequence) this.#finish(task, { status:'declined' });
      }
    }
  }

  tick(now, reset = false) {
    if (!Number.isFinite(now)) return;
    for (const [id, until] of this.#retired) if (until <= now) this.#retired.delete(id);
    const menu = this.#menu;
    if (menu && (reset || !this.#current(menu))) this.#finish(menu, { status:'expired' });
    else if (menu && menu.due <= now) this.#finish(menu,
      { status:'timeout', entries:menuItems(defaults, this.#scene.strings) });
    for (const task of this.#pending.values()) {
      const expired = reset || !this.#current(task);
      if (expired || task.due <= now) {
        this.#retired.set(task.id, Math.max(now + 500, task.due));
        this.#finish(task, { status:expired ? 'expired' : 'timeout' });
      }
    }
    if (reset) {
      this.#cache.clear();
      this.#choices = undefined;
    }
  }

  reset(scene) {
    this.tick(performance.now(), true);
    this.#scene = scene;
  }
}
