// Shared by the gateway and Historical profile restore. Apply the same policy
// before native config includes are evaluated, regardless of the file source.
const startup = new Set(['client.cfg', 'live.cfg', 'login.cfg', 'preload.cfg', 'options.cfg', 'user.cfg']);

// These enhanced controls live alongside original terrain preferences.
// Keep stock draw distances, camera and flora visibility settings intact.
const enhancedTerrain = new Set([
  'outdoorSkyFillPercent', 'outdoorKeySeparationPercent', 'distanceFogPercent', 'layeredHazePercent',
  'previewCyclePercent', 'previewClearWeather', 'farTerrainDetailPercent', 'farTerrainRadius',
  'marshUnderstoryMeters', 'marshUnderstoryLimit', 'rememberFloraRanges', 'materialRepeat',
  'materialWarpPercent', 'terrainFanNormals', 'terrainCavityPercent', 'keepMaterialVariants',
  'terrainHexBlend', 'terrainLandscape', 'terrainFlightResponse', 'terrainReliefFilter',
  'terrainDetailContinuity', 'terrainPreserveVariance', 'terrainBatchPacking', 'terrainPackTrace',
  'farTreeProfile', 'stableFloraPlacement', 'groundCoverBakedRootPercent', 'groundCoverBatch',
  'groundCoverContinuity', 'groundCoverCrossMeters', 'groundCoverDepthSort', 'groundCoverDrawCache',
  'groundCoverHorizon', 'groundCoverHorizonTrace', 'groundCoverLighting', 'groundCoverNormalPercent',
  'groundCoverRootShadePercent', 'groundCoverRootTrace', 'groundCoverSingleShade',
  'groundCoverSpacingPercent', 'groundCoverTrimZero', 'groundCoverVaried',
].map(k => k.toLowerCase()));

const leadingInvisible = /^(?:[^\S\r\n]|\xef\xbb\xbf|[\u200b-\u200d\u2060\x85])+/;
const stripInvisibleEdges = s => stripFilterTrailing(s.replace(leadingInvisible, ''), false);
const leadingFilterInvisible = /^(?:[^\S\r\n]|\xef\xbb\xbf|[\u200b-\u200d\u2060\x85]|\xe2\x80[\x8b-\x8d]|\xe2\x81\xa0|\xc2[\x85\xa0])+/;
function stripFilterTrailing(s, rawUtf8 = true, keyPunct = false, trailingDot = false) {
  let end = s.length;
  while (end > 0) {
    const c = s.charCodeAt(end - 1);
    if ((keyPunct && (c === 0x22 || c === 0x27 || c === 0x2e)) || (trailingDot && c === 0x2e)) {
      end--;
    } else if (c === 0x20 || c === 0x09 || c === 0x0b || c === 0x0c || c === 0x85 || c === 0xa0 ||
        c === 0xfeff || c === 0x200b || c === 0x200c || c === 0x200d || c === 0x2060) {
      if (rawUtf8 && end >= 2 && (c === 0x85 || c === 0xa0) && s.charCodeAt(end - 2) === 0xc2) end -= 2;
      else if (rawUtf8 && end >= 3 && c === 0xa0 && s.charCodeAt(end - 2) === 0x81 && s.charCodeAt(end - 3) === 0xe2) end -= 3;
      else end--;
    } else if (end >= 3 && s.charCodeAt(end - 3) === 0xef && s.charCodeAt(end - 2) === 0xbb && c === 0xbf) {
      end -= 3;
    } else if (rawUtf8 && end >= 3 && s.charCodeAt(end - 3) === 0xe2 && s.charCodeAt(end - 2) === 0x80 && c >= 0x8b && c <= 0x8d) {
      end -= 3;
    } else if (c >= 0x1680 && /[^\S\r\n]/.test(s[end - 1])) {
      end--;
    } else {
      break;
    }
  }
  return end === s.length ? s : s.slice(0, end);
}
const stripFilterEdges = s => stripFilterTrailing(s.replace(leadingFilterInvisible, ''));
const rawUtf8Invisible = /\xe2\x80[\x8b-\x8d]|\xe2\x81\xa0|\xc2[\x85\xa0]/;
const stripInvisibleAll = s => s
  .replaceAll('\xef\xbb\xbf', '')
  .replaceAll('\xe2\x80\x8b', '')
  .replaceAll('\xe2\x80\x8c', '')
  .replaceAll('\xe2\x80\x8d', '')
  .replaceAll('\xe2\x81\xa0', '')
  .replaceAll('\xc2\x85', '')
  .replaceAll('\xc2\xa0', '')
  .replaceAll('\ufeff', '')
  .replaceAll('\u200b', '')
  .replaceAll('\u200c', '')
  .replaceAll('\u200d', '')
  .replaceAll('\u2060', '')
  .replaceAll('\x85', '');
