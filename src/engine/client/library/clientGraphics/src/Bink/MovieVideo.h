#pragma once
#include "clientGraphics/Video.h"
#include "MovieDecoder.h"
class AbstractFile;

// Keep the game-facing Video interface and texture renderer for .bik assets.
class BinkVideo : public Video
{
public:
    static BinkVideo *newBinkVideo(const char *name);
    int getWidth() const override { return m_info.width; }
    int getHeight() const override { return m_info.height; }
    int getLoopCount() const override { return m_loops; }
    bool canStretchBlt() const override;
    bool pause(bool enabled) override;
    bool setVideoOnOff(bool on) override;
    bool setSoundOnOff(bool on) override;
    void setVolume(unsigned track, int volume) override;
    void service() override;
    bool performDrawing(int x, int y, int width, int height) override;
    bool performBlitting(int x, int y) override;
    bool copyPixels(void *pixels, int pitch, int bits);

private:
    BinkVideo(const char *name, AbstractFile *file, Movie::Player *player, Movie::Info info);
    ~BinkVideo() override;
    AbstractFile *m_file;
    Movie::Player *m_player;
    Movie::Info m_info;
    int m_loops = 0;
    int m_gain = 32768;
    bool m_sound = true;
    bool m_visible = true;
    bool m_changed = false;
};
