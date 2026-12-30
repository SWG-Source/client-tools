// ======================================================================
//
// winsock.h  (Emscripten platform layer for the WASM port; owner: shared-libs worker)
//
// Windows Sockets 1.1 API subset the native client compiles against
// (udplibrary UdpLibrary.cpp; sharedNetwork win32 Address/Sock/UdpSock/
// NetworkGetHostName). Replaces the Platform SDK winsock.h, which the native
// build found on the SDK include path; master/wasm/include is first on ours.
// Implementation: platform/wasm/winsock/WasmWinsock.cpp (sockets are datagram
// sockets carried by the gateway's /udp WebSocket relay, one WebSocket per
// socket) and library_swg_winsock.js (--js-library).
//
// Types and declarations.
//   - Constants, WSADATA, fd_set, FD_* macros, error codes and function
//     signatures are the SDK's (Winsock 1.1, x86 values).
//   - struct sockaddr, sockaddr_in, in_addr, hostent and timeval are musl's.
//     Engine TUs already contain them before this header (the platform
//     PlatformGlue.h includes <netinet/in.h> and <sys/time.h>), so a second
//     definition is impossible. They have the SDK's field names and the
//     same 16-byte sockaddr/sockaddr_in layout; in_addr has no S_un union
//     (no in-scope code uses it; a use is a compile error, not a silent change).
//   - The musl network headers (and <unistd.h>, for gethostname) are included here first, so any later
//     #include of them is a no-op and cannot undo the definitions below.
//   - Winsock functions are bound to swg_ws_* symbols, never to libc's POSIX
//     socket functions: by macro where the name is free (socket, select,
//     sendto, recvfrom, ...), and by C++ overload with a SOCKET first
//     parameter for bind (a macro would rename the engine's Sock::bind).
//   - socklen_t is not a winsock.h type (ws2tcpip.h has it as int). It is
//     renamed so that UdpLibrary.cpp's own `typedef int socklen_t;` (its
//     WIN32 branch) declares an int, as on Windows, without clashing with musl's.
//   - SOCKET is uintptr_t, as sharedNetwork win32 Sock.h and udplibrary
//     UdpLibrary.hpp declare it themselves (SDK: UINT_PTR; both are the
//     pointer-sized unsigned integer, 4 bytes here as on Win32).
//
// ======================================================================

#ifndef _WINSOCKAPI_
#define _WINSOCKAPI_

#include <windows.h>
#include <stdint.h>

#include <sys/types.h>
#include <sys/socket.h>
#include <sys/ioctl.h>
#include <sys/time.h>
#include <sys/select.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <netdb.h>
#include <unistd.h>   // declares gethostname(char *, size_t)

typedef unsigned char  u_char;
typedef unsigned short u_short;
typedef unsigned int   u_int;
#if defined(__wasm64__)
// wasm64 is LP64; the Winsock "long" types keep their native x64 (LLP64) 32-bit width.
// musl <sys/types.h> (already included) declares u_long as a 64-bit unsigned long, so the Winsock name is
// bound by macro to a 32-bit type for everything after this header.
typedef unsigned int   swg_ws_u_long;
#define u_long swg_ws_u_long
typedef int            swg_ws_long;
#else
typedef unsigned long  u_long;
typedef long           swg_ws_long;
#endif

typedef uintptr_t SOCKET;

// ----------------------------------------------------------------------
// fd_set (SDK layout: count + array; select() rewrites it in place)

#undef FD_SETSIZE
#undef FD_SET
#undef FD_CLR
#undef FD_ZERO
#undef FD_ISSET
#define fd_set swg_ws_fd_set
#define FD_SETSIZE 64

typedef struct swg_ws_fd_set
{
	u_int  fd_count;
	SOCKET fd_array[FD_SETSIZE];
} swg_ws_fd_set;

#ifdef __cplusplus
extern "C" {
#endif
int PASCAL __WSAFDIsSet(SOCKET s, fd_set *set);
#ifdef __cplusplus
}
#endif

#define FD_CLR(fd, set) do { \
	u_int __i; \
	for (__i = 0; __i < ((fd_set *)(set))->fd_count; __i++) { \
		if (((fd_set *)(set))->fd_array[__i] == (fd)) { \
			while (__i < ((fd_set *)(set))->fd_count - 1) { \
				((fd_set *)(set))->fd_array[__i] = ((fd_set *)(set))->fd_array[__i + 1]; \
				__i++; \
			} \
			((fd_set *)(set))->fd_count--; \
			break; \
		} \
	} \
} while (0)

