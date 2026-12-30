// The interface factor that earlier versions gave a saved layout, and the picture size a player names in the settings files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// boot.mjs keeps a fixed export list, so its internal display helpers are taken from the source as written.
const src = readFileSync(new URL('../public/native/boot.mjs', import.meta.url), 'utf8');
const piece = re => { const m = re.exec(src); assert.ok(m, String(re)); return m[0]; };
const { installedDisplay, uiFactor } = new Function([
  piece(/^const DISPLAY_KEYS = .*$/m), piece(/^function installedDisplay\(texts\) \{[\s\S]*?^\}$/m),
  piece(/^const OPTIONS_WINDOW = .*$/m), piece(/^function uiFactor\([\s\S]*?^\}$/m),
  'return { installedDisplay, uiFactor };'].join('\n'))();

const enc = s => new TextEncoder().encode(s);
// Settings files that name a picture size (made-up files, same keys).
const installed = installedDisplay([enc('[ClientGraphics]\n\twindowed=1\n'),
  enc('[ClientGraphics]\n\tscreenWidth=3840\n\tscreenHeight=2160\n[ClientUserInterface]\n\tuiScalingFactor=2.0\n')]);
test('display fit: the values are read from the settings files, last value wins', () => {
  assert.deepEqual(installed, { width: 3840, height: 2160, uiScale: 2 });
  assert.deepEqual(installedDisplay([enc('[ClientGraphics]\nscreenWidth = 1920\n'), enc('[ClientGraphics]\n\tscreenWidth=2560\n#x\n[Other]\n\tscreenHeight=9\n')]), { width: 2560 });
  assert.deepEqual(installedDisplay([undefined, enc('')]), {});
});

test('display fit: text keeps its size from 768 rows up, and no screen gets a layout under 768 units (the empty galaxy panel)', () => {
  // Live server, build F, 2026-12-22: at factor 1.0 the galaxy screen's name and Change Galaxy button collapse at
  // 720 layout units and are complete at 768; with the installed 2.0 kept at 1920x1080 (540 units) the panel was empty.
  for (const [w, h, f] of [[1280, 720, 0.937], [1366, 768, 1], [1600, 900, 1], [1920, 1080, 1], [2560, 1440, 1.333], [3840, 2160, 2]]) {
    const got = uiFactor(w, h, installed);
    assert.equal(got, f, `${w}x${h}`);
    assert.ok(h / got >= 768 - 1, `${w}x${h}: ${Math.round(h / got)} layout units`);
  }
  // the 1080-rows rule alone (factor 0.666 at 720) shrank text by a third; a fixed 1.0 left 720 units: both rejected
  assert.ok(uiFactor(1280, 720, installed) > 720 / 1080);
  assert.ok(720 / uiFactor(1280, 720, installed) >= 767);
});

