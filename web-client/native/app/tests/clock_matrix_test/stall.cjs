// Clock origin held constant in both realms. Only advance, never reverse.
// A single forward step starting on the specified call models a worker deschedule.
const worker = !require('node:worker_threads').isMainThread;
const pauseAt = Number(process.env.PAUSE_AT ?? 4);
const step = Number(process.env.PAUSE_MS ?? 62.5);
const initial = Number(process.env.START_MS ?? 125);
const epoch = Number(process.env.EPOCH_MS ?? 1750000000000);
let calls = 0;
Object.defineProperties(globalThis.performance, {
  timeOrigin: {value: epoch, writable: false},
  now: {value() {
    if (!worker) return 0;
    const age = initial + (++calls >= pauseAt ? step : 0);
    if (process.env.LOG_NOW) console.error('READ', calls, age);
    return age;
  },writable: false}
});
