import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createSocket } from 'node:dgram';
import { gateway } from '../server.js';
import { opcode } from '../lib/login.js';
import { LoginChannel, ReliableSender, UNACKNOWLEDGED_TIMEOUT_MS, confirmation, decode } from '../lib/udp.js';
import { first as guard, terminal, assets as fixtureAssets } from './fixtures/interactions/encounter.js';
import { World } from '../lib/world.js';
import { compose, parseWorld } from '../lib/world-messages.js';

const host = '127.0.0.1';
const actor = { name: 'Pilot Ray', id: '9007199254740993', galaxyId: 7 };
const cat = (...args) => Buffer.concat(args);
const le = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const short = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const id = n => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const str = s => cat(short(Buffer.byteLength(s)), Buffer.from(s));
const wide = s => cat(le(s.length), Buffer.from(s, 'utf16le'));
const msg = (name, ...fields) => cat(short(fields.length + 1), le(opcode(name)), ...fields);
const avatar = (name, game = '', galaxy = '') => cat(str(game), str(galaxy), str(name));
const permit = msg('ClientPermissionsMessage', Buffer.of(1), Buffer.of(1), Buffer.of(0), Buffer.of(1));
const scene = msg('CmdStartScene', Buffer.of(0), id(actor.id), str('terrain/sample.trn'), Buffer.alloc(12), le(0));
const ready = msg('CmdSceneReady');
const baseline = msg('SceneEndBaselines', id(actor.id));
const letter = header => msg('ChatPersistentMessageToClient', cat(str('Nova'), str('SWG'), str('Nebula'),
  le(42), Buffer.of(+header), wide(header ? '' : 'Meet at the terminal.'), wide('Dock 2'), wide(''),
  Buffer.of(header ? 78 : 82), le(1700000000)));
const controller = (code, ...payload) => cat(msg('ObjControllerMessage', le(0), le(code), id(actor.id), le(0)), ...payload);

test('messages use the current galaxy, a single recipient and the correct Unicode lengths', () => {
  const text = 'Héllo ☀🌌';
  assert.deepEqual(compose(actor.id, 4, { kind: 'tell', to: 'Nova', text }),
    msg('ChatInstantMessageToCharacter', avatar('Nova'), wide(text), wide(''), le(4)));
  assert.deepEqual(compose(actor.id, 5, { kind: 'mail', to: 'Nova', subject: 'Hi', text }),
    msg('ChatPersistentMessageToServer', wide(text), wide(''), le(5), wide('Hi'), avatar('Nova')));
  assert.deepEqual(compose(actor.id, 6, { kind: 'say', text }),
    cat(msg('ObjControllerMessage', le(0x23), le(278), id(actor.id), le(0)), le(6),
      le(opcode('spatialchatinternal')), id(0), wide('0 0 0 0 0 ' + text)));
  for (const to of ['Guild', 'CITIZENS', 'Nova,Dan', 'Other.Nova', '1', 'First Last']) {
    assert.throws(() => compose(actor.id, 1, { kind: 'mail', to, subject: 'Hi', text }), { code: 'recipient' });
  }
  for (const action of [{ kind: 'admin', text }, { kind: 'say', text: 'a'.repeat(257) },
    { kind: 'say', text: '\ud800' }, { kind: 'tell', text: '\0bad', to: 'Nova' },
    { kind: 'mail', subject: '', to: 'Nova', text }]) {
    assert.throws(() => compose(actor.id, 1, action), { code: 'invalidMessage' });
  }
});

test('reads player speech, room messages, acknowledgments and mail headers separately from bodies', () => {
  const speech = controller(244, id(1), id(0), wide('Hi!'), le(0), Buffer.alloc(7), wide(''), wide('Nova'));
  assert.deepEqual(parseWorld(speech, actor), {
    type: 'chat', kind: 'say', from: 'Nova', text: 'Hi!', self: false, private: false,
  });
  assert.equal(parseWorld(speech, { id: '1' }), undefined);
  assert.deepEqual(parseWorld(msg('ChatRoomMessage', avatar('Nova'), le(71), wide('Hello')), actor),
    { type: 'chat', kind: 'room', room: 71, from: 'Nova', text: 'Hello' });
  assert.deepEqual(parseWorld(controller(279, le(13), le(0), le(4)), actor),
    { type: 'result', kind: 'say', sequence: 13, result: 4 });
  assert.deepEqual(parseWorld(letter(true), actor), {
    type: 'letter', id: 42, header: true, unread: true, from: 'Nova', text: '', subject: 'Dock 2', time: 1700000000,
  });
  assert.equal(parseWorld(letter(false), actor).text, 'Meet at the terminal.');
  assert.throws(() => parseWorld(letter(false).subarray(0, -1), actor), { code: 'protocol' });
  assert.throws(() => parseWorld(scene, { id: '2' }), { code: 'character' });
});

