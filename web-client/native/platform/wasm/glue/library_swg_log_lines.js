// library_swg_log_lines.js (Emscripten --js-library, browser build only)
//
// Every write to a file, also a line printed to stdout or stderr, stops the calling thread until the page's main thread
// has done it: up to several milliseconds when the page is busy with a picture. A printed line needs no answer. Here a
// worker prints complete lines itself: out() and err() write to the worker's console, or, when the page set Module.print
// or Module.printErr, post the line to the page without waiting.
//
// A text that does not end with a line end goes to the page as before, and so does everything after it until the line is
// complete: then the page's buffer puts the line together. Order within one thread is kept.
// swg_log_lines_direct() ([SharedFoundation] logLinesDirect, default on) switches it.
var SwgLogLines = {
  // the stock function under another name, still run on the page's main thread
  swg_fd_write_page__sig: 'iippp',
  swg_fd_write_page__deps: ['$doWritev'],
  swg_fd_write_page: (fd, iov, iovcnt, pnum) => {
    var stream = SYSCALLS.getStreamFromFD(fd);
    var num = doWritev(stream, iov, iovcnt);
    {{{ makeSetValue('pnum', 0, 'num', SIZE_TYPE) }}};
    return 0;
  },
};
wrapSyscallFunction('swg_fd_write_page', SwgLogLines, true);

Object.assign(SwgLogLines, {
  $swgLogLines__deps: ['$UTF8ArrayToString'],
  $swgLogLines: {
    unfinished: [false, false, false],   // by descriptor: the page holds the start of this line
    // The whole text of one write, or null when it does not end with a line end.
    take(iov, iovcnt) {
      var total = 0, last = 0;
      for (var i = 0, p = iov; i < iovcnt; i++, p += {{{ C_STRUCTS.iovec.__size__ }}}) {
        var length = {{{ makeGetValue('p', C_STRUCTS.iovec.iov_len, '*') }}};
        if (length) last = {{{ makeGetValue('p', C_STRUCTS.iovec.iov_base, '*') }}} + length - 1;
        total += length;
      }
      if (!total || HEAPU8[last] != 10) return null;
      var bytes = new Uint8Array(total), at = 0;
      for (var i = 0, p = iov; i < iovcnt; i++, p += {{{ C_STRUCTS.iovec.__size__ }}}) {
        var base = {{{ makeGetValue('p', C_STRUCTS.iovec.iov_base, '*') }}};
        var length = {{{ makeGetValue('p', C_STRUCTS.iovec.iov_len, '*') }}};
        bytes.set(HEAPU8.subarray(base, base + length), at);
        at += length;
      }
      return bytes;
    },
    print(fd, bytes) {
      for (var from = 0, to; from < bytes.length; from = to + 1) {
        to = bytes.indexOf(10, from);
        var line = bytes.subarray(from, to);
        if (line.includes(0)) line = line.filter((c) => c);   // as the page's terminal does
        (fd == 1 ? out : err)(UTF8ArrayToString(line, 0, line.length, true));
      }
    },
  },

  fd_write__sig: 'iippp',
  fd_write__proxy: 'none',
  fd_write__deps: ['$swgLogLines', 'swg_fd_write_page', 'swg_log_lines_direct'],
  fd_write: (fd, iov, iovcnt, pnum) => {
    if (ENVIRONMENT_IS_PTHREAD && (fd == 1 || fd == 2) && _swg_log_lines_direct()) {
      var bytes = swgLogLines.unfinished[fd] ? null : swgLogLines.take(iov, iovcnt);
      if (bytes) {
        swgLogLines.print(fd, bytes);
        {{{ makeSetValue('pnum', 0, 'bytes.length', SIZE_TYPE) }}};
        return 0;
      }
      // the page's part: remember whether it ends inside a line
      for (var i = iovcnt; i--; ) {
        var p = iov + i * {{{ C_STRUCTS.iovec.__size__ }}};
        var length = {{{ makeGetValue('p', C_STRUCTS.iovec.iov_len, '*') }}};
        if (!length) continue;
        swgLogLines.unfinished[fd] = HEAPU8[{{{ makeGetValue('p', C_STRUCTS.iovec.iov_base, '*') }}} + length - 1] != 10;
        break;
      }
    }
    return _swg_fd_write_page(fd, iov, iovcnt, pnum);
  },
});
addToLibrary(SwgLogLines);
