// Model a sequence of forward steps through eight calibration windows.
// No adjustment to main-realm time after process boot.
const worker = !require('node:worker_threads').isMainThread;
const position = Number(process.env.PHASE ?? 5);
const count = Number(process.env.COUNT ?? 8);
const step = Number(process.env.PAUSE_MS ?? 62.5);
const initial = Number(process.env.START_MS ?? 101);
const epoch = Number(process.env.EPOCH_MS ?? 1750000000000);
let calls = 0;
Object.defineProperties(globalThis.performance, {
 timeOrigin: {value: epoch},
 now: {value() {
   if(!worker) return 0;
   const j = ++calls - position;
   return initial+(j<0?0:Math.min(count,Math.floor(j/3)+1))*step;
 }}
});
