// WhiteNGold game and chat archives. GameNetworkMessage includes the command
// itself in the member count. Controller payloads follow the fixed header.
import { readPool } from './status.js';
import { LoginError, NETWORK_VERSION, opcode, Reader } from './login.js';

const names = [
  'SuiCreatePageMessage', 'SuiUpdatePageMessage', 'SuiForceClosePage',
  'ClientPermissionsMessage', 'CmdStartScene', 'CmdSceneReady', 'SceneEndBaselines',
  'ErrorMessage', 'LogoutMessage', 'ObjControllerMessage', 'ChatSystemMessage',
  'ChatInstantMessageToClient', 'ChatOnSendInstantMessage', 'ChatOnSendPersistentMessage',
  'ChatPersistentMessageToClient', 'ChatRoomMessage', 'ClientIdMsg', 'SelectCharacter',
  'NewbieTutorialResponse', 'ChatInstantMessageToCharacter', 'ChatPersistentMessageToServer',
  'ChatRequestPersistentMessage', 'SceneCreateObjectByName', 'SceneCreateObjectByCrc', 'SceneDestroyObject',
  'UpdateContainmentMessage', 'BaselinesMessage', 'DeltasMessage', 'AttributeListMessage', 'UpdateTransformMessage', 'UpdateTransformWithParentMessage',
  'EnterStructurePlacementModeMessage', 'ServerTimeMessage', 'ServerWeatherMessage', 'ServerNowEpochTime',
];
const byOpcode = new Map(names.map(name => [opcode(name), name]));
const asBuffer = value => {
  if (Buffer.isBuffer(value)) {
    try { return Buffer.from(value.buffer, value.byteOffset, value.byteLength); }
    catch { throw new LoginError('protocol'); }
  }
  if (value instanceof Uint8Array) {
    try { return Buffer.from(value.buffer, value.byteOffset, value.byteLength); }
    catch { throw new LoginError('protocol'); }
  }
  throw new LoginError('protocol');
};
const cat = (...parts) => Buffer.concat(parts);
const u16 = n => {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new LoginError('invalidMessage');
  const b = Buffer.alloc(2); b.writeUInt16LE(n); return b;
};
const u32 = n => {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new LoginError('invalidMessage');
  const b = Buffer.alloc(4); b.writeUInt32LE(n); return b;
};
const float = n => {
  if (!Number.isFinite(n) || !Number.isFinite(Math.fround(n))) throw new LoginError('invalidMessage');
  const b = Buffer.alloc(4); b.writeFloatLE(n); return b;
};
const MAX_I64 = (1n << 63n) - 1n;
const utf8Fatal = new TextDecoder('utf-8', { fatal: true });
const isPositiveId = value => /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= MAX_I64;
const i32 = n => {
  if (!Number.isInteger(n) || n < -0x80000000 || n > 0x7fffffff) throw new LoginError('invalidMessage');
  const b = Buffer.alloc(4); b.writeInt32LE(n); return b;
};
const id = n => {
  let value;
  if (typeof n === 'bigint') value = n;
  else if (typeof n === 'number' && Number.isSafeInteger(n)) value = BigInt(n);
  else if (typeof n === 'string' && /^-?\d{1,20}$/.test(n)) value = BigInt(n);
  else throw new LoginError('invalidMessage');
  if (value < -(1n << 63n) || value > MAX_I64) throw new LoginError('invalidMessage');
  const b = Buffer.alloc(8); b.writeBigInt64LE(value); return b;
};
const text = s => {
  if (typeof s !== 'string') throw new LoginError('invalidMessage');
  const raw = Buffer.from(s);
  if (raw.length > 0xffff) throw new LoginError('invalidMessage');
  return cat(u16(raw.length), raw);
};
const wide = s => {
  if (typeof s !== 'string') throw new LoginError('invalidMessage');
  return cat(u32(s.length), Buffer.from(s, 'utf16le'));
};
const avatar = name => cat(text(''), text(''), text(name)); // default game and current galaxy
const idText = value => (typeof value === 'string' || typeof value === 'bigint' ||
  (typeof value === 'number' && Number.isSafeInteger(value))) ? String(value) : '';

