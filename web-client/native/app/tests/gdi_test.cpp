// Win32Gdi.cpp (staged at platform/wasm/win32/gdi) under node. Exit 0 = pass.
// Covers the lcdui call sequence (LCDGfx.cpp Initialize, LCDText.cpp Initialize/SetFontPointSize,
// SwgCuiG15Lcd::remove teardown) and the raster rules. Text needs OffscreenCanvas (browser only):
// under node it must fail with ERROR_NOT_SUPPORTED.
// Build: app/tests/build_gdi_test.sh
#include <windows.h>
#include <stdio.h>
#include <string.h>

namespace WasmWin32
{
	static DWORD s_error;
	void setError(DWORD e) { s_error = e; }
	int cp1252ToUnicode(unsigned char c) { return c; }
}
extern "C" DWORD GetLastError() { return WasmWin32::s_error; }
// Same encoding as Win32User.cpp GetStockObject.
extern "C" HGDIOBJ GetStockObject(int object)
{
	return (object < 0 || object > 20) ? 0 : reinterpret_cast<HGDIOBJ>(static_cast<uintptr_t>(0x30000 + object));
}
extern "C" int MulDiv(int a, int b, int c) { return static_cast<int>((static_cast<long long>(a) * b + c / 2) / c); }

#ifndef DSTINVERT
#define DSTINVERT 0x00550009UL
#endif

static int fails;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

struct LcdBitmapInfo { BITMAPINFOHEADER h; RGBQUAD c[256]; };

