// JSON.parse, but a repeated key, a number that does not fit and nesting that is too deep are errors.
const valid = ok => { if (!ok) throw Error('Invalid JSON.'); };

export function parseUniqueJson(text, { maxLength, maxDepth = 128 } = {}) {
  valid(typeof text === 'string');
  if (maxLength !== undefined) valid(Number.isInteger(maxLength) && maxLength >= 0 && text.length <= maxLength);
  valid(Number.isInteger(maxDepth) && maxDepth >= 0);
  const len = text.length;
  let depth = 0, inString = false;
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 92) i++;
      else if (c === 34) inString = false;
    } else if (c === 34) {
      inString = true;
    } else if (c === 123 || c === 91) {
      if (++depth > maxDepth) valid(false);
    } else if (c === 125 || c === 93) {
      if (depth > 0) depth--;
    }
  }
  const parsed = JSON.parse(text);
  const stack = [];
  let expectKey = false;
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i);
    if (c === 123) {
      stack.push(new Set());
      expectKey = true;
    } else if (c === 91) {
      stack.push(null);
      expectKey = false;
    } else if (c === 125 || c === 93) {
      stack.pop();
      expectKey = false;
    } else if (c === 44) {
      expectKey = stack[stack.length - 1] !== null;
    } else if (c === 34) {
      let j = i + 1;
      let hasEscape = false;
      while (j < len) {
        const sc = text.charCodeAt(j);
        if (sc === 92) { hasEscape = true; j += 2; continue; }
        if (sc === 34) break;
        j++;
      }
      const frame = stack[stack.length - 1];
      if (expectKey && frame) {
        const key = hasEscape ? JSON.parse(text.slice(i, j + 1)) : text.slice(i + 1, j);
        valid(!frame.has(key));
        frame.add(key);
        expectKey = false;
      }
      i = j;
    } else if (c === 45 || (c >= 48 && c <= 57)) {
      let j = i + 1;
      let hasExp = false;
      while (j < len) {
        const nc = text.charCodeAt(j);
        if ((nc >= 48 && nc <= 57) || nc === 46 || nc === 43 || nc === 45) { j++; continue; }
        if (nc === 101 || nc === 69) { hasExp = true; j++; continue; }
        break;
      }
      if (hasExp || j - i > 300) valid(Number.isFinite(Number(text.slice(i, j))));
      i = j - 1;
    }
  }
  return parsed;
}
