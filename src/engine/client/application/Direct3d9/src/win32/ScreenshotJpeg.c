#include "ScreenshotJpeg.h"

#include <stdio.h>
#include <setjmp.h>
#include <jpeglib.h>

struct ScreenshotError
{
    struct jpeg_error_mgr manager;
    jmp_buf recovery;
};

static void screenshotError(j_common_ptr context)
{
    struct ScreenshotError *error = (struct ScreenshotError *)context->err;
    longjmp(error->recovery, 1);
}

// The compressor belongs to the caller so that its state remains valid after
// longjmp. Keep the recovery boundary inside C, away from C++ destructors.
static int encode(struct jpeg_compress_struct *codec, FILE *file,
                  const unsigned char *pixels, int pitch, int x, int y,
                  int width, int height, int quality)
{
    struct ScreenshotError error;
    codec->err = jpeg_std_error(&error.manager);
    error.manager.error_exit = screenshotError;
    if (setjmp(error.recovery))
    {
        jpeg_destroy_compress(codec);
        return 0;
    }
    jpeg_create_compress(codec);
    jpeg_stdio_dest(codec, file);
    codec->image_width = width;
    codec->image_height = height;
    codec->input_components = 4;
    codec->in_color_space = JCS_EXT_BGRX;
    jpeg_set_defaults(codec);
    if (quality > 0)
        jpeg_set_quality(codec, quality > 100 ? 100 : quality, TRUE);
    jpeg_start_compress(codec, TRUE);
    while (codec->next_scanline < codec->image_height)
    {
        JSAMPROW row = (JSAMPROW)(pixels + (y + codec->next_scanline) * pitch + 4 * x);
        if (jpeg_write_scanlines(codec, &row, 1) != 1)
        {
            jpeg_destroy_compress(codec);
            return 0;
        }
    }
    jpeg_finish_compress(codec);
    jpeg_destroy_compress(codec);
    return 1;
}

int writeScreenshotJpeg(const char *path, const void *pixels, int pitch,
                        int x, int y, int width, int height, int quality)
{
    struct jpeg_compress_struct codec = {0};
    FILE *file = NULL;
    int ok;
    if (!path || !pixels || x < 0 || y < 0 || width <= 0 || height <= 0 ||
        pitch <= 0 || width > pitch / 4 - x || width > JPEG_MAX_DIMENSION ||
        height > JPEG_MAX_DIMENSION || (size_t)y + height > (size_t)-1 / pitch)
        return 0;
    if (fopen_s(&file, path, "wb") != 0)
        return 0;
    ok = encode(&codec, file, (const unsigned char *)pixels, pitch, x, y, width, height, quality);
    return fclose(file) == 0 && ok;
}
