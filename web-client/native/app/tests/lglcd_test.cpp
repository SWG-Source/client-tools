// lglcd_test: div-stub-const-return-6d698dbd7a6e (Logitech G-series LCD).
// Native: SwgCuiG15Lcd drives lcdui's CLCDOutput; on a Windows machine without the Logitech LCD Manager,
// lgLcdInit fails (RPC_S_SERVER_UNAVAILABLE) and CLCDOutput::Initialize returns E_FAIL (LCDOutput.cpp:95-100),
// the "no G15" path. The browser has no LCD Manager, so the published wasm64 lcdui_src.a must take that same path.
#include <windows.h>
#include "LCDUI/LCDOutput.h"
#include <stdio.h>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

int main()
{
	CHECK(lgLcdInit() == 1722);   // RPC_S_SERVER_UNAVAILABLE: LCD Manager not running
	lgLcdConnectContext ctx = {};
	CHECK(lgLcdConnect(&ctx) != ERROR_SUCCESS && ctx.connection == LGLCD_INVALID_CONNECTION);
	lgLcdDeviceDesc desc;
	CHECK(lgLcdEnumerate(LGLCD_INVALID_CONNECTION, 0, &desc) == 259);   // ERROR_NO_MORE_ITEMS
	CLCDOutput output;
	CHECK(output.Initialize() == E_FAIL);   // native no-device result, before any device access
	printf("lglcd_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
