#include "MovieDecoder.h"
#include <cstdio>
#include <cstdint>
extern "C" {
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libswscale/swscale.h>
}

namespace Movie
{
    struct Decoder
    {
        Source source;
        int pos = 0;
        AVIOContext *io = nullptr;
        AVFormatContext *file = nullptr;
        AVCodecContext *video = nullptr, *audio = nullptr;
        AVFrame *picture = av_frame_alloc(), *sound = av_frame_alloc();
        AVPacket *packet = av_packet_alloc();
        SwsContext *scale = nullptr;
        int audioIndex = -1;

        ~Decoder()
        {
            sws_freeContext(scale);
            av_packet_free(&packet);
            av_frame_free(&picture);
            av_frame_free(&sound);
            avcodec_free_context(&video);
            avcodec_free_context(&audio);
            avformat_close_input(&file);
            if (io)
                av_freep(&io->buffer);
            avio_context_free(&io);
        }

        static int read(void *ctx, uint8_t *buffer, int count)
        {
            Decoder &d = *static_cast<Decoder *>(ctx);
            int left = d.source.size - d.pos;
            if (!left)
                return AVERROR_EOF;
            int n = d.source.readAt(d.source.context, d.pos, buffer, count < left ? count : left);
            if (n <= 0 || n > left || n > count)
                return AVERROR(EIO);
            d.pos += n;
            return n;
        }

        static int64_t seek(void *ctx, int64_t offset, int origin)
        {
            Decoder &d = *static_cast<Decoder *>(ctx);
            origin &= ~AVSEEK_FORCE;
            if (origin == AVSEEK_SIZE)
                return d.source.size;
            if (origin != SEEK_SET && origin != SEEK_CUR && origin != SEEK_END)
                return AVERROR(EINVAL);
            int base = origin == SEEK_CUR ? d.pos : origin == SEEK_END ? d.source.size : 0;
            if (offset < -base || offset > d.source.size - base)
                return AVERROR(EINVAL);
            return d.pos = base + static_cast<int>(offset);
        }

        bool init(Info &info);
        bool decodeAudio(Samples sink, void *context);
    };

    static bool codec(AVCodecContext *&ctx, const AVCodecParameters *params)
    {
        const AVCodec *decoder = avcodec_find_decoder(params->codec_id);
        if (!decoder || !(ctx = avcodec_alloc_context3(decoder)))
            return false;
        return avcodec_parameters_to_context(ctx, params) >= 0 &&
               avcodec_open2(ctx, decoder, nullptr) >= 0;
    }

    bool Decoder::init(Info &info)
    {
        if (!packet || !picture || !sound || !source.readAt || source.size < 44)
            return false;
        const int bytes = 65536;
        uint8_t *buffer = static_cast<uint8_t *>(av_malloc(bytes));
        if (!buffer || !(io = avio_alloc_context(buffer, bytes, 0, this, read, nullptr, seek)))
        {
            av_free(buffer);
            return false;
        }
        file = avformat_alloc_context();
        if (!file)
            return false;
        file->pb = io;
        file->flags |= AVFMT_FLAG_CUSTOM_IO;
        const AVInputFormat *format = av_find_input_format("bink");
        if (!format || avformat_open_input(&file, nullptr, format, nullptr) < 0 || !file->nb_streams)
            return false;
        const AVStream *stream = file->streams[0];
        const AVCodecParameters *p = stream->codecpar;
        if (p->codec_id != AV_CODEC_ID_BINKVIDEO || p->width <= 0 || p->width > 1024 ||
            p->height <= 0 || p->height > 1024 || stream->duration <= 0 ||
            stream->duration > INT_MAX || stream->time_base.num <= 0 ||
            stream->time_base.den <= 0 || !codec(video, p))
            return false;
        info = {p->width, p->height, static_cast<int>(stream->duration),
                av_q2d(stream->time_base), 0, 0};
        for (unsigned i = 1; i < file->nb_streams; ++i)
        {
            p = file->streams[i]->codecpar;
            if (p->codec_type != AVMEDIA_TYPE_AUDIO)
                continue;
            if (!codec(audio, p) || audio->ch_layout.nb_channels < 1 ||
                audio->ch_layout.nb_channels > 2 || audio->sample_rate <= 0)
                return false;
            audioIndex = i;
            info.channels = audio->ch_layout.nb_channels;
            info.sampleRate = audio->sample_rate;
            break;
        }
        return true;
    }

    Decoder *open(Source source, Info &info)
    {
        Decoder *d = new Decoder;
        d->source = source;
        if (d->init(info))
            return d;
        delete d;
        return nullptr;
    }

    void close(Decoder *d) { delete d; }

    bool Decoder::decodeAudio(Samples sink, void *context)
    {
        if (avcodec_send_packet(audio, packet) < 0)
            return false;
        int status;
        while ((status = avcodec_receive_frame(audio, sound)) == 0)
        {
            bool planar = sound->format == AV_SAMPLE_FMT_FLTP;
            int channels = sound->ch_layout.nb_channels;
            if ((!planar && sound->format != AV_SAMPLE_FMT_FLT) ||
                channels != audio->ch_layout.nb_channels || channels < 1 || channels > 2)
                return false;
            short samples[4096];
            int n = 0;
            for (int i = 0; i < sound->nb_samples; ++i)
                for (int c = 0; c < channels; ++c)
                {
                    const float *plane = reinterpret_cast<const float *>(sound->data[planar ? c : 0]);
                    float x = plane[planar ? i : i * channels + c];
                    samples[n++] = x >= 1 ? 32767 : x <= -1 ? -32768 : static_cast<short>(x * 32767);
                    if (n == 4096)
                    {
                        sink(context, samples, n);
                        n = 0;
                    }
                }
            if (n)
                sink(context, samples, n);
        }
        return status == AVERROR(EAGAIN);
    }

    // Bink supplies audio packets before each picture and has no delayed video frames.
    bool next(Decoder *d, Samples sink, void *context)
    {
        while (av_read_frame(d->file, d->packet) >= 0)
        {
            int index = d->packet->stream_index;
            bool ok = true;
            if (index == 0)
                ok = avcodec_send_packet(d->video, d->packet) >= 0 &&
                     avcodec_receive_frame(d->video, d->picture) == 0;
            else if (index == d->audioIndex && sink)
                ok = d->decodeAudio(sink, context);
            av_packet_unref(d->packet);
            if (!ok || index == 0)
                return ok;
        }
        return false;
    }

    bool copy(Decoder *d, void *pixels, int pitch, int bits)
    {
        AVFrame *f = d->picture;
        if (!pixels || !f->data[0] || (bits != 32 && bits != 16 && bits != 15) ||
            f->width != d->video->width || f->height != d->video->height ||
            pitch < f->width * (bits == 32 ? 4 : 2))
            return false;
        AVPixelFormat format = bits == 32 ? AV_PIX_FMT_BGRA :
                               bits == 16 ? AV_PIX_FMT_RGB565LE : AV_PIX_FMT_RGB555LE;
        d->scale = sws_getCachedContext(d->scale, f->width, f->height,
            static_cast<AVPixelFormat>(f->format), f->width, f->height,
            format, SWS_BILINEAR, nullptr, nullptr, nullptr);
        uint8_t *dest[] = {static_cast<uint8_t *>(pixels), nullptr, nullptr, nullptr};
        int strides[] = {pitch, 0, 0, 0};
        return d->scale && sws_scale(d->scale, f->data, f->linesize, 0, f->height,
                                     dest, strides) == f->height;
    }
}