int main()
{
	// -- lcdui CLCDGfx::Initialize(160, 43)
	HDC dc = CreateCompatibleDC(NULL);
	CHECK(dc != 0);
	CHECK(GetObjectType(dc) == OBJ_MEMDC);
	LcdBitmapInfo bi; memset(&bi, 0, sizeof(bi));
	bi.h.biSize = sizeof(bi.h); bi.h.biWidth = 160; bi.h.biHeight = -43; bi.h.biPlanes = 1; bi.h.biBitCount = 8;
	bi.h.biCompression = BI_RGB; bi.h.biSizeImage = static_cast<DWORD>((160 * -43 * 8) / 8);   // lcdui's negative size: ignored
	bi.h.biClrUsed = 256; bi.h.biClrImportant = 256;
	for (int i = 0; i < 256; ++i) bi.c[i].rgbRed = bi.c[i].rgbGreen = bi.c[i].rgbBlue = static_cast<BYTE>(i > 128 ? 255 : 0);
	BYTE *bits = 0;
	HBITMAP bmp = CreateDIBSection(dc, reinterpret_cast<BITMAPINFO *>(&bi), DIB_RGB_COLORS, reinterpret_cast<void **>(&bits), NULL, 0);
	CHECK(bmp != 0 && bits != 0);
	BITMAP bm; CHECK(GetObject(bmp, sizeof(bm), &bm) == sizeof(BITMAP));
	CHECK(bm.bmWidth == 160 && bm.bmHeight == 43 && bm.bmBitsPixel == 8 && bm.bmWidthBytes == 160 && bm.bmBits == bits);
	HGDIOBJ old = SelectObject(dc, bmp);
	CHECK(old != 0 && GetObjectType(old) == OBJ_BITMAP);
	BITMAP def; CHECK(GetObject(old, sizeof(def), &def) == sizeof(BITMAP) && def.bmWidth == 1 && def.bmHeight == 1 && def.bmBitsPixel == 1);

	// -- CLCDText::Initialize / SetFontPointSize(DEFAULT_POINTSIZE=8): GetObject then CreateFontIndirect
	HFONT gui = static_cast<HFONT>(GetStockObject(DEFAULT_GUI_FONT));
	LOGFONT lf; memset(&lf, 0, sizeof(lf));
	CHECK(GetObject(gui, sizeof(LOGFONT), &lf) == sizeof(LOGFONT));
	CHECK(lf.lfHeight == -11 && lf.lfWeight == FW_NORMAL && !strcmp(lf.lfFaceName, "MS Shell Dlg"));
	CHECK(GetObject(gui, 0, NULL) == sizeof(LOGFONT));
	lf.lfHeight = -MulDiv(8, 96, 72);
	HFONT font = CreateFontIndirect(&lf);
	CHECK(font != 0 && GetObjectType(font) == OBJ_FONT);
	LOGFONT back; CHECK(GetObject(font, sizeof(back), &back) == sizeof(LOGFONT) && back.lfHeight == lf.lfHeight);
	CHECK(DeleteObject(gui) == TRUE);                         // stock: never deleted

	// -- drawing (CLCDGfx::BeginDraw/ClearScreen/DrawLine/DrawFilledRect)
	RECT all = {0, 0, 160, 43};
	CHECK(FillRect(dc, &all, static_cast<HBRUSH>(GetStockObject(BLACK_BRUSH))) != 0);
	CHECK(bits[0] == 0 && bits[160 * 43 - 1] == 0);
	HGDIOBJ oldPen = SelectObject(dc, GetStockObject(WHITE_PEN));
	CHECK(oldPen == GetStockObject(BLACK_PEN));               // memory DC default pen
	CHECK(MoveToEx(dc, 0, 0, NULL) && LineTo(dc, 5, 0));
	CHECK(bits[0] == 129 && bits[4] == 129 && bits[5] == 0);  // end point excluded; white -> first nearest entry (129; 129..255 are all white)
	HGDIOBJ oldBrush = SelectObject(dc, GetStockObject(WHITE_BRUSH));
	CHECK(oldBrush == GetStockObject(WHITE_BRUSH));
	RECT r = {10, 10, 12, 12};
	CHECK(FillRect(dc, &r, static_cast<HBRUSH>(GetStockObject(WHITE_BRUSH))));
	CHECK(bits[10 * 160 + 10] == 129 && bits[11 * 160 + 11] == 129 && bits[12 * 160 + 12] == 0);
	CHECK(SetPixel(dc, 1, 1, RGB(255, 255, 255)) == RGB(255, 255, 255) && bits[161] == 129);
	CHECK(SetPixel(dc, 200, 1, 0) == static_cast<COLORREF>(-1));
	CHECK(InvertRect(dc, &r) && bits[10 * 160 + 10] == 126);  // index bits inverted: 129 ^ 0xFF

	// viewport origin + clip
	POINT prev; CHECK(SetViewportOrgEx(dc, 100, 0, &prev) && prev.x == 0);
	HRGN clip = CreateRectRgn(0, 0, 101, 43);
	CHECK(SelectClipRgn(dc, clip) == SIMPLEREGION);
	CHECK(DeleteObject(clip));                                // the DC kept a copy
	RECT r2 = {0, 20, 5, 21};
	CHECK(FillRect(dc, &r2, static_cast<HBRUSH>(GetStockObject(WHITE_BRUSH))));
	CHECK(bits[20 * 160 + 100] == 129 && bits[20 * 160 + 101] == 0);
	CHECK(SelectClipRgn(dc, NULL) == SIMPLEREGION);
	SetViewportOrgEx(dc, 0, 0, NULL);

	// attributes
	CHECK(SetTextColor(dc, RGB(1, 2, 3)) == 0 && SetTextColor(dc, 0) == RGB(1, 2, 3));
	CHECK(SetBkColor(dc, 0) == 0xFFFFFF);
	CHECK(SetBkMode(dc, TRANSPARENT) == OPAQUE);
	CHECK(SetMapMode(dc, MM_TEXT) == MM_TEXT);

	// text: no OffscreenCanvas in node
	SelectObject(dc, font);
	SIZE ext;
	BOOL const measured = GetTextExtentPoint32A(dc, "HP", 2, &ext);
	CHECK(!measured && GetLastError() == ERROR_NOT_SUPPORTED);

	// BitBlt mono -> colour: 0 -> text colour, 1 -> background colour
	HDC mono = CreateCompatibleDC(dc);
	HBITMAP mb = CreateCompatibleBitmap(mono, 8, 1);          // default bitmap selected: monochrome
	BITMAP mbm; CHECK(GetObject(mb, sizeof(mbm), &mbm) == sizeof(BITMAP) && mbm.bmBitsPixel == 1 && mbm.bmBits == 0);
	SelectObject(mono, mb);
	CHECK(SetPixel(mono, 0, 0, RGB(255, 255, 255)) == RGB(255, 255, 255));
	SetTextColor(dc, RGB(0, 0, 0)); SetBkColor(dc, RGB(255, 255, 255));
	CHECK(BitBlt(dc, 50, 30, 2, 1, mono, 0, 0, SRCCOPY));
	CHECK(bits[30 * 160 + 50] == 129 && bits[30 * 160 + 51] == 0);
	// colour -> mono: pixels equal to the source DC background colour become 1
	SetBkColor(dc, RGB(255, 255, 255));
	CHECK(BitBlt(mono, 0, 0, 2, 1, dc, 50, 30, SRCCOPY));
	HDC probe = mono;
	CHECK(SetPixel(probe, 0, 0, RGB(255, 255, 255)) == RGB(255, 255, 255));   // pixel (50,30) was white = bk -> 1
	CHECK(BitBlt(dc, 0, 42, 160, 1, NULL, 0, 0, WHITENESS) && bits[42 * 160 + 7] == 129);
	CHECK(BitBlt(dc, 0, 42, 160, 1, NULL, 0, 0, DSTINVERT) && bits[42 * 160 + 7] == 126);

	// a bitmap can be selected into one DC at a time
	CHECK(SelectObject(mono, bmp) == 0);

	// deferred deletion of a selected object, then teardown in lcdui's order
	CHECK(DeleteObject(font));
	CHECK(GetObjectType(font) == OBJ_FONT);                   // still alive while selected
	SelectObject(dc, gui);
	CHECK(GetObjectType(font) == 0);                          // gone once deselected
	SelectObject(dc, old);                                    // CLCDGfx::Shutdown
	CHECK(DeleteObject(bmp));
	CHECK(GetObjectType(bmp) == 0);
	CHECK(DeleteDC(dc) && DeleteDC(mono));
	CHECK(DeleteObject(mb));
	CHECK(!DeleteDC(dc) && GetLastError() == ERROR_INVALID_HANDLE);
	CHECK(!DeleteObject(NULL));

	// failures as Windows
	CHECK(CreateCompatibleDC(reinterpret_cast<HDC>(0x1234)) == 0);
	CHECK(CreateCompatibleBitmap(reinterpret_cast<HDC>(0x20000), 0, 5) == reinterpret_cast<HBITMAP>(0x30000 + 21));
	BITMAPINFO bad; memset(&bad, 0, sizeof(bad)); bad.bmiHeader.biSize = sizeof(bad.bmiHeader); bad.bmiHeader.biWidth = 4; bad.bmiHeader.biHeight = 4; bad.bmiHeader.biPlanes = 1; bad.bmiHeader.biBitCount = 7;
	void *bb = &bad;
	CHECK(CreateDIBSection(NULL, &bad, DIB_RGB_COLORS, &bb, NULL, 0) == 0 && bb == 0 && GetLastError() == ERROR_INVALID_PARAMETER);

	// handles are reused without leaking: 10000 create/delete cycles
	for (int i = 0; i < 10000; ++i) { HDC d = CreateCompatibleDC(NULL); HBRUSH b = CreateSolidBrush(i); SelectObject(d, b); DeleteObject(b); DeleteDC(d); }
	HDC last = CreateCompatibleDC(NULL); CHECK(last != 0); DeleteDC(last);

	printf("gdi_test: %s (%d failures)\n", fails ? "FAIL" : "ok", fails);
	return fails ? 1 : 0;
}
