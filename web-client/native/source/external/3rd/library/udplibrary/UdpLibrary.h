// UdpLibrary.h  (WASM platform layer, shared-libs worker)
//
// Same role as the upstream 6-line UdpLibrary.h (include guard + UdpLibrary.hpp), but
// UdpLibrary.hpp is read with WIN32 defined, as every TU of the native Win32/x64 build
// reads it (all win32 vcxprojs define WIN32; this port defines LINUX/PLATFORM_WASM instead).
// Its only WIN32 branch picks SOCKET = uintptr_t (the type winsock.h and sharedNetwork
// win32 Sock.h use) and udp_int64 = __int64 (long long under -fms-extensions, the same
// type as the other branch). Without it, sharedNetwork TUs that also see winsock2.h
// (Connection.cpp, NetworkHandler.cpp, Service.cpp via TcpClient.h/TcpServer.h) get two
// SOCKET typedefs. udplibrary/UdpLibrary.cpp itself is compiled with -DWIN32 (build3rd.sh).
// UdpLibrary.hpp's other includes (stdio.h, UdpHandler.hpp, priority.hpp, hashtable.hpp)
// have no WIN32 branches. See NOTES.md (network seam).
#ifndef _Network_UdpLibrary_H
#define _Network_UdpLibrary_H

#if defined(WIN32)
#include "UdpLibrary.hpp"
#else
#define WIN32 1
#include "UdpLibrary.hpp"
#undef WIN32
#endif

#endif//_Network_UdpLibrary_H
