import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Companion to test/native-audio-mirror-parity.test.js:
//   - native-audio-mirror-parity.test.js checks that the two mirrors match EACH OTHER.
//   - This file checks that NEITHER mirror was rolled back to a stale freeze by sync-fork.sh
//     (losing E5-89, E5-102, P2-ca41c3b2, or E5-304 fixes in lockstep across both copies).
const GAMEAUDIO_CPP_MIRRORS = [
  'native/platform/engine/client/library/clientAudio/src/win32/GameAudio.cpp',
  'native/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32/GameAudio.cpp',
];

const GAMEAUDIO_WEBAUDIO_H_MIRRORS = [
  'native/platform/engine/client/library/clientAudio/src/win32/GameAudioWebAudio.h',
  'native/replacement/clientAudio/src/engine/client/library/clientAudio/src/win32/GameAudioWebAudio.h',
];

// Strip C/C++ line and block comments while keeping newlines and string/char literals intact.
function stripComments(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < n) {
        out += source[i];
        if (source[i] === '\\' && i + 1 < n) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

// Extract the body of the first C++ block whose header matches `headerRe`.
// Expects comment-stripped source so braces inside comments cannot skew matching.
function extractBlock(code, headerRe) {
  const m = headerRe.exec(code);
  if (!m) return null;
  let braceStart = m.index + m[0].length - 1;
  while (braceStart < code.length && code[braceStart] !== '{') {
    braceStart += 1;
  }
  if (braceStart >= code.length || code[braceStart] !== '{') return null;

  let depth = 0;
  for (let i = braceStart; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < code.length) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (code[i] === quote) break;
        i += 1;
      }
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return code.slice(braceStart + 1, i);
    }
  }
  return null;
}

// Find whether a top-level `#include <header>` exists at preprocessor depth 0 (unconditional).
function findUnconditionalIncludeIndex(code, headerName) {
  const escaped = headerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const includeRe = new RegExp(`^\\s*#\\s*include\\s*<${escaped}>`);
  const ifRe = /^\s*#\s*(?:if|ifdef|ifndef)\b/;
  const endifRe = /^\s*#\s*endif\b/;
  const lines = code.split(/\r?\n/);
  let depth = 0;
  let offset = 0;
  for (const line of lines) {
    if (ifRe.test(line)) {
      depth += 1;
    } else if (endifRe.test(line)) {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && includeRe.test(line)) {
      return offset;
    }
    offset += line.length + 1;
  }
  return -1;
}

function makeFailure(patchId, contractId, relPath, reason) {
  return {
    patchId,
    contractId,
    relPath,
    reason,
    message:
      `[${patchId}] ${contractId} FAILED in ${relPath}: ${reason} ` +
      `(possible stale-freeze rollback via sync-fork.sh; re-apply ${patchId} to both mirrors)`,
  };
}

function checkGameAudioWebAudioHeader(source, relPath) {
  const code = stripComments(source);
  const failures = [];

  const stdintIdx = findUnconditionalIncludeIndex(code, 'stdint.h');
  const webAudioIdx = findUnconditionalIncludeIndex(code, 'emscripten/webaudio.h');
  if (stdintIdx === -1) {
    failures.push(
      makeFailure(
        'E5-89',
        'stdint-include',
        relPath,
        'missing unconditional #include <stdint.h> required for uint32_t in standalone header builds',
      ),
    );
  } else if (webAudioIdx !== -1 && stdintIdx > webAudioIdx) {
    failures.push(
      makeFailure(
        'E5-89',
        'stdint-include',
        relPath,
        '#include <stdint.h> must appear before #include <emscripten/webaudio.h>',
      ),
    );
  }

  return failures;
}

