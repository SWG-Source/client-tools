// Synthetic inputs exercise the public text translator without a game installation or a GL context.
#include "Translator.h"
#include <cassert>
#include <cstdio>
#include <cstring>

namespace {
int includes = 0;

bool includeText(char const *name, char const **text, size_t *length) {
    if (std::strcmp(name, "coordinates.inc")) return false;
    ++includes;
    *text = "#define INPUT_UV v7\n";
    *length = std::strlen(*text);
    return true;
}

void check(char const *source, unsigned writes, char const *output) {
    SwgGLSL shader;
    assert(swg_convert_vs(shader, reinterpret_cast<unsigned char const *>(source), std::strlen(source)));
    assert(shader.writes == writes);
    assert(std::strstr(shader.bytes, "#version 300 es"));
    assert(std::strstr(shader.bytes, "gl_Position=clip"));
    FILE *file = std::fopen(output, "wb");
    assert(file);
    assert(std::fwrite(shader.bytes, 1, shader.used, file) == shader.used);
    assert(std::fclose(file) == 0);
}
}

int main() {
    swg_vertex_source_use(includeText);
    char const assembly[] = "//asm\n#include \"coordinates.inc\"\nmov oPos,v0\nmov oD0,v5\nmov oT0,INPUT_UV\n";
    check(assembly, 257, "assembly.vert");
    check(assembly, 257, "cached.vert");
    assert(includes == 1);
    check("//hlsl\nfloat4 main(float4 p : POSITION) : POSITION { return p; }\n", 0, "hlsl.vert");
    SwgGLSL failed;
    assert(!swg_convert_vs(failed, nullptr, 0));
    assert(*failed.error);
}
