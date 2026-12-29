// Pure, prototype-safe SUI command interpreter and page registry matching C++
// SuiCommand.h/.cpp, SuiPageData.h/.cpp, CuiDataDrivenPage.cpp, and CuiMediator.cpp.
// Zero dependencies — browser/Node-safe ESM (no DOM or Node-only APIs).

// Exact enum names and values from sharedGame/src/shared/sui/SuiCommand.h:28-39.
// Note: 5 is SCT_subscribeToEvent and 8 is SCT_addDataSource.
export const SUI_COMMAND_TYPES = Object.freeze({
  SCT_none: 0,
  SCT_clearDataSource: 1,
  SCT_addChildWidget: 2,
  SCT_setProperty: 3,
  SCT_addDataItem: 4,
  SCT_subscribeToEvent: 5,
  SCT_addDataSourceContainer: 6,
  SCT_clearDataSourceContainer: 7,
  SCT_addDataSource: 8,
});

// CuiMediator.cpp:60: coordinates >= 100000 indicate unset Vector::maxXYZ location.
export const MAX_SANE_COORDINATE = 100000.0;

const DEFAULT_LIMITS = Object.freeze({
  maxPages: 64,
  maxWidgets: 256,
  maxPropertiesPerWidget: 64,
  maxDataItemsPerSource: 512,
  maxDataSources: 128,
  maxSubscriptions: 64,
  maxCommandsPerPage: 1024,
  maxWarnings: 64,
});

