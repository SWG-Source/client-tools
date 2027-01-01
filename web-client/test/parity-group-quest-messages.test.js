import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError } from '../lib/login.js';
import {
  GROUP_QUEST_MESSAGE_NAMES,
  parseGroupQuestMessage,
  encodeRequestCategoriesMessage,
  parseRequestCategoriesMessage,
  parseRequestCategoriesResponseMessage,
  encodeCreateTicketMessage,
  parseCreateTicketMessage,
  parseCreateTicketResponseMessage,
  encodeCancelTicketMessage,
  parseCancelTicketMessage,
  parseCancelTicketResponseMessage,
  encodeAppendCommentMessage,
  parseAppendCommentMessage,
  parseAppendCommentResponseMessage,
  encodeGetTicketsMessage,
  parseGetTicketsMessage,
  parseGetTicketsResponseMessage,
  encodeGetCommentsMessage,
  parseGetCommentsMessage,
  parseGetCommentsResponseMessage,
  encodeNewTicketActivityMessage,
  parseNewTicketActivityMessage,
  parseNewTicketActivityResponseMessage,
  encodeSearchKnowledgeBaseMessage,
  parseSearchKnowledgeBaseMessage,
  parseSearchKnowledgeBaseResponseMessage,
  encodeGetArticleMessage,
  parseGetArticleMessage,
  parseGetArticleResponseMessage,
  SupportTicketModel,
} from '../lib/parity/group-quest-messages.js';

const cat = (...parts) => Buffer.concat(parts);
const u8 = (n) => Buffer.of(n & 0xff);
const u16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n >>> 0);
  return b;
};
const i16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeInt16LE(n);
  return b;
};
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};
const i32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeInt32LE(n | 0);
  return b;
};
const i64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(n));
  return b;
};
const text = (s) => {
  const bytes = Buffer.from(s, 'utf8');
  return bytes.length < 65535 ? cat(u16(bytes.length), bytes) : cat(u16(65535), u32(bytes.length), bytes);
};
const wide = (s) => cat(u32(s.length), Buffer.from(s, 'utf16le'));
const arr = (items) => cat(u32(items.length), ...items);
const msg = (name, ...fields) => cat(u16(fields.length + 1), u32(opcode(name)), ...fields);

function encodeCategory({ name, id, subCategories = [], isBugType = false, isServiceType = false }) {
  return cat(
    wide(name),
    i32(id),
    i32(subCategories.length),
    ...subCategories.map((sub) => (Buffer.isBuffer(sub) ? sub : encodeCategory(sub))),
    u8(isBugType ? 1 : 0),
    u8(isServiceType ? 1 : 0),
  );
}

function assertLoginError(fn, expectedCode, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === expectedCode,
    label,
  );
}

