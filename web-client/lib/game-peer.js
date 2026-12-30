import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { LoginError } from './login.js';
import { validHost, validPort } from '../public/endpoint.js';
import { OP, LoginChannel, ReliableSender, confirmation, connect, decode, encode, terminate } from './udp.js';

// One ConnectionServer socket per active browser session. No application-level
// resend on reconnect. Only unacknowledged transport packets are retried.
export class GamePeer {
  #socket;
  #code = randomBytes(4).readUInt32BE();
  #session;
  #sender;
  #timer;
  #closed = false;
  #sent = 0n;
  #received = 0n;
  #lastSent = 0;
  #lastReceived = 0;
  #clockSent;
  #clockNonce;
  #clockReplied = false;
  #offset;

  constructor(target, handlers) {
    if (!target || typeof target !== 'object' || !validHost(target.host) || !validPort(target.gamePort)) throw new LoginError('galaxy');
    if (!handlers || typeof handlers !== 'object' ||
        typeof handlers.open !== 'function' || typeof handlers.receive !== 'function' || typeof handlers.fail !== 'function') {
      throw new LoginError('invalidMessage');
    }
    const { open, receive, fail } = handlers;
    this.#socket = createSocket('udp4');
    const started = performance.now();
    const hello = connect(this.#code);
    let receiveError;
    const channel = new LoginChannel(
      packet => this.#raw(encode(packet, this.#session)),
      msg => {
        try { return receive(msg); }
        catch (error) {
          receiveError = error;
          throw error;
        }
      },
      (id, all) => this.#sender.ack(id, all),
      packet => this.#clock(packet),
      { connectCode: this.#code });
    const guard = fn => (...args) => {
      if (this.#closed) return;
      try { fn(...args); }
      catch (error) {
        this.close();
        fail(error instanceof LoginError ? error : new LoginError('gameProtocol'));
      }
    };

    this.#socket.on('error', () => {
      if (this.#closed) return;
      this.close();
      fail(new LoginError('gameOffline'));
    });
    this.#socket.on('message', guard(packet => {
      if (packet.length < 2) return;
      if (!this.#session) {
        this.#session = confirmation(packet, this.#code);
        if (!this.#session) return;
        this.#received++;
        this.#lastReceived = performance.now();
        this.#sender = new ReliableSender(this.#session, bytes => this.#raw(bytes));
        this.#sync(this.#lastReceived);
        open();
        return;
      }
      const op = packet.readUInt16BE();
      if (op === OP.confirm) return;
      if (op === OP.unreachable) {
        if (packet.length === 2) throw new LoginError('closed');
        return;
      }
      let plain;
      try {
        plain = decode(packet, this.#session);
      } catch (error) {
        if (error instanceof LoginError && error.code === 'protocol') return;
        throw error;
      }
      if (!plain) return;
      this.#received++;
      this.#lastReceived = performance.now();
      if (op !== OP.keepAlive) {
        receiveError = undefined;
        this.#clockReplied = false;
        try {
          channel.process(plain);
        } catch (error) {
          if (error instanceof LoginError && error.code === 'protocol' &&
              error !== receiveError && !channel.reliableError) return;
          throw error;
        } finally {
          receiveError = undefined;
          this.#clockReplied = false;
        }
      }
    }));
    try {
      this.#socket.connect(target.gamePort, target.host, guard(() => {
        try { this.#socket.setRecvBufferSize(2 * 1024 * 1024); } catch { /* OS limit */ }
        this.#raw(hello);
        this.#timer = setInterval(guard(() => {
          const now = performance.now();
          if (!this.#session) {
            if (now - started > 8000) throw new LoginError('gameOffline');
            if (now - this.#lastSent >= 1000) this.#raw(hello);
            return;
          }
          if (now - this.#lastReceived > 60000) throw new LoginError('lost');
          this.#sender.tick(now);
          if (now - this.#clockSent > (this.#offset == null ? 1500 : 30000)) this.#sync(now);
          if (now - this.#lastSent >= 8000) this.#raw(encode(Buffer.of(0, OP.keepAlive), this.#session));
        }), 150);
      }));
    } catch {
      this.close();
      fail(new LoginError('gameOffline'));
    }
  }

  #sync(now) {
    this.#clockSent = now;
    const nonce = Math.floor(now) & 65535;
    this.#clockNonce = nonce;
    const request = Buffer.alloc(40);
    request[1] = OP.clock;
    request.writeUInt16BE(nonce, 2);
    request.writeBigUInt64BE(this.#sent, 24);
    request.writeBigUInt64BE(this.#received, 32);
    this.#raw(encode(request, this.#session));
  }

  get stamp() {
    if (this.#offset != null) return Math.floor(performance.now() + this.#offset) >>> 0;
  }

  #clock(packet) {
    if (packet[1] === OP.reflect) {
      if (this.#clockNonce != null && this.#clockSent != null &&
          packet.length >= 8 && packet.readUInt16BE(2) === this.#clockNonce) {
        this.#offset = packet.readUInt32BE(4) - (performance.now() + this.#clockSent) / 2;
        this.#clockNonce = undefined;
      }
      return;
    }
    if (this.#clockReplied || packet.length < 4) return;
    this.#clockReplied = true;
    const reply = Buffer.alloc(40);
    reply[1] = OP.reflect;
    packet.copy(reply, 2, 2, 4);
    reply.writeUInt32BE(Math.floor(performance.now()) >>> 0, 4);
    packet.copy(reply, 8, 24, 40);
    reply.writeBigUInt64BE(this.#sent, 24);
    reply.writeBigUInt64BE(this.#received, 32);
    this.#raw(encode(reply, this.#session));
  }

  #raw(bytes) {
    if (this.#closed) return;
    this.#lastSent = performance.now();
    this.#sent++;
    try { this.#socket.send(bytes); } catch { /* closed or unreachable */ }
  }

  send(message) {
    if (!this.#sender || this.#closed) throw new LoginError('closed');
    if (!(message instanceof Uint8Array)) throw new LoginError('invalidMessage');
    this.#sender.write(message);
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    clearInterval(this.#timer);
    const closeSocket = () => { try { this.#socket?.close(); } catch {} };
    if (this.#session) {
      try {
        this.#socket.send(encode(terminate(this.#code), this.#session), closeSocket);
      } catch {
        closeSocket();
      }
    } else closeSocket();
  }
}
