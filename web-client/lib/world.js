import { LoginError } from './login.js';
import { GamePeer } from './game-peer.js';
import * as wire from './world-messages.js';
import { EntityIndex } from './entities.js';
import { Dialogues, dialogueActions } from './dialogues.js';
import { Interactions } from './interactions.js';
import { Scene } from './scene.js';
import { StructurePlacement } from './structure-placement.js';
import { loadTerrain } from './terrain/index.js';
import { loadFlora } from './terrain/flora.js';
import { worldEnvironment } from './terrain/environment.js';
import { loadSurface } from './terrain/surface.js';
import { loadExclusions } from './terrain/exclusion.js';
import { readSnapshot, Statics } from './snapshot.js';
import { buildoutAreas, buildoutNodes } from './buildout.js';
import { opcode } from './login.js';
import { BRIDGE_SUPPORTED_OPCODES, ParityWorldSession } from './parity/world-bridge.js';
import { PARITY_WIRE_MESSAGE_NAMES } from './parity/index.js';
import { createLiveBridgeOrchestrator } from './parity/live-bridge-orchestrator.js';

const PARITY_OPCODES = new Set(BRIDGE_SUPPORTED_OPCODES);
const PARITY_RUNTIME_ONLY_OPCODES = new Set();
for (const name of PARITY_WIRE_MESSAGE_NAMES) {
  try {
    const op = opcode(name);
    if (!PARITY_OPCODES.has(op)) PARITY_RUNTIME_ONLY_OPCODES.add(op);
  } catch {
    // Ignore wire names without an opcode mapping.
  }
}

// Match the server's protocol driver. Starting a scene, seeing our baselines
// and receiving the server's ready reply are separate events.
export class World {
  #actor;
  #token;
  #peer;
  #timer;
  #deadline;
  #sequence = 0;
  #baselines = false;
  #readyAt;
  #phase;
  #scene;
  #objects;
  #interactions;
  #dialogues;
  #lastCount = -1;
  #letters = new Set();
  #pending = new Map();
  #emit;
  #end;
  #closed = false;
  #assets;
  #view;
  #placement;
  #terrain;
  #terrainError = undefined;
  #statics;
  #environment = {};
  #sky;
  #flora;
  #surface;
  #exclusions;
  #parity;
  #orchestrator;

  constructor(ticket, emit, end, assets) {
    this.#assets = assets;
    this.#objects = new EntityIndex(value => assets?.template(value));
    this.#actor = ticket.character;
    this.#token = ticket.token;
    this.#emit = emit;
    this.#end = end;
    this.#parity = new ParityWorldSession();
    this.#orchestrator = createLiveBridgeOrchestrator({ overrides: { session: this.#parity } });
  }

