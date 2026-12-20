#pragma once

#ifdef __cplusplus
extern "C" {
#endif

// Direct3D 9 X8R8G8B8 / A8R8G8B8, top-down, with optional desktop margins.
int writeScreenshotJpeg(const char *path, const void *pixels, int pitch,
                        int x, int y, int width, int height, int quality);

#ifdef __cplusplus
}
#endif
