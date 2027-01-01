// ======================================================================
//
// WasmLgLcd.cpp 
//
// Provider of the Logitech legacy LCD Manager entry points (sdk-replacements/lcdui/lglcd.h) that the native
// client links from the vendor import library lgLcd.lib. The browser has no Logitech LCD Manager, so every entry
// point reports the state of a Windows machine without the Logitech LCD Manager running: lgLcdInit fails with
// RPC_S_SERVER_UNAVAILABLE ("The Logitech LCD Manager is not running", Logitech LCD SDK reference), and
// CLCDOutput::Initialize then returns E_FAIL without touching a device: the native "no G15" path.
// lgLcdConnect and lgLcdEnumerate are unreachable after a failed lgLcdInit; they report the same absence.
// The entry points nothing in the port calls (open/close, bitmap update, soft buttons, foreground) are gone
// with the vendor header. Error numbers are the winerror.h values (RPC_S_SERVER_UNAVAILABLE 1722,
// ERROR_SERVICE_NOT_ACTIVE 1062, ERROR_NO_MORE_ITEMS 259).
//
// ======================================================================

#include <windows.h>
#include "lglcd.h"

namespace
{
	DWORD const cs_rpcServerUnavailable = 1722;
	DWORD const cs_serviceNotActive     = 1062;
	DWORD const cs_noMoreItems          = 259;
}

extern "C"
{

DWORD WINAPI lgLcdInit(void)                                      { return cs_rpcServerUnavailable; }
DWORD WINAPI lgLcdDeInit(void)                                    { return ERROR_SUCCESS; }
DWORD WINAPI lgLcdConnectW(lgLcdConnectContextW *ctx)             { if (ctx) ctx->connection = LGLCD_INVALID_CONNECTION; return cs_serviceNotActive; }
DWORD WINAPI lgLcdConnectA(lgLcdConnectContextA *ctx)             { if (ctx) ctx->connection = LGLCD_INVALID_CONNECTION; return cs_serviceNotActive; }
DWORD WINAPI lgLcdEnumerate(int, int, lgLcdDeviceDesc *)          { return cs_noMoreItems; }

}
