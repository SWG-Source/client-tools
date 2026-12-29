// The Emscripten Web Audio / AudioWorklet calls GameAudio's browser device uses, reached through one table so the
// device is opt-in at link time. GameAudioWebAudio.cpp (its own archive member) returns the table; GameAudio.cpp
// refers to swg_gameaudio_webaudio weakly. An app linked with -sAUDIO_WORKLET=1 -sWASM_WORKERS=1
// -Wl,--undefined=swg_gameaudio_webaudio gets the AudioWorklet device; any other link (also a strict
// ERROR_ON_UNDEFINED_SYMBOLS=1 one) leaves the table null and GameAudio reports no output device, as before.
#pragma once
#include <stdint.h>
#include <emscripten/webaudio.h>

struct SwgWebAudioApi
{
    EMSCRIPTEN_WEBAUDIO_T (*createContext)(const EmscriptenWebAudioCreateAttributes *);
    int (*sampleRate)(EMSCRIPTEN_WEBAUDIO_T);
    void (*startThread)(EMSCRIPTEN_WEBAUDIO_T, void *, uint32_t, EmscriptenStartWebAudioWorkletCallback, void *);
    void (*createProcessor)(EMSCRIPTEN_WEBAUDIO_T, const WebAudioWorkletProcessorCreateOptions *,
        EmscriptenWorkletProcessorCreatedCallback, void *);
    EMSCRIPTEN_WEBAUDIO_T (*createNode)(EMSCRIPTEN_WEBAUDIO_T, const char *, const EmscriptenAudioWorkletNodeCreateOptions *,
        EmscriptenWorkletNodeProcessCallback, void *);
    void (*connect)(EMSCRIPTEN_WEBAUDIO_T, EMSCRIPTEN_WEBAUDIO_T, int, int);
    void (*destroyNode)(EMSCRIPTEN_WEBAUDIO_T);
    void (*destroyContext)(EMSCRIPTEN_WEBAUDIO_T);
};

extern "C" const SwgWebAudioApi *swg_gameaudio_webaudio(void);