test('long mail is fragmented within the negotiated MTU and retries only missing fragments', () => {
  const session = confirmation(Buffer.from('000212345678abcd0123020104000001f0', 'hex'), 0x12345678);
  const out = [], received = [];
  const sender = new ReliableSender(session, packet => out.push(packet));
  const receiver = new LoginChannel(bytes => sender.ack(bytes.readUInt16BE(2), bytes[1] === 21), m => received.push(m));
  const original = compose(actor.id, 3, { kind: 'mail', to: 'Nova', subject: 'Long', text: '⛵'.repeat(1800) });
  sender.write(original, 0);
  const count = out.length;
  assert.ok(count > 2 && out.every(b => b.length <= session.mtu));
  for (const packet of out.slice(1).reverse()) receiver.process(decode(packet, session));
  assert.equal(received.length, 0);
  sender.tick(401);
  assert.equal(out.length, count + 1);
  assert.deepEqual(out.at(-1), out[0]);
  receiver.process(decode(out[0], session));
  receiver.process(decode(out[0], session));
  sender.tick(30000);
  assert.deepEqual(received, [original]);
  sender.write(original, 31000);
  // NET-26: the native 90 s window, not 25 s.
  assert.equal(UNACKNOWLEDGED_TIMEOUT_MS, 90000);
  assert.doesNotThrow(() => sender.tick(31000 + 89000));
  assert.throws(() => sender.tick(31000 + 90001), { code: 'unacknowledged' });
});

function fakeWorld(t) {
  const events = [], packets = [], ended = [];
  const token = Buffer.from('secret');
  const world = new World({ character: actor, token }, event => events.push(event), reason => ended.push(reason));
  let peer;
  world.start({}, class {
    constructor(_, callbacks) { peer = callbacks; }
    send(bytes) { packets.push(bytes); }
    close() {}
  });
  t.after(() => world.close());
  peer.open();
  assert.ok(packets[0].includes('secret'));
  assert.deepEqual(token, Buffer.alloc(6));
  return { world, events, packets, ended, receive: peer.receive };
}

test('requires our own baselines and scene reply, matches pending responses and waits for logout', async t => {
  const { world, events, packets, ended, receive } = fakeWorld(t);
  receive(permit);
  assert.deepEqual(packets.at(-1), msg('SelectCharacter', id(actor.id)));
  receive(scene);
  receive(msg('SceneEndBaselines', id(2)));
  receive(ready);
  world.tick(performance.now() + 2000);
  assert.throws(() => world.action({ kind: 'say', text: 'too soon' }), { code: 'notReady' });
  receive(baseline);
  receive(msg('SceneCreateObjectByCrc', id(5), Buffer.alloc(28), le(100)));
  receive(msg('SceneCreateObjectByName', id(5), Buffer.alloc(28), str('sample.iff')));
  world.tick(performance.now() + 2000);
  assert.equal(events.at(-2).phase, 'ready');
  assert.equal(events.at(-1).count, 1);
  const { sequence } = world.action({ kind: 'tell', to: 'Nova', text: 'Hi!' });
  receive(msg('ChatOnSendPersistentMessage', le(0), le(sequence)));
  assert.equal(events.at(-1).type, 'objects');
  world.tick(performance.now() + 21000);
  assert.deepEqual(events.at(-1), { type: 'result', kind: 'tell', sequence, result: -1 });
  world.action({ kind: 'leave' });
  world.action({ kind: 'leave' });
  assert.equal(events.at(-1).phase, 'leaving');
  assert.deepEqual(packets.slice(-2).map(b => b.readUInt32LE(30)), ['sitserver', 'logoutserver'].map(opcode));
  assert.deepEqual(ended, []);
  receive(msg('LogoutMessage'));
  await Promise.resolve();
  assert.deepEqual(ended, ['loggedOut']);
  assert.throws(() => world.action({ kind: 'leave' }), { code: 'closed' });
});