#define FD_SET(fd, set) do { \
	if (((fd_set *)(set))->fd_count < FD_SETSIZE) \
		((fd_set *)(set))->fd_array[((fd_set *)(set))->fd_count++] = (fd); \
} while (0)

#define FD_ZERO(set) (((fd_set *)(set))->fd_count = 0)

#define FD_ISSET(fd, set) __WSAFDIsSet((SOCKET)(fd), (fd_set *)(set))

// ----------------------------------------------------------------------
// ioctlsocket commands

#define IOCPARM_MASK 0x7f
#define IOC_VOID     0x20000000
#define IOC_OUT      0x40000000
#define IOC_IN       0x80000000
#define IOC_INOUT    (IOC_IN | IOC_OUT)
#undef _IO
#undef _IOR
#undef _IOW
#define _IO(x, y)     (IOC_VOID | ((x) << 8) | (y))
#define _IOR(x, y, t) (IOC_OUT | (((long)sizeof(t) & IOCPARM_MASK) << 16) | ((x) << 8) | (y))
#define _IOW(x, y, t) (IOC_IN | (((long)sizeof(t) & IOCPARM_MASK) << 16) | ((x) << 8) | (y))

#undef FIONREAD
#undef FIONBIO
#undef FIOASYNC
#define FIONREAD _IOR('f', 127, u_long)
#define FIONBIO  _IOW('f', 126, u_long)
#define FIOASYNC _IOW('f', 125, u_long)

// ----------------------------------------------------------------------
// Socket options and levels (SDK winsock.h values)

#undef SOL_SOCKET
#undef SO_DEBUG
#undef SO_ACCEPTCONN
#undef SO_REUSEADDR
#undef SO_KEEPALIVE
#undef SO_DONTROUTE
#undef SO_BROADCAST
#undef SO_LINGER
#undef SO_OOBINLINE
#undef SO_SNDBUF
#undef SO_RCVBUF
#undef SO_SNDLOWAT
#undef SO_RCVLOWAT
#undef SO_SNDTIMEO
#undef SO_RCVTIMEO
#undef SO_ERROR
#undef SO_TYPE
#define SOL_SOCKET     0xffff
#define SO_DEBUG       0x0001
#define SO_ACCEPTCONN  0x0002
#define SO_REUSEADDR   0x0004
#define SO_KEEPALIVE   0x0008
#define SO_DONTROUTE   0x0010
#define SO_BROADCAST   0x0020
#define SO_USELOOPBACK 0x0040
#define SO_LINGER      0x0080
#define SO_OOBINLINE   0x0100
#define SO_DONTLINGER  (u_int)(~SO_LINGER)
#define SO_SNDBUF      0x1001
#define SO_RCVBUF      0x1002
#define SO_SNDLOWAT    0x1003
#define SO_RCVLOWAT    0x1004
#define SO_SNDTIMEO    0x1005
#define SO_RCVTIMEO    0x1006
#define SO_ERROR       0x1007
#define SO_TYPE        0x1008

// IPPROTO_IP options: winsock.h (1.1) numbering. ws2tcpip.h uses other numbers
// (IP_TTL 4); the implementation accepts both, as ws2_32 does for wsock32 callers.
#undef IP_OPTIONS
#undef IP_MULTICAST_IF
#undef IP_MULTICAST_TTL
#undef IP_MULTICAST_LOOP
#undef IP_ADD_MEMBERSHIP
#undef IP_DROP_MEMBERSHIP
#undef IP_TTL
#undef IP_TOS
#define IP_OPTIONS         1
#define IP_MULTICAST_IF    2
#define IP_MULTICAST_TTL   3
#define IP_MULTICAST_LOOP  4
#define IP_ADD_MEMBERSHIP  5
#define IP_DROP_MEMBERSHIP 6
#define IP_TTL             7
#define IP_TOS             8
#define IP_DONTFRAGMENT    9

#define INVALID_SOCKET (SOCKET)(~0)
#define SOCKET_ERROR   (-1)

#define MAXGETHOSTSTRUCT 1024

// ----------------------------------------------------------------------
// WSAStartup

#define WSADESCRIPTION_LEN 256
#define WSASYS_STATUS_LEN  128