function message(name, ...fields) {
  return cat(u16(fields.length + 1), u32(opcode(name)), ...fields);
}

export const authenticate = token => {
  const bytes = asBuffer(token);
  return message('ClientIdMsg', u32(0), cat(u32(bytes.length), bytes), text(NETWORK_VERSION));
};
export const select = character => message('SelectCharacter', id(character));
export const sceneReady = () => message('CmdSceneReady');
export const clientReady = () => message('NewbieTutorialResponse', text('clientReady'));

function command(character, sequence, name, params = '', target = 0) {
  // GameControllerMessageFlags: SEND | RELIABLE | DEST_AUTH_SERVER. Like
  // Crc::normalizeAndCalculate the server table is keyed by lower case names.
  return cat(message('ObjControllerMessage', u32(0x23), u32(278), id(character), u32(0)),
    u32(sequence), u32(opcode(name.toLowerCase())), id(target), wide(params));
}

// A typed command line, as ClientCommandQueue::enqueueCommand sends it. The
// server owns the command table, permissions, cooldowns and validation.
export function commandLine(character, sequence, line, target = 0) {
  if (typeof line !== 'string' || line.length > 1024 || /[\x00-\x1f\x7f]/.test(line) || !line.isWellFormed()) {
    throw new LoginError('invalidMessage');
  }
  const match = /^\/([a-z][a-z0-9_]{0,63})(?:\s+(.*))?$/is.exec(line.trim());
  if (!match) throw new LoginError('invalidMessage');
  if (target !== 0 && !isPositiveId(idText(target))) throw new LoginError('target');
  return command(character, sequence, match[1], match[2] ?? '', target);
}

// SwgCuiStructurePlacement::serverCreate. Position at the lot from the
// placement camera, rotation 0-3 in quarter turns.
export function placeStructure(character, sequence, deed, x, z, rotation) {
  const deedText = idText(deed);
  if (!isPositiveId(deedText) || ![x,z].every(Number.isFinite) ||
      ![0,1,2,3].includes(rotation)) throw new LoginError('invalidMessage');
  return command(character, sequence, 'placeStructure', deedText + ' ' + x.toFixed(2) + ' ' + z.toFixed(2) + ' ' + rotation);
}

export const sit = (character, sequence) => command(character, sequence, 'sitserver');
export const stand = (character, sequence) => command(character, sequence, 'stand');
export const logout = (character, sequence) => command(character, sequence, 'logoutserver');
export const readMail = (sequence, mailId) => message('ChatRequestPersistentMessage', u32(sequence), u32(mailId));

const control = (character, code) => message('ObjControllerMessage', u32(0x23), u32(code), id(character), u32(0));
export const teleportAck = (character, seq) => cat(control(character, 319), u32(seq));

// Client defaults are based on the tangible condition bits. The game server
// returns the actual menu. A menu selection uses the type, not the entry ID.
// Carried items ask for ITEM_USE (21) as the native default radial does; the
// item's script decides whether to keep it and flag it for notification.
export const menuRequest = (character, target, sequence, conversable = false, carried = false) => {
  if (!Number.isInteger(sequence) || sequence < 0 || sequence > 0xff) throw new LoginError('invalidMessage');
  const types = carried ? [21,7] : conversable ? [26,7] : [7];
  return cat(control(character, 326), id(target), id(character), u32(types.length),
    ...types.map((type,i) => cat(Buffer.of(i+1, 0), u16(type), Buffer.of(1), wide(''))), Buffer.of(sequence));
};

export function notifyMenu(target, type) {
  // Callers only pass a type the server returned with its notify flag.
  if (!Number.isInteger(type) || type < 1 || type > 65535) throw new LoginError('invalidMessage');
  return message('ObjectMenuSelectMessage::MESSAGE_TYPE', id(target), u16(type));
}

export const startConversation = (character, sequence, target) =>
  command(character, sequence, 'npcconversationstart', '0 ', target);
export const answerConversation = (character, sequence, index) => {
  if (!Number.isSafeInteger(index) || index < 0) throw new LoginError('invalidMessage');
  return command(character, sequence, 'npcconversationselect', String(index));
};
export const stopConversation = (character, sequence) => command(character, sequence, 'npcconversationstop');