function makeAllValidPackets() {
  const reqCategories = Buffer.from(encodeRequestCategoriesMessage({ language: 'en' }));
  const respCategories = msg(
    'RequestCategoriesResponseMessage',
    i32(0),
    arr([
      encodeCategory({
        name: 'Gameplay',
        id: 1,
        isBugType: false,
        isServiceType: true,
        subCategories: [
          encodeCategory({ name: 'Stuck', id: 10, isBugType: false, isServiceType: true }),
          encodeCategory({ name: 'Crash', id: 11, isBugType: true, isServiceType: false }),
        ],
      }),
    ]),
  );

  const createReq = Buffer.from(
    encodeCreateTicketMessage({
      characterName: 'Luke',
      category: 1,
      subCategory: 10,
      details: 'Stuck inside rock',
      hiddenDetails: 'pos=10,20,30',
      harassingPlayerName: '',
      language: 'en',
      stationId: 4242,
      isBug: true,
    }),
  );
  const createResp = msg('CreateTicketResponseMessage', i32(0), u32(555));

  const cancelReq = Buffer.from(
    encodeCancelTicketMessage({ ticketId: 555, comment: 'Nevermind, fixed.', stationId: 4242 }),
  );
  const cancelResp = msg('CancelTicketResponseMessage', i32(0), u32(555));

  const appendReq = Buffer.from(
    encodeAppendCommentMessage({
      ticketId: 555,
      characterName: 'Luke',
      comment: 'Still seeing it after relog.',
      stationId: 4242,
    }),
  );
  const appendResp = msg('AppendCommentResponseMessage', i32(0), u32(555));

  const getTicketsReq = Buffer.from(encodeGetTicketsMessage({ start: 0, count: 25, stationId: 4242 }));
  const getTicketsResp = msg(
    'GetTicketsResponseMessage',
    i32(0),
    u32(2),
    arr([
      cat(u32(1), u32(10), text('Luke'), wide('Stuck'), text('en'), u32(555), i64('1700000100'), u8(0), u8(0)),
      cat(u32(1), u32(11), text('Han'), wide('Crash'), text('en'), u32(556), i64('1700000200'), u8(1), u8(1)),
    ]),
  );

  const getCommentsReq = Buffer.from(encodeGetCommentsMessage({ ticketId: 555 }));
  const getCommentsResp = msg(
    'GetCommentsResponseMessage',
    i32(0),
    arr([
      cat(u32(555), u32(2), u8(1), wide('We moved you to Mos Eisley.'), text('CSR_Obi')),
      cat(u32(555), u32(1), u8(0), wide('Help!'), text('Luke')),
    ]),
  );

  const activityReq = Buffer.from(encodeNewTicketActivityMessage({ stationId: 4242 }));
  const activityResp = msg('NewTicketActivityResponseMessage', u8(1), u32(3));

  const searchReq = Buffer.from(encodeSearchKnowledgeBaseMessage({ searchString: 'stuck', language: 'en' }));
  const searchResp = msg(
    'SearchKnowledgeBaseResponseMessage',
    i32(0),
    arr([
      cat(wide('How to unstick'), text('KB-100'), i16(92)),
      cat(wide('Edge match'), text('KB-200'), i16(-1)),
    ]),
  );

  const articleReq = Buffer.from(encodeGetArticleMessage({ id: 'KB-100', language: 'en' }));
  const articleResp = msg('GetArticleResponseMessage', i32(0), wide('Type /unstick or submit a ticket.'));

  return [
    ['RequestCategoriesMessage', reqCategories, parseRequestCategoriesMessage],
    ['RequestCategoriesResponseMessage', respCategories, parseRequestCategoriesResponseMessage],
    ['CreateTicketMessage', createReq, parseCreateTicketMessage],
    ['CreateTicketResponseMessage', createResp, parseCreateTicketResponseMessage],
    ['CancelTicketMessage', cancelReq, parseCancelTicketMessage],
    ['CancelTicketResponseMessage', cancelResp, parseCancelTicketResponseMessage],
    ['AppendCommentMessage', appendReq, parseAppendCommentMessage],
    ['AppendCommentResponseMessage', appendResp, parseAppendCommentResponseMessage],
    ['GetTicketsMessage', getTicketsReq, parseGetTicketsMessage],
    ['GetTicketsResponseMessage', getTicketsResp, parseGetTicketsResponseMessage],
    ['GetCommentsMessage', getCommentsReq, parseGetCommentsMessage],
    ['GetCommentsResponseMessage', getCommentsResp, parseGetCommentsResponseMessage],
    ['NewTicketActivityMessage', activityReq, parseNewTicketActivityMessage],
    ['NewTicketActivityResponseMessage', activityResp, parseNewTicketActivityResponseMessage],
    ['SearchKnowledgeBaseMessage', searchReq, parseSearchKnowledgeBaseMessage],
    ['SearchKnowledgeBaseResponseMessage', searchResp, parseSearchKnowledgeBaseResponseMessage],
    ['GetArticleMessage', articleReq, parseGetArticleMessage],
    ['GetArticleResponseMessage', articleResp, parseGetArticleResponseMessage],
  ];
}

test('GROUP_QUEST_MESSAGE_NAMES covers all 18 verified Customer Service messages', () => {
  assert.equal(GROUP_QUEST_MESSAGE_NAMES.length, 18);
  assert.equal(new Set(GROUP_QUEST_MESSAGE_NAMES).size, 18);
});

