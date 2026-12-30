import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SUI_COMMAND_TYPES,
  MAX_SANE_COORDINATE,
  SuiPageState,
  SuiPageRegistry,
  isWithinRange,
} from '../lib/parity/sui-page-model.js';
import {
  encodeSuiCreatePageMessage,
  parseSuiCreatePageMessage,
  encodeSuiUpdatePageMessage,
  parseSuiUpdatePageMessage,
  encodeSuiForceClosePage,
  parseSuiForceClosePage,
  encodeSuiEventNotification,
  parseSuiEventNotification,
} from '../lib/parity/core-world-messages.js';

function createMsg(pageData) {
  return parseSuiCreatePageMessage(encodeSuiCreatePageMessage(pageData));
}

function updateMsg(pageData) {
  return parseSuiUpdatePageMessage(encodeSuiUpdatePageMessage(pageData));
}

function closeMsg(pageId) {
  return parseSuiForceClosePage(encodeSuiForceClosePage(pageId));
}

test('SUI command interpreter executes all 9 SuiCommand::Type opcodes end-to-end with core-world-messages', () => {
  const registry = new SuiPageRegistry();
  const create = createMsg({
    pageId: 101,
    pageName: 'Script.listBox',
    commands: [
      { type: SUI_COMMAND_TYPES.SCT_none, parametersWide: [], parametersNarrow: [] },
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersWide: ['Terminal Menu'], parametersNarrow: ['bg.caption.lblTitle', 'Text'] },
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersWide: ['false'], parametersNarrow: ['this', 'autosave'] },
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersWide: ['sound/ui_open.snd'], parametersNarrow: ['Script.listBox', 'sound'] },
      { type: SUI_COMMAND_TYPES.SCT_addChildWidget, parametersWide: [], parametersNarrow: ['comp', 'Text', 'lblStatus'] },
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersWide: ['Ready'], parametersNarrow: ['comp.lblStatus', 'Text'] },
      { type: SUI_COMMAND_TYPES.SCT_addDataItem, parametersWide: ['Item One'], parametersNarrow: ['List.dataList', 'row0'] },
      { type: SUI_COMMAND_TYPES.SCT_addDataItem, parametersWide: ['Item Two'], parametersNarrow: ['List.dataList', 'row1'] },
      { type: SUI_COMMAND_TYPES.SCT_addDataSourceContainer, parametersWide: ['Container A'], parametersNarrow: ['Tree.data', 'c0'] },
      { type: SUI_COMMAND_TYPES.SCT_addDataSource, parametersWide: ['Source A'], parametersNarrow: ['Tree.data', 's0'] },
      { type: SUI_COMMAND_TYPES.SCT_subscribeToEvent, parametersWide: [], parametersNarrow: ['btnOk', '\x09', 'handleOk', 'List.lstList', 'SelectedRow', 'comp.lblStatus', 'Text'] },
      { type: SUI_COMMAND_TYPES.SCT_subscribeToEvent, parametersWide: [], parametersNarrow: ['btnCancel', '\x0a', 'handleCancel'] },
    ],
    associatedObjectId: '50001',
    associatedLocation: { x: 10, y: 0, z: 20 },
    maxRangeFromObject: 32,
  });

  const res = registry.apply(create, { nowMs: 1000 });
  assert.deepEqual(res, { applied: true, type: 'SuiCreatePageMessage', pageId: 101 });

  const page = registry.getPage(101);
  const snap = page.snapshot();
  assert.equal(snap.title, 'Terminal Menu');
  assert.equal(snap.autosave, false);
  assert.equal(snap.sound, 'sound/ui_open.snd');
  assert.equal(page.getProperty('comp.lblStatus', 'TEXT'), 'Ready');
  assert.equal(snap.subscriptions.length, 2);

  // Build event response and round-trip through encodeSuiEventNotification!
  const response = page.buildEventResponse(0, (widget, prop) => {
    if (widget === 'List.lstList' && prop === 'SelectedRow') return '1';
    return page.getProperty(widget, prop);
  });
  assert.deepEqual(response, {
    pageId: 101,
    subscribedEventIndex: 0,
    subscribedProperties: ['1', 'Ready'],
    values: ['1', 'Ready'],
  });
  const wireNotify = parseSuiEventNotification(encodeSuiEventNotification(response));
  assert.deepEqual(wireNotify.subscribedProperties, ['1', 'Ready']);

  // Update skips SCT_subscribeToEvent (CuiDataDrivenPage.cpp:379-380), clears data items & container, updates property.
  registry.apply(updateMsg({
    pageId: 101,
    pageName: 'Script.listBox',
    commands: [
      { type: SUI_COMMAND_TYPES.SCT_clearDataSource, parametersWide: [], parametersNarrow: ['List.dataList'] },
      { type: SUI_COMMAND_TYPES.SCT_clearDataSourceContainer, parametersWide: [], parametersNarrow: ['Tree.data'] },
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersWide: ['Updated'], parametersNarrow: ['comp.lblStatus', 'Text'] },
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersWide: [''], parametersNarrow: ['this', 'sound'] },
      { type: SUI_COMMAND_TYPES.SCT_subscribeToEvent, parametersWide: [], parametersNarrow: ['btnNew', '\x09', 'ignored'] },
    ],
    associatedObjectId: '50001',
    associatedLocation: { x: 10, y: 0, z: 20 },
    maxRangeFromObject: 32,
  }), { nowMs: 2000 });

  const after = page.snapshot();
  assert.equal(after.subscriptions.length, 2); // update did NOT add subscription
  assert.equal(after.sound, null);
  assert.equal(page.getProperty('comp.lblStatus', 'text'), 'Updated');
  const listWidget = after.widgets.find((w) => w.path === 'List.dataList');
  const treeWidget = after.widgets.find((w) => w.path === 'Tree.data');
  assert.equal(listWidget.dataItems.length, 0);
  assert.equal(treeWidget.dataSourceContainers.length, 0);
  assert.equal(treeWidget.dataSources.length, 1); // SCT_clearDataSourceContainer only clears containers

  // Force close removes page cleanly.
  assert.deepEqual(registry.apply(closeMsg(101)), {
    applied: true,
    type: 'SuiForceClosePage',
    pageId: 101,
    closed: true,
  });
  assert.equal(registry.getPage(101), null);
});

