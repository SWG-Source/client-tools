// Check the three raw #proof textContent records saved by the isolated driver.
// Keep the HTML samples independent of any automation/browser dependencies.
import assert from 'node:assert/strict';
import {validateIdle} from './idle.mjs';
import {readFileSync} from 'node:fs';

function accepted(row) {
  assert.equal(row.ok,true,row.error || row.phase);
  assert.equal(row.phase,'done');
  assert.equal(row.error,undefined);
}
function fields(row,expected,where) {
  assert.ok(row && typeof row==='object' && !Array.isArray(row),where+' missing record');
  for (const [key,value] of Object.entries(expected))
    assert.equal(row[key],value,where+' '+key+' expected '+value+', saw '+row[key]);
}
function distinctCheckpoints(rows) {
  const labels=rows.map(c=>c?.label);
  assert.ok(labels.every(v=>typeof v==='string' && v.trim()) && new Set(labels).size===rows.length,
    'missing or duplicate checkpoint label');
}
function rgba(actual,expected,where='static sample') {
  assert.ok(Array.isArray(actual) && actual.length===4 &&
    actual.every((v,i)=>Number.isInteger(v) && v>=0 && v<=255 && Math.abs(v-expected[i])<=1),
    where+' expected '+expected+', saw '+actual);
}
function staticUploads(r) {
  accepted(r);
  assert.equal(r.fixture,'classic-webgl2-engine-static-v2');
  fields(r.bytes,{mesh:98304,texture:65536,oneReplica:163840},'static payload');
  const saved=[0,0,163840,327680,262144,163840,327680,229376,65536,0,0];
  const sessions=[0,1,2,3,3,2,3,3,2,1,0], refs=[0,2,4,6,5,4,6,5,3,2,0];
  const hits=[0,0,2,4,4,4,6,6,6,6,6];
  assert.equal(r.checkpoints.length,saved.length);
  distinctCheckpoints(r.checkpoints);
  for (const [i,c] of r.checkpoints.entries()) {
    const unique=sessions[i]?163840:0;
    fields(c,{live:sessions[i],activeRefs:refs[i],hits:hits[i],misses:i?2:0,
      savedBytes:saved[i],uniqueBytes:unique,logicalBytes:unique+saved[i],
      activeObjects:unique?2:0,witnessBytes:unique},'static checkpoint '+i);
  }
  fields(r.programDisposal,{controlError:1282,unboundBeforeSwitch:true,siblingError:0,
    restored:true,released:true},'active program disposal');
  assert.deepEqual(r.retired,['A','B','A2','C']);
  assert.deepEqual(r.samples.map(s=>s.client),['A','B','C','A','B','C','B','A2','A2','B','C','A2','C']);
  const colors={A:[213,97,43,255],B:[97,43,213,255],C:[43,213,97,255],A2:[213,97,43,255]};
  for (const [i,s] of r.samples.entries()) {
    const expected=i===3?[21,154,232,255]:i===8?[17,31,41,255]:colors[s.client];
    rgba(s.center,expected); rgba(s.display,expected);
    rgba(s.edge,i===8?expected:colors[s.client]);
  }
  return {threeClientPeak:r.checkpoints[3].savedBytes};
}
function workers(r,n) {
  accepted(r);
  validateIdle(r.idle,assert.ok,n===2?0:1);
  // The four measured phases run sequentially under proof.mjs's 48-second watchdog.
  assert.ok(r.idle.reduce((ms,row)=>ms+row.elapsed,0)<48000,'idle phases exceed the fixture watchdog');
  assert.equal(r.fixture,'classic-pthread-host-v6');
  assert.equal(r.size,n);
  assert.deepEqual(r.sceneKeys,['rori','naboo']);
  fields(r,{payloadPerReplica:163840,virtualHeapBytes:n*48*1024*1024},'opening '+n+' clients');
  assert.equal(r.owners,1);
  assert.equal(r.cancelRecovered,true);
  assert.equal(r.returnedToStart,true);
  assert.equal(r.clients.length,n+1);
  assert.equal(r.meter.draws,'1/'+n+' drawing');
  assert.equal(r.meter.background,'false');
  assert.equal(r.meter.shared,n===2?'Est. 160 KiB shared':'Est. 1.1 MiB shared');
  const names=r.clients.map(c=>c.name);
  assert.deepEqual(names,Array.from({length:n+1},(_,i)=>'client-'+(i+1)));
  // Independent expected stripe values for the three possible draws per client.
  const stripes=[
    [[106,138,171,255],[114,146,163,255],[122,154,155,255]],
    [[138,170,139,255],[146,178,131,255],[154,186,123,255]]
  ];
  for (const [i,c] of r.clients.entries()) {
    assert.equal(c.planet,i%2?'naboo':'rori');
    assert.equal(c.boundByHost,true); assert.equal(c.staleRejected,true);
    assert.equal(c.detached,true);
    assert.equal(c.presentations,2+r.turns.filter(t=>t.selected===c.name).length);
    fields(c,{heapBytes:48*1024*1024},c.name);
    assert.ok(Array.isArray(c.vectors) && c.vectors.length===c.presentations-1,c.name+' missing vector samples');
    for (const [j,v] of c.vectors.entries()) {
      const where=c.name+' vector stage '+(j+1);
      fields(v,{stage:j+1},where);
      rgba(v.gl,stripes[i%2][j],where+' GL');
      rgba(v.presented,stripes[i%2][j],where+' canvas');
    }
  }
  assert.deepEqual(r.turns.map(t=>t.selected),[
    ...names.slice(0,n),null,names[n/2-1],names[n],names[n-1]]);
  for (const [i,t] of r.turns.entries()) {
    assert.equal(t.topFocus,true); assert.equal(t.visible,'visible');
    assert.equal(t.requested,n); assert.equal(t.samples.length,n);
    assert.deepEqual(t.actualFocus,t.selected?[t.selected]:[]);
    const live=names.slice(0,n);
    if (i>=n+2) live[n/2-1]=names[n];
    assert.deepEqual(t.samples.map(c=>c.client).sort(),live.sort());
    for (const s of t.samples) {
      const active=s.client===t.selected;
      assert.equal(s.active,active); assert.equal(s.nativeHidden,!active);
      assert.equal(s.draws,Number(active)); assert.equal(s.frames,Number(active));
    }
  }
  const counts=[
    ...Array.from({length:n},(_,i)=>i+1),
    ...Array(n+2).fill(n),n-1,n,n,n,...Array.from({length:n},(_,i)=>n-i-1)
  ];
  assert.deepEqual(r.checks.map(c=>c.count),counts);
  distinctCheckpoints(r.checks);
  for (const [i,c] of r.checks.entries()) {
    const unique=c.count?163840:0, logical=c.count*163840;
    // Two misses on first attachment, two hits per subsequent attachment.
    // The replacement arrives after n openings, n+2 turns and one release.
    const hits=2*(Math.min(i,n-1)+Number(i>=2*n+3));
    fields(c,{contexts:1,refs:c.count*2,logicalBytes:logical,uniqueBytes:unique,savedBytes:logical-unique,
      activeObjects:c.count?2:0,witnessBytes:unique,witnessEntries:c.count?2:0,hits,misses:2},
      n+' clients checkpoint '+i);
    assert.ok(Number.isSafeInteger(c.metadataBytes) && (c.count?c.metadataBytes>0:c.metadataBytes===0),
      n+' clients checkpoint '+i+' invalid metadataBytes '+c.metadataBytes);
  }
  return {size:n,turns:r.turns.length,peak:Math.max(...r.checks.map(c=>c.savedBytes)),
    vectorSamples:r.clients.reduce((sum,c)=>sum+c.vectors.length,0),
    openingHits:r.checks[n-1].hits,finalHits:r.checks.at(-1).hits,openingHeapBytes:r.virtualHeapBytes};
}

const args=process.argv.slice(2);
assert.equal(args.length,3,'node verify.mjs static.json pair.json scale.json');
const [direct,pair,scale]=args.map(file=>JSON.parse(readFileSync(file,'utf8')));
console.log(JSON.stringify({ok:true,static:staticUploads(direct),pair:workers(pair,2),scale:workers(scale,8)}));