test('all 18 messages decode strictly and all 9 client encoders round-trip as pure Uint8Array', () => {
  const rawEncoded = encodeCreateTicketMessage({
    characterName: 'Leia',
    category: 2,
    subCategory: 3,
    details: 'Test',
    language: 'en',
  });
  assert.ok(rawEncoded instanceof Uint8Array);
  assert.equal(Buffer.isBuffer(rawEncoded), false);

  const cases = makeAllValidPackets();
  assert.equal(cases.length, 18);
  for (const [name, packet, parser] of cases) {
    const direct = parser(packet);
    const viaDispatch = parseGroupQuestMessage(packet);
    assert.deepEqual(viaDispatch, direct, `dispatch mismatch for ${name}`);
    assert.equal(direct.type, name);
  }

  const byName = Object.fromEntries(cases.map(([name, packet]) => [name, parseGroupQuestMessage(packet)]));

  assert.equal(byName.RequestCategoriesMessage.language, 'en');
  assert.equal(byName.RequestCategoriesResponseMessage.categories[0].subCategories[1].categoryId, 11);
  assert.equal(byName.RequestCategoriesResponseMessage.categories[0].subCategories[1].isBugType, true);

  assert.equal(byName.CreateTicketMessage.characterName, 'Luke');
  assert.equal(byName.CreateTicketMessage.isBug, true);
  assert.equal(byName.CreateTicketResponseMessage.ticketId, 555);

  assert.equal(byName.CancelTicketMessage.comment, 'Nevermind, fixed.');
  assert.equal(byName.AppendCommentMessage.ticketId, 555);
  assert.equal(byName.GetTicketsMessage.count, 25);

  assert.equal(byName.GetTicketsResponseMessage.tickets[0].modifiedDate, '1700000100');
  assert.equal(byName.GetTicketsResponseMessage.tickets[1].closed, true);

  assert.equal(byName.GetCommentsResponseMessage.comments[0].fromCsr, true);
  assert.equal(byName.NewTicketActivityResponseMessage.newActivity, true);
  assert.equal(byName.NewTicketActivityResponseMessage.ticketCount, 3);

  assert.equal(byName.SearchKnowledgeBaseResponseMessage.searchResults[0].matchPercent, 92);
  assert.equal(byName.SearchKnowledgeBaseResponseMessage.searchResults[1].matchPercent, -1);
  assert.equal(byName.GetArticleMessage.id, 'KB-100');
  assert.equal(byName.GetArticleResponseMessage.article, 'Type /unstick or submit a ticket.');
});

test('unknown opcode returns undefined', () => {
  assert.equal(parseGroupQuestMessage(msg('UnknownSupportMessage', u32(0))), undefined);
});

test('encoder validation rejects bad arguments with invalidMessage', () => {
  assertLoginError(() => encodeCreateTicketMessage({ characterName: 123, category: 1 }), 'invalidMessage', 'non-string name');
  assertLoginError(() => encodeCreateTicketMessage({ characterName: 'A', category: -1 }), 'invalidMessage', 'negative category');
  assertLoginError(() => encodeCreateTicketMessage({ characterName: 'A', category: 1, isBug: 1 }), 'invalidMessage', 'non-bool isBug');
  assertLoginError(() => encodeGetCommentsMessage({ ticketId: 0x100000000 }), 'invalidMessage', 'u32 overflow');
  assertLoginError(() => encodeGetArticleMessage({ id: null, language: 'en' }), 'invalidMessage', 'null id');
});

test('adversarial truncation on EVERY byte offset, trailing byte, and bad memberCount fail for all 18 messages', () => {
  for (const [name, packet, parser] of makeAllValidPackets()) {
    for (let len = 0; len < packet.length; len += 1) {
      const truncated = packet.subarray(0, len);
      assertLoginError(() => parser(truncated), 'protocol', `${name} truncated at ${len}`);
      assertLoginError(() => parseGroupQuestMessage(truncated), 'protocol', `${name} dispatch truncated at ${len}`);
    }
    assertLoginError(() => parser(cat(packet, u8(0))), 'protocol', `${name} trailing byte`);
    const badCount = Buffer.from(packet);
    badCount.writeUInt16LE(badCount.readUInt16LE(0) + 1, 0);
    assertLoginError(() => parser(badCount), 'protocol', `${name} bad memberCount`);
  }
});

test('adversarial category recursion depth, negative subCount, bad bools, huge counts, and fuzzing', () => {
  // Depth > 16 rejected
  let nested = { name: 'leaf', id: 99, subCategories: [] };
  for (let d = 0; d < 18; d += 1) {
    nested = { name: `d${d}`, id: d, subCategories: [nested] };
  }
  const deepPacket = msg('RequestCategoriesResponseMessage', i32(0), arr([encodeCategory(nested)]));
  assertLoginError(() => parseRequestCategoriesResponseMessage(deepPacket), 'protocol', 'depth overflow');

  // Negative subCount
  const negSub = msg(
    'RequestCategoriesResponseMessage',
    i32(0),
    arr([cat(wide('bad'), i32(1), i32(-1), u8(0), u8(0))]),
  );
  assertLoginError(() => parseRequestCategoriesResponseMessage(negSub), 'protocol', 'negative subCount');

  // Bad boolean byte
  assertLoginError(
    () => parseNewTicketActivityResponseMessage(msg('NewTicketActivityResponseMessage', u8(2), u32(1))),
    'protocol',
    'newActivity=2',
  );
  assertLoginError(
    () => parseGetCommentsResponseMessage(msg('GetCommentsResponseMessage', i32(0), arr([cat(u32(1), u32(1), u8(7), wide('x'), text('a'))]))),
    'protocol',
    'fromCsr=7',
  );

  // Huge count
  assertLoginError(
    () => parseGetTicketsResponseMessage(msg('GetTicketsResponseMessage', i32(0), u32(0), u32(0xffffffff))),
    'protocol',
    'huge tickets count',
  );

  // Non-byte inputs
  for (const bad of [null, undefined, 'x', 42, {}, []]) {
    assertLoginError(() => parseGroupQuestMessage(bad), 'protocol', `bad input ${typeof bad}`);
  }

  // Deterministic mutation fuzzing
  let seed = 0x2468ace1;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  const valid = makeAllValidPackets().map(([, pkt]) => pkt);
  for (let i = 0; i < 400; i += 1) {
    const mutated = Buffer.from(valid[next() % valid.length]);
    const flips = 1 + (next() % 4);
    for (let f = 0; f < flips; f += 1) {
      const idx = 6 + (next() % Math.max(1, mutated.length - 6));
      if (idx < mutated.length) mutated[idx] ^= next() & 0xff;
    }
    try {
      const res = parseGroupQuestMessage(mutated);
      assert.ok(res === undefined || typeof res.type === 'string');
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol');
    }
  }
});

