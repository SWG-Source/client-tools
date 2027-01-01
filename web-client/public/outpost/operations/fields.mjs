// The operation definitions contain only bounded primitives and flat arrays.
// The creator form, server-source compiler and JSON Schema writer use the same
// descriptors. Validation never converts a string supplied as a numeric value.
const reserved = new Set(['__proto__', 'prototype', 'constructor']);
const unsafe = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u;
const encoder = new TextEncoder();

function checkSize(n, cap) {
  if (!Number.isSafeInteger(n) || n < 1 || n > cap) throw new Error('Invalid field size in the operation definition.');
  return n;
}

export function id(max = 96) {
  return Object.freeze({ kind: 'id', max: checkSize(max, 256), pattern: /^[a-z][a-z0-9_.-]*$/ });
}

export function token(pattern, max = 128, hint = '') {
  if (!(pattern instanceof RegExp) || pattern.flags || !pattern.source.startsWith('^') || !pattern.source.endsWith('$'))
    throw new Error('A token needs an anchored pattern without flags.');
  return Object.freeze({ kind: 'token', max: checkSize(max, 4096), pattern, hint });
}

export function digest() {
  return token(/^[0-9a-f]{64}$/, 64, 'Use the lowercase SHA-256 digest of the exact content.');
}

export function text(max = 256) {
  return Object.freeze({ kind: 'text', max: checkSize(max, 4096) });
}

export function integer(min, max) {
  if (![min, max].every(Number.isSafeInteger) || max < min) throw new Error('Invalid integer bounds in the operation definition.');
  return Object.freeze({ kind: 'integer', min, max });
}

export function flag() {
  return Object.freeze({ kind: 'boolean' });
}

export function oneOf(...choices) {
  if (!choices.length || choices.some(v => typeof v !== 'string' || !v || unsafe.test(v) || v !== v.trim()) ||
      new Set(choices).size !== choices.length) throw new Error('Invalid list of allowed operation values.');
  return Object.freeze({ kind: 'choice', choices: Object.freeze(choices) });
}

export function list(element, min = 1, max = 32, unique = true) {
  if (!element?.kind || element.kind === 'list' || !Number.isSafeInteger(min) || min < 0 || min > max ||
      typeof unique !== 'boolean') throw new Error('Invalid list definition.');
  return Object.freeze({ kind: 'list', element, min, max: max === 0 ? 0 : checkSize(max, 4096), unique });
}

export function fieldSchema(field) {
  switch (field.kind) {
    case 'boolean': return { type: 'boolean' };
    case 'integer': return { type: 'integer', minimum: field.min, maximum: field.max };
    case 'choice': return { type: 'string', enum: field.choices };
    case 'list': return { type: 'array', minItems: field.min, maxItems: field.max, uniqueItems: field.unique,
      items: fieldSchema(field.element) };
    case 'text': case 'token': case 'id':
      return { type: 'string', minLength: 1, maxLength: field.max,
        ...(field.pattern && { pattern: field.pattern.source }), ...(field.hint && { description: field.hint }) };
    default: throw new Error('Unknown operation field type.');
  }
}

function cleanString(value, max) {
  return typeof value === 'string' && value.length > 0 && value.length <= max && value === value.trim() &&
    !unsafe.test(value) && value.normalize('NFC') === value && encoder.encode(value).length <= max;
}

export function readField(field, value, name) {
  switch (field.kind) {
    case 'integer':
      if (!Number.isSafeInteger(value) || Object.is(value, -0) || value < field.min || value > field.max)
        throw new Error(`${name} must be a whole number from ${field.min} to ${field.max}.`);
      break;
    case 'boolean':
      if (typeof value !== 'boolean') throw new Error(`${name} must be true or false.`);
      break;
    case 'choice':
      if (!field.choices.includes(value)) throw new Error(`${name} must be one of ${field.choices.join(', ')}.`);
      break;
    case 'list': {
      if (!Array.isArray(value) || value.length < field.min || value.length > field.max ||
          Reflect.ownKeys(value).length !== value.length + 1)
        throw new Error(`${name} needs ${field.min} to ${field.max} entries.`);
      const seen = new Set();
      const items = [];
      for (let i = 0; i < value.length; ++i) {
        const member = ownData(value, String(i), name);
        const checked = readField(field.element, member, `${name}[${i}]`);
        if (field.unique && seen.has(checked)) throw new Error(`${name} contains a repeated entry.`);
        seen.add(checked);
        items.push(checked);
      }
      return Object.freeze(items);
    }
    case 'id': case 'token': case 'text':
      if (!cleanString(value, field.max))
        throw new Error(`${name} needs one clean line of NFC text, up to ${field.max} UTF-8 bytes.`);
      if (field.kind === 'id' && (reserved.has(value) || value.includes('..') || value.endsWith('.')))
        throw new Error(`${name} contains a reserved identifier.`);
      if (field.pattern) {
        const match = field.pattern.exec(value);
        if (!match || match[0] !== value)
          throw new Error(`${name} is invalid. ${field.hint || 'Check the allowed identifier format.'}`);
      }
      break;
    default: throw new Error('Unsupported operation field.');
  }
  return value;
}

export function ownData(record, key, name) {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value'))
    throw new Error(`${name} needs ordinary data fields.`);
  return descriptor.value;
}

export function exact(record, names, name) {
  if (!record || typeof record !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(record)))
    throw new Error(`${name} must be an object.`);
  const keys = Reflect.ownKeys(record);
  if (keys.some(k => typeof k !== 'string' || reserved.has(k) || !names.includes(k)))
    throw new Error(`${name} contains an unexpected field. Check who supplies each value.`);
  const missing = names.find(k => !Object.hasOwn(record, k));
  if (missing) throw new Error(`${name} is missing ${missing}.`);
  for (const key of keys) ownData(record, key, name);
  return record;
}