export function pageResponse(page, index, values) {
  if (!Array.isArray(values) || values.length > 64 ||
      values.some(v => typeof v !== 'string' || v.length > 16384 || !v.isWellFormed())) {
    throw new LoginError('invalidMessage');
  }
  // AutoDeltaVector contains the number of elements and its baseline change
  // count. Native SuiEventNotification pushes the subscribed values in order.
  return message('SuiEventNotification', i32(page), u32(index),
    cat(u32(values.length), u32(values.length), ...values.map(wide)));
}

function pageData(r, update) {
  const page = r.int();
  try {
    if (r.packet.length > 256 * 1024) throw new Error();
    const template = r.text();
    if (template.length > 96) throw new Error();
    const commands = r.array(() => {
      const code = r.byte(), wide = r.array(()=>r.wide()), narrow = r.array(()=>r.text());
      if (wide.length > 4 || narrow.length > 67 || wide.some(s=>s.length>16384) ||
          narrow.some(s=>s.length>256)) throw new Error();
      return { code, wide, narrow };
    });
    const object = r.id(), location = [r.float(),r.float(),r.float()], range = r.float();
    if (r.pos !== r.packet.length) throw new Error();
    return {type:'page', page, update, template, commands, object, location, range};
  } catch { return {type:'page', page, update, unsupported:true}; }
}

export const attributeRequest = (character, target, sequence) =>
  command(character, sequence, 'getattributesbatch', id(target).readBigInt64LE().toString() + ' -255 ');

function menuResponse(r, actor) {
  const id = r.id();
  if (r.id() !== actor) return;
  const entries = r.array(() => ({
    item: r.byte(), parent: r.byte(), type: r.u16(), flags: r.byte(), label: r.wide(),
  }));
  const sequence = r.byte();
  if (r.pos === r.packet.length && entries.length <= 255) return { type: 'menu', id, entries, sequence };
}

function attributes(r) {
  const id = r.id();
  r.text(); // static item name
  const rows = r.array(() => [r.text(), r.wide()]);
  const revision = r.int();
  if (r.pos === r.packet.length) return { type: 'attributes', id, rows, revision };
}

export function movement(character, sequence, stamp, pose, speed) {
  if (!pose || typeof pose !== 'object' || !Array.isArray(pose.position) || pose.position.length !== 3 ||
      !pose.position.every(Number.isFinite) || !Number.isFinite(pose.yaw) || !Number.isFinite(speed)) {
    throw new LoginError('invalidMessage');
  }
  const { parent, position, yaw } = pose;
  const local = parent && parent !== '0';
  return cat(control(character, local ? 241 : 113), u32(stamp), u32(sequence),
    local ? id(parent) : Buffer.alloc(0), float(0), float(Math.sin(yaw / 2)), float(0), float(Math.cos(yaw / 2)),
    ...position.map(float), float(speed), float(0), Buffer.of(0));
}

// Shared object baseline 3 precedes a tangible's customization string.
// Read just this bounded field, ignoring unrelated object data.
export function customization(data) {
  try {
    const r=new Reader(data);
    if(r.u16()<5)return;
    r.take(4); // complexity
    r.text(); r.take(4); r.text(); // localized object name
    r.take(r.u32()*2); // custom name
    r.take(12); // volume, faction and PvP status
    return appearanceData(r) ?? undefined;
  } catch { return; }
}

function appearanceData(r) {
  try {
    const length=r.u16();
    if(!length)return;
    if(length>2048)return null;
    let raw=r.take(length);
    if(raw[0]===2){
      const decoded=utf8Fatal.decode(raw);
      const bytes=Buffer.allocUnsafe(decoded.length);
      for(let i=0;i<decoded.length;i++){
        const cp=decoded.charCodeAt(i);
        if(cp>0xff)return null;
        bytes[i]=cp;
      }
      raw=bytes;
    }
    if(raw[0]!==1 && raw[0]!==2)return null;
    const fields=[];
    for(let i=0;i<raw.length;i++){
      if(raw[i]!==255){fields.push(raw[i]);continue;}
      const code=raw[++i];
      if(code===3)break;
      if(code!==1 && code!==2)return null;
      fields.push(code===1?0:255);
    }
    if(!fields[1])return;
    let i=2;
    const values={};
    for(let n=0;n<fields[1];n++){
      const key=fields[i++];
      let value=fields[i++];
      if(key&128)value+=256*fields[i++];
      if(!Number.isFinite(value))return null;
      values[key&127]=value;
    }
    return values;
  } catch { return null; }
}