test('SupportTicketModel tracks categories, tickets, comments, activity, KB search, and articles', () => {
  const model = new SupportTicketModel();

  model.applyPacket(
    msg(
      'RequestCategoriesResponseMessage',
      i32(0),
      arr([
        encodeCategory({
          name: 'Gameplay',
          id: 1,
          subCategories: [encodeCategory({ name: 'Stuck', id: 10, isServiceType: true })],
        }),
      ]),
    ),
  );
  assert.equal(model.findCategory(10).categoryName, 'Stuck');
  assert.equal(model.findCategory(999), undefined);

  // Defensive copy check
  const cats = model.getCategories();
  cats[0].categoryName = 'Mutated';
  assert.equal(model.getCategories()[0].categoryName, 'Gameplay');

  model.applyPacket(
    msg(
      'GetTicketsResponseMessage',
      i32(0),
      u32(2),
      arr([
        cat(u32(1), u32(10), text('Luke'), wide('Stuck'), text('en'), u32(100), i64('1000'), u8(0), u8(0)),
        cat(u32(1), u32(10), text('Han'), wide('Fixed'), text('en'), u32(101), i64('2000'), u8(1), u8(1)),
      ]),
    ),
  );
  assert.equal(model.getTotalNumTickets(), 2);
  assert.deepEqual(model.getTickets().map((t) => t.ticketId), [101, 100]);
  assert.deepEqual(model.getTickets({ includeClosed: false }).map((t) => t.ticketId), [100]);
  assert.deepEqual(model.getTickets({ unreadOnly: true }).map((t) => t.ticketId), [100]);

  // Cancel fails -> stays open; succeeds -> marked closed
  model.applyPacket(msg('CancelTicketResponseMessage', i32(5), u32(100)));
  assert.equal(model.getTicket(100).closed, false);
  model.applyPacket(msg('CancelTicketResponseMessage', i32(0), u32(100)));
  assert.equal(model.getTicket(100).closed, true);

  // Comments sorted by commentId ascending
  model.applyPacket(
    msg(
      'GetCommentsResponseMessage',
      i32(0),
      arr([
        cat(u32(100), u32(3), u8(1), wide('Done'), text('CSR')),
        cat(u32(100), u32(1), u8(0), wide('First'), text('Luke')),
      ]),
    ),
  );
  assert.deepEqual(model.getComments(100).map((c) => c.commentId), [1, 3]);

  // Activity badge
  model.applyPacket(msg('NewTicketActivityResponseMessage', u8(1), u32(4)));
  assert.deepEqual(model.getActivity(), { newActivity: true, ticketCount: 4 });

  // KB search sorted by matchPercent desc
  model.applyPacket(
    msg(
      'SearchKnowledgeBaseResponseMessage',
      i32(0),
      arr([
        cat(wide('Low'), text('KB-1'), i16(30)),
        cat(wide('High'), text('KB-2'), i16(95)),
      ]),
    ),
  );
  assert.deepEqual(model.getSearchResults().map((r) => r.id), ['KB-2', 'KB-1']);

  // Article set & cleared on error
  model.applyPacket(msg('GetArticleResponseMessage', i32(0), wide('Body')));
  assert.equal(model.getArticle(), 'Body');
  model.applyPacket(msg('GetArticleResponseMessage', i32(1), wide('')));
  assert.equal(model.getArticle(), null);

  // Snapshot & reset
  const snap = model.snapshot();
  assert.equal(snap.categoriesCount, 1);
  assert.equal(snap.ticketCount, 2);
  assert.equal(snap.openCount, 0);
  assert.equal(snap.unreadCount, 1);
  model.reset();
  assert.equal(model.getCategories().length, 0);
  assert.equal(model.getTickets().length, 0);
});
