// ======================================================================
//
// winsock2.h  (Emscripten platform layer for the WASM port; owner: shared-libs worker)
//
// Windows Sockets 2 additions used by the native sharedNetwork win32 TCP code
// (TcpClient, TcpServer, OverlappedTcp), on top of the Winsock 1.1 subset in
// winsock.h (same conventions; see that header). Replaces the Platform SDK header.
//
// There is no TCP in the browser (the gateway relays datagrams only). Every
// stream/overlapped entry point here has its SDK signature and fails the way
// Windows does on a machine with no TCP provider: WSASocketW(SOCK_STREAM)
// returns INVALID_SOCKET with WSAESOCKTNOSUPPORT; calls on that invalid
// socket fail with WSAENOTSOCK; there are no I/O completion ports
// (CreateIoCompletionPort fails, GetQueuedCompletionStatus reports
// ERROR_INVALID_HANDLE). Only the remote-debug channel (useRemoteDebug,
// default off) reaches this code. See NOTES.md (network seam, TCP).
//
// Differences from the SDK header: winsock2.h normally replaces winsock.h;
// here it extends it, so the IPPROTO_IP option numbers are winsock.h's (the
// TCP code sets none). OVERLAPPED (minwinbase.h, normally via windows.h) is
// defined here because the win32 emulation layer does not define it yet.
//
// ======================================================================

#ifndef _WINSOCK2API_
#define _WINSOCK2API_

#include <winsock.h>

#ifndef WSAAPI
#define WSAAPI FAR PASCAL
#endif

// ----------------------------------------------------------------------
// OVERLAPPED (minwinbase.h layout)

#ifndef SWG_WASM_OVERLAPPED_DEFINED
#define SWG_WASM_OVERLAPPED_DEFINED
typedef struct _OVERLAPPED
{
	ULONG_PTR Internal;
	ULONG_PTR InternalHigh;
	union
	{
		struct
		{
			DWORD Offset;
			DWORD OffsetHigh;
		};
		PVOID Pointer;
	};
	HANDLE hEvent;
} OVERLAPPED, *LPOVERLAPPED;
#endif

// ----------------------------------------------------------------------
// Types

typedef unsigned int GROUP;
typedef HANDLE WSAEVENT, *LPWSAEVENT;
typedef OVERLAPPED WSAOVERLAPPED, *LPWSAOVERLAPPED;

typedef struct _WSABUF
{
	u_long    len;
	char FAR *buf;
} WSABUF, FAR *LPWSABUF;

typedef ULONG SERVICETYPE;

typedef struct _flowspec
{
	ULONG       TokenRate;
	ULONG       TokenBucketSize;
	ULONG       PeakBandwidth;
	ULONG       Latency;
	ULONG       DelayVariation;
	SERVICETYPE ServiceType;
	ULONG       MaxSduSize;
	ULONG       MinimumPolicedSize;
} FLOWSPEC, *PFLOWSPEC, *LPFLOWSPEC;

typedef struct _QualityOfService
{
	FLOWSPEC SendingFlowspec;
	FLOWSPEC ReceivingFlowspec;
	WSABUF   ProviderSpecific;
} QOS, FAR *LPQOS;

#define FD_READ_BIT      0
#define FD_READ          (1 << FD_READ_BIT)
#define FD_WRITE_BIT     1
#define FD_WRITE         (1 << FD_WRITE_BIT)
#define FD_OOB_BIT       2
#define FD_OOB           (1 << FD_OOB_BIT)
#define FD_ACCEPT_BIT    3
#define FD_ACCEPT        (1 << FD_ACCEPT_BIT)
#define FD_CONNECT_BIT   4
#define FD_CONNECT       (1 << FD_CONNECT_BIT)
#define FD_CLOSE_BIT     5
#define FD_CLOSE         (1 << FD_CLOSE_BIT)
#define FD_MAX_EVENTS    10

typedef struct _WSANETWORKEVENTS
{
	swg_ws_long lNetworkEvents;
	int  iErrorCode[FD_MAX_EVENTS];
} WSANETWORKEVENTS, FAR *LPWSANETWORKEVENTS;

struct _WSAPROTOCOL_INFOW; // fields not part of the subset
typedef struct _WSAPROTOCOL_INFOW WSAPROTOCOL_INFOW, FAR *LPWSAPROTOCOL_INFOW;

typedef void (CALLBACK *LPWSAOVERLAPPED_COMPLETION_ROUTINE)(DWORD dwError, DWORD cbTransferred, LPWSAOVERLAPPED lpOverlapped, DWORD dwFlags);

typedef struct protoent PROTOENT, *PPROTOENT, FAR *LPPROTOENT;

// ----------------------------------------------------------------------
// Constants

