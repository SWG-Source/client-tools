#define SWG_CRT_C99_SNPRINTF 1  // platform emulation written for C99 snprintf results (win32api/WasmCrtSnprintf.h)
// ======================================================================
//
// Win32Gdi.cpp 
//
// Hooked in 2026-12-21 (P5). It replaced the WASM_GDI_FAIL block (CreateCompatibleDC .. GdiFlush) and
// DeleteObject in sharedFoundation/src/linux/Win32User.cpp. Hook-in (see NOTES.md "runtime gap audit"):
// move this file to engine/shared/library/sharedFoundation/src/linux/ and delete those definitions from
// Win32User.cpp in the same change (both define the same extern "C" names).
//
// Why: the only gdi32 caller in SwgClient is lcdui (Logitech G15 LCD), from
// SwgCuiG15Lcd::initializeLcd (ClientMain.cpp:496) -> CEzLcd::InitYourself -> AddNewPage ->
// CEzLcdPage::Initialize -> CLCDManager::Initialize -> CLCDGfx::Initialize (LCDGfx.cpp:58
// CreateCompatibleDC(NULL), :94 CreateDIBSection 160x43x8) and CLCDText::Initialize (LCDText.cpp:63
// GetStockObject(DEFAULT_GUI_FONT), :136 GetObject, :87 CreateFontIndirect). That runs BEFORE
// lgLcdInit (EZ_LCD.cpp:166 m_output.Initialize). On Windows these GDI calls succeed and only then
// does lgLcdInit fail (no LCD Manager); the port failed them first. With this file the browser takes
// the native sequence: GDI objects are created, lgLcdInit fails, SwgCuiG15Lcd::remove deletes them.
//
// Scope (as gdi32 on Windows, for the calls lcdui makes):
// - memory DCs (CreateCompatibleDC/DeleteDC) with Windows' defaults: 1x1 monochrome bitmap,
//   SYSTEM_FONT, BLACK_PEN, WHITE_BRUSH, text black, background white, OPAQUE, MM_TEXT;
// - DIB sections (1/4/8/16/24/32 bpp, BI_RGB; BI_BITFIELDS 16/32 as 5-6-5 / 8-8-8), compatible
//   bitmaps (monochrome when the DC holds the default bitmap or width/height is 0, else 32 bpp DDB);
// - fonts (LOGFONT kept verbatim; stock fonts carry Wine's stock LOGFONTs), pens, solid brushes, rect
//   regions; GetObject/GetObjectType/SelectObject/DeleteObject with Windows' return rules (deleting a
//   selected object is deferred until it is deselected, as NT does);
// - raster: FillRect, FrameRect, InvertRect, SetPixel, MoveToEx/LineTo (1-pixel, last point excluded),
//   BitBlt with the common ROPs and the mono<->colour conversion rules (text/background colours);
//   viewport origin and one rectangular clip region;
// - text: GetTextExtentPoint32A, TextOutA, DrawTextA/DrawTextExA rasterised with an OffscreenCanvas 2D
//   context on the calling thread (workers included). Fonts map to browser fonts, so glyph shapes and
//   widths differ from Windows' (Tahoma/MS Sans Serif bitmaps); without OffscreenCanvas (node) the text
//   calls fail with ERROR_NOT_SUPPORTED as before. DrawText handles DT_CALCRECT, DT_SINGLELINE,
//   DT_WORDBREAK, DT_LEFT/CENTER/RIGHT, DT_TOP/VCENTER/BOTTOM, DT_NOCLIP, DT_NOPREFIX ('&' removal; the
//   prefix underline is not drawn) and DT_EXPANDTABS; ellipsis flags are ignored.
// Not reachable in the client after lgLcdInit fails, so no drawing call runs during a game session;
// the drawing code is covered by app/tests/gdi_test.cpp only.
//
// ======================================================================

#include <windows.h>
#include "win32api/WasmWin32Internal.h"

#include <emscripten.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

using namespace WasmWin32;

#ifndef OBJ_PAL
#define OBJ_PAL 5
#endif
#ifndef DSTINVERT
#define DSTINVERT 0x00550009UL
#endif
#ifndef PATCOPY
#define PATCOPY 0x00F00021UL
#endif
#ifndef PATINVERT
#define PATINVERT 0x005A0049UL
#endif
#ifndef MERGECOPY
#define MERGECOPY 0x00C000CAUL
#endif

namespace
{
	// Layouts as in wingdi.h (not in the win32api headers yet).
	struct GdiLogPen   { UINT lopnStyle; POINT lopnWidth; COLORREF lopnColor; };
	struct GdiLogBrush { UINT lbStyle; COLORREF lbColor; ULONG_PTR lbHatch; };
	struct GdiDibSection
	{
		BITMAP dsBm; BITMAPINFOHEADER dsBmih; DWORD dsBitfields[3]; HANDLE dshSection; DWORD dsOffset;
	};
	UINT const cs_bsSolid = 0, cs_bsNull = 1;

	// Handle values shared with Win32User.cpp: the screen DC and GetStockObject's encoding.
	uintptr_t const cs_screenDc = 0x20000;
	uintptr_t const cs_stockBase = 0x30000;
	int const cs_stockCount = 21;                    // GetStockObject accepts 0..20
	int const cs_defaultBitmap = 21;                 // 1x1 monochrome bitmap of a new memory DC
	uintptr_t const cs_objectBase = 0x40000;         // created objects: base + slot * 16
	int const cs_maxObjects = 4096;

	enum GdiKind { K_free, K_dc, K_bitmap, K_font, K_pen, K_brush, K_region };

	struct GdiBitmap
	{
		int width, height, bpp, stride;
		bool topDown, dib;
		unsigned char *bits;
		RGBQUAD palette[256];
		int paletteCount;
		DWORD compression;
		uintptr_t selectedIn;                        // DC handle, 0 if none
	};

	struct GdiDc
	{
		uintptr_t bitmap, font, pen, brush;
		COLORREF text, background;
		int bkMode, mapMode;
		POINT origin, position;
		bool clip;
		RECT clipRect;                               // device coordinates
	};

	struct GdiObject
	{
		GdiKind kind;
		bool deletePending;
		GdiBitmap *bitmap;
		GdiDc *dc;
		LOGFONTA font;
		GdiLogPen pen;
		GdiLogBrush brush;
		RECT region;
	};

	pthread_mutex_t s_lock = PTHREAD_MUTEX_INITIALIZER;
	GdiObject s_objects[cs_maxObjects];
	GdiDc s_screen = { 0, cs_stockBase + 13, cs_stockBase + 7, cs_stockBase + 0, 0x000000, 0xFFFFFF, OPAQUE, MM_TEXT, {0, 0}, {0, 0}, false, {0, 0, 0, 0} };
	GdiBitmap s_defaultBitmapData;
	bool s_defaultBitmapReady;

	struct GdiGuard { GdiGuard() { pthread_mutex_lock(&s_lock); } ~GdiGuard() { pthread_mutex_unlock(&s_lock); } };

	// ------------------------------------------------------------------
	// handles

	uintptr_t value(const void *h) { return reinterpret_cast<uintptr_t>(h); }
	template <typename T> T handle(uintptr_t v) { return reinterpret_cast<T>(v); }

	bool isStock(uintptr_t h) { return h >= cs_stockBase && h <= cs_stockBase + cs_defaultBitmap; }
	int stockIndex(uintptr_t h) { return static_cast<int>(h - cs_stockBase); }