function stringId(r) {
  const table = r.text();
  r.u32(); // localized table index
  return { table, key:r.text() };
}

// Baselines contain consecutive fields. Deltas prefix each value with its
// field number. Never skip an unknown variable-sized field by guessing.
function details(r, delta) {
  const id = r.id(), kind = r.take(4).toString('ascii'), pack = r.byte();
  const cell = kind === 'TLCS';
  const creature=kind==='OERC';
  if (pack===1 && !creature) return;
  if (![1,3,6].includes(pack) || !['OERC','ONAT','TLCS'].includes(kind)) return;
  const data = r.take(r.u32());
  if (cell && !delta && pack === 3 && data.length >= 5) {
    return { type:'cell', id, index:data.readInt32LE(data.length - 4) };
  }
  const body = new Reader(data), fields = {};
  const count = body.u16();
  for (let i = 0; i < Math.min(count, 64); i++) {
    const field = delta ? body.u16() : i;
    if (pack === 1) {
      if (field===0) fields.bank=body.int();
      else if (field===1) fields.cash=body.int();
      else break; // Unmodified max attributes differ from the current limits.
    } else if (pack === 6) {
      if (field === 0) body.u32();
      else if (field === 1) fields.descriptionRef = stringId(body);
      else if (creature && field===8) fields.level=body.take(2).readInt16LE();
      else if (creature && [9,15,19,20].includes(field)) body.int();
      else if (creature && [10,11].includes(field)) body.text();
      else if (creature && [12,13,16,17].includes(field)) body.take(8);
      else if (creature && field===14) { body.take(8); body.text(); body.take(8); }
      else if (creature && field===18) body.byte();
      else if (creature && field===21) fields.attributes=readPool(body,delta);
      else if (creature && field===22) fields.maxAttributes=readPool(body,delta);
      else if (field === 2 && !cell) fields.inCombat = Boolean(body.byte());
      else if (field === 4 && !cell) body.u32();
      else if (!delta && !cell && [3,5,6,7].includes(field)) {
        // Passive reveal, access lists and the named effects map precede level.
        const size=body.u32();
        if (size>1024) break;
        body.u32();
        if (field===7) {
          for (let j=0;j<size;j++) { body.text(); body.text(); body.text(); body.take(16); }
        } else body.take(size*(field===6 ? 4 : 8));
      } else break;
    } else if (field === 0) body.u32();
    else if (field === 3) fields.volume=body.int();
    else if (field === 1) fields.nameRef = stringId(body);
    else if (field === 2) fields.customName = body.wide().slice(0, 256);
    else if (cell && field === 4) body.byte();
    else if (cell && field === 5) fields.index = body.int();
    else if (cell) break;
    else if (field === 4 || field === 5) body.u32();
    else if (field === 6) {
      const values = appearanceData(body);
      if (values === null) break;
      if (values !== undefined) fields.values = values;
    }
    else if (field === 7 && !delta) {
      const size = body.u32();
      body.take(4 + size * 4);
    } else if (field === 8) fields.conditions = body.u32();
    else if (field === 9) fields.count = body.int();
    else if (field === 10) fields.damage = body.int();
    else if (field === 11) fields.durability = body.int();
    else if (field === 12) fields.visible = Boolean(body.byte());
    else if (creature && field===13) fields.posture=body.byte();
    else if (creature && field===14) body.byte();
    else if (creature && field===15) body.take(8);
    else if (creature && (field===16 || field===17)) body.take(4);
    else if (creature && field===18) fields.states=body.take(8).readBigUInt64LE().toString();
    else break;
  }
  if (Object.keys(fields).length) return { type:'details', id, fields };
}

function transform(r) {
  const rotation = [r.float(), r.float(), r.float(), r.float()];
  const position = [r.float(), r.float(), r.float()];
  return { rotation, position };
}

