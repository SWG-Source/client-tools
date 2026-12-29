import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { LoginError, LoginSnapshot, loginMessage } from './login.js';
import { validHost, validPort } from '../public/endpoint.js';
import { OP, LoginChannel, confirmation, connect, decode, encode, request, terminate } from './udp.js';

const MAX_TIMEOUT_MS = 2_147_483_647;

// Without credentials, negotiate and immediately disconnect from the same
// LoginServer service that will receive the real login. Never touch the database.
export async function exchange(target, credentials, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new LoginError('invalidMessage');
  const { signal, timeoutMs, selection } = options;
  if (signal?.aborted) throw new LoginError('cancelled');
  if (!target || typeof target !== 'object' || !validHost(target.host) || !validPort(target.port)) {
    throw new LoginError('offline');
  }
  const waitMs = timeoutMs === undefined ? (credentials ? 12000 : 3500) : timeoutMs;
  if (typeof waitMs !== 'number' || !Number.isFinite(waitMs) || waitMs <= 0 || waitMs > MAX_TIMEOUT_MS) {
    throw new LoginError('invalidMessage');
  }
  const message = credentials ? loginMessage(credentials) : undefined;
  const code = randomBytes(4).readUInt32BE();
  const hello = connect(code);
  const roster = new LoginSnapshot();
  const socket = createSocket('udp4');

  return new Promise((resolve, reject) => {
    const started = performance.now();
    let session, outgoing, retry;
    let done = false;
    const timeout = setTimeout(() => finish(new LoginError(session ? 'incomplete' : 'offline')), waitMs);
    const cancel = () => finish(new LoginError('cancelled'));
    const safeClose = () => { try { socket.close(); } catch { /* already closed */ } };
    const safeSend = bytes => {
      if (done) return;
      try { socket.send(bytes); } catch { finish(new LoginError('offline')); }
    };
    const channel = new LoginChannel(packet => safeSend(encode(packet, session)),
      packet => roster.receive(packet), undefined, undefined, { connectCode: code });

    function finish(error, result) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      clearInterval(retry);
      signal?.removeEventListener('abort', cancel);
      message?.fill(0);
      roster.clear();
      if (session) {
        try { socket.send(encode(terminate(code), session), safeClose); }
        catch { safeClose(); }
      } else {
        safeClose();
      }
      if (error) reject(error);
      else resolve(result);
    }

    socket.on('error', () => finish(new LoginError('offline')));
    socket.on('message', packet => {
      if (done) return;
      try {
        if (!session) {
          session = confirmation(packet, code);
          if (!session) return;
          if (!message) return finish(null, { latencyMs: Math.round(performance.now() - started) });
          outgoing = encode(request(message), session);
          message.fill(0);
          safeSend(outgoing);
          return;
        }
        if (packet.length < 2) return;
        const op = packet.readUInt16BE();
        if (op === OP.confirm || op === OP.keepAlive) return;
        if (op === OP.unreachable) throw new LoginError('closed');
        const body = decode(packet, session);
        if (!body) return;
        channel.process(body);
        if (channel.acknowledged) {
          clearInterval(retry);
          outgoing = undefined;
        }
        const result = roster.result();
        if (result) finish(null, selection ? roster.handoff(selection, target.gamePort) : result);
      } catch (error) {
        finish(error instanceof LoginError ? error : new LoginError('protocol'));
      }
    });
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      socket.connect(target.port, target.host, () => {
        if (done) return;
        safeSend(hello);
        // Retransmit only the same reliable sequence until it is acknowledged.
        if (!done) retry = setInterval(() => safeSend(outgoing ?? hello), 1000);
      });
    } catch {
      finish(new LoginError('offline'));
    }
  });
}