test('cancel and timeouts never claim a confirmed logout', t => {
  const first = fakeWorld(t);
  first.world.action({ kind: 'leave' });
  assert.deepEqual(first.ended, ['cancelled']);
  const second = fakeWorld(t);
  for (const packet of [permit, scene, baseline]) second.receive(packet);
  second.world.tick(performance.now() + 46000);
  assert.deepEqual(second.ended, ['sceneTimeout']);
  const third = fakeWorld(t);
  for (const packet of [permit, scene, baseline, ready]) third.receive(packet);
  third.world.tick(performance.now() + 2000);
  third.world.action({ kind: 'leave' });
  third.world.tick(performance.now() + 66000);
  assert.deepEqual(third.ended, ['logoutTimeout']);
});

// Two isolated UDP services. All messages sent by this test stay on random
// loopback ports, including the mail request and simulated chat recipients.
async function service(t, address, handle) {
  const socket = createSocket('udp4');
  socket.bind(0, address);
  try {
    await once(socket, 'listening');
  } catch (error) {
    socket.close();
    // Some systems only provide the primary loopback address.
    if (error.code === 'EADDRNOTAVAIL' && address !== host) return service(t, host, handle);
    throw error;
  }
  t.after(() => socket.close());
  let seq = 0;
  const closed = Promise.withResolvers();
  socket.on('message', (wire, info) => {
    const send = bytes => socket.send(bytes, info.port, info.address);
    if (wire[1] === 1) {
      seq = 0;
      send(cat(Buffer.of(0, 2), wire.subarray(6, 10), Buffer.from('12345678000000000001f0', 'hex')));
    } else if (wire[1] === 9) {
      send(Buffer.of(0, 21, wire[2], wire[3]));
      handle(wire.subarray(4), packet => send(cat(Buffer.of(0, 9, 0, seq++), packet)));
    } else if (wire[1] === 5) closed.resolve();
  });
  return { address, port: socket.address().port, closed: closed.promise };
}

const scriptCommand=(code,values,...args)=>cat(Buffer.of(code),le(values.length),...values.map(wide),le(args.length),...args.map(str));
const stationPage=(update=false)=>{
  const commands=update ? [scriptCommand(3,['Pick one.'],'Prompt.lblPrompt','Text')] : [
    scriptCommand(3,['Services'],'bg.caption.lblTitle','Text'),
    scriptCommand(4,['0'],'List.dataList','Name'),
    scriptCommand(3,['Shuttle'],'List.dataList.0','Text'),
    scriptCommand(5,[],'',String.fromCharCode(10),'cancelCallback'),
    scriptCommand(5,[],'',String.fromCharCode(9),'selectCallback','List.lstList','SelectedRow','bg.caption.lblTitle','Text'),
  ];
  const range=Buffer.alloc(4);range.writeFloatLE(6);
  return msg(update?'SuiUpdatePageMessage':'SuiCreatePageMessage',
    cat(le(7),str('Script.listBox'),le(commands.length),...commands,id(terminal),Buffer.alloc(12),range));
};

