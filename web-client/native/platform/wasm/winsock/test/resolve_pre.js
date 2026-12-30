// resolve_pre.js: a fake gateway resolver for resolve_test. Names are test-only
// (.test TLD); answers arrive asynchronously, as a fetch to the gateway would.
Module.swgResolveCalls = [];
Module.SWG_UDP_RESOLVE = function(name) {
  Module.swgResolveCalls.push(name);
  var table = { 'login.example.test': '10.0.0.5', 'list.example.test': ['192.168.1.20', '192.168.1.21'],
                'bad.example.test': 'not-an-ip', 'big.example.test': '300.1.1.1' };
  if (name === 'throw.example.test') throw new Error('resolver failure');
  if (name === 'reject.example.test') return Promise.reject(new Error('nxdomain'));
  return new Promise(function(r) { setTimeout(function() { r(table[name] || null); }, name === 'login.example.test' ? 40 : 5); });
};
// NET-01 (shim half): the deployment's relay allow-list mirrored to the shim. Documentation ranges (RFC 5737) only;
// the /0 and /8 entries are refused (too wide for a server allow-list), the malformed one is ignored.
Module.SWG_UDP_ALLOW = ['203.0.113.7', '198.51.100.0/24', '0.0.0.0/0', '8.0.0.0/8', 'example.test'];
// a relay WebSocket that stays connecting: sendto queues, nothing is delivered
Module.SWG_UDP_RELAY_URL = 'ws://127.0.0.1:8787/udp';
Module.SWG_UDP_WEBSOCKET = function() { return { readyState: 0, bufferedAmount: 0, send: function() {}, close: function() {} }; };
