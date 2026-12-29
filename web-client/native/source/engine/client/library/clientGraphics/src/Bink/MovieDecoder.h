#pragma once

// This boundary keeps FFmpeg and the Windows audio headers out of STLport.
namespace Movie
{
    struct Source
    {
        void *context;
        int size;
        int (*readAt)(void *, int, unsigned char *, int);
    };
    struct Decoder;
    struct Info
    {
        int width, height, frames;
        double secondsPerFrame;
        int sampleRate, channels;
    };
    typedef void (*Samples)(void *, const short *, int);
    Decoder *open(Source source, Info &info);
    void close(Decoder *);
    bool next(Decoder *, Samples, void *);
    bool copy(Decoder *, void *pixels, int pitch, int bits);

    struct Player;
    Player *create(Source source, Info &info);
    void destroy(Player *);
    bool audioSubmitted(const Player *);
    void pause(Player *, bool paused);
    void volume(Player *, int gain);
    bool update(Player *, bool loop, int &loops, bool &changed);
    bool render(Player *, void *pixels, int pitch, int bits);
}
