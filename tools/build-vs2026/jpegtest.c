// Exercise the exact C encoder linked into each renderer. No game files needed.
#include "../../src/engine/client/application/Direct3d9/src/win32/ScreenshotJpeg.h"
#include <stdio.h>
#include <stdlib.h>
#include <jpeglib.h>

#define CHECK(expr) do { if (!(expr)) { fprintf(stderr, "JPEG check failed at line %d\n", __LINE__); exit(1); } } while (0)

enum { width = 65, height = 49, left = 11, top = 7, pitch = (width + left + 9) * 4 };
static unsigned char surface[(height + top) * pitch];

static int roundTrip(int quality)
{
    FILE *file = NULL;
    struct jpeg_decompress_struct decoder = {0};
    struct jpeg_error_mgr errors;
    int quantization;
    CHECK(writeScreenshotJpeg("test.jpg", surface, pitch, left, top, width, height, quality));
    CHECK(fopen_s(&file, "test.jpg", "rb") == 0);
    decoder.err = jpeg_std_error(&errors);
    jpeg_create_decompress(&decoder);
    jpeg_stdio_src(&decoder, file);
    CHECK(jpeg_read_header(&decoder, TRUE) == JPEG_HEADER_OK);
    quantization = decoder.quant_tbl_ptrs[0]->quantval[0];
    decoder.out_color_space = JCS_RGB;
    CHECK(jpeg_start_decompress(&decoder));
    CHECK(decoder.output_width == width && decoder.output_height == height && decoder.output_components == 3);
    while (decoder.output_scanline < height)
    {
        unsigned char rgb[width * 3];
        JSAMPROW row = rgb;
        unsigned y = decoder.output_scanline;
        CHECK(jpeg_read_scanlines(&decoder, &row, 1) == 1);
        if (y == 2 || y == height - 3)
        {
            int channel = y == 2 ? 0 : 2;
            for (int x = 2; x < width; x += 10)
                for (int c = 0; c < 3; ++c)
                    CHECK(abs(rgb[x * 3 + c] - (c == channel ? 255 : 0)) < 15);
        }
    }
    CHECK(jpeg_finish_decompress(&decoder));
    jpeg_destroy_decompress(&decoder);
    fclose(file);
    return quantization;
}

int main(void)
{
    for (int y = 0; y < height; ++y)
        for (int x = 0; x < width; ++x)
        {
            unsigned char *pixel = surface + (top + y) * pitch + 4 * (left + x);
            pixel[y < height / 2 ? 2 : 0] = 255;
            pixel[3] = (unsigned char)(x * 3);
        }
    CHECK(!writeScreenshotJpeg("missing-dir/test.jpg", surface, pitch, left, top, width, height, 80));
    CHECK(!writeScreenshotJpeg("test.jpg", surface, width * 4, left, top, width, height, 80));
    int low = roundTrip(25);
    int normal = roundTrip(0);
    int high = roundTrip(100);
    CHECK(low > normal && normal > high);
    CHECK(roundTrip(110) == high && roundTrip(75) == normal);
    puts("JPEG screenshot tests passed (BGRX, padding, offset, orientation, quality and errors)");
    return 0;
}
