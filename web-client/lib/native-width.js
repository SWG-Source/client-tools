// Telemetry hint for the Emscripten pthread build. Its JS wrappers may
// convert 64-bit pointers to Numbers even when the guest imports i64 memory.
// Inspect the import table without loading the code or compiling a second
// instance. Unknown layouts leave width detection to the running module.
export const WIDTH_PREFIX = 128 * 1024;

export function importsSharedMemory64(bytes, length = bytes?.length) {
  if (!(bytes instanceof Uint8Array) || !Number.isSafeInteger(length) || length < bytes.length ||
      ![0, 97, 115, 109, 1, 0, 0, 0].every((v, i) => bytes[i] === v)) return false;
  let pos = 8, limit = Math.min(bytes.length, WIDTH_PREFIX), last = 0, found = false;
  function byte() {
    if (pos >= limit) throw RangeError();
    return bytes[pos++];
  }
  function unsigned(width = 32) {
    let value = 0;
    for (let shift = 0; shift < width; shift += 7) {
      const b = byte();
      value += (b & 127) * 2 ** shift;
      if (b < 128 && value < 2 ** width && Number.isSafeInteger(value)) return value;
    }
    throw RangeError();
  }
  function validUtf8(start, end) {
    for (let i = start; i < end; ) {
      const a = bytes[i++];
      if (a < 0x80) continue;
      if (a < 0xc2 || a > 0xf4 || i >= end) return false;
      const b = bytes[i++];
      if ((b & 0xc0) !== 0x80) return false;
      if (a < 0xe0) continue;
      if (i >= end) return false;
      const c = bytes[i++];
      if ((c & 0xc0) !== 0x80) return false;
      if (a < 0xf0) {
        if ((a === 0xe0 && b < 0xa0) || (a === 0xed && b >= 0xa0)) return false;
        continue;
      }
      if (i >= end || (bytes[i++] & 0xc0) !== 0x80 || (a === 0xf0 && b < 0x90) || (a === 0xf4 && b >= 0x90)) return false;
    }
    return true;
  }
  function nameIs(text) {
    const size = unsigned(), start = pos;
    pos += size;
    if (pos > limit || !validUtf8(start, pos)) throw RangeError();
    if (size !== text.length) return false;
    for (let j = 0; j < size; j++) if (bytes[start + j] !== text.charCodeAt(j)) return false;
    return true;
  }
  try {
    while (pos < limit) {
      const id = byte(), size = unsigned(), end = pos + size;
      // In the Wasm binary spec, Tag (13) is ordered between Memory (5) and Global (6).
      const order = id === 13 ? 6 : id >= 6 ? id + 1 : id;
      if (end > length || id > 13 || (id && order <= last)) return false;
      // A second, defined memory would be ambiguous. Later sections need
      // not fit inside the prefix, only their header must be present.
      if (id === 5) return false;
      if (id > 5 && id !== 13) return found;
      if (id) last = order;
      if (end > limit) return false;
      if (id !== 2) {
        if (id === 0) {
          // Custom sections (Wasm 5.5.3) must begin with a valid name length.
          const outer = limit;
          limit = end;
          const nameLen = unsigned();
          if (pos + nameLen > end || !validUtf8(pos, pos + nameLen)) return false;
          limit = outer;
        }
        if (id === 13) {
          // Tag sections (Wasm exception handling) contain vec(attr=0x00, typeidx: u32).
          const outer = limit;
          limit = end;
          for (let n = unsigned(); n > 0; n--) {
            if (byte() !== 0) return false;
            unsigned();
          }
          if (pos !== end) return false;
          limit = outer;
          continue;
        }
        pos = end;
        continue;
      }

      const outer = limit;
      limit = end;
      for (let n = unsigned(); n > 0; n--) {
        const env = nameIs('env'), memory = nameIs('memory');
        switch (byte()) {
          case 0: unsigned(); break; // function type index
          case 1: { // table import: reftype + limits flags (0|1|4|5; reject shared bit 2)
            if (![0x70, 0x6f, 0x69].includes(byte())) return false;
            const flags = byte();
            if (flags !== 0 && flags !== 1 && flags !== 4 && flags !== 5) return false;
            const bits = (flags & 4) ? 64 : 32;
            const minimum = unsigned(bits);
            if ((flags & 1) && minimum > unsigned(bits)) return false;
            break;
          }
          case 2: {
            // Limit flags 1 (maximum), 2 (shared), 4 (i64).
            if (found || !env || !memory || byte() !== 7) return false;
            const minimum = unsigned(64), maximum = unsigned(64);
            if (minimum > maximum || maximum > 2 ** 48) return false;
            found = true;
            break;
          }
          case 3: // global
            if (![0x7f, 0x7e, 0x7d, 0x7c, 0x7b, 0x70, 0x6f, 0x69].includes(byte()) || byte() > 1) return false;
            break;
          case 4: // exception tag
            if (byte() !== 0) return false;
            unsigned();
            break;
          default: return false;
        }
      }
      if (pos !== end) return false;
      limit = outer;
    }
    // Intentionally fail closed if the import section ends at WIDTH_PREFIX while
    // length > WIDTH_PREFIX: without seeing the next section header we cannot
    // rule out a defined memory section (id 5).
    return found && pos === length;
  } catch {
    return false;
  }
}