	GdiObject *object(uintptr_t h, GdiKind kind)
	{
		if (h < cs_objectBase || (h - cs_objectBase) % 16 != 0) return 0;
		uintptr_t const slot = (h - cs_objectBase) / 16;
		if (slot >= static_cast<uintptr_t>(cs_maxObjects)) return 0;
		GdiObject &o = s_objects[slot];
		return (o.kind != K_free && (kind == K_free || o.kind == kind)) ? &o : 0;
	}

	uintptr_t allocate(GdiKind kind)
	{
		for (int i = 0; i < cs_maxObjects; ++i)
			if (s_objects[i].kind == K_free)
			{
				memset(&s_objects[i], 0, sizeof(GdiObject));
				s_objects[i].kind = kind;
				return cs_objectBase + static_cast<uintptr_t>(i) * 16;
			}
		setError(ERROR_NOT_ENOUGH_MEMORY);
		return 0;
	}

	void release(GdiObject *o)
	{
		if (o->bitmap) { free(o->bitmap->bits); free(o->bitmap); }
		free(o->dc);
		memset(o, 0, sizeof(GdiObject));
	}

	GdiBitmap *defaultBitmap()
	{
		if (!s_defaultBitmapReady)
		{
			GdiBitmap &b = s_defaultBitmapData;
			memset(&b, 0, sizeof(b));
			b.width = b.height = 1; b.bpp = 1; b.stride = 2;     // DDB rows are WORD aligned
			b.topDown = true;
			b.bits = static_cast<unsigned char *>(calloc(1, 2));
			b.palette[1].rgbRed = b.palette[1].rgbGreen = b.palette[1].rgbBlue = 255;
			b.paletteCount = 2;
			s_defaultBitmapReady = true;
		}
		return &s_defaultBitmapData;
	}

	GdiBitmap *bitmapOf(uintptr_t h)
	{
		if (h == cs_stockBase + cs_defaultBitmap) return defaultBitmap();
		GdiObject *const o = object(h, K_bitmap);
		return o ? o->bitmap : 0;
	}

	GdiDc *dcOf(uintptr_t h)
	{
		if (h == cs_screenDc) return &s_screen;
		GdiObject *const o = object(h, K_dc);
		return o ? o->dc : 0;
	}

	// Wine's stock LOGFONTs (dlls/win32u/font.c) for an en-US system at 96 DPI.
	void stockFont(int index, LOGFONTA &lf)
	{
		memset(&lf, 0, sizeof(lf));
		BYTE const fixedModern = 0x01 | 0x30, variableSwiss = 0x02 | 0x20;   // FIXED/VARIABLE_PITCH | FF_MODERN/FF_SWISS
		switch (index)
		{
			case 10: lf.lfHeight = 12; lf.lfWidth = 8; lf.lfCharSet = 255; lf.lfPitchAndFamily = fixedModern; strcpy(lf.lfFaceName, "Terminal"); break;
			case 11: lf.lfHeight = 12; lf.lfWidth = 9; lf.lfPitchAndFamily = fixedModern; strcpy(lf.lfFaceName, "Courier"); break;
			case 12: lf.lfHeight = 12; lf.lfWidth = 9; lf.lfPitchAndFamily = variableSwiss; strcpy(lf.lfFaceName, "MS Sans Serif"); break;
			case 13: lf.lfHeight = 16; lf.lfWidth = 7; lf.lfWeight = FW_BOLD; lf.lfPitchAndFamily = variableSwiss; strcpy(lf.lfFaceName, "System"); break;
			case 14: lf.lfHeight = 16; lf.lfWeight = FW_BOLD; lf.lfPitchAndFamily = variableSwiss; strcpy(lf.lfFaceName, "System"); break;
			case 16: lf.lfHeight = 16; lf.lfWidth = 8; lf.lfPitchAndFamily = fixedModern; strcpy(lf.lfFaceName, "Fixedsys"); break;
			default: lf.lfHeight = -11; lf.lfCharSet = DEFAULT_CHARSET; lf.lfPitchAndFamily = variableSwiss; strcpy(lf.lfFaceName, "MS Shell Dlg"); break;
		}
		if (!lf.lfWeight) lf.lfWeight = FW_NORMAL;
	}

	bool fontOf(uintptr_t h, LOGFONTA &lf)
	{
		if (isStock(h))
		{
			int const i = stockIndex(h);
			if (i < 10 || i > 17 || i == 15) return false;
			stockFont(i, lf);
			return true;
		}
		GdiObject *const o = object(h, K_font);
		if (!o) return false;
		lf = o->font;
		return true;
	}

	// Brush/pen colour; false for NULL_BRUSH/NULL_PEN or an invalid handle.
	bool brushColor(uintptr_t h, COLORREF &c, bool &valid)
	{
		valid = true;
		if (isStock(h))
		{
			static COLORREF const grey[5] = { 0xFFFFFF, 0xC0C0C0, 0x808080, 0x404040, 0x000000 };
			int const i = stockIndex(h);
			if (i <= 4) { c = grey[i]; return true; }
			if (i == 5) return false;
			if (i == 18) { c = 0xFFFFFF; return true; }    // DC_BRUSH default
			valid = false;
			return false;
		}
		GdiObject *const o = object(h, K_brush);
		if (!o) { valid = false; return false; }
		if (o->brush.lbStyle == cs_bsNull) return false;
		c = o->brush.lbColor & 0xFFFFFF;
		return true;
	}

	bool penColor(uintptr_t h, COLORREF &c)
	{
		if (isStock(h))
		{
			int const i = stockIndex(h);
			if (i == 6) { c = 0xFFFFFF; return true; }
			if (i == 7 || i == 19) { c = 0x000000; return true; }
			return false;                                    // NULL_PEN
		}
		GdiObject *const o = object(h, K_pen);
		if (!o || o->pen.lopnStyle == PS_NULL) return false;
		c = o->pen.lopnColor & 0xFFFFFF;
		return true;
	}

	// ------------------------------------------------------------------
	// pixels

	unsigned char *row(GdiBitmap &b, int y) { return b.bits + static_cast<size_t>(b.topDown ? y : b.height - 1 - y) * b.stride; }

	unsigned pixelGet(GdiBitmap &b, int x, int y)
	{
		unsigned char *const r = row(b, y);
		switch (b.bpp)
		{
			case 1:  return (r[x >> 3] >> (7 - (x & 7))) & 1;
			case 4:  return (x & 1) ? (r[x >> 1] & 0x0F) : (r[x >> 1] >> 4);
			case 8:  return r[x];
			case 16: return r[2 * x] | (r[2 * x + 1] << 8);
			case 24: return r[3 * x] | (r[3 * x + 1] << 8) | (r[3 * x + 2] << 16);
			default: return r[4 * x] | (r[4 * x + 1] << 8) | (r[4 * x + 2] << 16) | (static_cast<unsigned>(r[4 * x + 3]) << 24);
		}
	}

