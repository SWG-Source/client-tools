// Node-only pre-js: a silent stand-in for the Web Audio API used by miniaudio's
// ScriptProcessorNode backend. Nothing is rendered or sent to any device.
// globalThis.__swgPullAudio() plays the role of the browser audio thread: it calls
// every connected ScriptProcessorNode once and records what miniaudio produced.
(function () {
  if (typeof process === 'undefined' || !process.versions || !process.versions.node) return;
  var nodes = [];
  var log = globalThis.__swgAudioLog = { contexts: 0, pulls: 0, frames: 0, peak: 0, resumed: 0, last: null, destination: null };
  function node() { return { connect: function () {}, disconnect: function () {} }; }
  // globalThis.__swgMaxChannels: the destination's maxChannelCount (default 2, like a stereo output device).
  function destination() {
    var d = node();
    d.maxChannelCount = globalThis.__swgMaxChannels || 2;
    d.channelCount = 2; d.channelCountMode = 'explicit'; d.channelInterpretation = 'speakers';
    return d;
  }
  function AudioContext(opts) {
    log.contexts++;
    this.state = 'running';
    this.sampleRate = (opts && opts.sampleRate) || 48000;
    this.currentTime = 0;
    this.destination = destination();
  }
  AudioContext.prototype.resume = function () { log.resumed++; this.state = 'running'; return Promise.resolve(); };
  AudioContext.prototype.suspend = function () { this.state = 'suspended'; return Promise.resolve(); };
  AudioContext.prototype.close = function () { this.state = 'closed'; return Promise.resolve(); };
  AudioContext.prototype.createScriptProcessor = function (size, chIn, chOut) {
    var ctx = this, n = node();
    n.bufferSize = size; n.channels = chOut; n.ctx = ctx; n.onaudioprocess = null;
    n.connect = function (target) { if (target === ctx.destination) log.destination = target; };
    n.disconnect = function () { var i = nodes.indexOf(n); if (i >= 0) nodes.splice(i, 1); };
    nodes.push(n);
    return n;
  };
  globalThis.__swgPullAudio = function () {
    nodes.slice().forEach(function (n) {
      if (!n.onaudioprocess || n.ctx.state === 'closed') return;
      var chans = []; for (var c = 0; c < n.channels; c++) chans.push(new Float32Array(n.bufferSize));
      n.onaudioprocess({ inputBuffer: null, outputBuffer: { numberOfChannels: n.channels, getChannelData: function (c) { return chans[c]; } } });
      log.pulls++; log.frames += n.bufferSize;
      chans.forEach(function (a) { for (var i = 0; i < a.length; i++) { var v = Math.abs(a[i]); if (v > log.peak) log.peak = v; } });
      log.last = chans;
      n.ctx.currentTime += n.bufferSize / n.ctx.sampleRate;
    });
  };
  globalThis.AudioContext = AudioContext;
  if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;
  if (typeof globalThis.document === 'undefined') globalThis.document = { addEventListener: function () {}, removeEventListener: function () {}, getElementById: function () { return null; } };
})();
