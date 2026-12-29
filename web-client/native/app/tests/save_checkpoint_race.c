#include <emscripten.h>
static int g; EMSCRIPTEN_KEEPALIVE int*swg_userfs_generation(void){return &g;}
int main(){emscripten_exit_with_live_runtime();}
