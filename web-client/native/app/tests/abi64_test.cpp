#include "sharedFoundation/FirstSharedFoundation.h"
#include <windows.h>
#include <winsock2.h>
#include "sharedFoundation/WasmCom.h"
#include <stdio.h>
// native x64 Windows (LLP64) sizes
static_assert(sizeof(DWORD)==4&&sizeof(LONG)==4&&sizeof(ULONG)==4&&sizeof(UINT)==4&&sizeof(BOOL)==4,"");
static_assert(sizeof(HRESULT)==4&&sizeof(WORD)==2&&sizeof(BYTE)==1&&sizeof(WCHAR)==2&&sizeof(wchar_t)==2,"");
static_assert(sizeof(LONG_PTR)==8&&sizeof(ULONG_PTR)==8&&sizeof(INT_PTR)==8&&sizeof(UINT_PTR)==8&&sizeof(DWORD_PTR)==8&&sizeof(SIZE_T)==8,"");
static_assert(sizeof(WPARAM)==8&&sizeof(LPARAM)==8&&sizeof(LRESULT)==8&&sizeof(HANDLE)==8&&sizeof(HWND)==8&&sizeof(HINSTANCE)==8,"");
static_assert(sizeof(LARGE_INTEGER)==8&&sizeof(RECT)==16&&sizeof(POINT)==8&&sizeof(SIZE)==8&&sizeof(GUID)==16&&sizeof(FILETIME)==8,"");
static_assert(sizeof(COLORREF)==4&&sizeof(LCID)==4&&sizeof(u_long)==4&&sizeof(SOCKET)==8,"");
static_assert(sizeof(uint32)==4&&sizeof(int32)==4&&sizeof(uint64)==8&&sizeof(int64)==8&&sizeof(real)==4,"");
static_assert(sizeof(MSG)==48,"MSG x64");
static_assert(sizeof(WNDCLASSA)==72 || sizeof(WNDCLASSEXA)==80,"WNDCLASS x64");
int main(){ puts("abi64_test: 9 checks, 0 failures"); return 0; }