	void pixelSet(GdiBitmap &b, int x, int y, unsigned v)
	{
		unsigned char *const r = row(b, y);
		switch (b.bpp)
		{
			case 1:  { unsigned char const m = static_cast<unsigned char>(0x80 >> (x & 7)); r[x >> 3] = static_cast<unsigned char>((v & 1) ? (r[x >> 3] | m) : (r[x >> 3] & ~m)); break; }
			case 4:  r[x >> 1] = static_cast<unsigned char>((x & 1) ? ((r[x >> 1] & 0xF0) | (v & 0x0F)) : ((r[x >> 1] & 0x0F) | ((v & 0x0F) << 4))); break;
			case 8:  r[x] = static_cast<unsigned char>(v); break;
			case 16: r[2 * x] = static_cast<unsigned char>(v); r[2 * x + 1] = static_cast<unsigned char>(v >> 8); break;
			case 24: r[3 * x] = static_cast<unsigned char>(v); r[3 * x + 1] = static_cast<unsigned char>(v >> 8); r[3 * x + 2] = static_cast<unsigned char>(v >> 16); break;
			default: r[4 * x] = static_cast<unsigned char>(v); r[4 * x + 1] = static_cast<unsigned char>(v >> 8); r[4 * x + 2] = static_cast<unsigned char>(v >> 16); r[4 * x + 3] = static_cast<unsigned char>(v >> 24); break;
		}
	}

	unsigned valueMask(const GdiBitmap &b) { return b.bpp >= 32 ? 0xFFFFFFFFu : ((1u << b.bpp) - 1); }

	// Pixel value -> COLORREF (0x00BBGGRR).
	COLORREF toColor(const GdiBitmap &b, unsigned v)
	{
		if (b.bpp <= 8)
		{
			RGBQUAD const &q = b.palette[v < static_cast<unsigned>(b.paletteCount) ? v : 0];
			return RGB(q.rgbRed, q.rgbGreen, q.rgbBlue);
		}
		if (b.bpp == 16)
		{
			if (b.compression == BI_BITFIELDS)   // 5-6-5
				return RGB(((v >> 11) & 31) * 255 / 31, ((v >> 5) & 63) * 255 / 63, (v & 31) * 255 / 31);
			return RGB(((v >> 10) & 31) * 255 / 31, ((v >> 5) & 31) * 255 / 31, (v & 31) * 255 / 31);
		}
		return RGB((v >> 16) & 255, (v >> 8) & 255, v & 255);    // BGR(X) in memory
	}

	// COLORREF -> pixel value (nearest palette entry for <= 8 bpp, as GDI's colour matching).
	unsigned toValue(const GdiBitmap &b, COLORREF c)
	{
		int const r = GetRValue(c), g = GetGValue(c), bl = GetBValue(c);
		if (b.bpp <= 8)
		{
			unsigned best = 0; long bestDistance = 0x7FFFFFFF;
			for (int i = 0; i < b.paletteCount; ++i)
			{
				long const dr = b.palette[i].rgbRed - r, dg = b.palette[i].rgbGreen - g, db = b.palette[i].rgbBlue - bl;
				long const d = dr * dr + dg * dg + db * db;
				if (d < bestDistance) { bestDistance = d; best = static_cast<unsigned>(i); }
			}
			return best;
		}
		if (b.bpp == 16)
		{
			if (b.compression == BI_BITFIELDS)
				return static_cast<unsigned>(((r >> 3) << 11) | ((g >> 2) << 5) | (bl >> 3));
			return static_cast<unsigned>(((r >> 3) << 10) | ((g >> 3) << 5) | (bl >> 3));
		}
		return static_cast<unsigned>((r << 16) | (g << 8) | bl);
	}

	// The DC's drawing surface and its clip in device coordinates; false for the screen DC and the
	// default bitmap's 1x1 surface is still drawable (as on Windows).
	GdiBitmap *surface(GdiDc &dc, RECT &clip)
	{
		if (&dc == &s_screen) return 0;
		GdiBitmap *const b = bitmapOf(dc.bitmap);
		if (!b) return 0;
		clip.left = 0; clip.top = 0; clip.right = b->width; clip.bottom = b->height;
		if (dc.clip)
		{
			if (dc.clipRect.left > clip.left) clip.left = dc.clipRect.left;
			if (dc.clipRect.top > clip.top) clip.top = dc.clipRect.top;
			if (dc.clipRect.right < clip.right) clip.right = dc.clipRect.right;
			if (dc.clipRect.bottom < clip.bottom) clip.bottom = dc.clipRect.bottom;
		}
		return b;
	}

	bool inside(const RECT &r, int x, int y) { return x >= r.left && x < r.right && y >= r.top && y < r.bottom; }

	void fill(GdiDc &dc, const RECT &logical, COLORREF color, bool invert)
	{
		RECT clip;
		GdiBitmap *const b = surface(dc, clip);
		if (!b) return;
		int const x0 = logical.left + dc.origin.x, y0 = logical.top + dc.origin.y;
		int const x1 = logical.right + dc.origin.x, y1 = logical.bottom + dc.origin.y;
		unsigned const v = toValue(*b, color), mask = valueMask(*b);
		for (int y = (y0 > clip.top ? y0 : clip.top); y < (y1 < clip.bottom ? y1 : clip.bottom); ++y)
			for (int x = (x0 > clip.left ? x0 : clip.left); x < (x1 < clip.right ? x1 : clip.right); ++x)
				pixelSet(*b, x, y, invert ? (pixelGet(*b, x, y) ^ mask) : v);
	}

	void plot(GdiDc &dc, GdiBitmap &b, const RECT &clip, int lx, int ly, unsigned v)
	{
		int const x = lx + dc.origin.x, y = ly + dc.origin.y;
		if (inside(clip, x, y)) pixelSet(b, x, y, v);
	}

	// ------------------------------------------------------------------
	// text (OffscreenCanvas 2D on the calling thread)

	// mode 0: measure (out = 0). mode 1: draw text alpha (0..255) into out (w x h, row-major), the text's
	// cell top at y 0. metrics[0] width, [1] cell height (font ascent + descent), [2] ascent. Returns 1,
	// or 0 without OffscreenCanvas.
	EM_JS(int, swg_gdi_text, (const char *css, const char *text, int mode, unsigned char *out, int w, int h, int *metrics), {
		if (typeof OffscreenCanvas === 'undefined') return 0;
		var g = globalThis.__swgGdiText;
		if (!g) {
			var canvas = new OffscreenCanvas(256, 64);
			g = globalThis.__swgGdiText = { canvas: canvas, ctx: canvas.getContext('2d', { willReadFrequently: true }) };
		}
		if (!g.ctx) return 0;
		var font = UTF8ToString(Number(css)), s = UTF8ToString(Number(text));
		g.ctx.font = font;
		var m = g.ctx.measureText(s);
		var ascent = Math.ceil(m.fontBoundingBoxAscent !== undefined ? m.fontBoundingBoxAscent : m.actualBoundingBoxAscent);
		var descent = Math.ceil(m.fontBoundingBoxDescent !== undefined ? m.fontBoundingBoxDescent : m.actualBoundingBoxDescent);
		var width = Math.ceil(m.width);
		var mi = Number(metrics) / 4, o = Number(out);   // Number(): pointers may arrive as BigInt on wasm64
		HEAP32[mi + 0] = width;
		HEAP32[mi + 1] = ascent + descent;
		HEAP32[mi + 2] = ascent;
		if (mode === 1 && w > 0 && h > 0) {
			if (g.canvas.width < w) g.canvas.width = w;
			if (g.canvas.height < h) g.canvas.height = h;
			g.ctx.font = font;
			g.ctx.clearRect(0, 0, w, h);
			g.ctx.fillStyle = '#fff';
			g.ctx.textBaseline = 'alphabetic';
			g.ctx.fillText(s, 0, ascent);
			var data = g.ctx.getImageData(0, 0, w, h).data;
			for (var i = 0, n = w * h; i < n; ++i) HEAPU8[o + i] = data[4 * i + 3];
		}
		return 1;
	});

