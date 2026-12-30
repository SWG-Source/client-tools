// Private Chromium control pipe. No debugging port or existing browser session.
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

function formatError(error) {
  try {
    if (error && typeof error === 'object' && typeof error.message === 'string') return error.message;
    return String(error);
  } catch {
    return 'unknown error';
  }
}

export function controller(child) {
  const pending = new Map();
  let id = 0, buffer = '', bufferBytes = 0, discarding = false, closed = false;
  function fail(error) {
    for (const finish of [...pending.values()]) finish({ error });
  }
  function resetBuffer() {
    buffer = '';
    bufferBytes = 0;
    discarding = false;
  }
  child.stdio[4].setEncoding('utf8').on('data', data => {
    if (closed) return;
    let pos = 0;
    while (pos < data.length) {
      const sep = data.indexOf('\0', pos);
      if (discarding) {
        if (sep === -1) return;
        discarding = false;
        pos = sep + 1;
        continue;
      }
      const part = pos === 0 && sep === -1 ? data : (sep === -1 ? data.slice(pos) : data.slice(pos, sep));
      const partBytes = Buffer.byteLength(part, 'utf8');
      if (bufferBytes + partBytes > MAX_BUFFER_BYTES) {
        buffer = '';
        bufferBytes = 0;
        discarding = sep === -1;
        fail(Error('Chromium control message exceeded limit'));
        if (sep === -1) return;
        pos = sep + 1;
        continue;
      }
      if (sep === -1) {
        buffer += part;
        bufferBytes += partBytes;
        return;
      }
      const frame = buffer ? buffer + part : part;
      buffer = '';
      bufferBytes = 0;
      pos = sep + 1;
      if (!frame) continue;
      let msg;
      try { msg = JSON.parse(frame); }
      catch (err) { fail(err); continue; }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
        fail(Error('Malformed Chromium control message'));
        continue;
      }
      if (Object.hasOwn(msg, 'id')) pending.get(msg.id)?.(msg);
    }
  });
  child.once('error', error => { closed = true; resetBuffer(); fail(error); });
  const finish = msg => {
    closed = true;
    resetBuffer();
    fail(Error(msg));
    try { child.stdio[3]?.destroy?.(); } catch {}
    try { child.stdio[4]?.destroy?.(); } catch {}
  };
  child.stdio[3].on('error', fail);
  child.stdio[3].once('close', () => finish('Chromium control pipe closed'));
  child.stdio[4].on('error', fail);
  child.stdio[4].once('end', () => finish('Chromium control pipe closed'));
  child.stdio[4].once('close', () => finish('Chromium control pipe closed'));
  child.once('exit', () => finish('Chromium exited'));
  return (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (closed || child.exitCode !== null || (child.signalCode !== null && child.signalCode !== undefined)) throw Error('Chromium exited');
    const n = ++id;
    const timer = setTimeout(() => pending.get(n)?.({ error: Error('timeout') }), 10000);
    timer.unref?.();
    pending.set(n, msg => {
      clearTimeout(timer);
      pending.delete(n);
      if (msg && Object.hasOwn(msg, 'error') && msg.error !== undefined && msg.error !== null) {
        reject(Error(method + ': ' + formatError(msg.error)));
      } else resolve(msg?.result);
    });
    try {
      child.stdio[3].write(JSON.stringify({ id: n, method, params, sessionId }) + '\0');
    } catch (err) {
      pending.get(n)?.({ error: err });
    }
  });
}
