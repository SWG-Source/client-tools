#include "clientGraphics/FirstClientGraphics.h"
#include "MovieVideo.h"
#include "fileInterface/AbstractFile.h"
#include "sharedFile/TreeFile.h"
#include "clientGraphics/Graphics.h"

namespace BinkVideoNamespace
{
    bool stretches();
    void drawFrame(BinkVideo *, bool, int, int, int, int);
}
namespace
{
    int readMovie(void *ctx, int pos, unsigned char *buffer, int bytes)
    {
        AbstractFile *file = static_cast<AbstractFile *>(ctx);
        if (pos != file->tell() && !file->seek(AbstractFile::SeekBegin, pos))
            return 0;
        return file->read(buffer, bytes);
    }
}

BinkVideo *BinkVideo::newBinkVideo(const char *name)
{
    AbstractFile *file = TreeFile::open(name, AbstractFile::PriorityAudioVideo, true);
    if (!file)
        return 0;
    Movie::Info info = {};
    Movie::Source source = {file, file->length(), readMovie};
    Movie::Player *player = Movie::create(source, info);
    if (!player)
    {
        file->close();
        delete file;
        return 0;
    }
    return new BinkVideo(name, file, player, info);
}

BinkVideo::BinkVideo(const char *name, AbstractFile *file, Movie::Player *player, Movie::Info info)
: Video(name), m_file(file), m_player(player), m_info(info)
{
}

BinkVideo::~BinkVideo()
{
    Movie::destroy(m_player);
    m_file->close();
    delete m_file;
}

bool BinkVideo::canStretchBlt() const { return BinkVideoNamespace::stretches(); }

bool BinkVideo::pause(bool enabled)
{
    Movie::pause(m_player, enabled);
    return enabled;
}

bool BinkVideo::setVideoOnOff(bool on)
{
    m_visible = on;
    m_changed = on;
    return on;
}

bool BinkVideo::setSoundOnOff(bool on)
{
    m_sound = on;
    Movie::volume(m_player, on ? m_gain : 0);
    return on;
}

void BinkVideo::setVolume(unsigned track, int gain)
{
    if (track == 0)
    {
        m_gain = gain;
        Movie::volume(m_player, m_sound ? gain : 0);
    }
}

void BinkVideo::service()
{
    Movie::update(m_player, getLooping(), m_loops, m_changed);
}

bool BinkVideo::copyPixels(void *pixels, int pitch, int bits)
{
    return Movie::render(m_player, pixels, pitch, bits);
}

bool BinkVideo::performDrawing(int x, int y, int width, int height)
{
    if (!canStretchBlt() || !m_visible)
        return false;
    service();
    BinkVideoNamespace::drawFrame(this, m_changed, x, y, width < 0 ? getWidth() : width, height < 0 ? getHeight() : height);
    m_changed = false;
    return true;
}

bool BinkVideo::performBlitting(int x, int y)
{
    if (canStretchBlt() || !m_visible || x < 0 || y < 0 ||
        x > Graphics::getCurrentRenderTargetWidth() - getWidth() ||
        y > Graphics::getCurrentRenderTargetHeight() - getHeight())
        return false;
    service();
    Gl_pixelRect pixels;
    if (!Graphics::lockBackBuffer(pixels, 0))
        return false;
    int bits = pixels.colorBits == 24 && pixels.alphaBits == 8 ? 32 : pixels.colorBits;
    int bytes = bits == 32 ? 4 : 2;
    uint8 *dest = static_cast<uint8 *>(pixels.pixels) + y * pixels.pitch + x * bytes;
    bool ok = copyPixels(dest, pixels.pitch, bits);
    Graphics::unlockBackBuffer();
    return ok;
}
