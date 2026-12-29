// ======================================================================
//
// lglcd.h  (wasm64 port, SDK burn-down: our own header)
//
// The Logitech legacy LCD Manager entry points that this port calls. Native
// links them from the vendor import library lgLcd.lib; the browser build
// provides them itself (lcdui_src/src/linux/WasmLgLcd.cpp) with the results
// of a Windows machine on which the Logitech LCD Manager is not running.
// Only the calls and types the port uses are declared: lgLcdInit/DeInit
// (CLCDOutput) and lgLcdConnect/Enumerate (P11 lglcd_test).
//
// ======================================================================

#ifndef INCLUDED_SwgSdkReplacement_lglcd_H
#define INCLUDED_SwgSdkReplacement_lglcd_H

#include <windows.h>

// Handle value meaning "no connection" / "no device".
#define LGLCD_INVALID_CONNECTION (-1)
#define LGLCD_INVALID_DEVICE     (-1)

#ifdef __cplusplus
extern "C" {
#endif

// Configure callback the LCD Manager would invoke from its control panel.
typedef DWORD (WINAPI *lgLcdOnConfigureCB)(int connection, const void *context);

typedef struct
{
	lgLcdOnConfigureCB configCallback;
	void              *configContext;
} lgLcdConfigureContext;

// Registration of an applet with the LCD Manager; connection receives the handle.
typedef struct
{
	LPCSTR                appFriendlyName;
	BOOL                  isPersistent;
	BOOL                  isAutostartable;
	lgLcdConfigureContext onConfigure;
	int                   connection;
} lgLcdConnectContextA;

typedef struct
{
	LPCWSTR               appFriendlyName;
	BOOL                  isPersistent;
	BOOL                  isAutostartable;
	lgLcdConfigureContext onConfigure;
	int                   connection;
} lgLcdConnectContextW;

// One attached monochrome LCD.
typedef struct
{
	DWORD width;
	DWORD height;
	DWORD bpp;
	DWORD numSoftButtons;
} lgLcdDeviceDesc;

DWORD WINAPI lgLcdInit(void);
DWORD WINAPI lgLcdDeInit(void);
DWORD WINAPI lgLcdConnectA(lgLcdConnectContextA *ctx);
DWORD WINAPI lgLcdConnectW(lgLcdConnectContextW *ctx);
DWORD WINAPI lgLcdEnumerate(int connection, int index, lgLcdDeviceDesc *description);

#ifdef UNICODE
typedef lgLcdConnectContextW lgLcdConnectContext;
#define lgLcdConnect lgLcdConnectW
#else
typedef lgLcdConnectContextA lgLcdConnectContext;
#define lgLcdConnect lgLcdConnectA
#endif

#ifdef __cplusplus
}
#endif

#endif
