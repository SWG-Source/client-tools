#pragma once

// Movie PCM output, split out of MoviePlayer.cpp so the same player runs on
// Win32/x64 (MovieAudioWaveOut.cpp: Heron's waveOut code) and on wasm or the
// miniaudio build (MovieAudioStream.cpp: the game mixer's movie stream).
// Contract kept from Heron's waveOut use: interleaved 16-bit PCM, at most
// 4096 samples per write, 128 queued blocks; a write while the next block is
// still queued is dropped; reset discards queued audio; pause holds it.
namespace Movie
{
    struct Output;
    Output *openOutput(int sampleRate, int channels); // nullptr: play silently
    bool write(Output *, const short *pcm, int count); // true if queued
    void pauseOutput(Output *);
    void restartOutput(Output *);
    void resetOutput(Output *);
    void closeOutput(Output *);
    void syncOutput(Output *, long long frame); // drop queued audio the picture's clock has passed (waveOut: nothing)
}
