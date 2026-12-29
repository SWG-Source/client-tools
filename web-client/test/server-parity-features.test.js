import test from 'node:test';
import assert from 'node:assert/strict';
import { PARITY_RUNTIME_KEYS, createLiveBridgeOrchestrator } from '../lib/parity/live-bridge-orchestrator.js';
import { buildAllScenarios } from '../lib/parity/protocol-simulator.js';


test('orchestrator runs exactly the 8 parity tiers', () => {
  const orch = createLiveBridgeOrchestrator();

  assert.deepEqual(PARITY_RUNTIME_KEYS, [
    'worldEnv',
    'hud',
    'interaction',
    'combat',
    'character',
    'economy',
    'galaxy',
    'space',
  ]);
  assert.deepEqual(Object.keys(orch.runtimes), PARITY_RUNTIME_KEYS);

  const snap = orch.getSnapshot();
  assert.deepEqual(Object.keys(snap.tiers), PARITY_RUNTIME_KEYS);

  const scenarios = buildAllScenarios();
  const pktRes = orch.ingestPacket(scenarios[0].packets[0].bytes);
  assert.equal(pktRes.ok, true);
  assert.deepEqual(pktRes.errors, []);
});