function clean(value, max, multiline = false) {
  if (typeof value !== 'string' || !value.trim() || !value.isWellFormed() || value.length > max ||
      (multiline ? /[\x00-\x09\x0b-\x1f\x7f]/ : /[\x00-\x1f\x7f]/).test(value)) {
    throw new LoginError('invalidMessage');
  }
  return value.trim();
}

// Only three outgoing communication types. No arbitrary command names,
// target IDs, out-of-band data, multi-recipient destinations or attachments.
export function compose(character, sequence, action) {
  if (!action || typeof action !== 'object' || !['say', 'tell', 'mail'].includes(action.kind)) {
    throw new LoginError('invalidMessage');
  }
  const body = clean(action.text, action.kind === 'mail' ? 1800 : 256, action.kind === 'mail');
  if (action.kind === 'say') {
    return command(character, sequence, 'spatialchatinternal', '0 0 0 0 0 ' + body);
  }
  const to = clean(action.to, 40);
  if (!/^[a-z][a-z'-]*$/i.test(to) || (action.kind === 'mail' && /^(guild|citizens)$/i.test(to))) {
    throw new LoginError('recipient');
  }
  if (action.kind === 'tell') {
    return message('ChatInstantMessageToCharacter', avatar(to), wide(body), wide(''), u32(sequence));
  }
  return message('ChatPersistentMessageToServer', wide(body), wide(''), u32(sequence),
    wide(clean(action.subject, 80)), avatar(to));
}

function readAvatar(r) {
  r.text(); // game
  r.text(); // galaxy
  return r.text();
}

function controller(r, character) {
  r.u32(); // flags
  const code = r.u32();
  const target = r.id();
  r.take(4); // value
  if (code === 113 || code === 241) {
    r.u32();
    const sequence = r.u32();
    const parent = code === 241 ? r.id() : '0';
    return { type: 'transform', id: target, parent, sequence, ...transform(r) };
  }
  if (target !== character?.id) return;
  // Speech and response messages only identify the controlled player.
  // The reliable channel orders these between NPC start and stop messages.
  if (code >= 221 && code <= 224) {
    try {
      if (code === 221) return { type:'npcStart', id:r.id(), starter:r.byte(), name:r.text(), appearance:r.u32() };
      if (code === 222) return { type:'npcStop', id:r.id(), final:stringId(r), prose:r.wide(), response:r.wide() };
      if (code === 223) return { type:'npcText', value:r.wide() };
      return { type:'npcChoices', choices:Array.from({length:r.byte()},()=>r.wide()) };
    } catch { return {type:'npcInvalid'}; }
  }
  if (code === 327) {
    try { return menuResponse(r, character.id); } catch { return; }
  }
  if (code === 279) {
    const sequence = r.u32(), wait = r.float(), result = r.int();
    const detail = r.pos+4 <= r.packet.length ? r.int() : 0;
    return { type:'result', kind:'say', sequence, result, ...(wait ? {wait} : {}), ...(detail ? {detail} : {}) };
  }
  if (code !== 244) return;
  const source = r.id();
  r.id(); // speech target
  const body = r.wide();
  const flags = r.u32();
  r.take(7); // range, chat type, mood, language
  r.wide(); // localization payload
  const name = r.wide();
  return { type: 'chat', kind: 'say', from: source === character.id ? character.name : name || 'Nearby',
    text: body, self: source === character.id, private: Boolean(flags & 1) };
}

function mail(r) {
  const from = r.text();
  r.text();
  r.text();
  const id = r.u32();
  const header = Boolean(r.byte());
  const body = r.wide();
  const subject = r.wide();
  r.wide(); // attachments are outside the client
  const status = String.fromCharCode(r.byte());
  return { type: 'letter', from, id, header, text: header ? '' : body, subject,
    unread: header && ['N', 'U'].includes(status), time: r.u32() };
}

export function parseWorld(packet, character) {
  const r = new Reader(asBuffer(packet));
  r.u16();
  const name = byOpcode.get(r.u32());
  switch (name) {
    case 'ClientPermissionsMessage': return { type: 'permissions', allowed: Boolean(r.byte()) };
    case 'CmdStartScene': {
      r.byte(); // disableWorldSnapshot
      const actor = r.id();
      const scene = r.text();
      if (actor !== character?.id || !scene) throw new LoginError('character');
      const position = [r.float(), r.float(), r.float()];
      const yaw = r.float();
      // CmdStartScene trailing fields: templateName, int64 timeSeconds and
      // int32 serverEpoch. Older servers may end after the yaw.
      if (r.pos >= packet.length) return { type: 'scene', scene, position, yaw };
      const template = r.text();
      const timeSeconds = Number(r.take(8).readBigInt64LE());
      const serverEpoch = r.int();
      return { type: 'scene', scene, position, yaw, template, timeSeconds, serverEpoch };
    }
    case 'CmdSceneReady': return { type: 'serverReady' };
    // GroundScene: game time drives the environment cycle; weather is an
    // index into the planet's weather table with a world-space wind vector.
    case 'ServerTimeMessage': return { type: 'serverTime', timeSeconds: Number(r.take(8).readBigInt64LE()) };
    case 'ServerWeatherMessage': return { type: 'weather', index: r.int(), wind: [r.float(), r.float(), r.float()] };
    // GameNetwork: GenericValueTypeMessage<int32>, the server's epoch now.
    case 'ServerNowEpochTime': return { type: 'serverEpoch', epoch: r.int() };
    case 'EnterStructurePlacementModeMessage': {
      const deed = r.id(), template = r.text();
      if (/^object\/[\w/.-]+\.iff$/.test(template) && !template.includes('..')) return { type:'placement', deed, template };
      return;
    }
    case 'SuiForceClosePage': return { type:'pageClose', page:r.int() };
    case 'SuiCreatePageMessage':
    case 'SuiUpdatePageMessage':
      try { return pageData(r, name === 'SuiUpdatePageMessage'); } catch { return; }
    case 'AttributeListMessage':
      try { return attributes(r); } catch { return; }
    case 'SceneEndBaselines': return { type: 'baselines', id: r.id() };
    case 'LogoutMessage': return { type: 'logout' };
    case 'ErrorMessage': throw new LoginError('gameRejected');
    case 'ChatSystemMessage': {
      r.byte();
      const body = r.wide();
      if (body) return { type: 'chat', kind: 'system', from: 'System', text: body };
      break;
    }
    case 'ChatInstantMessageToClient':
      return { type: 'chat', kind: 'tell', from: readAvatar(r), text: r.wide() };
    case 'ChatRoomMessage':
      return { type: 'chat', kind: 'room', from: readAvatar(r), room: r.u32(), text: r.wide() };
    case 'ChatOnSendInstantMessage':
    case 'ChatOnSendPersistentMessage':
      return { type: 'result', kind: name === 'ChatOnSendInstantMessage' ? 'tell' : 'mail',
        result: r.u32(), sequence: r.u32() };
    case 'ChatPersistentMessageToClient': return mail(r);
    case 'ObjControllerMessage': return controller(r, character);
    case 'SceneCreateObjectByName':
    case 'SceneCreateObjectByCrc': return { type: 'object', id: r.id(), present: true,
      ...transform(r), template: name.endsWith('Crc') ? r.u32() : r.text() };
    case 'SceneDestroyObject': return { type: 'object', id: r.id(), present: false };
    case 'UpdateContainmentMessage': {
      const event={type:'parent',id:r.id(),parent:r.id()};
      if (packet.length-r.pos>=4) event.arrangement=r.int();
      return event;
    }
    case 'BaselinesMessage':
    case 'DeltasMessage':
      try { return details(r, name === 'DeltasMessage'); } catch { return; }
    case 'UpdateTransformWithParentMessage':
    case 'UpdateTransformMessage': {
      const local = name === 'UpdateTransformWithParentMessage';
      const parent = local ? r.id() : '0';
      const id = r.id();
      const position = [0, 1, 2].map(() => r.take(2).readInt16LE() / (local ? 8 : 4));
      const sequence = r.u32();
      const speed = r.take(1).readInt8();
      const yaw = r.take(1).readInt8() / 16;
      return { type: 'motion', id, parent, position, sequence, speed,
        rotation: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)] };
    }
  }
}