typedef struct WSAData
{
	WORD           wVersion;
	WORD           wHighVersion;
	char           szDescription[WSADESCRIPTION_LEN + 1];
	char           szSystemStatus[WSASYS_STATUS_LEN + 1];
	unsigned short iMaxSockets;
	unsigned short iMaxUdpDg;
	char FAR      *lpVendorInfo;
} WSADATA, FAR *LPWSADATA;

typedef struct hostent HOSTENT, *PHOSTENT, FAR *LPHOSTENT;
typedef struct sockaddr SOCKADDR, *PSOCKADDR, FAR *LPSOCKADDR;
typedef struct sockaddr_in SOCKADDR_IN, *PSOCKADDR_IN, FAR *LPSOCKADDR_IN;
typedef struct in_addr IN_ADDR, *PIN_ADDR, FAR *LPIN_ADDR;
typedef struct timeval TIMEVAL, *PTIMEVAL, FAR *LPTIMEVAL;

// ----------------------------------------------------------------------
// Error codes

#define WSABASEERR          10000
#define WSAEINTR            (WSABASEERR + 4)
#define WSAEBADF            (WSABASEERR + 9)
#define WSAEACCES           (WSABASEERR + 13)
#define WSAEFAULT           (WSABASEERR + 14)
#define WSAEINVAL           (WSABASEERR + 22)
#define WSAEMFILE           (WSABASEERR + 24)
#define WSAEWOULDBLOCK      (WSABASEERR + 35)
#define WSAEINPROGRESS      (WSABASEERR + 36)
#define WSAEALREADY         (WSABASEERR + 37)
#define WSAENOTSOCK         (WSABASEERR + 38)
#define WSAEDESTADDRREQ     (WSABASEERR + 39)
#define WSAEMSGSIZE         (WSABASEERR + 40)
#define WSAEPROTOTYPE       (WSABASEERR + 41)
#define WSAENOPROTOOPT      (WSABASEERR + 42)
#define WSAEPROTONOSUPPORT  (WSABASEERR + 43)
#define WSAESOCKTNOSUPPORT  (WSABASEERR + 44)
#define WSAEOPNOTSUPP       (WSABASEERR + 45)
#define WSAEPFNOSUPPORT     (WSABASEERR + 46)
#define WSAEAFNOSUPPORT     (WSABASEERR + 47)
#define WSAEADDRINUSE       (WSABASEERR + 48)
#define WSAEADDRNOTAVAIL    (WSABASEERR + 49)
#define WSAENETDOWN         (WSABASEERR + 50)
#define WSAENETUNREACH      (WSABASEERR + 51)
#define WSAENETRESET        (WSABASEERR + 52)
#define WSAECONNABORTED     (WSABASEERR + 53)
#define WSAECONNRESET       (WSABASEERR + 54)
#define WSAENOBUFS          (WSABASEERR + 55)
#define WSAEISCONN          (WSABASEERR + 56)
#define WSAENOTCONN         (WSABASEERR + 57)
#define WSAESHUTDOWN        (WSABASEERR + 58)
#define WSAETOOMANYREFS     (WSABASEERR + 59)
#define WSAETIMEDOUT        (WSABASEERR + 60)
#define WSAECONNREFUSED     (WSABASEERR + 61)
#define WSAELOOP            (WSABASEERR + 62)
#define WSAENAMETOOLONG     (WSABASEERR + 63)
#define WSAEHOSTDOWN        (WSABASEERR + 64)
#define WSAEHOSTUNREACH     (WSABASEERR + 65)
#define WSAENOTEMPTY        (WSABASEERR + 66)
#define WSAEPROCLIM         (WSABASEERR + 67)
#define WSAEUSERS           (WSABASEERR + 68)
#define WSAEDQUOT           (WSABASEERR + 69)
#define WSAESTALE           (WSABASEERR + 70)
#define WSAEREMOTE          (WSABASEERR + 71)
#define WSAEDISCON          (WSABASEERR + 101)
#define WSASYSNOTREADY      (WSABASEERR + 91)
#define WSAVERNOTSUPPORTED  (WSABASEERR + 92)
#define WSANOTINITIALISED   (WSABASEERR + 93)
#define WSAHOST_NOT_FOUND   (WSABASEERR + 1001)
#define WSATRY_AGAIN        (WSABASEERR + 1002)
#define WSANO_RECOVERY      (WSABASEERR + 1003)
#define WSANO_DATA          (WSABASEERR + 1004)

