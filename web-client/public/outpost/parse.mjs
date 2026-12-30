// Decode bytes as UTF-8 with a fatal decoder before calling this function.
// Validate the returned value against the expected JAFFM Outpost schema before use.
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_DEPTH = 32;

function checkUnicode(text) {
  if (/\p{Cs}/u.test(text)) throw new Error('Use valid Unicode text without unpaired surrogates.');
}

export function parseData(text) {
  if (typeof text !== 'string') throw new Error('Expected JSON text.');
  if (text.length > MAX_BYTES || new TextEncoder().encode(text).byteLength > MAX_BYTES)
    throw new Error('JAFFM Outpost JSON must fit within 2 MiB.');
  checkUnicode(text);

  // Bound nesting before allocation. In valid JSON each colon outside a
  // string introduces exactly one object member. JSON.parse discards earlier
  // occurrences of a repeated name, including equivalent escaped spellings.
  let members = 0, depth = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ':') members++;
    else if (c === '}' || c === ']') depth--;
    else if ((c === '{' || c === '[') && ++depth > MAX_DEPTH)
      throw new Error('JAFFM Outpost JSON exceeds 32 levels of nesting.');
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON. Check the quotes, commas and brackets.');
  }

  function inspect(value) {
    if (typeof value === 'string') checkUnicode(value);
    else if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('JSON numbers must be finite.');
    else if (Array.isArray(value)) {
      for (const item of value) inspect(item);
    } else if (value && typeof value === 'object') {
      for (const key of Object.keys(value)) {
        members--;
        checkUnicode(key);
        inspect(value[key]);
      }
    }
  }
  inspect(data);
  if (members !== 0) throw new Error('A JSON object contains a duplicate field. Use each field only once per object.');
  return data;
}
