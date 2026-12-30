// lmcons.h (win32 worker): LAN Manager length constants, as the SDK.
#ifndef INCLUDED_WasmWin32_lmcons_h
#define INCLUDED_WasmWin32_lmcons_h
#define CNLEN       15
#define LM20_CNLEN  15
#define DNLEN       CNLEN
#define LM20_DNLEN  LM20_CNLEN
#define UNCLEN      (CNLEN + 2)
#define NNLEN       80
#define RMLEN       (UNCLEN + 1 + NNLEN)
#define SNLEN       80
#define STXTLEN     256
#define PATHLEN     256
#define DEVLEN      80
#define EVLEN       16
#define UNLEN       256
#define LM20_UNLEN  20
#define GNLEN       UNLEN
#define PWLEN       256
#define LM20_PWLEN  14
#define SHPWLEN     8
#define MAXCOMMENTSZ 256
#define NET_API_STATUS DWORD
#define NET_API_FUNCTION
#endif
