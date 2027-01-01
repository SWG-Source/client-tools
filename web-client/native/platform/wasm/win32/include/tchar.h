// tchar.h (win32 worker): MSVC generic-text mappings for _MBCS/SBCS (the
// native build defines _MBCS; code page 1252 is single-byte, so the _mbs
// forms behave as the str forms). _UNICODE is not used by the client.
#ifndef INCLUDED_WasmWin32_tchar_h
#define INCLUDED_WasmWin32_tchar_h
#include <string.h>
#include <stdio.h>
#include <stdlib.h>
#include <ctype.h>
#include <time.h>
#ifdef _UNICODE
#error "tchar.h: _UNICODE is not provided (the native client builds _MBCS)"
#endif
#define __T(x) x
#define _T(x) __T(x)
#define _TEXT(x) __T(x)
#ifndef _TCHAR_DEFINED
#define _TCHAR_DEFINED
typedef char TCHAR, *PTCHAR;
typedef unsigned char TBYTE, *PTBYTE;
#endif
typedef char _TCHAR;
typedef signed char _TSCHAR;
typedef unsigned char _TUCHAR;
typedef char _TXCHAR;
typedef int _TINT;
#define _TEOF EOF
#define _tmain main
#define _tWinMain WinMain
#define _tenviron environ
#define _tcslen strlen
#define _tcsnlen strnlen
#define _tcscpy_s   strcpy_s
#define _tcsncpy_s  strncpy_s
#define _tcscat_s   strcat_s
#define _tcscpy strcpy
#define _tcsncpy strncpy
#define _tcscat strcat
#define _tcsncat strncat
#define _tcscmp strcmp
#define _tcsncmp strncmp
#define _tcsicmp _stricmp
#define _tcsnicmp _strnicmp
#define _tcscoll strcoll
#define _tcsicoll _stricoll
#define _tcschr strchr
#define _tcsrchr strrchr
#define _tcsstr strstr
#define _tcspbrk strpbrk
#define _tcsspn strspn
#define _tcscspn strcspn
#define _tcstok strtok
#define _tcsdup _strdup
#define _tcslwr _strlwr
#define _tcsupr _strupr
#define _tcsrev _strrev
#define _tcsinc(p) ((p) + 1)
#define _tcsdec(s, p) ((p) - 1)
#define _tcsnextc(p) ((unsigned int)*(const unsigned char *)(p))
#define _tcsclen strlen
#define _tcsftime strftime
#define _tcstol strtol
#define _tcstoul strtoul
#define _tcstod strtod
#define _tcstoi64 strtoll
#define _ttoi atoi
#define _ttol atol
#define _ttoi64 _atoi64
#define _tstoi atoi
#define _itot _itoa
#define _ltot _ltoa
#define _ultot _ultoa
#define _stprintf sprintf
#define _sntprintf _snprintf
#define _vstprintf vsprintf
#define _vsntprintf _vsnprintf
#define _tprintf printf
#define _ftprintf fprintf
#define _vtprintf vprintf
#define _vftprintf vfprintf
#define _stscanf sscanf
#define _tscanf scanf
#define _ftscanf fscanf
#define _tfopen fopen
#define _fgetts fgets
#define _fputts fputs
#define _gettc getc
#define _puttc putc
#define _totlower tolower
#define _totupper toupper
#define _istalpha isalpha
#define _istupper isupper
#define _istlower islower
#define _istdigit isdigit
#define _istxdigit isxdigit
#define _istspace isspace
#define _istpunct ispunct
#define _istalnum isalnum
#define _istprint isprint
#define _istgraph isgraph
#define _istcntrl iscntrl
#define _istascii __isascii
#define _istlead(c) 0
#define _istleadbyte(c) 0
#define _tgetenv getenv
#define _tremove remove
#define _trename rename
#define _tasctime asctime
#define _tctime ctime
#endif