const rawUtf8SpaceToAscii = s => s
  .replaceAll('\xc2\x85', ' ')
  .replaceAll('\xc2\xa0', ' ')
  .replaceAll('\x85', ' ');

// Linear-time stripper for bidi controls and Unicode format invisibles (UTF-16 and
// Latin-1-decoded UTF-8). Applied only during security and policy normalization so
// safe-line edge trimming preserves existing byte-identity contracts.
function isBidiFormatUnit(c) {
  return c === 0x00ad || c === 0x034f || c === 0x061c || c === 0x180e ||
    c === 0x200e || c === 0x200f || (c >= 0x202a && c <= 0x202e) ||
    (c >= 0x2061 && c <= 0x2064) || (c >= 0x2066 && c <= 0x206f);
}
function stripBidiFormat(s) {
  let out = null;
  let last = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    let skip = 0;
    if (isBidiFormatUnit(c)) {
      skip = 1;
    } else if (i + 1 < s.length) {
      const c1 = s.charCodeAt(i + 1);
      if ((c === 0xc2 && c1 === 0xad) || (c === 0xcd && c1 === 0x8f) || (c === 0xd8 && c1 === 0x9c)) {
        skip = 2;
      } else if (i + 2 < s.length) {
        const c2 = s.charCodeAt(i + 2);
        if ((c === 0xe1 && c1 === 0xa0 && c2 === 0x8e) ||
            (c === 0xe2 && c1 === 0x80 && (c2 === 0x8e || c2 === 0x8f || (c2 >= 0xaa && c2 <= 0xae))) ||
            (c === 0xe2 && c1 === 0x81 && ((c2 >= 0xa1 && c2 <= 0xa4) || (c2 >= 0xa6 && c2 <= 0xaf)))) {
          skip = 3;
        }
      }
    }
    if (skip) {
      if (out === null) out = s.slice(0, i);
      else if (i > last) out += s.slice(last, i);
      i += skip - 1;
      last = i + 1;
    }
  }
  if (out === null) return s;
  return last < s.length ? out + s.slice(last) : out;
}
function stripFilterLeading(s, keyPunct = false, leadingDot = false) {
  let start = 0;
  const len = s.length;
  while (start < len) {
    const c = s.charCodeAt(start);
    if ((keyPunct && (c === 0x22 || c === 0x27)) || (leadingDot && c === 0x2e)) {
      start++;
    } else if (c === 0x20 || c === 0x09 || c === 0x0b || c === 0x0c || c === 0x85 || c === 0xa0 ||
        c === 0xfeff || c === 0x200b || c === 0x200c || c === 0x200d || c === 0x2060) {
      start++;
    } else if (start + 1 < len && c === 0xc2 && (s.charCodeAt(start + 1) === 0x85 || s.charCodeAt(start + 1) === 0xa0)) {
      start += 2;
    } else if (start + 2 < len && c === 0xef && s.charCodeAt(start + 1) === 0xbb && s.charCodeAt(start + 2) === 0xbf) {
      start += 3;
    } else if (start + 2 < len && c === 0xe2 && s.charCodeAt(start + 1) === 0x80 &&
        s.charCodeAt(start + 2) >= 0x8b && s.charCodeAt(start + 2) <= 0x8d) {
      start += 3;
    } else if (start + 2 < len && c === 0xe2 && s.charCodeAt(start + 1) === 0x81 && s.charCodeAt(start + 2) === 0xa0) {
      start += 3;
    } else if (c >= 0x1680 && /[^\S\r\n]/.test(s[start])) {
      start++;
    } else {
      break;
    }
  }
  return start === 0 ? s : s.slice(start);
}
const unsafePathValue = /^(?:[a-z]:|[\\/]|\.\.)/i;
const parentSegment = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
const isUnsafePath = value => unsafePathValue.test(value) || parentSegment.test(value);
// Recognize engine groups. Unknown extension groups cannot add launch settings.
const stockSection = /^(?:(?:Swg)?Client|Shared|Game|PreloadedAssets|Station|LoginServer|Direct3d|UserInterface|Network|Terrain|Audio|Foundation)/i;
const blockedSection = s => /^ClientGraphics\s*[\\/]+\s*PostProcessing(?:\s*$|[\s\\/;#&=])/i.test(s);
const forbiddenKey = /^(?:search(?:Path|Tree|TOC|Absolute|Cache)|maxSearchPriority|sceneGrade$|sceneContact$|shadowMapTier$|cloudHorizon$)/i;

export function stockLines(text) {
  return text.replace(leadingInvisible, '').split(/\r\n?|\n/)
    .map(stripInvisibleEdges)
    .filter(s => s && !/^(?:;|#|\/\/)/.test(s));
}

function isForbiddenKey(sectionKey, candidate) {
  if (!candidate) return false;
  return forbiddenKey.test(candidate) ||
    (sectionKey === 'sharedfile' && /^TOCTreePath$/i.test(candidate)) ||
    (sectionKey === 'clientgraphics' && /^squarePixelWorldCamera$/i.test(candidate)) ||
    (sectionKey === 'clientterrain' && enhancedTerrain.has(candidate.toLowerCase())) ||
    (sectionKey === 'clientaudio' && /(?:host|dll|uploadBudget)$/i.test(candidate));
}

function isAscii(s) {
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) >= 0x80) return false;
  return true;
}

function hasUnsafePathValue(line, ascii = false) {
  let pos = line.indexOf('=');
  if (pos < 0) return false;
  while (pos >= 0) {
    const startPart = pos + 1;
    pos = line.indexOf('=', startPart);
    const rawPart = line.slice(startPart, pos < 0 ? line.length : pos);
    const part = ascii ? rawPart : stripBidiFormat(rawPart);
    let i = 0;
    while (i < part.length) {
      if (ascii) {
        while (i < part.length) {
          const c = part.charCodeAt(i);
          if (c !== 0x20 && c !== 0x09 && c !== 0x0b && c !== 0x0c) break;
          i++;
        }
      } else {
        while (i < part.length && /[\s\x85]/.test(part[i])) i++;
      }
      if (i >= part.length || part[i] === '#' || part[i] === ';') break;
      let value;
      if (part[i] === '"') {
        const start = ++i;
        let end = part.indexOf('"', start);
        let sawEscapedQuote = false;
        while (end >= start) {
          let backslashes = 0;
          for (let k = end - 1; k >= start && part[k] === '\\'; k--) backslashes++;
          if (backslashes % 2 === 0) break;
          sawEscapedQuote = true;
          end = part.indexOf('"', end + 1);
        }
        const raw = part.slice(start, end < 0 ? part.length : end);
        value = raw;
        i = end < 0 ? part.length : end + 1;
        if (sawEscapedQuote) {
          for (const piece of raw.split('\\"')) {
            const cleaned = (ascii ? piece : stripInvisibleAll(piece))
              .replace(leadingFilterInvisible, '').replace(/^[#;']+/, '')
              .replace(leadingFilterInvisible, '');
            if (isUnsafePath(cleaned)) return true;
          }
        }
      } else {
        const start = i;
        if (ascii) {
          while (i < part.length) {
            const c = part.charCodeAt(i);
            if (c === 0x20 || c === 0x09 || c === 0x0b || c === 0x0c || c === 0x22 || c === 0x23 || c === 0x3b) break;
            i++;
          }
        } else {
          while (i < part.length && !/[\s\x85"#;]/.test(part[i])) i++;
        }
        value = part.slice(start, i);
        if (value === '//') continue;
      }
      let normalized;
      if (ascii) {
        const c0 = value.charCodeAt(0);
        normalized = (value.length === 0 || (c0 > 0x20 && c0 !== 0x27))
          ? value
          : value.replace(leadingFilterInvisible, '').replace(/^'+/, '').replace(leadingFilterInvisible, '');
      } else {
        normalized = stripInvisibleAll(value).replace(leadingFilterInvisible, '').replace(/^'+/, '').replace(leadingFilterInvisible, '');
      }
      if (isUnsafePath(normalized)) return true;
    }
  }
  return false;
}

function hasUnsafeSlashTrailer(line) {
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuote) {
      if (ch === '\\' && i + 1 < line.length) i++;
      else if (ch === '"') inQuote = false;
    } else if (ch === '"') {
      inQuote = true;
    } else if (ch === '#' || ch === ';') {
      return false;
    } else if (ch === '/' && line[i + 1] === '/') {
      const rest = line.slice(i + 2);
      return rest.includes('=') || rest.includes('&');
    }
  }
  return false;
}

function trimBomEdge(value) {
  return stripFilterEdges(value);
}

export function filterStockConfig(name, text, overridden) {
  // Strip UTF-16 BOM, raw UTF-8 BOM bytes decoded as Latin-1, and invisible whitespace.
  const body = text.length > 0 && text.charCodeAt(0) >= 0x80
    ? text.replace(/^(?:\ufeff|\xef\xbb\xbf)+/, '')
    : text;
  const ascii = isAscii(body);
  let section, sectionSpaced, sectionKey, sectionKeySpaced, sectionBlocked = false, corruptSection = false, changed = false;
  const setSection = (s, spaced) => {
    section = s;
    sectionSpaced = spaced;
    sectionKey = s !== undefined ? s.toLowerCase().split(/[\s\\/;#&=]/, 1)[0] : undefined;
    sectionKeySpaced = spaced && spaced !== s
      ? spaced.toLowerCase().split(/[\s\\/;#&=]/, 1)[0]
      : undefined;
    sectionBlocked = Boolean(s && (
      (!stockSection.test(s) && !stockSection.test(spaced)) ||
      blockedSection(s) || (spaced && spaced !== s && blockedSection(spaced))
    ));
  };
  const selected = [];
  for (const rawLine of body.split(/\r\n?|\n/)) {
    const trimmed = rawLine.trim();
    const line = ascii ? trimmed : stripFilterEdges(rawLine);
    const policyLine = ascii ? line : stripFilterEdges(stripBidiFormat(rawLine));
    if (line !== trimmed) changed = true;
    if (!policyLine || policyLine[0] === ';' || policyLine[0] === '#') continue;
    // Unlike '#' and ';', a leading '//' does not suppress directives, headers,
    // or assignments in the native parser. Track slash-prefixed headers and
    // trigger filtering on dangerous slash lines without breaking plain notes.
    if (policyLine.startsWith('//')) {
      const rest = ascii ? policyLine.slice(2).trimStart() : policyLine.slice(2).replace(leadingFilterInvisible, '');
      const slashHeader = /^\[([^\]\0]*)\]/.exec(rest);
      if (slashHeader) {
        if (ascii) {
          const clean = slashHeader[1].trim();
          setSection(clean, clean);
        } else {
          const cleanHeader = trimBomEdge(slashHeader[1]);
          setSection(stripInvisibleAll(cleanHeader).trim(), stripInvisibleAll(rawUtf8SpaceToAscii(cleanHeader)).trim());
        }
        corruptSection = false;
        changed = true;
      } else if (/^[[.]/.test(rest) || policyLine !== line || line.includes('=') || line.includes('&') || line.includes('\0') || (!ascii && (line.includes('\ufeff') || line.includes('\xef\xbb\xbf') || rawUtf8Invisible.test(line)))) {
        if (rest.startsWith('[')) {
          setSection('', '');
          corruptSection = true;
        }
        changed = true;
      }
      continue;
    }
    const include = name === 'client.cfg' &&
      /^(\.include "(?:login|live|options|preload|user)\.cfg")(?:\s*(?:[#;]|\/\/).*)?$/.exec(line);
    if (include) {
      // The native include reader ignores a comment after the closing quote.
      if (include[1] !== line || line.includes('&') || line.includes('\0')) changed = true;
      selected.push(include[1]);
      continue;
    }
    // The native parser stops at the first ']', including in a mixed login file.
    const header = policyLine[0] === '[' ? /^\[([^\]\0]*)\]/.exec(policyLine) : null;
    if (header) {
      const rawSection = header[1].trim();
      if (ascii) {
        setSection(rawSection, rawSection);
      } else {
        const cleanHeader = trimBomEdge(header[1]);
        setSection(stripInvisibleAll(cleanHeader).trim(), stripInvisibleAll(rawUtf8SpaceToAscii(cleanHeader)).trim());
        if (section !== rawSection || policyLine !== line) changed = true;
      }
      corruptSection = false;
    } else if (policyLine.startsWith('[')) {
      // Never leave the previous section active after a malformed or unclosed header.
      setSection('', '');
      corruptSection = true;
      changed = true;
      continue;
    }
    // Keep the original bloom and PostProcessingEffectsManager sections.
    // This separate group configures the enhanced tone mapper and camera.
    if (corruptSection || sectionBlocked) {
      changed = true;
      continue;
    }
    if (header) {
      if (header[0] !== line) changed = true;
      selected.push(header[0]);
      continue;
    }
    // A quoted value can contain an ampersand without assigning another key.
    // Trailing '//' comments are only allowed when they carry no '=' or '&'.
    const chained = (line.includes('&') && !/^[a-z0-9_]+\s*=\s*"[^"]*"\s*(?:[#;].*|\/\/[^=&]*)?$/i.test(line)) ||
      (policyLine.includes('//') && hasUnsafeSlashTrailer(policyLine));
    // Keep existing native preferences. The stock mount table is authoritative.
    const key = /^([a-z0-9_]+)\s*=/i.exec(line)?.[1];
    const suspectMatch = !key ? /^([^=]+)=/.exec(policyLine)?.[1] : undefined;
    const suspectKey = suspectMatch
      ? stripFilterTrailing(stripFilterLeading(suspectMatch, true), true, true)
      : undefined;
    const normalizedSuspect = suspectKey ? (ascii ? suspectKey.trim() : stripInvisibleAll(suspectKey).trim()) : undefined;
    const matchKey = key ?? (normalizedSuspect && /^[a-z0-9_]+$/i.test(normalizedSuspect) ? normalizedSuspect : undefined);
    const altSuspect = !matchKey && suspectKey
      ? (ascii ? stripFilterLeading(suspectKey, true, true).trim() : stripInvisibleAll(stripFilterLeading(suspectKey, true, true)).trim())
      : undefined;
    const altKey = altSuspect && /^[a-z0-9_]+$/i.test(altSuspect) ? altSuspect : undefined;
    if (isForbiddenKey(sectionKey, matchKey) ||
        (altKey && isForbiddenKey(sectionKey, altKey)) ||
        (sectionKeySpaced && sectionKeySpaced !== sectionKey && (isForbiddenKey(sectionKeySpaced, matchKey) || (altKey && isForbiddenKey(sectionKeySpaced, altKey)))) ||
        hasUnsafePathValue(line, ascii) ||
        overridden?.(section, matchKey) ||
        policyLine.startsWith('.') ||
        chained || line.includes('\0')) {
      changed = true;
      continue;
    }
    selected.push(line);
  }
  return changed ? (selected.length ? selected.join('\n') + '\n' : '') : text;
}

// Preserve every byte of an unchanged save. Decode Latin-1 directly because
// browser TextDecoder aliases it to Windows-1252 and remaps bytes 80..9f.
function fastStockPath(path) {
  const len = path.length;
  let segStart = 0;
  let count = 0;
  let singleStart = 0, singleEnd = 0;
  for (let i = 0; i <= len; i++) {
    const c = i < len ? path.charCodeAt(i) : 0x2f;
    if (c === 0x2f || c === 0x5c) {
      if (i > segStart) {
        const first = path.charCodeAt(segStart);
        const last = path.charCodeAt(i - 1);
        if (first === 0x20 || last === 0x20 || last === 0x2e) return null;
        count++;
        if (count === 1) { singleStart = segStart; singleEnd = i; }
      }
      segStart = i + 1;
    } else if (c < 0x20 || c >= 0x80) {
      return null;
    }
  }
  if (count === 0 || count >= 2) return '';
  return (singleStart === 0 && singleEnd === len ? path : path.slice(singleStart, singleEnd)).toLowerCase();
}

export function mapStockRestore(path, bytes) {
  if (bytes?.buffer?.detached) throw new TypeError('Source buffer is detached');
  let name = fastStockPath(path);
  if (name === null) {
    const parts = [];
    let escaped = false;
    for (const rawSeg of path.replaceAll('\\', '/').split('/')) {
      let seg = stripFilterEdges(stripBidiFormat(rawSeg));
      if (seg && seg !== '.' && seg !== '..' && /[^.]/.test(seg)) seg = stripFilterTrailing(seg, true, false, true);
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (parts.length) parts.pop();
        else escaped = true;
        continue;
      }
      parts.push(seg);
    }
    name = (escaped ? '../' : '') + parts.join('/').toLowerCase();
  }
  if (!startup.has(name)) return bytes;
  const src = bytes.slice();
  let text = '';
  for (let i = 0; i < src.length; i += 8192)
    text += String.fromCharCode(...src.subarray(i, i + 8192));
  const clean = filterStockConfig(name, text);
  if (clean === text) return bytes;
  const mapped = new Uint8Array(clean.length);
  for (let i = 0; i < clean.length; i++) mapped[i] = clean.charCodeAt(i);
  return mapped;
}