function checkGameAudioCpp(source, relPath) {
  const code = stripComments(source);
  const failures = [];

  // ---- E5-89: webProcess bounds/null guards, distinct thread-start failure code, leak-free webOpen ----
  const webProcessBody = extractBlock(code, /\bstatic\s+bool\s+webProcess\s*\([^)]*\)\s*\{/);
  if (!webProcessBody) {
    failures.push(
      makeFailure('E5-89', 'webprocess-present', relPath, 'could not locate static bool webProcess(...) body'),
    );
  } else {
    const entryGuardRe = /if\s*\(\s*!userData\s*\|\|\s*numOutputs\s*<\s*1\s*\|\|\s*!outputs\s*\)\s*return\s+true\s*;/;
    const derefRe = /static_cast\s*<\s*WebOut\s*\*\s*>\s*\(\s*userData\s*\)/;
    const entryMatch = entryGuardRe.exec(webProcessBody);
    const derefMatch = derefRe.exec(webProcessBody);
    const frameGuardRe = /if\s*\(\s*n\s*<=\s*0\s*\|\|\s*frames\s*<=\s*0\s*\|\|\s*!o\.data\s*\)\s*return\s+true\s*;/;

    if (!entryMatch) {
      failures.push(
        makeFailure(
          'E5-89',
          'webprocess-entry-guards',
          relPath,
          'webProcess missing null/bounds guard `if (!userData || numOutputs < 1 || !outputs) return true;`',
        ),
      );
    } else if (derefMatch && entryMatch.index > derefMatch.index) {
      failures.push(
        makeFailure(
          'E5-89',
          'webprocess-entry-guards',
          relPath,
          'webProcess dereferences userData before null-checking `!userData || numOutputs < 1 || !outputs`',
        ),
      );
    }
    if (!frameGuardRe.test(webProcessBody)) {
      failures.push(
        makeFailure(
          'E5-89',
          'webprocess-frame-guards',
          relPath,
          'webProcess missing output frame guard `if (n <= 0 || frames <= 0 || !o.data) return true;`',
        ),
      );
    }
    if (!/w\.active\.load\s*\(\s*\)\s*&&\s*n\s*==\s*w\.channels\s*&&\s*frames\s*<=\s*w\.scratchFrames\s*&&\s*w\.scratch\b/.test(webProcessBody)) {
      failures.push(
        makeFailure(
          'E5-89',
          'webprocess-scratch-guard',
          relPath,
          'webProcess missing `&& w.scratch` null check before calling render(w.scratch, ...)',
        ),
      );
    }
  }

  const webThreadReadyBody = extractBlock(code, /\bstatic\s+void\s+webThreadReady\s*\([^)]*\)\s*\{/);
  if (!webThreadReadyBody || !/if\s*\(\s*!success\s*\)\s*\{\s*webFinish\s*\(\s*w\s*,\s*-2\s*\)\s*;\s*return\s*;\s*\}/.test(webThreadReadyBody)) {
    failures.push(
      makeFailure(
        'E5-89',
        'webthreadready-distinct-failure',
        relPath,
        'webThreadReady must report `webFinish(w, -2)` when !success to distinguish worklet thread-start failure from timeout/other failures',
      ),
    );
  }

  const webReleaseBody = extractBlock(
    code,
    /\bstatic\s+void\s+webReleaseResources\s*\(\s*WebOut\s*\*\s*w\s*,\s*bool\s+freeStack\s*\)\s*\{/,
  );
  if (
    !webReleaseBody ||
    !/if\s*\(\s*w->scratch\s*\)\s*\{\s*free\s*\(\s*w->scratch\s*\)\s*;\s*w->scratch\s*=\s*nullptr\s*;\s*w->scratchFrames\s*=\s*0\s*;\s*\}/.test(webReleaseBody) ||
    !/if\s*\(\s*freeStack\s*&&\s*w->stack\s*\)\s*\{\s*free\s*\(\s*w->stack\s*\)\s*;\s*w->stack\s*=\s*nullptr\s*;\s*\}/.test(webReleaseBody)
  ) {
    failures.push(
      makeFailure(
        'E5-89',
        'webreleaseresources-helper',
        relPath,
        'missing webReleaseResources(WebOut *w, bool freeStack) freeing w->scratch unconditionally and w->stack only when freeStack is true',
      ),
    );
  }

  const webOpenBody = extractBlock(code, /\bstatic\s+bool\s+webOpen\s*\([^)]*\)\s*\{/);
  if (!webOpenBody) {
    failures.push(
      makeFailure('E5-89', 'webopen-present', relPath, 'could not locate static bool webOpen(...) body'),
    );
  } else {
    if (!/if\s*\(\s*sem_init\s*\(\s*&w->done\s*,\s*0\s*,\s*0\s*\)\s*!=\s*0\s*\)\s*\{\s*delete\s+w\s*;\s*return\s+false\s*;\s*\}/.test(webOpenBody)) {
      failures.push(
        makeFailure(
          'E5-89',
          'webopen-sem-init-check',
          relPath,
          'webOpen must check sem_init(&w->done, 0, 0) != 0 and delete w on failure',
        ),
      );
    }
    const ctxFailBlock = extractBlock(
      webOpenBody,
      /if\s*\(\s*!w->context\s*\|\|\s*w->rate\s*!=\s*int\s*\(\s*outputRate\s*\)\s*\)\s*\{/,
    );
    if (
      !ctxFailBlock ||
      !/webReleaseResources\s*\(\s*w\s*,\s*true\s*\)\s*;/.test(ctxFailBlock) ||
      !/sem_destroy\s*\(\s*&w->done\s*\)\s*;/.test(ctxFailBlock) ||
      !/\bdelete\s+w\s*;/.test(ctxFailBlock)
    ) {
      failures.push(
        makeFailure(
          'E5-89',
          'webopen-context-cleanup',
          relPath,
          'webOpen context/rate failure path must call webReleaseResources(w, true), sem_destroy(&w->done), and delete w',
        ),
      );
    }
    const allocFailBlock = extractBlock(webOpenBody, /if\s*\(\s*!w->scratch\s*\|\|\s*!w->stack\s*\)\s*\{/);
    if (
      !allocFailBlock ||
      !/webReleaseResources\s*\(\s*w\s*,\s*true\s*\)\s*;/.test(allocFailBlock) ||
      !/sem_destroy\s*\(\s*&w->done\s*\)\s*;/.test(allocFailBlock) ||
      !/\bdelete\s+w\s*;/.test(allocFailBlock)
    ) {
      failures.push(
        makeFailure(
          'E5-89',
          'webopen-alloc-cleanup',
          relPath,
          'webOpen allocation failure path must call webReleaseResources(w, true), sem_destroy(&w->done), and delete w',
        ),
      );
    }
    const startFailBlock = extractBlock(webOpenBody, /if\s*\(\s*w->result\.load\s*\(\s*\)\s*!=\s*1\s*\)\s*\{/);
    const startFailReleaseMatch = startFailBlock
      ? /\bwebReleaseResources\s*\(\s*w\s*,\s*([^)]+)\)\s*;/.exec(startFailBlock)
      : null;
    if (
      !startFailBlock ||
      !/\bwebStop\s*\(\s*\)\s*;/.test(startFailBlock) ||
      !startFailReleaseMatch ||
      !/\bsem_destroy\s*\(\s*&w->done\s*\)\s*;/.test(startFailBlock)
    ) {
      failures.push(
        makeFailure(
          'E5-89',
          'webopen-start-fail-cleanup',
          relPath,
          'webOpen post-webStart failure path must call webStop(), webReleaseResources(w, false), and sem_destroy(&w->done)',
        ),
      );
    }

    // ---- E5-304: never free w->stack after webStart() (musl global thread-list heap UAF) ----
    // _emscripten_init_pthread() synchronously links w->stack into musl's global thread list
    // before addModule() runs, with no unlink path on failure.
    const directStackFreeRe = /\bfree\s*\(\s*w->stack\s*\)/;
    const isUnsafeStackFreeAfterStart = (text) => {
      const releaseCalls = [...text.matchAll(/\bwebReleaseResources\s*\(\s*w\s*,\s*([^)]+)\)\s*;/g)];
      return (
        releaseCalls.some((m) => m[1].trim() !== 'false') ||
        directStackFreeRe.test(text)
      );
    };
    const webStartIdx = webOpenBody.search(/\bonMain\s*\(\s*webStart\s*,\s*w\s*\)\s*;/);
    const startFailBadRelease =
      startFailBlock &&
      (!startFailReleaseMatch || isUnsafeStackFreeAfterStart(startFailBlock));
    const postStartBadRelease =
      webStartIdx !== -1 && isUnsafeStackFreeAfterStart(webOpenBody.slice(webStartIdx));
    if (startFailBadRelease || postStartBadRelease) {
      failures.push(
        makeFailure(
          'E5-304',
          'webopen-no-post-webstart-stack-free',
          relPath,
          'webOpen must call webReleaseResources(w, false) after webStart() and must NOT pass `res == -2`, `true`, or call `free(w->stack)` ' +
            '(_emscripten_init_pthread links w->stack into musl\'s global thread list before addModule() runs with no unlink path)',
        ),
      );
    }
  }

  // ---- E5-102 (aligned with P2 ca41c3b2): unconditional <atomic>, no GameMovieStream phase reset, atomic latency, zero-byte memcpy guard ----
  if (findUnconditionalIncludeIndex(code, 'atomic') === -1) {
    failures.push(
      makeFailure(
        'E5-102',
        'unconditional-atomic-include',
        relPath,
        'missing unconditional top-level #include <atomic> (outside #ifdef guards)',
      ),
    );
  }

  // AV-10/AV-11 renamed the movie stream's render() to renderBus(mix, frames, layout); the E5-102 checks apply to either.
  const movieStructBody = extractBlock(code, /\bstruct\s+GameMovieStream\b[^{]*\{/);
  const movieRenderBody = movieStructBody
    ? extractBlock(movieStructBody, /\bvoid\s+render(?:Bus)?\s*\([^)]*\)\s*\{/)
    : null;
  if (!movieRenderBody) {
    failures.push(
      makeFailure(
        'E5-102',
        'gamemoviestream-render-present',
        relPath,
        'could not locate GameMovieStream::render(...) body',
      ),
    );
  } else {
    // P2 audio ca41c3b2 explicitly dropped the GameMovieStream underrun `if (phase >= 1) phase = 0;`
    // reset: underrun returns before phase advances, and resetting replays an already-passed frame
    // (up to 1 frame drift per underrun).
    const phaseResetRe = /\bif\s*\(\s*phase\s*>=\s*1(?:\.0f?)?\s*\)\s*(?:\{\s*)?phase\s*=\s*0(?:\.0f?)?\s*;/;
    if (phaseResetRe.test(movieRenderBody)) {
      const reason =
        'GameMovieStream::render must NOT reset `if (phase >= 1) phase = 0;` ' +
        '(replays an already-passed input frame on underrun; dropped in P2 ca41c3b2)';
      failures.push({
        patchId: 'P2-ca41c3b2',
        contractId: 'gamemoviestream-no-phase-reset',
        relPath,
        reason,
        message: `[P2-ca41c3b2] gamemoviestream-no-phase-reset FAILED in ${relPath}: ${reason}`,
      });
    }
  }

  const mixerBody = extractBlock(code, /\bstruct\s+GameMixer\b[^{]*\{/);
  if (!mixerBody || !/\bstd::atomic\s*<\s*int\s*>\s+latency\s*\{\s*0\s*\}\s*;/.test(mixerBody)) {
    failures.push(
      makeFailure(
        'E5-102',
        'gamemixer-atomic-latency',
        relPath,
        'GameMixer must declare `std::atomic<int> latency{0};`',
      ),
    );
  }
  if (!/\bint\s+latency\s*\(\s*\)\s*\{\s*return\s+mixer\s*\?\s*mixer->latency\.load\s*\(\s*std::memory_order_acquire\s*\)\s*:\s*0\s*;\s*\}/.test(code)) {
    failures.push(
      makeFailure(
        'E5-102',
        'gameaudio-latency-acquire-load',
        relPath,
        'GameAudio::latency() must read mixer->latency via `.load(std::memory_order_acquire)`',
      ),
    );
  }

  if (webOpenBody) {
    const storeRe = /mixer->latency\.store\s*\(\s*w->latencyMs\s*,\s*std::memory_order_release\s*\)\s*;/;
    const activeRe = /w->active\.store\s*\(\s*1\s*\)\s*;/;
    const storeMatch = storeRe.exec(webOpenBody);
    const activeMatch = activeRe.exec(webOpenBody);
    if (!storeMatch) {
      failures.push(
        makeFailure(
          'E5-102',
          'webopen-latency-release-store',
          relPath,
          'webOpen must publish latency via `mixer->latency.store(w->latencyMs, std::memory_order_release);`',
        ),
      );
    } else if (activeMatch && storeMatch.index > activeMatch.index) {
      failures.push(
        makeFailure(
          'E5-102',
          'webopen-latency-release-store',
          relPath,
          'webOpen must store mixer->latency BEFORE `w->active.store(1);`',
        ),
      );
    }
    if (/mixer->latency\s*=/.test(webOpenBody)) {
      failures.push(
        makeFailure(
          'E5-102',
          'webopen-latency-no-plain-assign',
          relPath,
          'webOpen must not use a plain `mixer->latency = ...` assignment',
        ),
      );
    }
  }

  const startBody = extractBlock(code, /\bHDIGDRIVER\s+start\s*\([^)]*\)\s*\{/);
  if (
    !startBody ||
    !/mixer->latency\.store\s*\([^;]+,\s*std::memory_order_release\s*\)\s*;/.test(startBody) ||
    /mixer->latency\s*=/.test(startBody)
  ) {
    failures.push(
      makeFailure(
        'E5-102',
        'start-latency-release-store',
        relPath,
        'start() must write mixer->latency via `.store(..., std::memory_order_release)` with no plain assignment',
      ),
    );
  }

  const movieWriteBody = extractBlock(code, /\bint\s+swg_movie_audio_write\s*\([^)]*\)\s*\{/);
  if (
    !movieWriteBody ||
    !/if\s*\(\s*count\s*>\s*first\s*\)\s*memcpy\s*\(\s*m->ring\s*,\s*pcm\s*\+\s*first\s*,\s*\(\s*count\s*-\s*first\s*\)\s*\*\s*sizeof\s*\(\s*short\s*\)\s*\)\s*;/.test(movieWriteBody)
  ) {
    failures.push(
      makeFailure(
        'E5-102',
        'movie-write-zero-memcpy-guard',
        relPath,
        'swg_movie_audio_write must guard the wrap-around memcpy with `if (count > first)`',
      ),
    );
  }

  return failures;
}

for (const relPath of GAMEAUDIO_WEBAUDIO_H_MIRRORS) {
  test(`GameAudioWebAudio.h retains E5-89 contracts in ${relPath}`, () => {
    const absPath = join(ROOT, relPath);
    assert.ok(existsSync(absPath), `Missing mirror file: ${relPath}`);
    const failures = checkGameAudioWebAudioHeader(readFileSync(absPath, 'utf8'), relPath);
    assert.equal(
      failures.length,
      0,
      `GameAudioWebAudio.h contract regressions in ${relPath}:\n${failures.map((f) => f.message).join('\n')}`,
    );
  });
}

for (const relPath of GAMEAUDIO_CPP_MIRRORS) {
  test(`GameAudio.cpp retains E5-89, E5-102, P2-ca41c3b2, and E5-304 contracts in ${relPath}`, () => {
    const absPath = join(ROOT, relPath);
    assert.ok(existsSync(absPath), `Missing mirror file: ${relPath}`);
    const failures = checkGameAudioCpp(readFileSync(absPath, 'utf8'), relPath);
    assert.equal(
      failures.length,
      0,
      `GameAudio.cpp contract regressions in ${relPath}:\n${failures.map((f) => f.message).join('\n')}`,
    );
  });
}
