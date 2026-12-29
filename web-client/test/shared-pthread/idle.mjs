// Observe only a single covered worker's hiddenRest calls. An extra page
// request inside any measured round would mark the queue busy by itself.
const phases=['direct baseline','copy baseline','direct quiet','copy quiet'];
const methods=['fenceSync','flush','readPixels','bufferSubData','clearColor'];
const rounds=Array.from({length:12},(_,i)=>i);

export function validateIdle(rows,check,allowed) {
  check(Array.isArray(rows) && rows.length===phases.length,'missing idle phases');
  for(const [i,label] of phases.entries()) {
    const row=rows[i];
    check(row.allowed===allowed && row.restored===true,label+' frame limit or read target');
    check(row.label===label && row.events===12 && row.services===12,
      label+' skipped frame service');
    check(row.frames===0 && row.draws===0,label+' rendered a hidden frame');
    check(Number.isFinite(row.elapsed) && row.elapsed>=120,label+' did not pace the worker');
    // At both frame limits the first round,
    // immediate upload and deferred state change each require a checkpoint.
    const checkpoints=i<2 ? rounds : [0,4,8];
    const direct=i%2===0;
    const expected={
      fenceSync:direct?checkpoints:[], flush:direct?checkpoints:[],
      readPixels:direct?[]:checkpoints, bufferSubData:[4], clearColor:[8]
    };
    for(const name of methods) {
      const a=row[name], b=expected[name];
      check(Array.isArray(a) && a.length===b.length && a.every((v,j)=>v===b[j]),
        label+' '+name+' expected ['+b+'], saw ['+a+']');
    }
  }
}

export async function measureIdle(gl,c,gate,wait,check) {
  const job=wait(), rows=[];
  check(!gate.has(c) && !c.view.active,'idle worker still active');
  const saved=new Map();
  let row, word, before;
  job.idle=true;
  job.start=(phase,offset,allowed)=>{
    check(!row && phase===rows.length && phase<phases.length,'unexpected idle phase');
    word=new Int32Array(c.instance.HEAPU8.buffer,offset,1);
    before=c.view.stats();
    row={label:phases[phase],allowed};
    for(const name of methods) row[name]=[];
  };
  job.end=(phase,events,services,elapsed,restored)=>{
    check(row && phase===rows.length && Atomics.load(word,0)===-1,'incomplete idle phase');
    const after=c.view.stats();
    rows.push({...row,events,services,elapsed,restored,draws:after.draws-before.draws,
      frames:after.frames-before.frames});
    row=null;
  };
  try {
    for (const name of methods) {
      const original=gl[name];
      saved.set(name,Object.getOwnPropertyDescriptor(gl,name));
      gl[name]=function(...args) {
        const round=row?Atomics.load(word,0):-1;
        if(round>=0)row[name].push(round);
        return original.apply(this,args);
      };
    }
    gate.set(c,job);
    await job.promise;
    validateIdle(rows,check,c.id);
    return rows;
  } finally {
    gate.delete(c);
    for(const [name,descriptor] of saved) {
      if(descriptor)Object.defineProperty(gl,name,descriptor);
      else delete gl[name];
    }
  }
}