test('prototype pollution attempts via widget, property, and dataSource names are completely inert', () => {
  const page = new SuiPageState({
    pageId: 7,
    pageName: '__proto__',
    commands: [
      { type: SUI_COMMAND_TYPES.SCT_addChildWidget, parametersWide: [], parametersNarrow: ['__proto__', 'Text', 'constructor'] },
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersWide: ['polluted'], parametersNarrow: ['__proto__', 'polluted'] },
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersWide: ['evil'], parametersNarrow: ['constructor', 'prototype'] },
      { type: SUI_COMMAND_TYPES.SCT_addDataItem, parametersWide: ['v'], parametersNarrow: ['__proto__', 'toString'] },
    ],
    associatedObjectId: '0',
    associatedLocation: { x: MAX_SANE_COORDINATE, y: MAX_SANE_COORDINATE, z: MAX_SANE_COORDINATE },
    maxRangeFromObject: 0,
  });

  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(page.getProperty('__proto__', 'polluted'), 'polluted');
  assert.equal(page.getProperty('constructor', 'prototype'), 'evil');

  const snap = page.snapshot();
  const protoWidget = snap.widgets.find((w) => w.path === '__proto__');
  assert.ok(protoWidget);
  // Mutating snapshot must not affect internal state.
  protoWidget.properties[0].value = 'tampered';
  assert.equal(page.getProperty('__proto__', 'polluted'), 'polluted');
});