	// Windows font -> CSS font (browser fonts stand in for the Windows faces).
	void cssFont(const LOGFONTA &lf, char *css, size_t size)
	{
		int px = lf.lfHeight < 0 ? -lf.lfHeight : (lf.lfHeight > 0 ? (lf.lfHeight * 4 + 2) / 5 : 13);  // cell height -> em
		if (px < 1) px = 1;
		const char *family = "Tahoma, Arial, sans-serif";
		char face[LF_FACESIZE + 1];
		memcpy(face, lf.lfFaceName, LF_FACESIZE); face[LF_FACESIZE] = 0;
		if (!strcasecmp(face, "Courier") || !strcasecmp(face, "Courier New") || !strcasecmp(face, "Terminal") || !strcasecmp(face, "Fixedsys") || (lf.lfPitchAndFamily & 3) == 1)
			family = "'Courier New', monospace";
		else if (face[0] && strcasecmp(face, "MS Shell Dlg") && strcasecmp(face, "MS Shell Dlg 2") && strcasecmp(face, "MS Sans Serif") && strcasecmp(face, "System") && strcasecmp(face, "Microsoft Sans Serif"))
		{
			snprintf(css, size, "%s%d %dpx '%s', sans-serif", lf.lfItalic ? "italic " : "", lf.lfWeight ? static_cast<int>(lf.lfWeight) : 400, px, face);
			return;
		}
		snprintf(css, size, "%s%d %dpx %s", lf.lfItalic ? "italic " : "", lf.lfWeight ? static_cast<int>(lf.lfWeight) : 400, px, family);
	}

	// CP1252 bytes -> UTF-8.
	char *utf8(const char *s, int count)
	{
		char *const out = static_cast<char *>(malloc(static_cast<size_t>(count) * 3 + 1));
		int n = 0;
		for (int i = 0; i < count; ++i)
		{
			int u = cp1252ToUnicode(static_cast<unsigned char>(s[i]));
			if (u < 0) u = '?';
			if (u < 0x80) out[n++] = static_cast<char>(u);
			else if (u < 0x800) { out[n++] = static_cast<char>(0xC0 | (u >> 6)); out[n++] = static_cast<char>(0x80 | (u & 63)); }
			else { out[n++] = static_cast<char>(0xE0 | (u >> 12)); out[n++] = static_cast<char>(0x80 | ((u >> 6) & 63)); out[n++] = static_cast<char>(0x80 | (u & 63)); }
		}
		out[n] = 0;
		return out;
	}

	bool measure(const LOGFONTA &lf, const char *s, int count, int metrics[3])
	{
		char css[160];
		cssFont(lf, css, sizeof(css));
		char *const t = utf8(s, count);
		int const ok = swg_gdi_text(css, t, 0, 0, 0, 0, metrics);
		free(t);
		return ok != 0;
	}

	bool dcFont(GdiDc &dc, LOGFONTA &lf) { return fontOf(dc.font, lf); }

	// Draws one line with its cell's top-left at logical (x, y); opaque background over the cell.
	bool drawLine(GdiDc &dc, int x, int y, const char *s, int count, const RECT *clipTo)
	{
		LOGFONTA lf;
		if (!dcFont(dc, lf)) return false;
		int metrics[3];
		if (!measure(lf, s, count, metrics)) return false;
		RECT clip;
		GdiBitmap *const b = surface(dc, clip);
		if (!b) return true;                       // nothing to draw into (screen DC): Windows draws off-screen
		int const w = metrics[0], h = metrics[1];
		if (w <= 0 || h <= 0) return true;
		unsigned char *const alpha = static_cast<unsigned char *>(calloc(static_cast<size_t>(w) * h, 1));
		char css[160];
		cssFont(lf, css, sizeof(css));
		char *const t = utf8(s, count);
		swg_gdi_text(css, t, 1, alpha, w, h, metrics);
		free(t);
		bool const threshold = b->bpp <= 8 || lf.lfQuality == NONANTIALIASED_QUALITY;
		unsigned const textValue = toValue(*b, dc.text), backValue = toValue(*b, dc.background);
		for (int j = 0; j < h; ++j)
			for (int i = 0; i < w; ++i)
			{
				int const lx = x + i, ly = y + j;
				if (clipTo && !(lx >= clipTo->left && lx < clipTo->right && ly >= clipTo->top && ly < clipTo->bottom)) continue;
				int const px = lx + dc.origin.x, py = ly + dc.origin.y;
				if (!inside(clip, px, py)) continue;
				int const a = alpha[static_cast<size_t>(j) * w + i];
				if (threshold || a == 0 || a == 255)
				{
					if (a >= 128) pixelSet(*b, px, py, textValue);
					else if (dc.bkMode == OPAQUE) pixelSet(*b, px, py, backValue);
				}
				else
				{
					COLORREF const under = dc.bkMode == OPAQUE ? dc.background : toColor(*b, pixelGet(*b, px, py));
					int const r = (GetRValue(dc.text) * a + GetRValue(under) * (255 - a)) / 255;
					int const g = (GetGValue(dc.text) * a + GetGValue(under) * (255 - a)) / 255;
					int const bl = (GetBValue(dc.text) * a + GetBValue(under) * (255 - a)) / 255;
					pixelSet(*b, px, py, toValue(*b, RGB(r, g, bl)));
				}
			}
		free(alpha);
		return true;
	}
}

// ======================================================================
// objects

extern "C" HDC CreateCompatibleDC(HDC source)
{
	GdiGuard g;
	if (source && !dcOf(value(source)))
	{
		setError(ERROR_INVALID_HANDLE);
		return 0;
	}
	uintptr_t const h = allocate(K_dc);
	if (!h) return 0;
	GdiDc *const dc = static_cast<GdiDc *>(calloc(1, sizeof(GdiDc)));
	dc->bitmap = cs_stockBase + cs_defaultBitmap;
	dc->font = cs_stockBase + 13;       // SYSTEM_FONT
	dc->pen = cs_stockBase + 7;         // BLACK_PEN
	dc->brush = cs_stockBase + 0;       // WHITE_BRUSH
	dc->text = 0x000000;
	dc->background = 0xFFFFFF;
	dc->bkMode = OPAQUE;
	dc->mapMode = MM_TEXT;
	object(h, K_dc)->dc = dc;
	return handle<HDC>(h);
}

namespace
{
	// Deselecting an object deletes it if DeleteObject was called while it was selected.
	void deselected(uintptr_t h)
	{
		GdiObject *const o = object(h, K_free);
		if (!o) return;
		if (o->kind == K_bitmap) o->bitmap->selectedIn = 0;
		if (!o->deletePending) return;
		for (int i = 0; i < cs_maxObjects; ++i)
		{
			GdiObject const &d = s_objects[i];
			if (d.kind == K_dc && (d.dc->font == h || d.dc->pen == h || d.dc->brush == h || d.dc->bitmap == h)) return;
		}
		release(o);
	}
}

extern "C" BOOL DeleteDC(HDC dcHandle)
{
	GdiGuard g;
	GdiObject *const o = object(value(dcHandle), K_dc);
	if (!o)
	{
		setError(ERROR_INVALID_HANDLE);
		return FALSE;
	}
	GdiDc const saved = *o->dc;
	release(o);
	deselected(saved.bitmap); deselected(saved.font); deselected(saved.pen); deselected(saved.brush);
	return TRUE;
}