for (const custom of [false, true]) test((custom ? 'Custom server' : 'Docker preset') +
  ' HTTP and UDP simulator exchange inventory, menus, Examine, NPC choices, terminal pages, chat, mail and logout', { timeout: 18000 }, async t => {
  const speaker=cat(short(9),le(0),str(''),le(0),str(''),wide(''),Buffer.alloc(12),short(0),le(0),le(0),le(8));
  let guardMenus=0;
  const packets = [];
  const serverIp = custom ? '127.0.0.2' : host;
  const game = await service(t, serverIp, (packet, send) => {
    packets.push(packet);
    switch (packet.readUInt32LE(2)) {
      case opcode('ClientIdMsg'): send(permit); break;
      case opcode('SelectCharacter'): send(scene); break;
      case opcode('CmdSceneReady'):
        send(msg('SceneCreateObjectByName',id(actor.id),Buffer.alloc(28),str('object/creature/player/shared_human_male.iff')));
        send(msg('BaselinesMessage',id(actor.id),Buffer.from('OERC'),Buffer.of(1),le(10),short(2),le(570),le(0)));
        send(baseline);
        send(msg('SceneCreateObjectByName',id(600),Buffer.alloc(28),str('object/tangible/inventory/shared_character_inventory.iff')));
        send(msg('UpdateContainmentMessage',id(600),id(actor.id),le(0)));
        send(msg('SceneEndBaselines',id(600)));
        send(msg('UpdateContainmentMessage',id(601),id(600),le(-1)));
        send(msg('SceneCreateObjectByName',id(601),Buffer.alloc(28),str('object/tangible/wearables/jacket/shared_jacket.iff')));
        send(msg('SceneEndBaselines',id(601)));
        send(msg('SceneCreateObjectByName',id(guard),Buffer.alloc(28),str('object/mobile/shared_guard.iff')));
        send(msg('BaselinesMessage',id(guard),Buffer.from('OERC'),Buffer.of(3),le(speaker.length),speaker));
        send(msg('SceneEndBaselines',id(guard)));
        send(msg('SceneCreateObjectByName',id(terminal),Buffer.alloc(28),str('object/tangible/terminal/shared_station.iff')));
        send(msg('SceneEndBaselines',id(terminal)));
        send(ready);
        break;
      case opcode('NewbieTutorialResponse'):
        send(msg('ChatInstantMessageToClient', avatar('Nova', 'SWG', 'Nebula'), wide('Hi!'), wide('')));
        send(letter(true));
        break;
      case opcode('ChatRequestPersistentMessage'): send(letter(false)); break;
      case opcode('ChatInstantMessageToCharacter'):
        send(msg('ChatOnSendInstantMessage', le(4), packet.subarray(-4)));
        break;
      case opcode('ChatPersistentMessageToServer'): {
        const seq = 14 + packet.readUInt32LE(6) * 2;
        send(msg('ChatOnSendPersistentMessage', le(0), packet.subarray(seq, seq + 4)));
        break;
      }
      case opcode('ObjectMenuSelectMessage::MESSAGE_TYPE'):
        assert.deepEqual(packet,msg('ObjectMenuSelectMessage::MESSAGE_TYPE',id(terminal),short(21)));
        send(stationPage());
        send(stationPage(true));
        break;
      case opcode('SuiEventNotification'):
        assert.deepEqual(packet,msg('SuiEventNotification',le(7),le(1),cat(le(2),le(2),wide('0'),wide('Services'))));
        send(msg('ChatInstantMessageToClient',avatar('Station'),wide('Shuttle selected'),wide('')));
        break;
      case opcode('ObjControllerMessage'):
        if (packet.readUInt32LE(10) === 326) {
          const object=String(packet.readBigInt64LE(26));
          assert.ok([guard,terminal].includes(object));
          const talk=object===guard && ++guardMenus===2;
          const defaults=object===guard ?
            cat(le(2),Buffer.of(1,0,26,0,1),wide(''),Buffer.of(2,0,7,0,1),wide('')) :
            cat(le(1),Buffer.of(1,0,7,0,1),wide(''));
          assert.deepEqual(packet.subarray(26,-1),cat(id(object),id(actor.id),defaults));
          send(controller(327,id(object),id(actor.id),le(2),Buffer.of(1,0,7,0,1),wide('Examine'),
            Buffer.of(2,0,talk?26:21,0,talk?1:3),wide(talk?'Converse':'Use'),packet.subarray(-1)));
          break;
        }
        if (packet.readUInt32LE(30) === opcode('npcconversationstart')) {
          assert.deepEqual(packet.subarray(34),cat(id(guard),wide('0 ')));
          send(controller(279,packet.subarray(26,30),le(0),le(0),le(0)));
          send(controller(221,id(guard),Buffer.of(0),str(''),le(0)));
          send(controller(223,wide('Where are you headed?')));
          send(controller(224,Buffer.of(2),wide('Port'),wide('Shuttle')));
          break;
        }
        if (packet.readUInt32LE(30) === opcode('npcconversationselect')) {
          assert.deepEqual(packet.subarray(34),cat(id(0),wide('1')));
          send(controller(223,wide('Go upstairs.')));
          send(controller(224,Buffer.of(1),wide('Thanks!')));
          break;
        }
        if (packet.readUInt32LE(30) === opcode('npcconversationstop')) {
          assert.deepEqual(packet.subarray(34),cat(id(0),wide('')));
          send(controller(222,id(guard),str(''),le(0),str(''),wide(''),wide('')));
          break;
        }
        if (packet.readUInt32LE(30) === opcode('getattributesbatch')) {
          assert.deepEqual(packet.subarray(34),cat(id(0),wide(guard+' -255 ')));
          send(msg('AttributeListMessage',id(guard),str(''),cat(le(1),str('assignment'),wide('Patrol')),le(12)));
          break;
        }
        if (packet.readUInt32LE(30) === opcode('logoutserver')) send(msg('LogoutMessage'));
        if (packet.readUInt32LE(30) === opcode('spatialchatinternal')) {
          send(controller(279, packet.subarray(26, 30), le(0), le(0)));
          send(controller(244, id(actor.id), id(0), wide('Greetings!'), le(0), Buffer.alloc(7), wide(''), wide('')));
        }
        break;
    }
  });
  const login = await service(t, game.address, (_, send) => {
    send(msg('LoginClientToken', cat(le(6), Buffer.from('opaque')), le(1), str('Pilot')));
    send(msg('LoginEnumCluster', cat(le(1), le(7), str('Nebula'), le(-8)), le(8)));
    send(msg('LoginClusterStatus', cat(le(1), le(7), str('example.invalid'), short(game.port), short(49153),
      le(-1), le(0), le(8), le(0), le(2), Buffer.of(0), le(100), le(10))));
    send(msg('EnumerateCharacterId', cat(le(1), wide(actor.name), le(0x060e51d5), id(actor.id), le(7), le(1))));
  });
  const server = gateway(custom ? undefined : { host, port: login.port, gamePort: game.port },
    { assets: fixtureAssets, requireAssets: () => fixtureAssets });
  server.listen(0, host);
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://' + host + ':' + server.address().port;
  const signal = AbortSignal.timeout(15000);
  const post = (path, data, key = '') => fetch(base + '/api/' + path, {
    method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', 'X-World-Session': key },
    body: JSON.stringify(data), signal,
  });
  const selection = { username: 'Pilot', id: actor.id, galaxyId: actor.galaxyId };
  if (custom) {
    selection.target = { host: login.address, port: login.port };
    assert.equal((await post('check', { server: selection.target })).status, 200);
    const roster = await post('login', { username: selection.username, server: selection.target });
    assert.equal(roster.status, 200);
    assert.equal((await roster.json()).characters[0].id, actor.id);
  }
  assert.equal((await post('enter', { ...selection, id: '89' })).status, 403);
  assert.equal(packets.length, 0);
  const response = await post('enter', selection);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /ndjson/);
  const key = response.headers.get('x-world-session');
  assert.ok(key && key !== 'opaque');
  const action = data => post('action', data, key);
  const stream = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let rows = '';
  async function next() {
    while (!rows.includes('\n')) {
      const { value, done } = await stream.read();
      assert.equal(done, false);
      rows += value;
    }
    const row = rows.slice(0, rows.indexOf('\n'));
    rows = rows.slice(row.length + 1);
    assert.doesNotMatch(row, /opaque|example\.invalid|"token":"|loginToken/);
    assert.ok(!row.includes(key));
    return JSON.parse(row);
  }
  assert.equal((await post('action', { kind: 'leave' }, 'wrong')).status, 403);
  assert.equal((await post('enter', selection)).status, 409);
  assert.equal((await action({ kind: 'say', text: 'too soon' })).status, 409);
  for (const phase of ['connecting', 'authorizing', 'selecting', 'loading', 'ready']) {
    assert.equal((await next()).phase, phase);
  }
  const view = await next();
  assert.equal(view.type, 'view');
  assert.equal(view.objects[0].name, 'Guard');
  assert.equal(view.inventory.items.length,1);
  assert.equal(view.inventory.items[0].parent,'bag');
  assert.equal(view.inventory.items[0].name,'Jacket');
  assert.equal(view.inventory.status.cash,0);
  assert.equal(view.inventory.status.bank,570);
  assert.ok(!view.objects.some(o=>o.id==='600' || o.id==='601'));
  const target = { id:guard, life:view.objects[0].life };
  assert.equal((await next()).type, 'objects');
  assert.deepEqual(await next(), { type: 'chat', kind: 'tell', from: 'Nova', text: 'Hi!' });
  assert.equal((await next()).unread, true);
  assert.ok(packets[0].includes('opaque'));
  assert.deepEqual(packets[1], msg('SelectCharacter', id(actor.id)));
  assert.equal(packets.length, 4); // no automatic mail requests
  assert.equal((await post('action',{kind:'menu',...target},'wrong')).status,403);
  assert.equal((await action({kind:'examine',...target,life:0})).status,409);
  assert.equal((await action({kind:'menu',...target,id:'0'})).status,409);
  for (const kind of ['equip','unequip','split','combine','moveItem','openContainer']) {
    assert.equal((await action({kind,id:'601'})).status,400);
  }
  assert.equal((await action({kind:'menuSelect',...target,type:21})).status,400);
  assert.equal(packets.length,4);
  const radial = await (await action({kind:'menu',...target})).json();
  assert.equal(radial.status,'live');
  assert.equal(radial.entries[0].action,'examine');
  assert.equal(radial.entries[1].notify,true);
  assert.equal(radial.entries[1].action,undefined);
  const details = await (await action({kind:'examine',...target,menu:radial.menu})).json();
  assert.deepEqual(details,{status:'live',rows:[['Assignment','Patrol']],revision:12});
  assert.equal(packets.length,6);
  const chatMenu=await (await action({kind:'menu',...target})).json();
  assert.equal(chatMenu.entries[1].action,'converse');
  const speak={kind:'converse',...target,menu:chatMenu.menu,item:2};
  assert.equal((await action({...speak,item:1})).status,409);
  assert.equal((await action(speak)).status,200);
  assert.equal((await next()).layout,'conversation');
  assert.equal((await next()).prompt,'Where are you headed?');
  const options=await next();
  assert.deepEqual(options.speaker,target);
  assert.deepEqual(options.choices,['Port','Shuttle']);
  const answer={kind:'respond',token:options.token,index:1};
  assert.equal((await action({...answer,index:7})).status,400);
  assert.equal((await action(answer)).status,200);
  assert.equal((await action(answer)).status,409);
  assert.equal((await next()).waiting,true);
  assert.equal((await next()).prompt,'Go upstairs.');
  const reply=await next();
  assert.deepEqual(reply.choices,['Thanks!']);
  assert.equal((await action({kind:'stopConversation',token:reply.token})).status,200);
  assert.equal((await next()).type,'windowClose');
  assert.equal((await action(speak)).status,409);
  const station={id:terminal,life:view.objects.find(o=>o.id===terminal).life};
  const menu=await (await action({kind:'menu',...station})).json();
  assert.equal(menu.entries[1].action,'use');
  assert.equal((await action({kind:'use',...station,menu:menu.menu,item:2})).status,200);
  const list=await next(), updated=await next();
  assert.equal(list.layout,'list');
  assert.deepEqual(updated.rows,['Shuttle']);
  assert.equal(updated.prompt,'Pick one.');
  assert.notEqual(updated.token,list.token);
  const select={kind:'pageEvent',token:updated.token,event:1,row:0};
  assert.equal((await action({...select,token:list.token})).status,409);
  assert.equal((await action({...select,row:1})).status,400);
  assert.equal((await action(select)).status,200);
  assert.equal((await next()).type,'windowClose');
  assert.equal((await next()).text,'Shuttle selected');
  assert.equal((await action(select)).status,409);
  assert.equal((await action({ kind: 'read', id: 999 })).status, 400);
  assert.equal((await action({ kind: 'command', name: 'test' })).status, 400);
  const read = await (await action({ kind: 'read', id: 42 })).json();
  assert.equal((await next()).text, 'Meet at the terminal.');
  assert.deepEqual(packets.at(-1), msg('ChatRequestPersistentMessage', le(read.sequence), le(42)));
  for (const [kind, result] of [['mail', 0], ['tell', 4], ['say', 0]]) {
    const reply = await action({ kind, to: 'Nova', subject: 'Dock 2', text: 'Greetings!' });
    const { sequence } = await reply.json();
    assert.deepEqual(await next(), { type: 'result', sequence, kind, result });
  }
  assert.deepEqual(await next(), { type: 'chat', kind: 'say', self: true, private: false, from: actor.name, text: 'Greetings!' });
  assert.equal((await action({ kind: 'leave' })).status, 200);
  assert.equal((await next()).phase, 'leaving');
  assert.deepEqual(await next(), { type: 'end', reason: 'loggedOut' });
  assert.equal((await stream.read()).done, true);
  await game.closed;
  assert.equal((await action({ kind: 'leave' })).status, 403);
});
