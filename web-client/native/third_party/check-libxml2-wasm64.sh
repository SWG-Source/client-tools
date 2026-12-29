#!/usr/bin/env bash
# Exercise the client's xmlParseMemory path under Node after SWG_WASM64=1 ./build3rd.sh libxml2.
set -euo pipefail
root=${SWG_PORT_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}
build=$root/build64
if [ -e "${SWG_SRC_TREE:-$root/src}/.proposed" ]; then build=$build-proposed; fi
lib=${LIBDIR:-$build/lib}/libxml2.a
[ -f "$lib" ] || { echo "Missing $lib. Run SWG_WASM64=1 ./build3rd.sh libxml2 first." >&2; exit 1; }
saved_cache=${EM_CACHE:-}
source "${EMSDK:-$HOME/emsdk}/emsdk_env.sh" >/dev/null 2>&1
if [ -n "$saved_cache" ]; then export EM_CACHE="$saved_cache"; fi
out=$(mktemp -d "${TMPDIR:-/tmp}/xml-memory.XXXXXXXX")
trap 'rm -r -- "$out"' EXIT
cat > "$out/check.c" <<'C'
#include <libxml/parser.h>
#include <stdio.h>
#include <string.h>

static int check_document(xmlDocPtr doc, int size) {
    xmlNodePtr root = doc ? xmlDocGetRootElement(doc) : NULL;
    int ok = root && xmlStrEqual(root->name, BAD_CAST "root") && root->children &&
             root->children->type == XML_TEXT_NODE && xmlStrlen(root->children->content) == size;
    if (doc) xmlFreeDoc(doc);
    return ok;
}

int main(void) {
    if (sizeof(void *) != 8) return 1;
    char xml[6 + 8192 + 7];
    memcpy(xml, "<root>", 6);
    for (int size = 1; size <= 8192; size *= 8192) {
        memset(xml + 6, 'a', size);
        memcpy(xml + 6 + size, "</root>", 7);
        int length = 6 + size + 7;
        if (!check_document(xmlParseMemory(xml, length), size)) return 2;
        if (!check_document(xmlReadMemory(xml, length, NULL, NULL, XML_PARSE_NONET), size)) return 3;
    }
    xmlCleanupParser();
    puts("PASS wasm64 xmlParseMemory and xmlReadMemory (short and multi-buffer input)");
    return 0;
}
C
emcc -O2 -g2 -DNDEBUG -pthread -fwasm-exceptions -msimd128 -m64 -sENVIRONMENT=node -sEXIT_RUNTIME=1 \
  -I"$build/gen/libxml2/include" -I"$root/third_party/libxml2-2.6.7/include" \
  "$out/check.c" "$lib" -o "$out/check.js"
"${EMSDK_NODE:-node}" "$out/check.js"