namespace
{
	uintptr_t newBitmap(int width, int height, int bpp, bool topDown, bool dib, const BITMAPINFO *info, DWORD compression)
	{
		uintptr_t const h = allocate(K_bitmap);
		if (!h) return 0;
		GdiBitmap *const b = static_cast<GdiBitmap *>(calloc(1, sizeof(GdiBitmap)));
		b->width = width; b->height = height; b->bpp = bpp; b->topDown = topDown; b->dib = dib; b->compression = compression;
		b->stride = dib ? ((width * bpp + 31) / 32) * 4 : ((width * bpp + 15) / 16) * 2;   // DIB: DWORD rows; DDB: WORD rows
		b->bits = static_cast<unsigned char *>(calloc(static_cast<size_t>(b->stride) * height, 1));
		if (!b->bits)
		{
			free(b);
			object(h, K_bitmap)->kind = K_free;
			setError(ERROR_NOT_ENOUGH_MEMORY);
			return 0;
		}
		if (bpp <= 8)
		{
			b->paletteCount = 1 << bpp;
			if (info)
			{
				int const used = info->bmiHeader.biClrUsed ? static_cast<int>(info->bmiHeader.biClrUsed) : b->paletteCount;
				for (int i = 0; i < used && i < b->paletteCount; ++i) b->palette[i] = info->bmiColors[i];
			}
			else if (bpp == 1)
			{
				b->palette[1].rgbRed = b->palette[1].rgbGreen = b->palette[1].rgbBlue = 255;
			}
		}
		object(h, K_bitmap)->bitmap = b;
		return h;
	}
}

extern "C" HBITMAP CreateCompatibleBitmap(HDC dcHandle, int width, int height)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	if (!dc || width < 0 || height < 0)
	{
		setError(dc ? ERROR_INVALID_PARAMETER : ERROR_INVALID_HANDLE);
		return 0;
	}
	if (width == 0 || height == 0)
		return handle<HBITMAP>(cs_stockBase + cs_defaultBitmap);    // "a 1x1 monochrome bitmap"
	GdiBitmap *const current = (dc == &s_screen) ? 0 : bitmapOf(dc->bitmap);
	bool const mono = current && current->bpp == 1 && !current->dib;
	return handle<HBITMAP>(newBitmap(width, height, mono ? 1 : 32, true, false, 0, BI_RGB));
}

extern "C" HBITMAP CreateDIBSection(HDC, const BITMAPINFO *info, UINT usage, void **bits, HANDLE section, DWORD)
{
	if (bits) *bits = 0;
	GdiGuard g;
	if (!info || info->bmiHeader.biSize < sizeof(BITMAPINFOHEADER) || info->bmiHeader.biWidth <= 0 || info->bmiHeader.biHeight == 0 || info->bmiHeader.biPlanes != 1 || usage > DIB_PAL_COLORS)
	{
		setError(ERROR_INVALID_PARAMETER);
		return 0;
	}
	int const bpp = info->bmiHeader.biBitCount;
	DWORD const compression = info->bmiHeader.biCompression;
	bool const formatOk = (bpp == 1 || bpp == 4 || bpp == 8 || bpp == 16 || bpp == 24 || bpp == 32) &&
		(compression == BI_RGB || (compression == BI_BITFIELDS && (bpp == 16 || bpp == 32)));
	if (!formatOk || usage == DIB_PAL_COLORS || section)
	{
		// DIB_PAL_COLORS needs a palette selected into the DC and a section needs a file mapping: neither
		// exists in the client (lcdui passes DIB_RGB_COLORS, no section).
		setError(formatOk ? ERROR_NOT_SUPPORTED : ERROR_INVALID_PARAMETER);
		return 0;
	}
	LONG const height = info->bmiHeader.biHeight;
	uintptr_t const h = newBitmap(info->bmiHeader.biWidth, height < 0 ? -height : height, bpp, height < 0, true, info, compression);
	if (h && bits) *bits = bitmapOf(h)->bits;
	return handle<HBITMAP>(h);
}

extern "C" HFONT CreateFontIndirectA(const LOGFONTA *font)
{
	GdiGuard g;
	if (!font)
	{
		setError(ERROR_INVALID_PARAMETER);
		return 0;
	}
	uintptr_t const h = allocate(K_font);
	if (h) object(h, K_font)->font = *font;
	return handle<HFONT>(h);
}

extern "C" HPEN CreatePen(int style, int width, COLORREF color)
{
	GdiGuard g;
	uintptr_t const h = allocate(K_pen);
	if (!h) return 0;
	GdiLogPen &p = object(h, K_pen)->pen;
	p.lopnStyle = static_cast<UINT>(style);
	p.lopnWidth.x = width < 0 ? 0 : width;
	p.lopnColor = color;
	return handle<HPEN>(h);
}

extern "C" HBRUSH CreateSolidBrush(COLORREF color)
{
	GdiGuard g;
	uintptr_t const h = allocate(K_brush);
	if (!h) return 0;
	GdiLogBrush &b = object(h, K_brush)->brush;
	b.lbStyle = cs_bsSolid;
	b.lbColor = color;
	return handle<HBRUSH>(h);
}

extern "C" HRGN CreateRectRgn(int left, int top, int right, int bottom)
{
	GdiGuard g;
	uintptr_t const h = allocate(K_region);
	if (!h) return 0;
	RECT &r = object(h, K_region)->region;
	r.left = left < right ? left : right; r.right = left < right ? right : left;      // normalised, as Windows
	r.top = top < bottom ? top : bottom;  r.bottom = top < bottom ? bottom : top;
	return handle<HRGN>(h);
}

extern "C" int SelectClipRgn(HDC dcHandle, HRGN region)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	if (!dc) { setError(ERROR_INVALID_HANDLE); return 0; }
	if (!region) { dc->clip = false; return SIMPLEREGION; }
	GdiObject *const o = object(value(region), K_region);
	if (!o) { setError(ERROR_INVALID_HANDLE); return 0; }
	dc->clip = true;
	dc->clipRect = o->region;                   // copied: the DC keeps its own clip
	RECT const &r = dc->clipRect;
	return (r.right > r.left && r.bottom > r.top) ? SIMPLEREGION : NULLREGION;
}

extern "C" HGDIOBJ SelectObject(HDC dcHandle, HGDIOBJ objectHandle)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	uintptr_t const h = value(objectHandle);
	if (!dc || !h)
	{
		setError(ERROR_INVALID_HANDLE);
		return 0;
	}
	uintptr_t *slot = 0;
	LOGFONTA lf;
	COLORREF c; bool valid;
	if (bitmapOf(h))
	{
		if (dc == &s_screen) { setError(ERROR_INVALID_PARAMETER); return 0; }   // bitmaps go into memory DCs only
		GdiBitmap *const b = bitmapOf(h);
		if (h != cs_stockBase + cs_defaultBitmap && b->selectedIn && b->selectedIn != value(dcHandle)) return 0;   // one DC at a time
		if (h != cs_stockBase + cs_defaultBitmap) b->selectedIn = value(dcHandle);
		slot = &dc->bitmap;
	}
	else if (fontOf(h, lf)) slot = &dc->font;
	else if (penColor(h, c) || (isStock(h) && stockIndex(h) == 8) || object(h, K_pen)) slot = &dc->pen;
	else if (brushColor(h, c, valid) || valid) slot = &dc->brush;
	else if (object(h, K_region))
	{
		// SelectObject with a region is SelectClipRgn and returns the region's complexity.
		dc->clip = true;
		dc->clipRect = object(h, K_region)->region;
		return handle<HGDIOBJ>(static_cast<uintptr_t>(SIMPLEREGION));
	}
	if (!slot)
	{
		setError(ERROR_INVALID_HANDLE);
		return 0;
	}
	uintptr_t const previous = *slot;
	*slot = h;
	if (previous != h) deselected(previous);
	return handle<HGDIOBJ>(previous);
}