test('bounds, out-of-range subscription errors, and TTL cleanup are enforced', () => {
  const registry = new SuiPageRegistry({
    maxPages: 2,
    maxWidgets: 2,
    maxPropertiesPerWidget: 1,
    maxDataItemsPerSource: 2,
    maxDataSources: 1,
    maxSubscriptions: 1,
    maxCommandsPerPage: 20,
    pageTtlMs: 5000,
  });

  registry.apply(createMsg({
    pageId: 1,
    pageName: 'p1',
    commands: [
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersWide: ['v1'], parametersNarrow: ['w1', 'a'] },
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersWide: ['v2'], parametersNarrow: ['w1', 'b'] }, // hits property_limit
      { type: SUI_COMMAND_TYPES.SCT_addDataItem, parametersWide: ['1'], parametersNarrow: ['w1', 'i1'] },
      { type: SUI_COMMAND_TYPES.SCT_addDataItem, parametersWide: ['2'], parametersNarrow: ['w1', 'i2'] },
      { type: SUI_COMMAND_TYPES.SCT_addDataItem, parametersWide: ['3'], parametersNarrow: ['w1', 'i3'] }, // hits data_item_limit
      { type: SUI_COMMAND_TYPES.SCT_addDataSource, parametersWide: ['1'], parametersNarrow: ['w1', 'ds1'] },
      { type: SUI_COMMAND_TYPES.SCT_addDataSource, parametersWide: ['2'], parametersNarrow: ['w1', 'ds2'] }, // hits data_source_limit
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersWide: ['x'], parametersNarrow: ['w2', 'a'] },
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersWide: ['x'], parametersNarrow: ['w3', 'a'] }, // hits widget_limit
      { type: SUI_COMMAND_TYPES.SCT_subscribeToEvent, parametersWide: [], parametersNarrow: ['w1', '\x09', 'cb1'] },
      { type: SUI_COMMAND_TYPES.SCT_subscribeToEvent, parametersWide: [], parametersNarrow: ['w1', '\x0a', 'cb2'] }, // hits subscription_limit
    ],
  }), { nowMs: 100 });

  const p1 = registry.getPage(1);
  const s1 = p1.snapshot();
  assert.equal(s1.widgets.length, 2);
  assert.equal(s1.widgets[0].properties.length, 1);
  assert.equal(s1.widgets[0].dataItems.length, 2);
  assert.equal(s1.widgets[0].dataSources.length, 1);
  assert.equal(s1.subscriptions.length, 1);
  assert.ok(s1.warnings.some((w) => w.code === 'property_limit'));
  assert.ok(s1.warnings.some((w) => w.code === 'data_item_limit'));
  assert.ok(s1.warnings.some((w) => w.code === 'data_source_limit'));
  assert.ok(s1.warnings.some((w) => w.code === 'widget_limit'));
  assert.ok(s1.warnings.some((w) => w.code === 'subscription_limit'));
  assert.throws(() => p1.buildEventResponse(-1), RangeError);
  assert.throws(() => p1.buildEventResponse(1), RangeError);

  // maxPages eviction (1 evicted when adding 3).
  registry.apply(createMsg({ pageId: 2, pageName: 'p2', commands: [] }), { nowMs: 1000 });
  registry.apply(createMsg({ pageId: 3, pageName: 'p3', commands: [] }), { nowMs: 7000 });
  assert.equal(registry.size, 2);
  assert.equal(registry.getPage(1), null);

  // TTL expires page 2 (age 6000 >= 5000), keeps page 3 (age 0).
  assert.equal(registry.pruneExpired(7000), 1);
  assert.equal(registry.getPage(2), null);
  assert.notEqual(registry.getPage(3), null);
});

test('isWithinRange matches CuiMediator semantics for object, radius, lost object, location, and infinite range', () => {
  // Infinite range (<= 0)
  assert.equal(isWithinRange({ x: 9999, y: 0, z: 0 }, { maxRangeFromObject: 0 }), true);
  assert.equal(isWithinRange({ x: 9999, y: 0, z: 0 }, { maxRangeFromObject: -1 }), true);

  // Object range with appearance sphere radius (strict <)
  const objPage = { associatedObjectId: '123', associatedLocation: { x: 0, y: 0, z: 0 }, maxRangeFromObject: 10 };
  assert.equal(isWithinRange({ x: 9.9, y: 0, z: 0 }, objPage, { objectPosition: { x: 0, y: 0, z: 0 } }), true);
  assert.equal(isWithinRange({ x: 10, y: 0, z: 0 }, objPage, { objectPosition: { x: 0, y: 0, z: 0 } }), false);
  assert.equal(isWithinRange({ x: 12, y: 0, z: 0 }, objPage, { objectPosition: { x: 0, y: 0, z: 0 }, appearanceRadius: 3 }), true);
  assert.equal(isWithinRange({ x: 0, y: 0, z: 0 }, objPage, { objectPosition: null }), false); // sui_obj_lost

  // Location range (no valid objectId)
  const locPage = { associatedObjectId: '0', associatedLocation: { x: 100, y: 0, z: 0 }, maxRangeFromObject: 20 };
  assert.equal(isWithinRange({ x: 119.5, y: 0, z: 0 }, locPage), true);
  assert.equal(isWithinRange({ x: 120, y: 0, z: 0 }, locPage), false);

  // Unset Vector::maxXYZ location (>= MAX_SANE_COORDINATE)
  const unsetPage = {
    associatedObjectId: '0',
    associatedLocation: { x: MAX_SANE_COORDINATE + 1, y: MAX_SANE_COORDINATE + 1, z: MAX_SANE_COORDINATE + 1 },
    maxRangeFromObject: 10,
  };
  assert.equal(isWithinRange({ x: 0, y: 0, z: 0 }, unsetPage), true);
});

test('SuiPageState handles non-string narrow[1] in SCT_subscribeToEvent without throwing', () => {
  const page = new SuiPageState({
    pageId: 99,
    pageName: 'SafeSub',
    commands: [
      {
        type: SUI_COMMAND_TYPES.SCT_subscribeToEvent,
        parametersNarrow: ['btn', null, 'onClick'],
        parametersWide: [],
      },
    ],
  });
  const snap = page.snapshot();
  assert.equal(snap.subscriptions.length, 1);
  assert.equal(snap.subscriptions[0].eventType, 0);
  assert.ok(snap.warnings.some((w) => w.code === 'bad_subscribe_event_type'));
});
