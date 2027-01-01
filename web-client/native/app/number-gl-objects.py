#!/usr/bin/env python3
# number-gl-objects.py FILE [on|off]: build step right after the link, on SwgClient.mjs (called by build-app.sh).
# Emscripten numbers all graphics objects with ONE counter and fills the list of every kind with null up to that number: every arrival adds
# tens of thousands of places that are never given back. on: every kind counts for itself. A number is still never used twice within a kind
# (GlState.h relies on that), 0 stays "none", and GL.counter stays above every number (_glGetProgramiv asks it).
# off: the file is not opened for writing. The text must be there exactly once, else it stops and changes nothing. Result: 0 good, 1 stopped.
import hashlib, os, sys
FORMS = [ # today's text, the new one: as the link writes it, and with spaces (links without -O2)
 ("getNewId:table=>{var ret=GL.counter++;for(var i=table.length;i<ret;i++)table[i]=null;return ret}",
  "getNewId:table=>{if(!table.length)table[0]=null;var ret=table.length;if(GL.counter<=ret)GL.counter=ret+1;return ret}"),
 ("getNewId: table => {\n    var ret = GL.counter++;\n    for (var i = table.length; i < ret; i++) {\n      table[i] = null;\n    }\n    return ret;\n  }",
  "getNewId: table => {\n    if (!table.length) table[0] = null;\n    var ret = table.length;\n    if (GL.counter <= ret) GL.counter = ret + 1;\n    return ret;\n  }"),
]
def stop(why): print("GLNUMBERS STOP: " + why); sys.exit(1)
if len(sys.argv) < 2: stop("no file named")
path, mode = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else "on")
if mode not in ("on", "off"): stop("on or off, not " + mode)
data = open(path, "rb").read(); was = hashlib.sha256(data).hexdigest()[:16]
if mode == "off": print("GLNUMBERS off, untouched " + was); sys.exit(0)
hits = [data.count(a.encode()) for a, b in FORMS]
if sum(hits) != 1: stop("the text is there %d times, not once" % sum(hits))
if data.count(b"getNewId:") != 1: stop("getNewId is written %d times" % data.count(b"getNewId:"))
if data.count(b"GL.counter++") != 1: stop("somebody else counts with GL.counter too")
a, b = FORMS[hits.index(1)]; new = data.replace(a.encode(), b.encode())
tmp = path + ".glnumbers"; open(tmp, "wb").write(new); os.chmod(tmp, os.stat(path).st_mode & 0o777); os.replace(tmp, path)
print("GLNUMBERS on, %s -> %s" % (was, hashlib.sha256(new).hexdigest()[:16]))