extern "C" BOOL DeleteObject(HGDIOBJ objectHandle)
{
	GdiGuard g;
	uintptr_t const h = value(objectHandle);
	if (!h) { setError(ERROR_INVALID_PARAMETER); return FALSE; }
	if (isStock(h)) return TRUE;                 // stock objects are never deleted
	GdiObject *const o = object(h, K_free);
	if (!o || o->kind == K_dc) { setError(ERROR_INVALID_HANDLE); return FALSE; }
	for (int i = 0; i < cs_maxObjects; ++i)
	{
		GdiObject const &d = s_objects[i];
		if (d.kind == K_dc && (d.dc->font == h || d.dc->pen == h || d.dc->brush == h || d.dc->bitmap == h))
		{
			o->deletePending = true;             // NT: deleted when deselected
			return TRUE;
		}
	}
	if (s_screen.font == h || s_screen.pen == h || s_screen.brush == h) { o->deletePending = true; return TRUE; }
	release(o);
	return TRUE;
}

extern "C" int GetObjectA(HGDIOBJ objectHandle, int size, LPVOID buffer)
{
	GdiGuard g;
	uintptr_t const h = value(objectHandle);
	LOGFONTA lf;
	if (fontOf(h, lf))
	{
		if (!buffer) return sizeof(LOGFONTA);
		int const n = size < static_cast<int>(sizeof(LOGFONTA)) ? size : static_cast<int>(sizeof(LOGFONTA));
		if (n <= 0) return 0;
		memcpy(buffer, &lf, static_cast<size_t>(n));
		return n;
	}
	if (GdiBitmap *const b = bitmapOf(h))
	{
		if (!buffer) return b->dib ? static_cast<int>(sizeof(GdiDibSection)) : static_cast<int>(sizeof(BITMAP));
		if (size < static_cast<int>(sizeof(BITMAP))) { setError(ERROR_INVALID_PARAMETER); return 0; }
		BITMAP bm;
		bm.bmType = 0; bm.bmWidth = b->width; bm.bmHeight = b->height; bm.bmWidthBytes = b->dib ? ((b->width * b->bpp + 15) / 16) * 2 : b->stride;
		bm.bmPlanes = 1; bm.bmBitsPixel = static_cast<WORD>(b->bpp); bm.bmBits = b->dib ? b->bits : 0;
		if (b->dib && size >= static_cast<int>(sizeof(GdiDibSection)))
		{
			GdiDibSection ds;
			memset(&ds, 0, sizeof(ds));
			ds.dsBm = bm;
			ds.dsBmih.biSize = sizeof(BITMAPINFOHEADER);
			ds.dsBmih.biWidth = b->width;
			ds.dsBmih.biHeight = b->topDown ? -b->height : b->height;
			ds.dsBmih.biPlanes = 1;
			ds.dsBmih.biBitCount = static_cast<WORD>(b->bpp);
			ds.dsBmih.biCompression = b->compression;
			ds.dsBmih.biSizeImage = static_cast<DWORD>(b->stride * b->height);
			ds.dsBmih.biClrUsed = static_cast<DWORD>(b->paletteCount);
			if (b->compression == BI_BITFIELDS)
			{
				ds.dsBitfields[0] = b->bpp == 16 ? 0xF800 : 0xFF0000;
				ds.dsBitfields[1] = b->bpp == 16 ? 0x07E0 : 0x00FF00;
				ds.dsBitfields[2] = b->bpp == 16 ? 0x001F : 0x0000FF;
			}
			memcpy(buffer, &ds, sizeof(ds));
			return sizeof(GdiDibSection);
		}
		memcpy(buffer, &bm, sizeof(bm));
		return sizeof(BITMAP);
	}
	COLORREF c; bool valid;
	if (object(h, K_pen) || (isStock(h) && stockIndex(h) >= 6 && stockIndex(h) <= 8) || (isStock(h) && stockIndex(h) == 19))
	{
		GdiLogPen p;
		memset(&p, 0, sizeof(p));
		if (GdiObject *const o = object(h, K_pen)) p = o->pen;
		else { p.lopnStyle = stockIndex(h) == 8 ? PS_NULL : PS_SOLID; p.lopnColor = stockIndex(h) == 6 ? 0xFFFFFF : 0; }
		if (!buffer) return sizeof(GdiLogPen);
		if (size < static_cast<int>(sizeof(GdiLogPen))) return 0;
		memcpy(buffer, &p, sizeof(p));
		return sizeof(GdiLogPen);
	}
	bool const colored = brushColor(h, c, valid);
	if (valid)
	{
		GdiLogBrush b;
		memset(&b, 0, sizeof(b));
		b.lbStyle = colored ? cs_bsSolid : cs_bsNull;
		b.lbColor = colored ? c : 0;
		if (!buffer) return sizeof(GdiLogBrush);
		if (size < static_cast<int>(sizeof(GdiLogBrush))) return 0;
		memcpy(buffer, &b, sizeof(b));
		return sizeof(GdiLogBrush);
	}
	setError(ERROR_INVALID_HANDLE);
	return 0;
}

extern "C" DWORD GetObjectType(HGDIOBJ objectHandle)
{
	GdiGuard g;
	uintptr_t const h = value(objectHandle);
	if (h == cs_screenDc) return OBJ_DC;
	if (isStock(h))
	{
		int const i = stockIndex(h);
		if (i <= 5 || i == 18) return OBJ_BRUSH;
		if (i <= 8 || i == 19) return OBJ_PEN;
		if (i == 15) return OBJ_PAL;
		if (i == cs_defaultBitmap) return OBJ_BITMAP;
		if (i >= 10 && i <= 17) return OBJ_FONT;
		return 0;
	}
	GdiObject *const o = object(h, K_free);
	if (!o) { setError(ERROR_INVALID_HANDLE); return 0; }
	switch (o->kind)
	{
		case K_dc:     return OBJ_MEMDC;
		case K_bitmap: return OBJ_BITMAP;
		case K_font:   return OBJ_FONT;
		case K_pen:    return OBJ_PEN;
		case K_brush:  return OBJ_BRUSH;
		case K_region: return OBJ_REGION;
		default:       return 0;
	}
}

// ======================================================================
// DC attributes

extern "C" COLORREF SetTextColor(HDC dcHandle, COLORREF color)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	if (!dc) { setError(ERROR_INVALID_HANDLE); return CLR_INVALID; }
	COLORREF const previous = dc->text;
	dc->text = color & 0xFFFFFF;
	return previous;
}

extern "C" COLORREF SetBkColor(HDC dcHandle, COLORREF color)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	if (!dc) { setError(ERROR_INVALID_HANDLE); return CLR_INVALID; }
	COLORREF const previous = dc->background;
	dc->background = color & 0xFFFFFF;
	return previous;
}

extern "C" int SetBkMode(HDC dcHandle, int mode)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	if (!dc || (mode != TRANSPARENT && mode != OPAQUE)) { setError(dc ? ERROR_INVALID_PARAMETER : ERROR_INVALID_HANDLE); return 0; }
	int const previous = dc->bkMode;
	dc->bkMode = mode;
	return previous;
}