function validatePositiveInt(value, fallback, name) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer`);
  }
  return value;
}

function safeString(value) {
  if (typeof value === 'string') return value;
  try {
    return String(value);
  } catch {
    return '';
  }
}

function asOptions(options) {
  return options && typeof options === 'object' ? options : {};
}

function validateLimits(input) {
  const opts = asOptions(input);
  const maxPages = validatePositiveInt(opts.maxPages, DEFAULT_LIMITS.maxPages, 'maxPages');
  const maxWidgets = validatePositiveInt(opts.maxWidgets, DEFAULT_LIMITS.maxWidgets, 'maxWidgets');
  const maxPropertiesPerWidget = validatePositiveInt(
    opts.maxPropertiesPerWidget,
    DEFAULT_LIMITS.maxPropertiesPerWidget,
    'maxPropertiesPerWidget',
  );
  const maxDataItemsPerSource = validatePositiveInt(
    opts.maxDataItemsPerSource,
    DEFAULT_LIMITS.maxDataItemsPerSource,
    'maxDataItemsPerSource',
  );
  const maxDataSources = validatePositiveInt(opts.maxDataSources, DEFAULT_LIMITS.maxDataSources, 'maxDataSources');
  const maxSubscriptions = validatePositiveInt(opts.maxSubscriptions, DEFAULT_LIMITS.maxSubscriptions, 'maxSubscriptions');
  const maxCommandsPerPage = validatePositiveInt(opts.maxCommandsPerPage, DEFAULT_LIMITS.maxCommandsPerPage, 'maxCommandsPerPage');
  const maxWarnings = validatePositiveInt(opts.maxWarnings, DEFAULT_LIMITS.maxWarnings, 'maxWarnings');
  const pageTtlMs = opts.pageTtlMs ?? null;
  if (pageTtlMs !== null && (typeof pageTtlMs !== 'number' || !Number.isFinite(pageTtlMs) || pageTtlMs <= 0)) {
    throw new RangeError('pageTtlMs must be a positive finite number or null');
  }
  return {
    maxPages,
    maxWidgets,
    maxPropertiesPerWidget,
    maxDataItemsPerSource,
    maxDataSources,
    maxSubscriptions,
    maxCommandsPerPage,
    maxWarnings,
    pageTtlMs,
  };
}

function cloneVec(vec) {
  if (!vec || typeof vec !== 'object') return { x: 0, y: 0, z: 0 };
  return {
    x: Number.isFinite(vec.x) ? vec.x : 0,
    y: Number.isFinite(vec.y) ? vec.y : 0,
    z: Number.isFinite(vec.z) ? vec.z : 0,
  };
}

function hasValidObjectId(id) {
  return typeof id === 'string' && id.length > 0 && id !== '0';
}

function isValidCoord(v) {
  return (
    v &&
    typeof v === 'object' &&
    Number.isFinite(v.x) &&
    Number.isFinite(v.y) &&
    Number.isFinite(v.z)
  );
}

function isLocationSet(loc) {
  return (
    isValidCoord(loc) &&
    Math.abs(loc.x) < MAX_SANE_COORDINATE &&
    Math.abs(loc.y) < MAX_SANE_COORDINATE &&
    Math.abs(loc.z) < MAX_SANE_COORDINATE
  );
}

function distance3(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.hypot(dx, dy, dz);
}

// Range check matching CuiMediator.cpp:761-794:
// - maxRangeFromObject <= 0 => infinite range (true)
// - valid associatedObjectId with objectPosition supplied => dist - radius < maxRange
// - valid associatedObjectId with objectPosition === null => lost object (false)
// - otherwise if associatedLocation is set (< MAX_SANE_COORDINATE) => dist < maxRange
export function isWithinRange(playerPos, page, options = {}) {
  const opts = asOptions(options);
  const source = page && typeof page.snapshot === 'function' ? page.snapshot() : page;
  if (!source || typeof source !== 'object') return false;
  const maxRange = source.maxRangeFromObject;
  if (typeof maxRange !== 'number' || !Number.isFinite(maxRange) || maxRange <= 0) {
    return true;
  }
  if (!isValidCoord(playerPos)) return false;

  if (hasValidObjectId(source.associatedObjectId)) {
    if (opts.objectPosition === null) return false;
    if (opts.objectPosition !== undefined) {
      if (!isValidCoord(opts.objectPosition)) return false;
      const radius = Number.isFinite(opts.appearanceRadius) && opts.appearanceRadius > 0
        ? opts.appearanceRadius
        : 0;
      return (distance3(opts.objectPosition, playerPos) - radius) < maxRange;
    }
    if (opts.requireObjectPosition) return false;
  }

  if (isLocationSet(source.associatedLocation)) {
    return distance3(source.associatedLocation, playerPos) < maxRange;
  }
  return true;
}

function makeWidget(path, { type = 'Widget', name = '', parent = null } = {}) {
  return {
    path,
    type,
    name,
    parent,
    properties: new Map(), // lowercased propertyName -> string value
    dataItems: [], // [{ name, value }]
    dataSources: [], // [{ name, value }]
    dataSourceContainers: [], // [{ name, value }]
  };
}

function cloneWidget(widget) {
  return {
    path: widget.path,
    type: widget.type,
    name: widget.name,
    parent: widget.parent,
    properties: Array.from(widget.properties.entries(), ([name, value]) => ({ name, value })),
    dataItems: widget.dataItems.map((item) => ({ name: item.name, value: item.value })),
    dataSources: widget.dataSources.map((item) => ({ name: item.name, value: item.value })),
    dataSourceContainers: widget.dataSourceContainers.map((item) => ({ name: item.name, value: item.value })),
  };
}

export class SuiPageState {
  #pageId;
  #pageName;
  #associatedObjectId;
  #associatedLocation;
  #maxRangeFromObject;
  #initialized = false;
  #createdAtMs;
  #updatedAtMs;
  #limits;
  #widgets = new Map(); // path -> widget
  #subscriptions = []; // indexed by eventSubscriptionIndex
  #warnings = [];
  #title = null;
  #autosave = true;
  #sound = null;

  constructor(pageData, options = {}) {
    const { limits = DEFAULT_LIMITS, nowMs = 0 } = asOptions(options);
    if (!pageData || !Number.isInteger(pageData.pageId) || typeof pageData.pageName !== 'string') {
      throw new TypeError('Invalid SuiPageData');
    }
    this.#limits = validateLimits(limits);
    this.#pageId = pageData.pageId === 0 ? 0 : pageData.pageId;
    this.#pageName = pageData.pageName;
    this.#associatedObjectId = typeof pageData.associatedObjectId === 'string'
      ? pageData.associatedObjectId
      : '0';
    this.#associatedLocation = cloneVec(pageData.associatedLocation);
    this.#maxRangeFromObject = Number.isFinite(pageData.maxRangeFromObject)
      ? pageData.maxRangeFromObject
      : 0;
    this.#createdAtMs = Number.isFinite(nowMs) ? nowMs : 0;
    this.#updatedAtMs = this.#createdAtMs;
    this.applyPageData(pageData, { isInitialize: true, nowMs: this.#createdAtMs });
  }

  get pageId() { return this.#pageId; }
  get pageName() { return this.#pageName; }
  get associatedObjectId() { return this.#associatedObjectId; }
  get maxRangeFromObject() { return this.#maxRangeFromObject; }
  get createdAtMs() { return this.#createdAtMs; }
  get updatedAtMs() { return this.#updatedAtMs; }
  get subscriptionCount() { return this.#subscriptions.length; }

  #warn(code, detail) {
    if (this.#warnings.length < this.#limits.maxWarnings) {
      this.#warnings.push({ code, detail });
    }
  }

  #ensureWidget(path) {
    let widget = this.#widgets.get(path);
    if (!widget) {
      if (this.#widgets.size >= this.#limits.maxWidgets) {
        this.#warn('widget_limit', path);
        return null;
      }
      widget = makeWidget(path);
      this.#widgets.set(path, widget);
    }
    return widget;
  }

  #totalDataSources() {
    let total = 0;
    for (const w of this.#widgets.values()) {
      total += w.dataSources.length + w.dataSourceContainers.length;
    }
    return total;
  }

  applyPageData(pageData, options = {}) {
    const { isInitialize = false, nowMs } = asOptions(options);
    if (!pageData || typeof pageData !== 'object') {
      throw new TypeError('Invalid SuiPageData');
    }
    const init = isInitialize || !this.#initialized;
    this.#initialized = true;
    const commands = Array.isArray(pageData.commands) ? pageData.commands : [];
    const count = Math.min(commands.length, this.#limits.maxCommandsPerPage);
    if (commands.length > this.#limits.maxCommandsPerPage) {
      this.#warn('command_limit', `truncated ${commands.length} -> ${count}`);
    }

    for (let i = 0; i < count; i += 1) {
      if (!Object.hasOwn(commands, i)) {
        this.#warn('invalid_command', `index ${i}`);
        continue;
      }
      const cmd = commands[i];
      if (!cmd || typeof cmd !== 'object') {
        this.#warn('invalid_command', `index ${i}`);
        continue;
      }
      // CuiDataDrivenPage.cpp:379-380: ignore SCT_subscribeToEvent during updates.
      if (!init && cmd.type === SUI_COMMAND_TYPES.SCT_subscribeToEvent) {
        continue;
      }
      this.#executeCommand(cmd);
    }

    if (typeof pageData.associatedObjectId === 'string') {
      this.#associatedObjectId = pageData.associatedObjectId;
    }
    if (pageData.associatedLocation && (init || isValidCoord(pageData.associatedLocation))) {
      this.#associatedLocation = cloneVec(pageData.associatedLocation);
    }
    if (typeof pageData.maxRangeFromObject === 'number' && Number.isFinite(pageData.maxRangeFromObject)) {
      this.#maxRangeFromObject = pageData.maxRangeFromObject;
    }
    if (Number.isFinite(nowMs)) {
      this.#updatedAtMs = nowMs;
    }
  }

  #executeCommand(cmd) {
    const narrow = Array.isArray(cmd.parametersNarrow) ? cmd.parametersNarrow : [];
    const wide = Array.isArray(cmd.parametersWide) ? cmd.parametersWide : [];
    const hasNarrow = (idx) => Object.hasOwn(narrow, idx);
    const hasWide = (idx) => Object.hasOwn(wide, idx);
    const widgetPath = hasNarrow(0) && typeof narrow[0] === 'string' ? narrow[0] : '';

    switch (cmd.type) {
      case SUI_COMMAND_TYPES.SCT_none:
        return;

      case SUI_COMMAND_TYPES.SCT_clearDataSource: {
        const widget = this.#widgets.get(widgetPath);
        if (widget) widget.dataItems.length = 0;
        return;
      }

      case SUI_COMMAND_TYPES.SCT_clearDataSourceContainer: {
        const widget = this.#widgets.get(widgetPath);
        if (widget) widget.dataSourceContainers.length = 0;
        return;
      }

      case SUI_COMMAND_TYPES.SCT_addChildWidget: {
        if (narrow.length < 3 || !hasNarrow(0) || !hasNarrow(1) || !hasNarrow(2)) {
          this.#warn('bad_add_child_widget', widgetPath);
          return;
        }
        const widgetType = safeString(narrow[1]);
        const widgetName = safeString(narrow[2]);
        const childPath = widgetPath ? `${widgetPath}.${widgetName}` : widgetName;
        if (this.#widgets.has(childPath)) {
          const existing = this.#widgets.get(childPath);
          existing.type = widgetType;
          existing.name = widgetName;
          existing.parent = widgetPath || null;
          return;
        }
        if (this.#widgets.size >= this.#limits.maxWidgets) {
          this.#warn('widget_limit', childPath);
          return;
        }
        this.#widgets.set(childPath, makeWidget(childPath, {
          type: widgetType,
          name: widgetName,
          parent: widgetPath || null,
        }));
        return;
      }

      case SUI_COMMAND_TYPES.SCT_setProperty: {
        if (narrow.length < 2 || wide.length < 1 || !hasNarrow(0) || !hasNarrow(1) || !hasWide(0)) {
          this.#warn('bad_set_property', widgetPath);
          return;
        }
        const propName = safeString(narrow[1]);
        const propKey = propName.toLowerCase();
        const propValue = safeString(wide[0]);
        const widget = this.#ensureWidget(widgetPath);
        if (!widget) return;
        if (!widget.properties.has(propKey) && widget.properties.size >= this.#limits.maxPropertiesPerWidget) {
          this.#warn('property_limit', `${widgetPath}.${propKey}`);
          return;
        }
        widget.properties.set(propKey, propValue);

        // CuiDataDrivenPage.cpp:528-554 special page-level properties.
        const pathLower = widgetPath.toLowerCase();
        if (pathLower === 'bg.caption.lbltitle' && propKey === 'text') {
          this.#title = propValue;
        }
        const isThisPage = pathLower === 'this' || pathLower === this.#pageName.toLowerCase();
        if (isThisPage && propKey === 'autosave') {
          this.#autosave = !(propValue.startsWith('F') || propValue.startsWith('f') || propValue === '0');
        }
        if (isThisPage && propKey === 'sound') {
          this.#sound = propValue.length > 0 ? propValue : null;
        }
        return;
      }

      case SUI_COMMAND_TYPES.SCT_addDataItem: {
        if (narrow.length < 2 || wide.length < 1 || !hasNarrow(0) || !hasNarrow(1) || !hasWide(0)) {
          this.#warn('bad_add_data_item', widgetPath);
          return;
        }
        const widget = this.#ensureWidget(widgetPath);
        if (!widget) return;
        if (widget.dataItems.length >= this.#limits.maxDataItemsPerSource) {
          this.#warn('data_item_limit', widgetPath);
          return;
        }
        widget.dataItems.push({ name: safeString(narrow[1]), value: safeString(wide[0]) });
        return;
      }

      case SUI_COMMAND_TYPES.SCT_addDataSourceContainer: {
        if (narrow.length < 2 || wide.length < 1 || !hasNarrow(0) || !hasNarrow(1) || !hasWide(0)) {
          this.#warn('bad_add_data_source_container', widgetPath);
          return;
        }
        const widget = this.#ensureWidget(widgetPath);
        if (!widget) return;
        if (this.#totalDataSources() >= this.#limits.maxDataSources) {
          this.#warn('data_source_limit', widgetPath);
          return;
        }
        widget.dataSourceContainers.push({ name: safeString(narrow[1]), value: safeString(wide[0]) });
        return;
      }

      case SUI_COMMAND_TYPES.SCT_addDataSource: {
        if (narrow.length < 2 || wide.length < 1 || !hasNarrow(0) || !hasNarrow(1) || !hasWide(0)) {
          this.#warn('bad_add_data_source', widgetPath);
          return;
        }
        const widget = this.#ensureWidget(widgetPath);
        if (!widget) return;
        if (this.#totalDataSources() >= this.#limits.maxDataSources) {
          this.#warn('data_source_limit', widgetPath);
          return;
        }
        widget.dataSources.push({ name: safeString(narrow[1]), value: safeString(wide[0]) });
        return;
      }

      case SUI_COMMAND_TYPES.SCT_subscribeToEvent: {
        if (narrow.length < 3 || !hasNarrow(0) || !hasNarrow(1) || !hasNarrow(2)) {
          this.#warn('bad_subscribe', widgetPath);
          return;
        }
        if (this.#subscriptions.length >= this.#limits.maxSubscriptions) {
          this.#warn('subscription_limit', widgetPath);
          return;
        }
        const rawEventType = typeof narrow[1] === 'string' ? narrow[1] : '';
        if (typeof narrow[1] !== 'string') {
          this.#warn('bad_subscribe_event_type', widgetPath);
        }
        const eventType = rawEventType.length > 0 ? rawEventType.charCodeAt(0) : 0;
        const callback = safeString(narrow[2]);
        const subscribedProperties = [];
        const maxSubProps = this.#limits.maxPropertiesPerWidget;
        for (let i = 3; i + 1 < narrow.length; i += 2) {
          if (subscribedProperties.length >= maxSubProps) {
            this.#warn('subscription_property_limit', widgetPath);
            break;
          }
          if (!hasNarrow(i) || !hasNarrow(i + 1)) {
            this.#warn('bad_subscribe_property', widgetPath);
            continue;
          }
          subscribedProperties.push({
            widgetName: safeString(narrow[i]),
            propertyName: safeString(narrow[i + 1]),
          });
        }
        this.#subscriptions.push({
          eventSubscriptionIndex: this.#subscriptions.length,
          eventType,
          targetWidget: widgetPath,
          callback,
          subscribedProperties,
        });
        return;
      }

      default:
        this.#warn('unknown_command_type', safeString(cmd.type));
    }
  }

  getProperty(widgetPath, propertyName) {
    if (typeof widgetPath !== 'string' || typeof propertyName !== 'string') return undefined;
    return this.#widgets.get(widgetPath)?.properties.get(propertyName.toLowerCase());
  }

  buildEventResponse(eventIndex, propertyResolver) {
    if (!Number.isInteger(eventIndex) || eventIndex < 0 || eventIndex >= this.#subscriptions.length) {
      throw new RangeError(`Invalid SUI event subscription index: ${safeString(eventIndex)}`);
    }
    if (propertyResolver !== undefined && typeof propertyResolver !== 'function') {
      throw new TypeError('propertyResolver must be a function');
    }
    const sub = this.#subscriptions[eventIndex];
    const values = [];
    for (const prop of sub.subscribedProperties) {
      if (propertyResolver) {
        const resolved = propertyResolver(prop.widgetName, prop.propertyName, sub);
        if (resolved !== undefined && resolved !== null) {
          values.push(safeString(resolved));
        }
      } else {
        const stored = this.getProperty(prop.widgetName, prop.propertyName);
        if (stored !== undefined) {
          values.push(stored);
        }
      }
    }
    return {
      pageId: this.#pageId,
      subscribedEventIndex: eventIndex,
      subscribedProperties: values.slice(),
      values,
    };
  }

  snapshot() {
    return {
      pageId: this.#pageId,
      pageName: this.#pageName,
      title: this.#title,
      autosave: this.#autosave,
      sound: this.#sound,
      associatedObjectId: this.#associatedObjectId,
      associatedLocation: cloneVec(this.#associatedLocation),
      maxRangeFromObject: this.#maxRangeFromObject,
      createdAtMs: this.#createdAtMs,
      updatedAtMs: this.#updatedAtMs,
      widgets: Array.from(this.#widgets.values(), cloneWidget),
      subscriptions: this.#subscriptions.map((sub) => ({
        eventSubscriptionIndex: sub.eventSubscriptionIndex,
        eventType: sub.eventType,
        targetWidget: sub.targetWidget,
        callback: sub.callback,
        subscribedProperties: sub.subscribedProperties.map((p) => ({
          widgetName: p.widgetName,
          propertyName: p.propertyName,
        })),
      })),
      warnings: this.#warnings.map((w) => ({ code: w.code, detail: w.detail })),
    };
  }
}

export class SuiPageRegistry {
  #limits;
  #pages = new Map(); // pageId -> SuiPageState

  constructor(options = {}) {
    this.#limits = validateLimits(options);
  }

  get size() { return this.#pages.size; }
  get maxPages() { return this.#limits.maxPages; }

  apply(message, options = {}) {
    const { nowMs } = asOptions(options);
    if (!message || typeof message !== 'object' || typeof message.type !== 'string') {
      return { applied: false };
    }
    switch (message.type) {
      case 'SuiCreatePageMessage': {
        const data = message.pageData;
        if (!data || !Number.isInteger(data.pageId) || typeof data.pageName !== 'string') {
          return { applied: false };
        }
        const pageId = data.pageId === 0 ? 0 : data.pageId;
        const page = new SuiPageState(data, { limits: this.#limits, nowMs });
        if (this.#pages.has(pageId)) {
          this.#pages.delete(pageId);
        }
        this.#pages.set(pageId, page);
        while (this.#pages.size > this.#limits.maxPages) {
          const oldestId = this.#pages.keys().next().value;
          this.#pages.delete(oldestId);
        }
        return { applied: true, type: message.type, pageId };
      }

      case 'SuiUpdatePageMessage': {
        const data = message.pageData;
        if (!data || !Number.isInteger(data.pageId)) return { applied: false };
        const pageId = data.pageId === 0 ? 0 : data.pageId;
        const existing = this.#pages.get(pageId);
        if (!existing) return { applied: false, type: message.type, pageId, missing: true };
        existing.applyPageData(data, { isInitialize: false, nowMs });
        return { applied: true, type: message.type, pageId };
      }

      case 'SuiForceClosePage': {
        if (!Number.isInteger(message.clientPageId)) return { applied: false };
        const pageId = message.clientPageId === 0 ? 0 : message.clientPageId;
        const closed = this.#pages.delete(pageId);
        return { applied: true, type: message.type, pageId, closed };
      }

      default:
        return { applied: false };
    }
  }

  getPage(pageId) {
    return this.#pages.get(pageId) ?? null;
  }

  pruneExpired(nowMs) {
    if (this.#limits.pageTtlMs === null || !Number.isFinite(nowMs)) return 0;
    let removed = 0;
    for (const [pageId, page] of this.#pages) {
      if ((nowMs - page.updatedAtMs) >= this.#limits.pageTtlMs) {
        this.#pages.delete(pageId);
        removed += 1;
      }
    }
    return removed;
  }

  isWithinRange(pageId, playerPos, options = {}) {
    const page = this.#pages.get(pageId);
    if (!page) return false;
    return isWithinRange(playerPos, page, options);
  }

  snapshot() {
    return Array.from(this.#pages.values(), (page) => page.snapshot());
  }

  clear() {
    this.#pages.clear();
  }
}
