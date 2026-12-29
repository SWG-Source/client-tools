import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Normalized mirror pairs identified by E5-119:
//   - replacement/clientAudio/src/<path> -> <path>
//   - replacement/clientGraphics/<path> -> engine/client/library/clientGraphics/<path>
// GameAudio.cpp and GameAudioWebAudio.h drifted after E5-89/E5-102/E5-112 updated
// native/platform/ only; both are required to stay byte-identical here.
const FUNCTIONAL_MIRROR_PAIRS = [
  'engine/client/library/clientAudio/src/shared/FirstClientAudio.h',
  'engine/client/library/clientAudio/src/win32/Audio.cpp',
  'engine/client/library/clientAudio/src/win32/GameAudio.cpp',
  'engine/client/library/clientAudio/src/win32/GameAudio.h',
  'engine/client/library/clientAudio/src/win32/GameAudioMilesPan.h',
  'engine/client/library/clientAudio/src/win32/GameAudioMilesSpeakers.h',
  'engine/client/library/clientAudio/src/win32/GameAudioWebAudio.cpp',
  'engine/client/library/clientAudio/src/win32/GameAudioWebAudio.h',
  'engine/client/library/clientAudio/src/win32/SoundObject3d.cpp',
  'engine/client/library/clientGraphics/src/Bink/BinkVideo.cpp',
  'engine/client/library/clientGraphics/src/Bink/BinkVideo.h',
  'engine/client/library/clientGraphics/src/Bink/MovieAudio.h',
  'engine/client/library/clientGraphics/src/Bink/MovieAudioStream.cpp',
  'engine/client/library/clientGraphics/src/Bink/MovieAudioWaveOut.cpp',
  'engine/client/library/clientGraphics/src/Bink/MovieDecoder.cpp',
  'engine/client/library/clientGraphics/src/Bink/MovieDecoder.h',
  'engine/client/library/clientGraphics/src/Bink/MoviePlayer.cpp',
  'engine/client/library/clientGraphics/src/Bink/MovieVideo.cpp',
  'engine/client/library/clientGraphics/src/Bink/MovieVideo.h',
  'engine/client/library/clientGraphics/src/shared/VideoList.cpp',
];

// Single-line doc-comment drift since initial import bedd71c:
//   platform:    "// (tests/nextgen_fallback_test.cpp) runs it without ConfigFile."
//   replacement: "// (app/tests/audio_nextgen_fallback_test.cpp) runs it without ConfigFile."
// All non-comment code lines and line counts must remain identical.
const COMMENT_ONLY_MIRROR_PAIRS = [
  'engine/client/library/clientAudio/src/win32/AudioNextGenFallback.h',
];

const ALL_MIRROR_PAIRS = [...FUNCTIONAL_MIRROR_PAIRS, ...COMMENT_ONLY_MIRROR_PAIRS].sort();

function replacementPathFor(normalized) {
  if (normalized.startsWith('engine/client/library/clientAudio/')) {
    return `native/replacement/clientAudio/src/${normalized}`;
  }
  if (normalized.startsWith('engine/client/library/clientGraphics/')) {
    return `native/replacement/clientGraphics/${normalized.slice('engine/client/library/clientGraphics/'.length)}`;
  }
  throw new Error(`No replacement mirror rule for ${normalized}`);
}

function platformPathFor(normalized) {
  return `native/platform/${normalized}`;
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(relative(ROOT, full).split(sep).join('/'));
  }
  return out;
}

function discoverMirrorPairs() {
  const platDir = join(ROOT, 'native/platform');
  const replDir = join(ROOT, 'native/replacement');
  const platSet = new Set(walkFiles(platDir).map(p => p.slice('native/platform/'.length)));
  const found = [];
  for (const rp of walkFiles(replDir)) {
    const rel = rp.slice('native/replacement/'.length);
    let norm = null;
    if (rel.startsWith('clientAudio/src/')) {
      norm = rel.slice('clientAudio/src/'.length);
    } else if (rel.startsWith('clientGraphics/')) {
      norm = `engine/client/library/clientGraphics/${rel.slice('clientGraphics/'.length)}`;
    }
    if (norm && platSet.has(norm)) found.push(norm);
  }
  return found.sort();
}

test('native mirror layout matches the 21 known normalized pairs (20 functional + 1 comment-only)', () => {
  assert.equal(FUNCTIONAL_MIRROR_PAIRS.length, 20);
  assert.equal(COMMENT_ONLY_MIRROR_PAIRS.length, 1);
  assert.deepEqual(discoverMirrorPairs(), ALL_MIRROR_PAIRS);
});

test('all 20 functional clientAudio and Bink mirror pairs are byte-identical', () => {
  const mismatches = [];
  for (const norm of FUNCTIONAL_MIRROR_PAIRS) {
    const platRel = platformPathFor(norm);
    const replRel = replacementPathFor(norm);
    const platAbs = join(ROOT, platRel);
    const replAbs = join(ROOT, replRel);
    assert.ok(existsSync(platAbs), `Missing platform mirror file: ${platRel}`);
    assert.ok(existsSync(replAbs), `Missing replacement mirror file: ${replRel}`);
    const platBuf = readFileSync(platAbs);
    const replBuf = readFileSync(replAbs);
    if (!platBuf.equals(replBuf)) {
      mismatches.push(
        `${norm}\n` +
        `  platform:    ${platRel} (${platBuf.length} B, sha256=${sha256(platBuf)})\n` +
        `  replacement: ${replRel} (${replBuf.length} B, sha256=${sha256(replBuf)})`,
      );
    }
  }
  assert.equal(
    mismatches.length,
    0,
    `Detected mirror drift between native/platform and native/replacement:\n${mismatches.join('\n')}`,
  );
});

test('AudioNextGenFallback.h matches on every non-comment code line (comment-only drift allowed)', () => {
  for (const norm of COMMENT_ONLY_MIRROR_PAIRS) {
    const platRel = platformPathFor(norm);
    const replRel = replacementPathFor(norm);
    const platAbs = join(ROOT, platRel);
    const replAbs = join(ROOT, replRel);
    assert.ok(existsSync(platAbs), `Missing platform mirror file: ${platRel}`);
    assert.ok(existsSync(replAbs), `Missing replacement mirror file: ${replRel}`);

    const platText = readFileSync(platAbs, 'utf8');
    const replText = readFileSync(replAbs, 'utf8');
    const platLines = platText.split('\n');
    const replLines = replText.split('\n');
    assert.equal(
      platLines.length,
      replLines.length,
      `${norm}: line count differs (platform=${platLines.length}, replacement=${replLines.length})`,
    );

    const codeDiffs = [];
    for (let i = 0; i < platLines.length; i += 1) {
      if (platLines[i] === replLines[i]) continue;
      const bothCommentOnly = /^\s*\/\//.test(platLines[i]) && /^\s*\/\//.test(replLines[i]);
      if (!bothCommentOnly) {
        codeDiffs.push(
          `line ${i + 1}:\n  platform:    ${JSON.stringify(platLines[i])}\n  replacement: ${JSON.stringify(replLines[i])}`,
        );
      }
    }
    assert.equal(
      codeDiffs.length,
      0,
      `${norm}: non-comment drift detected:\n${codeDiffs.join('\n')}`,
    );
  }
});