// Only MM_TEXT (one logical unit = one pixel) is drawn; other modes are stored and reported.
extern "C" int SetMapMode(HDC dcHandle, int mode)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	if (!dc || mode < 1 || mode > 8) { setError(dc ? ERROR_INVALID_PARAMETER : ERROR_INVALID_HANDLE); return 0; }
	int const previous = dc->mapMode;
	dc->mapMode = mode;
	return previous;
}

extern "C" BOOL SetViewportOrgEx(HDC dcHandle, int x, int y, LPPOINT previous)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	if (!dc) { setError(ERROR_INVALID_HANDLE); return FALSE; }
	if (previous) *previous = dc->origin;
	dc->origin.x = x; dc->origin.y = y;
	return TRUE;
}

extern "C" BOOL OffsetViewportOrgEx(HDC dcHandle, int x, int y, LPPOINT previous)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	if (!dc) { setError(ERROR_INVALID_HANDLE); return FALSE; }
	if (previous) *previous = dc->origin;
	dc->origin.x += x; dc->origin.y += y;
	return TRUE;
}

// ======================================================================
// raster

extern "C" int FillRect(HDC dcHandle, const RECT *rect, HBRUSH brush)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	COLORREF c; bool valid;
	bool const colored = brushColor(value(brush), c, valid);
	if (!dc || !rect || !valid) { setError(ERROR_INVALID_HANDLE); return 0; }
	if (colored) fill(*dc, *rect, c, false);
	return 1;
}

extern "C" int FrameRect(HDC dcHandle, const RECT *rect, HBRUSH brush)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	COLORREF c; bool valid;
	bool const colored = brushColor(value(brush), c, valid);
	if (!dc || !rect || !valid) { setError(ERROR_INVALID_HANDLE); return 0; }
	if (rect->right <= rect->left || rect->bottom <= rect->top) return 1;
	if (colored)
	{
		RECT e;
		e = *rect; e.bottom = e.top + 1; fill(*dc, e, c, false);
		e = *rect; e.top = e.bottom - 1; fill(*dc, e, c, false);
		e = *rect; e.right = e.left + 1; fill(*dc, e, c, false);
		e = *rect; e.left = e.right - 1; fill(*dc, e, c, false);
	}
	return 1;
}

extern "C" BOOL InvertRect(HDC dcHandle, const RECT *rect)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	if (!dc || !rect) { setError(ERROR_INVALID_HANDLE); return FALSE; }
	fill(*dc, *rect, 0, true);
	return TRUE;
}

extern "C" COLORREF SetPixel(HDC dcHandle, int x, int y, COLORREF color)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	if (!dc) { setError(ERROR_INVALID_HANDLE); return static_cast<COLORREF>(-1); }
	RECT clip;
	GdiBitmap *const b = surface(*dc, clip);
	int const px = x + dc->origin.x, py = y + dc->origin.y;
	if (!b || !inside(clip, px, py)) return static_cast<COLORREF>(-1);
	unsigned const v = toValue(*b, color);
	pixelSet(*b, px, py, v);
	return toColor(*b, v);
}

extern "C" BOOL MoveToEx(HDC dcHandle, int x, int y, LPPOINT previous)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	if (!dc) { setError(ERROR_INVALID_HANDLE); return FALSE; }
	if (previous) *previous = dc->position;
	dc->position.x = x; dc->position.y = y;
	return TRUE;
}

// One-pixel Bresenham line in the pen colour; the end point is not drawn (Windows' rule). Wide and
// styled pens draw as one-pixel solid lines.
extern "C" BOOL LineTo(HDC dcHandle, int x, int y)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	if (!dc) { setError(ERROR_INVALID_HANDLE); return FALSE; }
	COLORREF c;
	RECT clip;
	GdiBitmap *const b = surface(*dc, clip);
	if (b && penColor(dc->pen, c))
	{
		unsigned const v = toValue(*b, c);
		int x0 = dc->position.x, y0 = dc->position.y;
		int const dx = x > x0 ? x - x0 : x0 - x, sx = x0 < x ? 1 : -1;
		int const dy = -(y > y0 ? y - y0 : y0 - y), sy = y0 < y ? 1 : -1;
		int err = dx + dy;
		while (!(x0 == x && y0 == y))
		{
			plot(*dc, *b, clip, x0, y0, v);
			int const e2 = 2 * err;
			if (e2 >= dy) { err += dy; x0 += sx; }
			if (e2 <= dx) { err += dx; y0 += sy; }
		}
	}
	dc->position.x = x; dc->position.y = y;
	return TRUE;
}

// Source pixels are converted to the destination format first (GDI's rule): colour -> mono gives 1
// where the source equals the source DC's background colour; mono -> colour maps 0 to the destination
// DC's text colour and 1 to its background colour. Then the ROP runs on destination pixel values.
extern "C" BOOL BitBlt(HDC destHandle, int x, int y, int width, int height, HDC sourceHandle, int sourceX, int sourceY, DWORD rop)
{
	GdiGuard g;
	GdiDc *const dest = dcOf(value(destHandle));
	if (!dest) { setError(ERROR_INVALID_HANDLE); return FALSE; }
	bool const usesSource = rop != BLACKNESS && rop != WHITENESS && rop != DSTINVERT && rop != PATCOPY && rop != PATINVERT;
	GdiDc *const source = usesSource ? dcOf(value(sourceHandle)) : 0;
	if (usesSource && !source) { setError(ERROR_INVALID_HANDLE); return FALSE; }
	if (rop != SRCCOPY && rop != SRCPAINT && rop != SRCAND && rop != SRCINVERT && rop != NOTSRCCOPY && rop != BLACKNESS &&
	    rop != WHITENESS && rop != DSTINVERT && rop != PATCOPY && rop != PATINVERT && rop != MERGECOPY)
	{
		setError(ERROR_NOT_SUPPORTED);
		return FALSE;
	}
	RECT dclip, sclip;
	GdiBitmap *const db = surface(*dest, dclip);
	GdiBitmap *const sb = source ? surface(*source, sclip) : 0;
	if (!db) return TRUE;                        // screen DC: nothing to draw into
	COLORREF pattern = 0; bool valid;
	bool const hasPattern = brushColor(dest->brush, pattern, valid);
	unsigned const mask = valueMask(*db);
	unsigned const black = toValue(*db, 0), white = toValue(*db, 0xFFFFFF), pat = hasPattern ? toValue(*db, pattern) : black;
	for (int j = 0; j < height; ++j)
		for (int i = 0; i < width; ++i)
		{
			int const px = x + i + dest->origin.x, py = y + j + dest->origin.y;
			if (!inside(dclip, px, py)) continue;
			unsigned s = 0;
			if (usesSource)
			{
				if (!sb) continue;
				int const sx = sourceX + i + source->origin.x, sy = sourceY + j + source->origin.y;
				if (sx < 0 || sy < 0 || sx >= sb->width || sy >= sb->height) continue;
				unsigned const raw = pixelGet(*sb, sx, sy);
				if (sb->bpp == 1 && db->bpp != 1) s = toValue(*db, raw ? dest->background : dest->text);
				else if (sb->bpp != 1 && db->bpp == 1) s = (toColor(*sb, raw) == source->background) ? 1u : 0u;
				else if (sb->bpp == db->bpp && sb->bpp > 8) s = raw;
				else s = toValue(*db, toColor(*sb, raw));
			}
			unsigned const d = pixelGet(*db, px, py);
			unsigned out;
			switch (rop)
			{
				case SRCCOPY:    out = s; break;
				case SRCPAINT:   out = s | d; break;
				case SRCAND:     out = s & d; break;
				case SRCINVERT:  out = s ^ d; break;
				case NOTSRCCOPY: out = ~s & mask; break;
				case BLACKNESS:  out = black; break;
				case WHITENESS:  out = white; break;
				case DSTINVERT:  out = ~d & mask; break;
				case PATCOPY:    out = pat; break;
				case PATINVERT:  out = pat ^ d; break;
				default:         out = s & pat; break;  // MERGECOPY
			}
			pixelSet(*db, px, py, out & mask);
		}
	return TRUE;
}

