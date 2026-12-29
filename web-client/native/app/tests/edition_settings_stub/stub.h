#pragma once
#include <cassert>
#include <cctype>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <strings.h>
#include <list>
#include <map>
#include <set>
#include <string>
#include <vector>
#define NOT_NULL(a) assert (a)
#define NON_NULL(a) (a)
#define IGNORE_RETURN(a) static_cast<void>(a)
#define UNREF(a) static_cast<void>(a)
#define DEBUG_FATAL(a, b) static_cast<void>(0)
#define DEBUG_WARNING(a, b) static_cast<void>(0)
#define WARNING_DEBUG_FATAL(a, b) static_cast<void>(0)
#define WARNING(a, b) static_cast<void>(0)
#define DEBUG_REPORT_LOG(a, b) static_cast<void>(0)
#define DEBUG_REPORT_LOG_PRINT(a, b) static_cast<void>(0)
#define REPORT_LOG(a, b) static_cast<void>(0)
#define NOP static_cast<void>(0)
#define DLLEXPORT
#define _stricmp strcasecmp
typedef unsigned int Tag; typedef unsigned int DWORD; typedef int BOOL; typedef void * HANDLE; typedef unsigned int uint32; typedef int int32; typedef signed char int8; typedef unsigned char byte;
#define TAG(a,b,c,d) ((Tag(#a[0])<<24)|(Tag(#b[0])<<16)|(Tag(#c[0])<<8)|Tag(#d[0]))
#define TAG3(a,b,c) ((Tag(#a[0])<<24)|(Tag(#b[0])<<16)|(Tag(#c[0])<<8)|Tag(' '))
Tag const TAG_0000=0x30303030, TAG_0001=0x30303031, TAG_0002=0x30303032, TAG_0003=0x30303033;
inline void ConvertTagToString(Tag t, char * b) { for (int i=0;i<4;++i) b[i]=char(t>>(24-8*i)); b[4]=0; }
inline Tag ConvertStringToTag(char const * s) { return (Tag(s[0])<<24)|(Tag(s[1])<<16)|(Tag(s[2])<<8)|Tag(s[3]); }
inline char * DuplicateString(char const * s) { if (!s) return 0; char * r=new char[strlen(s)+1]; strcpy(r,s); return r; }
struct StringCompare { bool operator()(char const * a, char const * b) const { return strcmp(a,b)<0; } };
template<class T> struct stdlist { typedef std::list<T> fwd; };
template<class T> struct stdvector { typedef std::vector<T> fwd; };
template<class K, class V, class C = std::less<K> > struct stdmap { typedef std::map<K,V,C> fwd; };
#define GENERIC_READ 0
#define FILE_SHARE_READ 0
#define OPEN_EXISTING 0
#define FILE_ATTRIBUTE_NORMAL 0
#define INVALID_HANDLE_VALUE HANDLE(-1)
inline HANDLE CreateFile(char const * f,int,int,void*,int,int,void*) { FILE * h=fopen(f,"rb"); return h?HANDLE(h):INVALID_HANDLE_VALUE; }
inline DWORD GetFileSize(HANDLE h,void*) { FILE*f=(FILE*)h; fseek(f,0,SEEK_END); long n=ftell(f); rewind(f); return DWORD(n); }
inline BOOL ReadFile(HANDLE h,void*b,DWORD n,DWORD*r,void*) { *r=DWORD(fread(b,1,n,(FILE*)h)); return 1; }
inline BOOL CloseHandle(HANDLE h) { return !fclose((FILE*)h); }
template<int N> struct FormattedString { char t[256]; char const * sprintf(char const * f,...) { va_list v; va_start(v,f); vsnprintf(t,sizeof t,f,v); va_end(v); return t; } };
struct ExitChain
{
	inline static void (*callback)() = nullptr;
	static void add(void (*fn)(), char const *) { assert(!callback); callback = fn; }
	static void run() { assert(callback); callback(); callback = nullptr; }
};
struct Os { static char * getLastError() { return DuplicateString("missing"); } };
struct PointerDeleter { template<class T> void operator()(T*p) const { delete p; } };
struct ArrayPointerDeleter { template<class T> void operator()(T*p) const { delete [] p; } };
namespace Unicode { typedef std::u16string String; inline std::string wideToNarrow(String const &) { return ""; } }
