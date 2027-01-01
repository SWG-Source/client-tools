#!/usr/bin/env python3
# Cross-check the wasm dinput.h DIK_* block against the native SDK dinput.h, and
# list KeyboardEvent.code entries of library_swg_dinput.js not covered by dinput_test.cpp.
import os
import re, sys
M = os.path.expandvars('${SWG_PORT_ROOT}')
SDK = os.path.expandvars('${SWG_NEXTGEN_SRC}/external/3rd/library/directx9/include/dinput.h')
OURS = M + '/platform/external/3rd/library/directx9/include/dinput.h'
P = M + '/platform/engine/client/library/clientDirectInput'
def defs(path, pfx):
    d = {}
    for m in re.finditer(r'^#define\s+(' + pfx + r'\w+)\s+(\S+)', open(path, errors='replace').read(), re.M):
        d[m.group(1)] = m.group(2)
    return d
sdk, ours = defs(SDK, 'DIK_'), defs(OURS, 'DIK_')
bad = [k for k in sdk if ours.get(k) != sdk[k]] + [k for k in ours if k not in sdk]
print('DIK_ names: sdk %d ours %d mismatches %s' % (len(sdk), len(ours), bad or 'none'))
js = dict(re.findall(r"'(\w+)':\s*(0x[0-9A-Fa-f]+)", open(P + '/src/linux/library_swg_dinput.js').read()))
vals = {int(v, 16) for v in sdk.values() if v.startswith('0x')}
notdik = [c for c, v in js.items() if int(v, 16) not in vals]
tested = set(re.findall(r'\{ "(\w+)", DIK_', open(P + '/test/dinput_test.cpp').read()))
print('JS codes %d, values not an SDK DIK: %s, untested codes: %s' % (len(js), notdik or 'none', sorted(set(js) - tested) or 'none'))
sys.exit(1 if bad or notdik else 0)
