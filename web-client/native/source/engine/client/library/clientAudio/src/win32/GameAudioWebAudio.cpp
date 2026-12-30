// See GameAudioWebAudio.h. Link with -sAUDIO_WORKLET=1 -sWASM_WORKERS=1 -Wl,--undefined=swg_gameaudio_webaudio.
#include "GameAudioWebAudio.h"
#include <emscripten/em_asm.h>
#include <emscripten/em_js.h>

// The browser may throw from these two constructors (no usable device, too many contexts, blocked by policy).
// The game thread waits for this call, so an exception that leaves it would stop startup for good. Return 0 instead:
// GameAudio then reports no output device and the game starts without sound.
EM_JS_DEPS(swg_gameaudio_webaudio, "emscripten_create_audio_context,emscripten_create_wasm_audio_worklet_node");

static EMSCRIPTEN_WEBAUDIO_T createContext(const EmscriptenWebAudioCreateAttributes *attributes)
{
    return EM_ASM_INT({
        try { return _emscripten_create_audio_context($0); }
        catch (e) { console.warn('No sound: the browser refused an AudioContext: ' + e); return 0; }
    }, attributes);
}

static EMSCRIPTEN_WEBAUDIO_T createNode(EMSCRIPTEN_WEBAUDIO_T context, const char *name,
    const EmscriptenAudioWorkletNodeCreateOptions *options, EmscriptenWorkletNodeProcessCallback process, void *userData)
{
    return EM_ASM_INT({
        try { return _emscripten_create_wasm_audio_worklet_node($0, $1, $2, $3, $4); }
        catch (e) { console.warn('No sound: the browser refused an AudioWorkletNode: ' + e); return 0; }
    }, context, name, options, reinterpret_cast<void *>(process), userData);
}

extern "C" const SwgWebAudioApi *swg_gameaudio_webaudio(void)
{
    static const SwgWebAudioApi api = {
        createContext,
        emscripten_audio_context_sample_rate,
        emscripten_start_wasm_audio_worklet_thread_async,
        emscripten_create_wasm_audio_worklet_processor_async,
        createNode,
        emscripten_audio_node_connect,
        emscripten_destroy_web_audio_node,
        emscripten_destroy_audio_context,
    };
    return &api;
}
