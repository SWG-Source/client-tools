#!/usr/bin/env bash
# Regenerate the pages and refresh the browser modules, preserving the wasm64
# pair only if every C++ and runtime input still matches its build receipt.
set -euo pipefail
umask 077
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
base=${B:-"$(git -C "$here" rev-parse --show-toplevel)"}
src=$base/public/native
out=$here/site/public/native
test=$here/site/test
native=$here/site/native
(cd "$here" && sha256sum --check "$test/source.sha256")
(cd "$base" && sha256sum --check "$test/headers.sha256")
(cd "$test" && sha256sum --check commands.sha256)
mkdir -p "$out" "$native"
cp "$here"/{shared-pthread.html,scale-pthread.html,start.mjs,idle.mjs,proof.mjs,frame.mjs} "$test/"
printf 'export const fixture=true;\n' > "$test/fixture-origin.mjs"
cp "$here/frame.html" "$native/index.html"
cp "$here/observe-owner.mjs" "$native/native-shared-gl.mjs"
cp "$src/multi-host.mjs" "$native/native-multi-host.mjs"
cp "$src/multi.css" "$native/native-multi.css"
cp "$base"/test/shared-gl-proof.{html,mjs} "$test/"
# Preserve the original multi-client bootstrap and path checks. Only append
# a closed-loop test controller and a machine-readable output element.
python3 -I -B - "$src" "$test" <<'PY'
from pathlib import Path
import sys,hashlib
src,target=map(Path,sys.argv[1:])
def extract(name,first,last):
    text=(src/name).read_bytes()
    start=text.index(first)
    end=text.index(last,start)
    body=text[start:end]
    print(name,'source block',hashlib.sha256(body).hexdigest())
    return body
bridge=extract('boot.mjs',b'function sharedGpuHost(',b'\nfunction stopUserFs(')
assert bridge.rstrip().endswith(b'return bridge;\n}')
assert b'function bindSharedGpu(page, host, draw, config)' in bridge
(target/'bridge.mjs').write_bytes(bridge+b'\nexport { bindSharedGpu,sharedGpuHost };\n')
page=(src/'multi.html').read_text()
assert page.count('</body>')==1
extra='<pre id="proof" hidden></pre>\n<script type="module" src="../test/proof.mjs"></script>\n'
(target.parent/'native/multi.html').write_text(page.replace('</body>',extra+'</body>'))
PY
(
  cd "$native"
  for f in *.mjs; do node --check "$f"; done
  sha256sum -- *.mjs *.html *.css > routes.sha256
)
(
  cd "$test"
  for f in *.mjs; do node --check "$f"; done
  sha256sum -- *.mjs *.html commands.wasm > fixtures.sha256
)
for name in shared-gl{,-pool,-state,-storage}.mjs; do
  node --check "$src/$name"
  cp -- "$src/$name" "$out/$name"
  cp -- "$out/$name" "$out/native-$name"
  cmp -- "$src/$name" "$out/native-$name"
done
(cd "$out" && sha256sum -- *.mjs > modules.sha256 && cat modules.sha256)
printf '%s\n' 'Serve site/ on 127.0.0.1 with isolation headers and directory index support. Open /test/scale-pthread.html with visible focus.'
