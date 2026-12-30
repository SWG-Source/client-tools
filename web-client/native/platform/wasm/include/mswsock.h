// ======================================================================
//
// mswsock.h  (Emscripten platform layer for the WASM port; owner: shared-libs worker)
//
// Microsoft Winsock extension used by sharedNetwork win32 TcpServer.cpp.
// AcceptEx has the SDK signature and fails like Windows without a TCP stack
// (the listening socket can never be valid: see winsock2.h).
//
// ======================================================================

#ifndef _MSWSOCK_
#define _MSWSOCK_

#include <winsock2.h>

#ifdef __cplusplus
extern "C" {
#endif

BOOL PASCAL AcceptEx(SOCKET sListenSocket, SOCKET sAcceptSocket, PVOID lpOutputBuffer, DWORD dwReceiveDataLength,
	DWORD dwLocalAddressLength, DWORD dwRemoteAddressLength, LPDWORD lpdwBytesReceived, LPOVERLAPPED lpOverlapped);

#ifdef __cplusplus
}
#endif

#endif // _MSWSOCK_
