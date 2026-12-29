import { outsideFloor, hasFloor } from './world-floor.js';
import { chaseData } from './chase.js';
import { floorAt, walk } from '../public/navigation.js';
import { EntityIndex } from './entities.js';
import { Inventory } from './inventory.js';
import { previewInventory } from './preview-inventory.js';
import { Strings } from './strings.js';
import { LoginError } from './login.js';
import { movement, stand } from './world-messages.js';

const yaw = q => Array.isArray(q) && q.length >= 4 ? Math.atan2(2 * (q[0]*q[2]+q[3]*q[1]), 1-2*(q[0]*q[0]+q[1]*q[1])) : 0;
const distance = (a,b) => Array.isArray(a) && Array.isArray(b) && a.length >= 3 && b.length >= 3
  ? Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]) : Infinity;
const label = name => typeof name === 'string' ? name.replace(/([a-z])(\d)/gi, '$1 $2').replaceAll('_', ' ').replace(/\b\w/g, c => c.toUpperCase()) : undefined;
const idle = { forward: 0, right: 0, yaw: 0, run: false };
function display(rooms, pose, assets, objects = []) {
  const current = rooms[pose.room];
  const visible = new Set(current ? (Array.isArray(current.links) ? [current.index, ...current.links] : [current.index]) : []);
  const cells = Array.from(visible, i => rooms[i]).filter(Boolean).map(({index, model, name, triangles, links, props, lights, fog, environment, doors}) =>
    ({index, model, name: label(name), triangles, links, ...(doors && {doors}),
      ...(lights && {lights}), ...(fog && {fog}), ...(environment && {environment}),
      props: props?.map(({template, matrix}) => ({model:assets.object(template),matrix})).filter(p => p.model) }));
  return { type: 'view', ...(chaseData(assets) && {chase:chaseData(assets)}), pose, rooms: cells, archive: assets.archiveReady, objects, area: label(current?.name) || 'Scene' };
}

export function previewScene(assets, index) {
  if (!assets || typeof assets.building !== 'function') throw new LoginError('noScene');
  const rooms = assets.building('object/building/general/shared_npe_space_dungeon.iff');
  if (!Array.isArray(rooms)) throw new LoginError('noScene');
  const start = index == null ? rooms.find(r => r?.name === 'hall8') : Number.isInteger(index) && index > 0 && index < rooms.length && rooms[index];
  if (!start || !Array.isArray(start.triangles)) throw new LoginError('noScene');
  const position = index == null ? [-104, floorAt(start.triangles,-104,-32,-201,2), -201] : start.triangles[0]?.slice(0,3);
  const view = display(rooms, {room: start.index, position, yaw: 0, speed: 0}, assets);
  const inventory=previewInventory(assets);
  view.player=inventory.outfits.suit;
  if (index==null) view.inventory=inventory;
  if (start.name === 'hall8' && assets.character) {
    // A deterministic local encounter. Preview never uses an active session.
    const at = (x,z) => [x, floorAt(start.triangles,x,-32,z,12), z];
    const route = [at(-104.68,-197),at(-104.68,-189)];
    const model = assets.character('object/mobile/npe/shared_dressed_rakqua_guard_05.iff');
    const guard = { kind:'actor', category:'Creature', location:'Hall 8', level:3, model,
      description:'A member of the station guard assigned to the east passage.' };
    if (route.every(p => p[1] != null)) view.objects.push(
      { ...guard, id:'patrol', life:1, name:'Venn Tal', position:route[0], rotation:[0,0,0,1], route,
        rows:[['Assignment','Corridor patrol'],['Unit','East watch']] },
      { ...guard, id:'watch', life:2, name:'Kara Sen', position:at(-103.55,-195.9), rotation:[0,1,0,0],
        rows:[['Assignment','Checkpoint'],['Unit','East watch']] },
      { id:'station', life:3, kind:'prop', category:'Terminal', name:'Station Terminal', location:'Hall 8',
        model:assets.object('object/tangible/terminal/shared_terminal_bank.iff'),
        position:at(-102.75,-198.35), rotation:[0,-0.92,0,0.392],
        description:'Issue a visitor pass or check the shuttle departure board.',
        rows:[['Service','East concourse'],['Access','Public']] },
      { id:'chest', kind:'prop', model:assets.object('object/tangible/container/loot/shared_placable_loot_crate_tech_chest.iff'),
        position:at(-105.45,-196.1), rotation:[-0.229753,0,0,0.973249] });
  }
  return view;
}