  start(target, Peer = GamePeer) {
    this.#phaseChange('connecting');
    if (this.#closed) return;
    this.#peer = new Peer(target, {
      open: () => {
        this.#phaseChange('authorizing');
        if (this.#closed) return;
        this.#peer.send(wire.authenticate(this.#token));
        this.#token?.fill?.(0);
      },
      receive: packet => this.#receive(packet),
      fail: error => this.close(error.code),
    });
    if (this.#closed) return;
    this.#timer = setInterval(() => {
      try { this.tick(); } catch (error) { this.close(error.code || 'gameProtocol'); }
    }, 50);
  }

  #phaseChange(phase, extra = {}) {
    this.#phase = phase;
    this.#deadline = phase === 'ready' ? Infinity : performance.now() + (phase === 'leaving' ? 65000 : 45000);
    this.#emit({ type: 'state', phase, ...extra });
  }

  #fanOutParityRuntimes(packet) {
    const runtimes = this.#orchestrator?.runtimes;
    if (runtimes) {
      for (const key of Object.keys(runtimes)) {
        try { runtimes[key]?.applyPacket?.(packet); } catch {}
      }
    }
  }

  #ingestParity(packet) {
    try {
      if (!(packet instanceof Uint8Array) || packet.byteLength < 6) return null;
      const op = (packet[2] | (packet[3] << 8) | (packet[4] << 16) | (packet[5] << 24)) >>> 0;
      if (PARITY_OPCODES.has(op)) {
        return this.#orchestrator.ingestPacket(packet);
      }
      if (PARITY_RUNTIME_ONLY_OPCODES.has(op)) {
        this.#fanOutParityRuntimes(packet);
        return null;
      }
      return null;
    } catch {
      return null;
    }
  }

  paritySnapshot() {
    return this.#parity.getSnapshot();
  }

  parityBridgeSnapshot() {
    return this.#orchestrator.getSnapshot();
  }

  parityAction(tier, action, args = []) {
    return this.#orchestrator.dispatchAction(tier, action, ...(Array.isArray(args) ? args : []));
  }

  sendParityPacket(bytes, options) {
    try {
      const result = this.#parity.ingestRaw(bytes, options);
      if (result?.ok && result?.decoded && bytes instanceof Uint8Array && bytes.byteLength >= 6) {
        const op = (bytes[2] | (bytes[3] << 8) | (bytes[4] << 16) | (bytes[5] << 24)) >>> 0;
        if (PARITY_OPCODES.has(op) || PARITY_RUNTIME_ONLY_OPCODES.has(op)) {
          this.#fanOutParityRuntimes(bytes);
        }
      }
      return result;
    } catch (error) {
      return {
        ok: false,
        opcode: null,
        name: null,
        message: null,
        routed: [],
        error: error?.message || String(error),
      };
    }
  }

  resetParity() {
    this.#orchestrator.reset();
  }

  #receive(packet) {
    if (this.#closed) return;
    this.#ingestParity(packet);
    let event = wire.parseWorld(packet, this.#actor);
    if (!event) return;
    switch (event.type) {
      case 'permissions':
        if (this.#phase !== 'authorizing' || !event.allowed) throw new LoginError('denied');
        this.#phaseChange('selecting');
        if (this.#closed) return;
        this.#peer.send(wire.select(this.#actor.id));
        break;
      case 'scene':
        if (!['selecting', 'loading', 'ready'].includes(this.#phase)) throw new LoginError('gameProtocol');
        this.#baselines = false;
        this.#readyAt = undefined;
        this.#objects.clear();
        this.#pending.clear();
        this.#lastCount = -1;
        this.#scene = { scene: event.scene, position: event.position, yaw: event.yaw };
        // Game time and the server epoch are separate clocks.
        this.#environment = {
          ...(event.timeSeconds !== undefined && { timeSeconds: event.timeSeconds, timeAt: performance.now() }),
          ...(event.serverEpoch !== undefined && { serverEpoch: event.serverEpoch, epochAt: performance.now() }),
        };
        this.#terrain = undefined;
        this.#terrainError = undefined;
        this.#sky = undefined;
        this.#flora = undefined;
        this.#surface = this.#exclusions = undefined;
        this.#statics = undefined;
        this.#placement = undefined;
        if (this.#assets) this.#loadTerrain(this.#scene);
        if (this.#assets) {
          const number = () => ++this.#sequence;
          this.#view = new Scene(this.#assets, this.#actor, this.#emit, this.#peer, this.#scene, number, this.#objects);
          if (this.#interactions) {
            this.#interactions.reset(this.#view);
            this.#dialogues.reset(this.#view);
          } else {
            const send = packet => this.#peer.send(packet);
            this.#interactions = new Interactions(this.#actor.id, this.#view, send, number);
            this.#dialogues = new Dialogues(this.#actor, this.#view, this.#interactions, this.#emit, send, number);
          }
        }
        this.#phaseChange('loading', this.#scene);
        if (this.#closed) return;
        this.#peer.send(wire.sceneReady());
        break;
      case 'serverTime':
        this.#environment = { ...this.#environment, timeSeconds: event.timeSeconds, timeAt: performance.now() };
        this.#emit({ type: 'environment', ...this.#environment });
        break;
      case 'weather':
        this.#environment = { ...this.#environment, weather: { index: event.index, wind: event.wind } };
        this.#emit({ type: 'environment', ...this.#environment });
        break;
      case 'serverEpoch':
        this.#environment = { ...this.#environment, serverEpoch: event.epoch, epochAt: performance.now() };
        break;
      case 'serverReady':
        if (this.#phase === 'loading') this.#readyAt ??= performance.now() + 1000;
        break;
      case 'baselines':
      case 'object':
      case 'transform':
      case 'cell':
      case 'details':
      case 'appearance':
      case 'parent':
      case 'motion':
        if (event.id === this.#actor.id) {
          if (event.type === 'baselines' && this.#phase === 'loading') this.#baselines = true;
          if (event.type === 'transform') this.#peer.send(wire.teleportAck(this.#actor.id, event.sequence));
        }
        if (this.#view) this.#view.receive(event);
        else this.#objects.apply(event);
        break;
      case 'npcStart':
      case 'npcStop':
      case 'npcText':
      case 'npcChoices':
      case 'npcInvalid':
      case 'page':
      case 'pageClose':
        if (this.#phase === 'ready') this.#dialogues?.receive(event);
        break;
      case 'menu':
      case 'attributes':
        this.#interactions?.receive(event);
        break;
      case 'placement':
        if (this.#phase !== 'ready' || !this.#assets) break;
        try {
          this.#placement = new StructurePlacement(event, { read:p => this.#assets.file(p), objects:this.#objects,
            actor:this.#actor.id, terrain:this.#terrain });
          this.#emit(this.#placement.view());
        } catch {
          this.#placement = undefined;
          this.#emit({ type:'interaction', message:'This structure cannot be placed with the web client.' });
        }
        break;
      case 'letter':
        if (this.#letters.size >= 4096 && !this.#letters.has(event.id)) {
          this.#letters.delete(this.#letters.values().next().value);
        }
        this.#letters.add(event.id);
        this.#emit(event);
        break;
      case 'chat':
        if (event.text) this.#emit(event);
        break;
      case 'result': {
        this.#dialogues?.receive(event);
        this.#interactions?.receive(event);
        const pending = this.#pending.get(event.sequence);
        // CommandQueueRemove answers every queued command the same way as speech.
        if (pending?.kind === 'command' && event.kind === 'say') event = { ...event, kind:'command' };
        if (!pending || pending.kind !== event.kind) break;
        this.#pending.delete(event.sequence);
        this.#emit(event);
        break;
      }
      case 'logout':
        // Allow the reliable channel to acknowledge this packet before closing.
        queueMicrotask(() => this.close(this.#phase === 'leaving' ? 'loggedOut' : 'closed'));
        break;
    }
  }

  // Outdoor ground for this scene, read from the installed client's .trn.
  // Loading never delays sceneReady; a later scene discards a late result.
  #loadTerrain(scene) {
    if (typeof scene?.scene !== 'string') return;
    let name = scene.scene.replaceAll('\\', '/').toLowerCase();
    if (/^[a-z0-9_]+$/.test(name)) name = 'terrain/' + name + '.trn';
    const match = /^terrain\/([a-z0-9_]+)\.trn$/.exec(name);
    if (!match || typeof this.#assets.file !== 'function') return;
    const read = p => this.#assets.file(p);
    loadTerrain(read, name).then(async terrain => {
      if (this.#closed || this.#scene !== scene) return;
      // Shader families and exclusion maps come from the same .trn. The
      // ground is not served without them: grey geometry is not parity.
      const surface = loadSurface(this.#assets, name, terrain);
      const exclusions = await loadExclusions(read, name, terrain);
      if (this.#closed || this.#scene !== scene) return;
      // Earlier terrain formats may have no baked collidable flora.
      const flora = await loadFlora(read,name,terrain,exclusions).catch(()=>undefined);
      if (this.#closed || this.#scene !== scene) return;
      const sky = worldEnvironment(this.#assets,name,terrain);
      this.#surface = surface;
      this.#exclusions = exclusions;
      this.#terrain = terrain;
      this.#flora = flora;
      this.#sky = sky;
      this.#view?.setTerrain?.(terrain,exclusions);
    }).catch(error => {
      if (this.#closed || this.#scene !== scene) return;
      this.#terrainError = error;
    }); // Without terrain the world action reports gameFiles once failed or busy while loading; rooms still work.
    // WorldSnapshot::load: the scene snapshot, then every buildout area.
    // Event-only buildout nodes are held back; the native client never
    // calls addEventObjects, so they are not created.
    try {
      const read = p => this.#assets.file(p), nodes = [];
      const bytes = read('snapshot/' + match[1] + '.ws');
      if (bytes) nodes.push(...readSnapshot(bytes));
      for (const area of buildoutAreas(read, match[1]))
        for (const node of buildoutNodes(read, match[1], area, crc => this.#assets.template(crc)))
          if (!node.requiredEvent) nodes.push(node);
      this.#statics = new Statics(nodes);
    } catch {}
  }

  // The outdoor world around a point, as native data: the leaf chunks'
  // generated pole grids (ClientChunk builds its eight-triangle tile fans
  // from these, without the generator's pad poles) and the snapshot statics.
  #world(params) {
    if (!params || typeof params !== 'object') throw new LoginError('invalidMessage');
    const { x, z, chunks = 16, skyOnly = false } = params;
    if (![x, z].every(Number.isFinite) || !Number.isInteger(chunks) || chunks < 1 || chunks > 16)
      throw new LoginError('invalidMessage');
    const t = this.#terrain;
    if (!t) {
      if (this.#terrainError) throw new LoginError('gameFiles');
      throw new LoginError('busy');
    }
    const {timeSeconds,timeAt,weather}=this.#environment;
    const now=performance.now();
    const sky=this.#sky?.sample({x,z,
      timeSeconds:timeSeconds==null ? undefined : timeSeconds+(now-timeAt)*.001,
      weather:weather?.index??0,farPlane:8192});
    if (skyOnly===true) return {sky};
    if (!this.#surface || !this.#exclusions) throw new LoginError('busy');
    const { chunkWidth, tilesPerChunk, mapWidth } = t.info;
    const half = Math.floor(mapWidth / chunkWidth / 2), size = 2 * tilesPerChunk + 1, pad = 2;
    const cx0 = t.chunkIndex(x), cz0 = t.chunkIndex(z), list = [];
    let minCx = Infinity, minCz = Infinity, maxCx = -Infinity, maxCz = -Infinity;
    for (let cz = cz0 - chunks; cz <= cz0 + chunks; cz++) for (let cx = cx0 - chunks; cx <= cx0 + chunks; cx++) {
      if (cx < -half || cz < -half || cx >= half || cz >= half) continue;
      const h = t.chunk(cx, cz), poles = new Array(size * size);
      for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) poles[j * size + i] = h[(j + pad) * t.poles + i + pad];
      list.push({ cx, cz, poles, water: t.waterLot?.(cx, cz) || undefined, excluded: this.#exclusions.mask(cx, cz) });
      if (cx < minCx) minCx = cx;
      if (cx > maxCx) maxCx = cx;
      if (cz < minCz) minCz = cz;
      if (cz > maxCz) maxCz = cz;
    }
    const span = list.length ? [minCx, minCz, maxCx, maxCz] : undefined;
    const surface = span && this.#surface.blendedGrid(span[0] * chunkWidth, span[1] * chunkWidth,
      (span[2] - span[0] + 1) * tilesPerChunk, (span[3] - span[1] + 1) * tilesPerChunk, chunkWidth / tilesPerChunk);
    const range = (chunks + 0.5) * chunkWidth, statics = [];
    for (const o of this.#statics?.near(x, z, range) ?? []) {
      const model = this.#assets.object(o.template);
      if (model) statics.push({ template:o.template, position:o.position, rotation:o.rotation, radius:o.radius, model });
    }
    if (this.#flora) {
      const influences=this.#statics?.near(x,z,range*Math.SQRT2+256)??[];
      for(const object of this.#objects.values()){
        if(object.present && object.parent==='0' && object.position)influences.push(object);
      }
      for (const s of this.#flora.statics(this.#assets,x,z,range,influences)) statics.push(s);
    }
    return { sky, environment:{ ...this.#environment, now }, terrain:{ chunkWidth, tilesPerChunk, size, water: t.info.useGlobalWater ? t.info.waterHeight : undefined, chunks:list, surface }, statics };
  }

  get terrain() { return this.#terrain; }
  get terrainError() { return this.#terrainError; }

  tick(now = performance.now()) {
    if (this.#closed || !Number.isFinite(now)) return;
    if (now >= this.#deadline) return this.close(this.#phase === 'leaving' ? 'logoutTimeout' : 'sceneTimeout');
    if (this.#phase === 'loading' && this.#baselines && this.#readyAt && now >= this.#readyAt) {
      this.#peer.send(wire.clientReady());
      this.#phaseChange('ready', this.#scene);
      if (this.#closed) return;
      this.#view?.start();
    }
    if (this.#phase === 'ready') {
      this.#view?.tick(now);
      this.#interactions?.tick(now);
      this.#dialogues?.tick(now);
    }
    if (this.#phase === 'ready' && this.#objects.size !== this.#lastCount) {
      this.#lastCount = this.#objects.size;
      this.#emit({ type: 'objects', count: this.#lastCount });
    }
    for (const [sequence, { kind, due }] of this.#pending) {
      if (now > due) {
        this.#pending.delete(sequence);
        this.#emit({ type: 'result', sequence, kind, result: -1 });
      }
    }
  }

  action(action) {
    if (this.#closed || !action || typeof action !== 'object') throw new LoginError('closed');
    if (action.kind === 'leave') {
      if (this.#phase === 'leaving') return {};
      if (this.#phase !== 'ready') {
        this.close('cancelled');
        return {};
      }
      // Use the same two server commands as protocol_driver64.cpp. Await
      // LogoutMessage instead of claiming success upon sending a UDP packet.
      this.#interactions?.reset();
      this.#dialogues?.reset();
      this.#phaseChange('leaving');
      if (this.#closed) return {};
      this.#peer.send(wire.sit(this.#actor.id, ++this.#sequence));
      this.#peer.send(wire.logout(this.#actor.id, ++this.#sequence));
      return {};
    }
    if (this.#phase !== 'ready') throw new LoginError('notReady');
    if (action.kind === 'menu' || action.kind === 'examine') {
      if (!this.#interactions) throw new LoginError('target');
      return this.#interactions.request(action);
    }
    if (dialogueActions.has(action.kind)) {
      if (!this.#dialogues) throw new LoginError('target');
      return this.#dialogues.action(action);
    }
    if (action.kind === 'world') return this.#world(action);
    if (action.kind === 'placementCheck' || action.kind === 'place') {
      if (!this.#placement) throw new LoginError('expired');
      if (action.kind === 'placementCheck') return this.#placement.check(action);
      if (this.#pending.size >= 12) throw new LoginError('busy');
      const sequence = ++this.#sequence;
      const { result, packet } = this.#placement.place(action, this.#actor.id, sequence);
      if (!packet) return { placed:false, result };
      this.#peer.send(packet);
      this.#placement = undefined;
      this.#pending.set(sequence, { kind:'command', due:performance.now() + 20000 });
      return { placed:true, sequence, result };
    }
    if (action.kind === 'cancelPlacement') {
      this.#placement = undefined;
      return {};
    }
    if (action.kind === 'itemMenu' || action.kind === 'itemSelect') {
      if (!this.#interactions) throw new LoginError('target');
      return this.#interactions.item(action);
    }
    if (action.kind === 'command') {
      if (this.#pending.size >= 12) throw new LoginError('busy');
      if (action.target != null && typeof action.target !== 'object') throw new LoginError('target');
      const sequence = ++this.#sequence;
      const target = action.target == null ? 0 : this.#view?.contact(action.target.id, action.target.life)?.id;
      if (action.target != null && !target) throw new LoginError('target');
      this.#peer.send(wire.commandLine(this.#actor.id, sequence, action.text, target ?? 0));
      this.#pending.set(sequence, { kind:'command', due:performance.now() + 20000 });
      return { sequence };
    }
    if (action.kind === 'move') {
      if (!this.#view) throw new LoginError('noScene');
      this.#view.move(action);
      return {};
    }
    const sequence = ++this.#sequence;
    if (action.kind === 'read') {
      if (!this.#letters.has(action.id)) throw new LoginError('letter');
      this.#peer.send(wire.readMail(sequence, action.id));
      return { sequence };
    }
    if (this.#pending.size >= 12) throw new LoginError('busy');
    const packet = wire.compose(this.#actor.id, sequence, action);
    this.#peer.send(packet);
    this.#pending.set(sequence, { kind: action.kind, due: performance.now() + 20000 });
    return { sequence };
  }

  close(reason = 'cancelled') {
    if (this.#closed) return;
    this.#closed = true;
    clearInterval(this.#timer);
    this.#scene = undefined;
    this.#view = undefined;
    this.#token?.fill?.(0);
    this.#peer?.close();
    this.#interactions?.reset();
    this.#dialogues?.reset();
    this.#pending.clear();
    this.#letters.clear();
    this.#end(reason);
  }
}
