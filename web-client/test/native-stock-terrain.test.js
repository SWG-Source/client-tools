import assert from 'node:assert/strict';
import test from 'node:test';
import { historicalFiles } from '../lib/native-historical.js';
import { mapStockRestore } from '../public/native/stock.mjs';

const fileNames = ['client.cfg', 'live.cfg', 'options.cfg', 'user.cfg', 'preload.cfg', 'login.cfg'];
const paths = [
  ['installation', (name, bytes) => historicalFiles(new Map([[name, bytes]])).get(name)],
  ['profile', (name, bytes) => mapStockRestore(name, bytes)],
];

for (const [source, read] of paths) {
  test('Historical removes EXTRA terrain controls from the ' + source + ' only within ClientTerrain', () => {
    const keep = ['[ClientTerrain]', 'radialFlora=1', 'threshold=4', 'floraDistance=87'];
    const game = ['[ClientGame]', 'materialRepeat=2', 'cameraHeight=1.8'];
    const extras = ['terrainHexBlend=1', 'TERRAINFANNORMALS = 1', 'materialRepeat=2', 'farTreeProfile=2',
      'groundCoverLighting=1', 'groundCoverCrossMeters=48', 'outdoorSkyFillPercent=11', 'layeredHazePercent=80',
      'distanceFogPercent=85', 'previewCyclePercent=35', 'marshUnderstoryMeters=15', 'terrainLandscape=1',
      'terrainPreserveVariance=1', 'terrainFlightResponse=1', 'terrainBatchPacking=1', 'keepMaterialVariants=1'];
    const lines = [...keep, ...extras, ...game];
    const bytes = Buffer.from(lines.join('\r\n') + '\r\n');
    for (const name of fileNames) {
      assert.equal(Buffer.from(read(name, bytes)).toString(), [...keep, ...game, ''].join('\n'));
      const plain = Buffer.from([...keep, ...game].join('\r\n'));
      assert.equal(read(name, plain), plain);
      const folded = Buffer.from('[clientterrain]\nTerrainDetailContinuity=1\nthreshold=3');
      assert.equal(Buffer.from(read(name, folded)).toString(), '[clientterrain]\nthreshold=3\n');
    }
    assert.equal(bytes.toString(), lines.join('\r\n') + '\r\n');
    assert.equal(mapStockRestore('profiles/user.cfg', bytes), bytes);
  });
}

for (const [source, read] of paths) {
  test('Historical does not replay slash-prefixed assignments or quoted absolute paths from the ' + source, () => {
    for (const name of fileNames) {
      // This must be the only removed line, exercising the original-bytes path.
      const chained = Buffer.from('[SharedFile]\r\n// notes=example & searchTOC_00_0=sku2_client.toc\r\n');
      assert.equal(Buffer.from(read(name, chained)).toString(), '[SharedFile]\n');
      const note = Buffer.from('[ClientGame]\n// plain note\nlabels="a&b"\n');
      assert.equal(read(name, note), note);
      const files = Buffer.from('[ClientGame]\nfile="C:\\Local Folder\\day"\nother="/absolute/path"\nkeep="relative/image"\n');
      assert.equal(Buffer.from(read(name, files)).toString(), '[ClientGame]\nkeep="relative/image"\n');
    }
  });
}

test('an ampersand in a comment cannot drop a stock include or carry a second assignment', () => {
  for (const [, read] of paths) {
    const text = '.include "login.cfg" ; Accounts & settings\n.include "user.cfg" # A & B\n';
    assert.equal(Buffer.from(read('client.cfg', Buffer.from(text))).toString(),
      '.include "login.cfg"\n.include "user.cfg"\n');
  }
});

for (const [source, read] of paths) {
  test('Historical keeps native section boundaries and disables enhanced display overrides in the ' + source, () => {
    const text = [
      '[ClientGame]', 'label=first', '[ClientAudio] # Sound & Music', 'music=0',
      '[ClientGraphics/PostProcessing]', 'enableHdr=1', 'exposureEV=2', 'aaMode=2',
      'enableAnamorphic=1', 'whiteBalanceKelvin=7100', 'enableBloom=0', 'enableDof=1',
      '[ClientGraphics/PostProcessingEffectsManager]', 'enabled=1',
      '[ClientGame/Bloom]', 'enabled=1', '[ClientGraphics]', 'squarePixelWorldCamera=1', 'screenHeight=1080',
      '[SharedFile]', 'TOCTreePath=alternate', 'useFileCaching=1',
    ];
    const expect = [
      '[ClientGame]', 'label=first', '[ClientAudio]', 'music=0',
      '[ClientGraphics/PostProcessingEffectsManager]', 'enabled=1',
      '[ClientGame/Bloom]', 'enabled=1', '[ClientGraphics]', 'screenHeight=1080',
      '[SharedFile]', 'useFileCaching=1', '',
    ];
    const bytes = Buffer.from(text.join('\n'));
    assert.equal(Buffer.from(read('user.cfg', bytes)).toString(), expect.join('\n'));
    assert.equal(bytes.toString(), text.join('\n'));
  });
}
