import test from 'node:test';
import assert from 'node:assert/strict';
import { relayAllowed } from '../lib/udp-relay.js';

test('relayAllowed accepts canonical loopback and RFC 1918 dotted-quad IPv4 strings', () => {
  const allowed = [
    '127.0.0.0',
    '127.0.0.1',
    '127.0.0.3',
    '127.255.255.255',
    '10.0.0.0',
    '10.1.2.3',
    '10.255.255.255',
    '172.16.0.0',
    '172.16.0.1',
    '172.24.10.20',
    '172.31.255.255',
    '192.168.0.0',
    '192.168.1.1',
    '192.168.255.255',
  ];
  for (const ip of allowed) {
    assert.equal(relayAllowed(ip), true, `expected allowed: ${JSON.stringify(ip)}`);
  }
});

test('relayAllowed rejects whitespace, empty octets, hex, octal/leading zeros, and numeric coercions', () => {
  const malformed = [
    // F5-60 repro cases
    '127.0.0.1 ',
    '127..0.1',
    '0x7f.0.0.1',
    // Leading / trailing / internal whitespace and newlines
    ' 127.0.0.1',
    '127.0.0.1\n',
    '127.0.0.1\r\n',
    '127.0.0.1\t',
    '127. 0.0.1',
    '127.0.0 .1',
    '10.0.0.1 ',
    ' 192.168.1.1',
    // Empty octets / extra or missing dots
    '127.0..1',
    '127...1',
    '127.0.0.',
    '.127.0.0.1',
    '10..0.1',
    '192.168..1',
    '127.0.1',
    '127.1',
    '127.0.0.1.0',
    '1.2.3',
    '1.2.3.4.5',
    '',
    '...',
    // Hexadecimal / scientific / signed / binary / octal-style notations
    '0X7F.0.0.1',
    '0x0a.0.0.1',
    '0xc0.0xa8.0x01.0x01',
    '127.0x0.0.1',
    '0b1111111.0.0.1',
    '0o177.0.0.1',
    '0177.0.0.1',
    '0127.0.0.1',
    '010.0.0.1',
    '127.00.0.1',
    '127.0.0.01',
    '192.168.01.1',
    '172.16.00.1',
    '+127.0.0.1',
    '127.+0.0.1',
    '127.-0.0.1',
    '-127.0.0.1',
    '127.0.0.1e0',
    '1.27e2.0.0.1',
    '10.0.0.1e1',
    '127.0.0.1_0',
    // Integer / non-dotted / IPv6 / non-numeric
    '2130706433',
    '::1',
    '::ffff:127.0.0.1',
    '127.0.0.1x',
    '127.0.0.NaN',
    '127.0.0.Infinity',
    'localhost',
    // Out-of-range octets and >3 digit octets
    '127.0.0.256',
    '127.0.0.999',
    '127.0.0.1000',
    '256.0.0.1',
    '-1.0.0.1',
    '172.32.0.1',
    '172.15.255.255',
    '192.169.0.1',
    '192.167.255.255',
    '11.0.0.1',
    '9.255.255.255',
    '126.255.255.255',
    '128.0.0.0',
    '0.0.0.0',
    '8.8.8.8',
    '169.254.1.1',
    '255.255.255.255',
  ];
  for (const ip of malformed) {
    assert.equal(relayAllowed(ip), false, `expected rejected: ${JSON.stringify(ip)}`);
  }
});

test('relayAllowed fails closed on non-string inputs', () => {
  const nonStrings = [
    undefined,
    null,
    127,
    0x7f000001,
    true,
    false,
    ['127.0.0.1'],
    { toString: () => '127.0.0.1' },
    Buffer.from('127.0.0.1'),
    Symbol('127.0.0.1'),
  ];
  for (const value of nonStrings) {
    assert.equal(relayAllowed(value), false, `expected rejected non-string: ${String(value)}`);
  }
});