// ======================================================================
// text

extern "C" BOOL GetTextExtentPoint32A(HDC dcHandle, LPCSTR text, int count, LPSIZE size)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	LOGFONTA lf;
	if (!dc || !size || count < 0 || (count && !text) || !dcFont(*dc, lf)) { setError(dc ? ERROR_INVALID_PARAMETER : ERROR_INVALID_HANDLE); return FALSE; }
	int metrics[3];
	if (!measure(lf, count ? text : "", count, metrics)) { setError(ERROR_NOT_SUPPORTED); return FALSE; }
	size->cx = count ? metrics[0] : 0;
	size->cy = metrics[1];
	return TRUE;
}

extern "C" BOOL TextOutA(HDC dcHandle, int x, int y, LPCSTR text, int count)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	if (!dc || count < 0 || (count && !text)) { setError(dc ? ERROR_INVALID_PARAMETER : ERROR_INVALID_HANDLE); return FALSE; }
	if (!count) return TRUE;
	if (!drawLine(*dc, x, y, text, count, 0)) { setError(ERROR_NOT_SUPPORTED); return FALSE; }
	return TRUE;
}

namespace
{
	struct GdiLine { int start, length, width; };

	// Splits per DrawText's rules into at most maxLines lines; returns the count, -1 without a rasteriser.
	int layout(const LOGFONTA &lf, const char *s, int count, UINT format, int maxWidth, GdiLine *lines, int maxLines, int &cellHeight)
	{
		int metrics[3];
		if (!measure(lf, "X", 1, metrics)) return -1;
		cellHeight = metrics[1];
		int n = 0, i = 0;
		while (i <= count && n < maxLines)
		{
			int end = i;
			if (format & DT_SINGLELINE) end = count;
			else while (end < count && s[end] != '\n' && s[end] != '\r') ++end;
			int lineEnd = end;
			if ((format & DT_WORDBREAK) && !(format & DT_SINGLELINE))
			{
				measure(lf, s + i, end - i, metrics);
				if (metrics[0] > maxWidth)
				{
					int lastBreak = -1;
					for (int k = i + 1; k <= end; ++k)
					{
						if (k < end && s[k] != ' ') continue;
						measure(lf, s + i, k - i, metrics);
						if (metrics[0] > maxWidth) break;
						lastBreak = k;
					}
					if (lastBreak > i) lineEnd = lastBreak;
				}
			}
			measure(lf, s + i, lineEnd - i, metrics);
			lines[n].start = i; lines[n].length = lineEnd - i; lines[n].width = (lineEnd > i) ? metrics[0] : 0;
			++n;
			if (lineEnd < end) { i = lineEnd; while (i < end && s[i] == ' ') ++i; continue; }
			if (end >= count) break;
			i = end + ((s[end] == '\r' && end + 1 < count && s[end + 1] == '\n') ? 2 : 1);
		}
		return n;
	}

	// '&' prefixes removed ("&&" -> "&") and tabs expanded to 8 spaces when asked.
	char *prepare(const char *s, int count, UINT format, int &outCount)
	{
		char *const out = static_cast<char *>(malloc(static_cast<size_t>(count) * 8 + 1));
		int n = 0;
		for (int i = 0; i < count; ++i)
		{
			char const c = s[i];
			if (c == '&' && !(format & DT_NOPREFIX)) { if (i + 1 < count && s[i + 1] == '&') out[n++] = '&', ++i; continue; }
			if (c == '\t' && (format & DT_EXPANDTABS)) { for (int k = 0; k < 8; ++k) out[n++] = ' '; continue; }
			out[n++] = c;
		}
		out[n] = 0;
		outCount = n;
		return out;
	}
}

extern "C" int DrawTextA(HDC dcHandle, LPCSTR text, int count, LPRECT rect, UINT format)
{
	GdiGuard g;
	GdiDc *const dc = dcOf(value(dcHandle));
	LOGFONTA lf;
	if (!dc || !rect || !text || !dcFont(*dc, lf)) { setError(dc ? ERROR_INVALID_PARAMETER : ERROR_INVALID_HANDLE); return 0; }
	if (count < 0) count = static_cast<int>(strlen(text));
	int n = 0;
	char *const s = prepare(text, count, format, n);
	GdiLine lines[256];
	int cell = 0;
	int const maxWidth = rect->right - rect->left;
	int const lineCount = layout(lf, s, n, format, maxWidth, lines, 256, cell);
	if (lineCount < 0) { free(s); setError(ERROR_NOT_SUPPORTED); return 0; }
	int const total = lineCount * cell;
	if (format & DT_CALCRECT)
	{
		int widest = 0;
		for (int i = 0; i < lineCount; ++i) if (lines[i].width > widest) widest = lines[i].width;
		if (!(format & DT_WORDBREAK) || widest > maxWidth) rect->right = rect->left + widest;
		rect->bottom = rect->top + total;
		free(s);
		return total;
	}
	int top = rect->top;
	if (format & DT_SINGLELINE)
	{
		if (format & DT_VCENTER) top = rect->top + (rect->bottom - rect->top - cell) / 2;
		else if (format & DT_BOTTOM) top = rect->bottom - cell;
	}
	for (int i = 0; i < lineCount; ++i)
	{
		int left = rect->left;
		if (format & DT_CENTER) left = rect->left + (maxWidth - lines[i].width) / 2;
		else if (format & DT_RIGHT) left = rect->right - lines[i].width;
		if (lines[i].length)
			drawLine(*dc, left, top + i * cell, s + lines[i].start, lines[i].length, (format & DT_NOCLIP) ? 0 : rect);
	}
	free(s);
	if (format & (DT_VCENTER | DT_BOTTOM)) return top - rect->top + total;
	return total;
}

extern "C" int DrawTextExA(HDC dcHandle, LPSTR text, int count, LPRECT rect, UINT format, LPDRAWTEXTPARAMS params)
{
	if (params) params->uiLengthDrawn = static_cast<UINT>(count < 0 && text ? strlen(text) : (count < 0 ? 0 : count));
	return DrawTextA(dcHandle, text, count, rect, format & 0x0001FFFF);
}

// Icons: the client loads none (LoadIcon/LoadImage of SwgClient_r.exe resources fail, see Win32User.cpp
// "Resources"), so every HICON reaching DrawIconEx is NULL or foreign: Windows fails those too.
extern "C" BOOL DrawIconEx(HDC, int, int, HICON, int, int, UINT, HBRUSH, UINT)
{
	setError(ERROR_INVALID_HANDLE);
	return FALSE;
}

extern "C" BOOL GdiFlush()
{
	return TRUE;   // nothing is batched
}
