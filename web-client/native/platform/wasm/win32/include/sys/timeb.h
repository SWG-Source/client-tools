// <sys/timeb.h> shim (win32 worker): the C library header, then the MSVC CRT names
// MSVC's <sys/timeb.h> declares (win32api/WasmCrtNames.h). STLport's own C wrappers
// reach the C library through win32/include/crt, which adds the same names.
#ifndef SWG_SHIM_SYS_TIMEB_H
#define SWG_SHIM_SYS_TIMEB_H
#include_next <sys/timeb.h>
#include "../win32api/WasmCrtNames.h"
#include <time.h>
/* MSVC x64 <sys/timeb.h>: struct _timeb with a 64-bit time_t; _ftime fills it
   from the clock and the browser time zone (timezone: minutes west of UTC
   without DST; dstflag: GetTimeZoneInformation() == TIME_ZONE_ID_DAYLIGHT). */
struct _timeb { time_t time; unsigned short millitm; short timezone; short dstflag; };
#define __timeb64 _timeb
#ifdef __cplusplus
extern "C" {
#endif
void _ftime(struct _timeb *t);
void _ftime64(struct _timeb *t);
int  _ftime_s(struct _timeb *t);
#ifdef __cplusplus
}
#endif
#endif
