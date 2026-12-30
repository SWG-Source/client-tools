import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { gunzipSync } from 'node:zlib';
import { Assets } from './assets.js';
import { modelIds } from './splash-models.js';

// File access, rig construction and compression can take several game ticks
// on a cold drive. Keep them off the thread handling network timestamps.
export class VisualAssets extends Assets {
  #worker;
  #folders;
  #closed = false;

  constructor(data, client) {
    super(data, client);
    this.#folders = { data, client };
  }

  // A named splash model needs no gateway-side index or resource keys.
  // Only the worker opens the selected installation and scans its TOCs.
  static forSplashes(client) {
    const reader = new VisualAssets(undefined, '');
    reader.#folders = { client };
    return reader;
  }

  #pending=new Map();

  // Exercise the same model reader that serves the browser before enabling play.
  async prepare() {
    const { model, ...report } = this.verifyInstallation();
    if (report.issue) return report;
    let timer;
    let timedOut = false;
    try {
      const resource = await Promise.race([
        this.resource(model),
        new Promise(resolve => {
          timer = setTimeout(() => { timedOut = true; resolve(); }, 20000);
          timer.unref?.();
        }),
      ]);
      if (timedOut) {
        try { await this.close(); } catch {}
        return { issue: 'reader' };
      }
      if (!resource || !resource.bytes) return { issue: 'reader' };
      let parsed;
      try {
        parsed = JSON.parse(gunzipSync(resource.bytes, { maxOutputLength: 16 * 1024 * 1024 }));
      } catch (error) {
        if (error?.code === 'ERR_BUFFER_TOO_LARGE') throw error;
        return { issue: 'reader' };
      }
      if (!parsed?.length) return { issue: 'reader' };
      return report;
    } finally { clearTimeout(timer); }
  }

  #start() {
    // Eval-only flags such as --input-type break file-backed worker modules.
    const worker=new Worker(new URL(import.meta.url), { workerData: this.#folders, execArgv: [] });
    this.#worker=worker;
    worker.on('message',msg=>{
      if(worker!==this.#worker || !msg || typeof msg!=='object')return;
      const {key,resource}=msg;
      this.#pending.get(key)?.resolve(resource);
      this.#pending.delete(key);
    });
    const stop=()=>{
      if(worker!==this.#worker)return;
      this.#worker=undefined;
      for(const request of this.#pending.values())request.resolve();
      this.#pending.clear();
    };
    worker.on('error',stop);
    worker.on('exit',stop);
    worker.unref();
  }

  resource(key) {
    if(this.#closed)return;
    if(typeof key!=='string' || !/^[a-f0-9]{24}$/.test(key))return;
    return this.#request(key);
  }

  fighter(id) {
    if (!this.#closed && modelIds.includes(id)) return this.#request('fighter:' + id);
  }

  #request(key) {
    if(this.#pending.has(key))return this.#pending.get(key).promise;
    if(!this.#worker)this.#start();
    const request=Promise.withResolvers();
    this.#pending.set(key,request);
    try {
      this.#worker.postMessage({key,source:this.sourceFor(key)});
    } catch {
      this.#pending.delete(key);
      request.resolve();
    }
    return request.promise;
  }

  close() {
    this.#closed = true;
    const worker=this.#worker;
    this.#worker=undefined;
    for(const request of this.#pending.values())request.resolve();
    this.#pending.clear();
    return worker?.terminate();
  }
}

if(!isMainThread){
  const assets=new Assets(workerData.data, workerData.client);
  const fighters = new Map();
  parentPort.on('message', async msg=>{
    if(!msg || typeof msg!=='object')return;
    const {key,source}=msg;
    if (typeof key !== 'string') return;
    const id = key.startsWith('fighter:') ? key.slice(8) : undefined;
    if (id !== undefined ? !modelIds.includes(id) : !/^[a-f0-9]{24}$/.test(key)) return;
    try{
      if (id !== undefined) {
        if (!fighters.has(id)) {
          const { fighterImage } = await import('./fighters.js');
          fighters.set(id, fighterImage(assets, id));
        }
        parentPort.postMessage({key, resource: fighters.get(id)});
        return;
      }
      // Only the gateway can supply a source. Textures have no source in
      // the gateway and must have been registered by a model in this worker.
      if(typeof source==='string')assets.register(source);
      else if(source && typeof source==='object')assets.character(source.template,source.wearables,source.values);
      parentPort.postMessage({key,resource:assets.resource(key)});
    }catch{
      try{ parentPort.postMessage({key}); }catch{}
    }
  });
}