// The client requests directions. Only the gateway selects the actor, room,
// position, move sequence and sync stamp used on the game connection.
export class Scene {
  #assets;
  #actor;
  #emit;
  #peer;
  #objects;
  #visible = new Map();
  #inventory;
  strings;
  #cells = new Map();
  #rooms = [];
  #outside;
  #building;
  #pose;
  #scene;
  #input;
  #last;
  #due;
  #sequence = 0;
  #changed = false;
  #nextNearby = 0;
  #initial = true;
  #inputId = 0;
  #number;

  constructor(assets, actor, emit, peer, scene, number, entities) {
    this.#objects = entities || new EntityIndex(value => assets.template(value));
    this.strings = new Strings(assets);
    this.#assets = assets;
    this.#actor = actor.id;
    this.#inventory=new Inventory(this.#objects,actor.id,assets,this.strings);
    this.#emit = emit;
    this.#peer = peer;
    this.#scene = scene;
    this.#number = number;
  }

  #appearance(actor) {
    const gear = [];
    for (const {template,values,present} of this.#objects.children(actor?.id)) {
      if (present && /^object\/tangible\/(?:wearables|hair)\//.test(template)) gear.push({template,values});
    }
    return this.#assets.character?.(actor?.template,gear,actor?.values);
  }

  receive(event, at = performance.now()) {
    if (!event || typeof event !== 'object' || !Number.isFinite(at)) return;
    if (event.type === 'motion' && event.id === this.#actor) return;
    const prevParent = this.#objects.get(this.#actor)?.parent;
    const prevBuilding = this.#building?.id;
    if (!this.#objects.apply(event, at)) return;
    this.#inventory.changed(event);
    if (this.#pose) {
      const actorParentChanged = event.type === 'parent' && event.id === this.#actor &&
        this.#objects.get(this.#actor)?.parent !== prevParent;
      const destroyedCurrent = event.type === 'object' && !event.present &&
        ((prevBuilding && event.id === prevBuilding) || (prevParent && prevParent !== '0' && event.id === prevParent));
      const cellEvent = event.type === 'cell' &&
        ((prevParent && prevParent !== '0' && event.id === prevParent) ||
          (prevBuilding && prevBuilding !== '0' && this.#objects.get(event.id)?.parent === prevBuilding));
      if ((event.type === 'transform' && event.id === this.#actor) || actorParentChanged || destroyedCurrent || cellEvent) {
        this.#input = undefined;
        this.start(true);
        return;
      }
    }
    this.#changed = true;
  }

  setTerrain(terrain,exclusions) {
    this.#outside=outsideFloor(terrain,this.#scene.scene,exclusions);
    // The TRN may arrive either side of clientReady. Do not restart a room
    // or change an authoritative transform while its building streams in.
    if (!this.#outside) {
      delete this.#rooms[0];
      this.#cells.delete(0);
      if (this.#pose?.room === 0) {
        this.#input = undefined;
        this.#pose = { ...this.#pose, room: -1, speed: 0 };
      }
      return;
    }
    if (this.#pose && this.#outside && this.#objects.get(this.#actor)?.parent==='0') this.start(true);
  }

  start(corrected = false) {
    const actor = this.#objects.get(this.#actor);
    const cell = this.#objects.get(actor?.parent);
    const building = this.#objects.get(cell?.parent);
    this.#building = building;
    this.#rooms = [];
    this.#cells.clear();
    if (actor?.parent==='0' && this.#outside) {
      this.#rooms[0]=this.#outside;
      this.#cells.set(0,'0');
    } else if (building?.template && building.position) {
      const all = this.#assets.building(building.template);
      if (Array.isArray(all)) {
        for (const item of this.#objects.values()) {
          if (item.parent === building.id && all[item.index] && item.index > 0) this.#cells.set(item.index, item.id);
        }
        const current = cell?.index || all.find(room =>
          room && actor.position && floorAt(room.triangles, ...actor.position, 0.25) != null)?.index;
        if (current && cell) this.#cells.set(current, cell.id);
        for (const [index] of this.#cells) this.#rooms[index] = all[index];
      }
    }
    const room = this.#roomFor(actor?.parent);
    this.#pose = { room, position: actor?.position || this.#scene.position,
      yaw: actor?.rotation ? yaw(actor.rotation) : this.#scene.yaw, speed: 0 };
    this.#initial = true;
    this.#view(corrected);
  }

  #roomFor(id) {
    for (const [index, networkId] of this.#cells) if (networkId === id) return index;
    return -1;
  }

  #coords() {
    const [x,y,z] = this.#pose.position;
    if (!this.#building?.position || !Array.isArray(this.#building.rotation)) return this.#pose.position;
    const [bx,by,bz] = this.#building.position;
    const angle = yaw(this.#building.rotation);
    return [bx+x*Math.cos(angle)+z*Math.sin(angle), by+y, bz+z*Math.cos(angle)-x*Math.sin(angle)];
  }

  target(id, life) {
    if (!this.#pose) return;
    const item = this.#objects.get(id);
    if (!item?.present || !item.ready || !item.position || item.life !== life ||
        this.#visible.get(id) !== life || item.visible === false) return;
    const room = this.#rooms[this.#pose.room];
    const cell = this.#roomFor(item.parent);
    if (room ? cell !== room.index && (!Array.isArray(room.links) || !room.links.includes(cell)) : item.parent !== '0') return;
    if (distance(item.position, this.#pose.position) <= 85) return item;
  }

  contact(id, life = this.#objects.get(id)?.life) {
    const item = this.target(id,life);
    if (!item) return;
    const living = /^object\/(?:creature|mobile)\//.test(item.template);
    const identity = this.#identity(item,living,/droid|bot_/.test(item.template));
    if (!identity) return;
    return { id, ...identity, range:distance(item.position,this.#pose.position),
      conversable:Boolean(item.conditions & 8) && identity.category !== 'Player' };
  }

  // An item the player carries, addressed by the lifetime key shown in the
  // inventory panel. Never resolves objects outside the character's own tree.
  owned(key) {
    let life;
    if (typeof key === 'number') life = key;
    else if (typeof key === 'string' && /^[1-9]\d{0,15}$/.test(key)) life = Number(key);
    else return;
    if (!Number.isSafeInteger(life) || life <= 0) return;
    for (const o of this.#objects.values()) {
      if (o.life !== life || !o.present || !o.ready) continue;
      let parent = o.parent, depth = 0;
      while (parent && parent !== '0' && depth++ < 12) {
        if (parent === this.#actor) return o;
        parent = this.#objects.get(parent)?.parent;
      }
      return;
    }
  }

  locationRange(location) {
    return this.#pose ? distance(this.#coords(),location) : Infinity;
  }

  #identity(item, living, robot) {
    const path = item.template;
    if (!item.ready || typeof path !== 'string' || !/^(?:object\/(?:creature|mobile|tangible|terminal|installation)\/)/.test(path)) return;
    const category = robot ? 'Droid' : path.includes('/player/') ? 'Player' : living ? 'Creature' :
      /terminal|computer/.test(path) ? 'Terminal' : path.includes('/installation/') ? 'Installation' : 'Object';
    const level = living && Number.isFinite(item.level) && item.level > 0 && item.level < 1000 ? item.level : undefined;
    const condition = !living && Number.isFinite(item.durability) && item.durability > 0 && Number.isFinite(item.damage) && item.damage >= 0 ?
      Math.max(0, item.durability - item.damage) + ' / ' + item.durability : undefined;
    return { ...this.strings.describe(item), category, level, condition,
      location:label(this.#rooms[this.#roomFor(item.parent)]?.name), life:item.life };
  }

  #nearby() {
    const current = this.#rooms[this.#pose.room];
    const visible = new Set(current ? (Array.isArray(current.links) ? [current.index, ...current.links] : [current.index]) : []);
    const list = [];
    for (const o of this.#objects.values()) {
      if (!o.present || o.visible === false || !o.position || typeof o.template !== 'string' || o.id === this.#actor || o.template.includes('/cell/')) continue;
      if (current ? !visible.has(this.#roomFor(o.parent)) : o.parent !== '0') continue;
      const range = distance(o.position, this.#pose.position);
      if (!(range <= 85) || !/^object\/(?:building|mobile|creature|tangible|static|installation|flora|terminal)\//.test(o.template)) continue;
      const living = /^object\/(mobile|creature)\//.test(o.template);
      const robot = /droid|bot_/.test(o.template);
      const model = living ? this.#appearance(o) : this.#assets.object(o.template);
      list.push({ id:o.id, ...this.#identity(o, living, robot), position: o.position, rotation: o.rotation, model,
        sampleAt: living ? o.sampleAt : undefined, speed: o.speed,
        room: living ? this.#roomFor(o.parent) : undefined,
        kind: living ? (robot ? 'robot' : 'actor') : 'prop', range });
    }
    const projected = list.sort((a,b) => a.range-b.range).slice(0,80);
    this.#visible.clear();
    for (const o of projected) if (o.life && o.model) this.#visible.set(o.id, o.life);
    return projected;
  }

  #view(corrected) {
    this.#emit({ ...display(this.#rooms, this.#pose, this.#assets, this.#nearby()),
      player: this.#appearance(this.#objects.get(this.#actor)), inventory:this.#inventory.snapshot(true),
      ...(this.#pose.room===0 && {outdoors:true}),
      world: this.#coords(), corrected, walkable: hasFloor(this.#rooms[this.#pose.room]) });
    this.#changed = false;
  }

  move(data, now = performance.now()) {
    if (!data || typeof data !== 'object' || !Number.isFinite(now)) throw new LoginError('direction');
    const { forward, right, yaw, run } = data;
    if (![-1,0,1].includes(forward) || ![-1,0,1].includes(right) || !Number.isFinite(yaw) ||
        Math.abs(yaw) > Math.PI*2 || typeof run !== 'boolean') throw new LoginError('direction');
    if (data.inputId != null) {
      if (!Number.isSafeInteger(data.inputId) || data.inputId<=0) throw new LoginError('direction');
      if (data.inputId<=this.#inputId) return;
      this.#inputId=data.inputId;
    }
    if (!forward && !right) {
      // Stops take priority over the normal tick and stand delay. An older
      // HTTP request arriving afterwards must not restart the character.
      this.#input=undefined;
      this.#last=now;
      const parent=this.#cells.get(this.#pose?.room);
      if (!this.#pose || !parent) return;
      this.#pose={...this.#pose,yaw,speed:0,blocked:false};
      const stamp=this.#peer.stamp;
      if (stamp!=null) this.#peer.send(movement(this.#actor,++this.#sequence,stamp,{...this.#pose,parent},0));
      this.#emit({ type:'pose', pose:this.#pose, world:this.#coords() });
      return;
    }
    if (!hasFloor(this.#rooms[this.#pose?.room])) throw new LoginError('noFloor');
    if (this.#peer.stamp == null) throw new LoginError('clock');
    if (this.#initial && (forward || right)) {
      this.#peer.send(stand(this.#actor, this.#number()));
      this.#last = now + 160;
      this.#initial = false;
    }
    this.#input = { forward, right, yaw, run };
    this.#due = now + 440;
    if (this.#last == null || now - this.#last > 180) this.#last = now;
  }

  tick(now) {
    if (!this.#pose || !Number.isFinite(now)) return;
    if (this.#changed && now >= this.#nextNearby) {
      this.#nextNearby = now + 50;
      this.#changed = false;
      this.#emit({ type: 'nearby', objects: this.#nearby(), player: this.#appearance(this.#objects.get(this.#actor)),
        inventory:this.#inventory.snapshot() });
    }
    if (!this.#input || now - this.#last < 95) return;
    const input = now > this.#due ? { ...idle, yaw: this.#pose.yaw } : this.#input;
    const previous = this.#pose;
    const pose = walk(this.#rooms, previous, input, (now - this.#last)/1000);
    this.#last = now;
    if (!input.forward && !input.right) this.#input = undefined;
    if (pose.blocked && previous.blocked && pose.yaw === previous.yaw) return;
    const parent = this.#cells.get(pose.room);
    if (!parent || this.#peer.stamp == null) return;
    this.#peer.send(movement(this.#actor, ++this.#sequence, this.#peer.stamp, { ...pose, parent }, pose.speed));
    this.#pose = pose;
    const actor = this.#objects.get(this.#actor);
    if (actor) {
      actor.position = pose.position;
      this.#objects.apply({ type:'parent', id:actor.id, parent });
    }
    if (pose.room !== previous.room) this.#view(false);
    else this.#emit({ type: 'pose', pose, world: this.#coords() });
  }
}