#define WSA_FLAG_OVERLAPPED   0x01
#define WSA_INVALID_EVENT     ((WSAEVENT)NULL)
#define WSA_IO_PENDING        (997L)   // ERROR_IO_PENDING
#define WSA_IO_INCOMPLETE     (996L)   // ERROR_IO_INCOMPLETE
#define WSA_OPERATION_ABORTED (995L)   // ERROR_OPERATION_ABORTED
#define WSA_INVALID_HANDLE    (6L)     // ERROR_INVALID_HANDLE
#define WSA_INVALID_PARAMETER (87L)    // ERROR_INVALID_PARAMETER
#define WSA_NOT_ENOUGH_MEMORY (8L)     // ERROR_NOT_ENOUGH_MEMORY

#undef TCP_NODELAY
#define TCP_NODELAY 0x0001

#define SD_RECEIVE 0x00
#define SD_SEND    0x01
#define SD_BOTH    0x02

// ----------------------------------------------------------------------
// Functions

#define getprotobyname swg_ws_getprotobyname

#ifdef __cplusplus
extern "C" {
#endif

struct protoent FAR *PASCAL swg_ws_getprotobyname(const char FAR *name);
SOCKET PASCAL swg_ws_accept(SOCKET s, struct sockaddr FAR *addr, int FAR *addrlen);
int    PASCAL swg_ws_listen(SOCKET s, int backlog);

SOCKET WSAAPI WSASocketW(int af, int type, int protocol, LPWSAPROTOCOL_INFOW lpProtocolInfo, GROUP g, DWORD dwFlags);
int    WSAAPI WSAConnect(SOCKET s, const struct sockaddr FAR *name, int namelen, LPWSABUF lpCallerData, LPWSABUF lpCalleeData, LPQOS lpSQOS, LPQOS lpGQOS);
WSAEVENT WSAAPI WSACreateEvent(void);
BOOL   WSAAPI WSACloseEvent(WSAEVENT hEvent);
int    WSAAPI WSAEventSelect(SOCKET s, WSAEVENT hEventObject, swg_ws_long lNetworkEvents);
int    WSAAPI WSAEnumNetworkEvents(SOCKET s, WSAEVENT hEventObject, LPWSANETWORKEVENTS lpNetworkEvents);
int    WSAAPI WSASend(SOCKET s, LPWSABUF lpBuffers, DWORD dwBufferCount, LPDWORD lpNumberOfBytesSent, DWORD dwFlags, LPWSAOVERLAPPED lpOverlapped, LPWSAOVERLAPPED_COMPLETION_ROUTINE lpCompletionRoutine);
int    WSAAPI WSARecv(SOCKET s, LPWSABUF lpBuffers, DWORD dwBufferCount, LPDWORD lpNumberOfBytesRecvd, LPDWORD lpFlags, LPWSAOVERLAPPED lpOverlapped, LPWSAOVERLAPPED_COMPLETION_ROUTINE lpCompletionRoutine);

// kernel32 I/O completion ports (minwinbase/ioapiset.h; declared here until the win32 layer has them)
HANDLE WINAPI CreateIoCompletionPort(HANDLE FileHandle, HANDLE ExistingCompletionPort, ULONG_PTR CompletionKey, DWORD NumberOfConcurrentThreads);
BOOL   WINAPI GetQueuedCompletionStatus(HANDLE CompletionPort, LPDWORD lpNumberOfBytesTransferred, PULONG_PTR lpCompletionKey, LPOVERLAPPED *lpOverlapped, DWORD dwMilliseconds);

#ifdef __cplusplus
}

// accept/listen: TcpServer::accept exists in the engine, so no macro (as bind in winsock.h).
inline SOCKET PASCAL accept(SOCKET s, struct sockaddr FAR *addr, int FAR *addrlen) { return swg_ws_accept(s, addr, addrlen); }
inline int PASCAL listen(SOCKET s, int backlog) { return swg_ws_listen(s, backlog); }
#if defined(__wasm64__)
// wasm64 (LP64): sharedNetwork win32 TcpClient.cpp:544 / TcpServer.cpp:123 pass an `unsigned long` (= DWORD on x64)
// byte count. Runs on a 32-bit DWORD and stores the native value back (see the ioctlsocket overload in winsock.h).
extern "C++" inline BOOL WINAPI GetQueuedCompletionStatus(HANDLE port, unsigned long *bytes, PULONG_PTR key, LPOVERLAPPED *overlapped, DWORD milliseconds)
{
	DWORD n = bytes ? static_cast<DWORD>(*bytes) : 0;
	BOOL const r = GetQueuedCompletionStatus(port, bytes ? &n : static_cast<LPDWORD>(0), key, overlapped, milliseconds);
	if (bytes) *bytes = n;
	return r;
}
#endif
#else
#define accept swg_ws_accept
#define listen swg_ws_listen
#endif

#endif // _WINSOCK2API_