#undef h_errno
#undef HOST_NOT_FOUND
#undef TRY_AGAIN
#undef NO_RECOVERY
#undef NO_DATA
#undef NO_ADDRESS
#define h_errno        WSAGetLastError()
#define HOST_NOT_FOUND WSAHOST_NOT_FOUND
#define TRY_AGAIN      WSATRY_AGAIN
#define NO_RECOVERY    WSANO_RECOVERY
#define NO_DATA        WSANO_DATA
#define WSANO_ADDRESS  WSANO_DATA
#define NO_ADDRESS     WSANO_ADDRESS

// ----------------------------------------------------------------------
// Functions

#undef socklen_t
#define socklen_t   swg_ws_socklen_t

#define socket        swg_ws_socket
#define closesocket   swg_ws_closesocket
#define ioctlsocket   swg_ws_ioctlsocket
#define select        swg_ws_select
#define sendto        swg_ws_sendto
#define recvfrom      swg_ws_recvfrom
#define getsockname   swg_ws_getsockname
#define getpeername   swg_ws_getpeername
#define setsockopt    swg_ws_setsockopt
#define getsockopt    swg_ws_getsockopt
#define gethostbyname swg_ws_gethostbyname
#define gethostname   swg_ws_gethostname
#define inet_addr     swg_ws_inet_addr
#define inet_ntoa     swg_ws_inet_ntoa

#ifdef __cplusplus
extern "C" {
#endif

SOCKET            PASCAL swg_ws_socket(int af, int type, int protocol);
int               PASCAL swg_ws_closesocket(SOCKET s);
int               PASCAL swg_ws_ioctlsocket(SOCKET s, swg_ws_long cmd, u_long FAR *argp);
int               PASCAL swg_ws_select(int nfds, fd_set FAR *readfds, fd_set FAR *writefds, fd_set FAR *exceptfds, const struct timeval FAR *timeout);
int               PASCAL swg_ws_sendto(SOCKET s, const char FAR *buf, int len, int flags, const struct sockaddr FAR *to, int tolen);
int               PASCAL swg_ws_recvfrom(SOCKET s, char FAR *buf, int len, int flags, struct sockaddr FAR *from, int FAR *fromlen);
int               PASCAL swg_ws_bind(SOCKET s, const struct sockaddr FAR *addr, int namelen);
int               PASCAL swg_ws_getsockname(SOCKET s, struct sockaddr FAR *name, int FAR *namelen);
int               PASCAL swg_ws_getpeername(SOCKET s, struct sockaddr FAR *name, int FAR *namelen);
int               PASCAL swg_ws_setsockopt(SOCKET s, int level, int optname, const char FAR *optval, int optlen);
int               PASCAL swg_ws_getsockopt(SOCKET s, int level, int optname, char FAR *optval, int FAR *optlen);
struct hostent FAR *PASCAL swg_ws_gethostbyname(const char FAR *name);
int               PASCAL swg_ws_gethostname(char FAR *name, int namelen);
u_long            PASCAL swg_ws_inet_addr(const char FAR *cp);
char FAR         *PASCAL swg_ws_inet_ntoa(struct in_addr in);

int               PASCAL WSAStartup(WORD wVersionRequired, LPWSADATA lpWSAData);
int               PASCAL WSACleanup(void);
void              PASCAL WSASetLastError(int iError);
int               PASCAL WSAGetLastError(void);

#ifdef __cplusplus
}

#if defined(__wasm64__)
// Native code passes the address of an `unsigned long` (= u_long, 32-bit on x64) as the argument. On LP64 that
// variable is 64-bit, so this overload runs the call on a 32-bit u_long and stores the result back (zero-extended):
// the variable ends up with the native value. Users: udplibrary UdpLibrary.cpp:424, blat gensock.cpp:242.
extern "C++" inline int PASCAL swg_ws_ioctlsocket(SOCKET s, swg_ws_long cmd, unsigned long FAR *argp)
{
	swg_ws_u_long v = argp ? static_cast<swg_ws_u_long>(*argp) : 0;
	int const r = swg_ws_ioctlsocket(s, cmd, argp ? &v : static_cast<swg_ws_u_long *>(0));
	if (argp) *argp = v;
	return r;
}
#endif

// bind: Sock::bind exists in the engine, so no macro; this overload wins over
// musl's bind(int, const sockaddr *, socklen_t) for every SOCKET argument.
extern "C++" inline int PASCAL bind(SOCKET s, const struct sockaddr FAR *addr, int namelen)
{
	return swg_ws_bind(s, addr, namelen);
}
#else
#define bind swg_ws_bind
#endif

#endif // _WINSOCKAPI_
