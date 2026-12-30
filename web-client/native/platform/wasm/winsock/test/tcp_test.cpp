// tcp_test.cpp: the browser has no TCP transport, so the win32
// TcpClient/TcpServer are compiled unchanged over stream sockets that have Windows' local semantics and never
// carry a segment. This test checks the Winsock 2 / IOCP entry points against the documented Windows results
// (WSAConnect lpGQOS -> WSAEINVAL, refused attempt -> FD_CONNECT/exceptfds/SO_ERROR WSAECONNREFUSED, AcceptEx
// pending, completion ports that time out), and drives the native remote-debug path (SharedRemoteDebugServer ->
// TcpClient("127.0.0.1", port), TcpServer listening) as Windows runs it.
#include "sharedNetwork/FirstSharedNetwork.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedNetwork/ConfigSharedNetwork.h"
#include "sharedNetwork/Connection.h"
#include "sharedNetwork/NetworkHandler.h"
#include "sharedNetwork/NetworkSetupData.h"
#include "sharedRemoteDebugServer/SharedRemoteDebugServerConnection.h"
class TcpServer;   // TcpClient.h names it as a friend; native TUs declare it first
#include "TcpClient.h"
#include "TcpServer.h"
#include <winsock2.h>
#include <mswsock.h>
#include <stdio.h>
#include <string.h>

static int s_checks = 0, s_failures = 0;
#define CHECK(c) do { ++s_checks; if (!(c)) { ++s_failures; printf("FAIL %s:%d: %s (WSAGetLastError=%d GetLastError=%lu)\n", __FILE__, __LINE__, #c, WSAGetLastError(), (unsigned long)GetLastError()); } } while (0)

static void testEntryPoints()
{
	WSADATA d;
	CHECK(WSAStartup(MAKEWORD(2, 2), &d) == 0);
	PROTOENT *p = getprotobyname("tcp");
	CHECK(p && p->p_proto == IPPROTO_TCP);
	CHECK(getprotobyname("nonesuch") == NULL && WSAGetLastError() == WSANO_DATA);

	// Stream sockets exist (Windows always has a TCP provider); no segment ever leaves the page.
	SOCKET t = WSASocketW(AF_INET, SOCK_STREAM, IPPROTO_TCP, NULL, 0, WSA_FLAG_OVERLAPPED);
	CHECK(t != INVALID_SOCKET);
	SOCKET t2 = socket(AF_INET, SOCK_STREAM, 0);
	CHECK(t2 != INVALID_SOCKET);
	CHECK(socket(AF_INET, SOCK_STREAM, IPPROTO_UDP) == INVALID_SOCKET && WSAGetLastError() == WSAEPROTOTYPE);
	int ty = 0, tl = sizeof(ty);
	CHECK(getsockopt(t, SOL_SOCKET, SO_TYPE, (char *)&ty, &tl) == 0 && ty == SOCK_STREAM);
	char one = 1;
	CHECK(setsockopt(t, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one)) == 0);       // as TcpClient.cpp:101
	CHECK(setsockopt(t, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one)) == 0);        // as TcpClient.cpp:102
	SOCKET ud = socket(AF_INET, SOCK_DGRAM, 0);
	CHECK(setsockopt(ud, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one)) == SOCKET_ERROR && WSAGetLastError() == WSAENOPROTOOPT);
	u_long nb = 1;
	CHECK(ioctlsocket(t, FIONBIO, &nb) == 0);
	sockaddr_in nm; int nl = sizeof(nm);
	CHECK(getsockname(t, (sockaddr *)&nm, &nl) == SOCKET_ERROR && WSAGetLastError() == WSAEINVAL); // unbound

	sockaddr_in a; memset(&a, 0, sizeof(a)); a.sin_family = AF_INET; a.sin_port = htons(4444); a.sin_addr.s_addr = inet_addr("127.0.0.1");
	WSABUF b = { 0, 0 };
	QOS sq, gq; memset(&sq, 0, sizeof(sq)); memset(&gq, 0, sizeof(gq));
	CHECK(WSAConnect(INVALID_SOCKET, (sockaddr *)&a, sizeof(a), 0, &b, 0, 0) == SOCKET_ERROR && WSAGetLastError() == WSAENOTSOCK);

	// The native TcpClient call (TcpClient.cpp:110): non-NULL lpGQOS -> WSAEINVAL (WSAConnect documentation);
	// the attempt never starts, the socket stays unbound and FD_CONNECT is never recorded.
	CHECK(WSAConnect(t, (sockaddr *)&a, sizeof(a), 0, &b, &sq, &gq) == SOCKET_ERROR && WSAGetLastError() == WSAEINVAL);
	WSAEVENT ev = WSACreateEvent();
	CHECK(ev != WSA_INVALID_EVENT);
	CHECK(WSAEventSelect(t, ev, FD_CONNECT) == 0);
	CHECK(WaitForSingleObject(ev, 0) == WAIT_TIMEOUT);
	WSANETWORKEVENTS ne;
	CHECK(WSAEnumNetworkEvents(t, ev, &ne) == 0 && ne.lNetworkEvents == 0);
	nl = sizeof(nm);
	CHECK(getsockname(t, (sockaddr *)&nm, &nl) == SOCKET_ERROR && WSAGetLastError() == WSAEINVAL);

	// Without a group QoS the attempt runs and nothing answers: Windows' "connection refused" outcome.
	CHECK(WSAConnect(t, (sockaddr *)&a, sizeof(a), 0, &b, &sq, 0) == SOCKET_ERROR && WSAGetLastError() == WSAEWOULDBLOCK);
	nl = sizeof(nm);
	CHECK(getsockname(t, (sockaddr *)&nm, &nl) == 0 && ntohs(nm.sin_port) >= 49152); // implicit bind
	CHECK(WSAConnect(t, (sockaddr *)&a, sizeof(a), 0, &b, &sq, 0) == SOCKET_ERROR && WSAGetLastError() == WSAEALREADY);
	CHECK(WaitForSingleObject(ev, 0) == WAIT_TIMEOUT); // completion is observed after WSAConnect returned
	CHECK(WSAEnumNetworkEvents(t, ev, &ne) == 0 && ne.lNetworkEvents == FD_CONNECT && ne.iErrorCode[FD_CONNECT_BIT] == WSAECONNREFUSED);
	CHECK(WSAEnumNetworkEvents(t, ev, &ne) == 0 && ne.lNetworkEvents == 0); // record cleared
	int se = -1, sl = sizeof(se);
	CHECK(getsockopt(t, SOL_SOCKET, SO_ERROR, (char *)&se, &sl) == 0 && se == WSAECONNREFUSED);
	CHECK(getsockopt(t, SOL_SOCKET, SO_ERROR, (char *)&se, &sl) == 0 && se == 0);   // read and clear
	// Event signalled when the association exists before completion.
	CHECK(ioctlsocket(t2, FIONBIO, &nb) == 0);
	CHECK(WSAEventSelect(t2, ev, FD_CONNECT) == 0);
	CHECK(WSAConnect(t2, (sockaddr *)&a, sizeof(a), 0, 0, 0, 0) == SOCKET_ERROR && WSAGetLastError() == WSAEWOULDBLOCK);
	fd_set ws, es; FD_ZERO(&ws); FD_ZERO(&es); FD_SET(t2, &ws); FD_SET(t2, &es);
	timeval tv = { 0, 0 };
	CHECK(select(0, 0, &ws, &es, &tv) == 1 && ws.fd_count == 0 && es.fd_count == 1); // failure in exceptfds
	CHECK(WaitForSingleObject(ev, 0) == WAIT_OBJECT_0);
	CHECK(WSAEnumNetworkEvents(t2, ev, &ne) == 0 && ne.lNetworkEvents == FD_CONNECT && ne.iErrorCode[FD_CONNECT_BIT] == WSAECONNREFUSED);
	CHECK(WaitForSingleObject(ev, 0) == WAIT_TIMEOUT); // reset by WSAEnumNetworkEvents
	closesocket(t2);
	// Blocking attempt: refused at once.
	SOCKET t3 = socket(AF_INET, SOCK_STREAM, 0);
	CHECK(WSAConnect(t3, (sockaddr *)&a, sizeof(a), 0, 0, 0, 0) == SOCKET_ERROR && WSAGetLastError() == WSAECONNREFUSED);
	sockaddr_in z; memset(&z, 0, sizeof(z)); z.sin_family = AF_INET;
	CHECK(WSAConnect(t3, (sockaddr *)&z, sizeof(z), 0, 0, 0, 0) == SOCKET_ERROR && WSAGetLastError() == WSAEADDRNOTAVAIL);
	CHECK(sendto(t3, "x", 1, 0, (sockaddr *)&a, sizeof(a)) == SOCKET_ERROR && WSAGetLastError() == WSAENOTCONN);
	char rb[8];
	CHECK(recvfrom(t3, rb, sizeof(rb), 0, 0, 0) == SOCKET_ERROR && WSAGetLastError() == WSAENOTCONN);
	closesocket(t3);

	CHECK(WSAEventSelect(INVALID_SOCKET, ev, FD_CONNECT) == SOCKET_ERROR && WSAGetLastError() == WSAENOTSOCK);
	CHECK(WSAEnumNetworkEvents(INVALID_SOCKET, ev, &ne) == SOCKET_ERROR && WSAGetLastError() == WSAENOTSOCK);
	CHECK(WSAEnumNetworkEvents(t, ev, 0) == SOCKET_ERROR && WSAGetLastError() == WSAEFAULT);
	DWORD n = 0, fl = 0;
	CHECK(WSASend(INVALID_SOCKET, &b, 1, &n, 0, 0, 0) == SOCKET_ERROR && WSAGetLastError() == WSAENOTSOCK);
	CHECK(WSARecv(INVALID_SOCKET, &b, 1, &n, &fl, 0, 0) == SOCKET_ERROR && WSAGetLastError() == WSAENOTSOCK);
	CHECK(WSASend(t, &b, 1, &n, 0, 0, 0) == SOCKET_ERROR && WSAGetLastError() == WSAENOTCONN);
	CHECK(WSARecv(t, &b, 1, &n, &fl, 0, 0) == SOCKET_ERROR && WSAGetLastError() == WSAENOTCONN);
	CHECK(swg_ws_listen(INVALID_SOCKET, 5) == SOCKET_ERROR && WSAGetLastError() == WSAENOTSOCK);

	// Listening (TcpServer.cpp): bind, listen, AcceptEx pending forever, accept would block.
	SOCKET ls = WSASocketW(AF_INET, SOCK_STREAM, IPPROTO_TCP, NULL, 0, WSA_FLAG_OVERLAPPED);
	CHECK(listen(ls, 5) == SOCKET_ERROR && WSAGetLastError() == WSAEINVAL);           // unbound
	sockaddr_in la; memset(&la, 0, sizeof(la)); la.sin_family = AF_INET; la.sin_port = htons(4444);
	CHECK(bind(ls, (sockaddr *)&la, sizeof(la)) == 0);
	CHECK(bind(ud, (sockaddr *)&la, sizeof(la)) == 0);   // TCP and UDP port spaces are separate
	SOCKET ls2 = socket(AF_INET, SOCK_STREAM, 0);
	CHECK(bind(ls2, (sockaddr *)&la, sizeof(la)) == SOCKET_ERROR && WSAGetLastError() == WSAEADDRINUSE);
	closesocket(ls2);
	CHECK(listen(ls, 256) == 0);
	int ac = 0, al = sizeof(ac);
	CHECK(getsockopt(ls, SOL_SOCKET, SO_ACCEPTCONN, (char *)&ac, &al) == 0 && ac == 1);
	CHECK(ioctlsocket(ls, FIONBIO, &nb) == 0);
	CHECK(accept(ls, 0, 0) == INVALID_SOCKET && WSAGetLastError() == WSAEWOULDBLOCK);
	SOCKET as = WSASocketW(AF_INET, SOCK_STREAM, IPPROTO_TCP, NULL, 0, WSA_FLAG_OVERLAPPED);
	char out[64]; DWORD got = 0; OVERLAPPED o; memset(&o, 0, sizeof(o));
	CHECK(AcceptEx(ls, as, out, 0, 16 + sizeof(sockaddr_in), 16 + sizeof(sockaddr_in), &got, &o) == FALSE && WSAGetLastError() == WSA_IO_PENDING);
	CHECK(AcceptEx(as, ls, out, 0, 16 + sizeof(sockaddr_in), 16 + sizeof(sockaddr_in), &got, &o) == FALSE && WSAGetLastError() == WSAEINVAL);

	// On a datagram socket the stream-only calls report "operation not supported"; WSAConnect sets a default peer.
	SOCKET u = socket(AF_INET, SOCK_DGRAM, 0);
	CHECK(u != INVALID_SOCKET);
	CHECK(WSAConnect(u, (sockaddr *)&a, sizeof(a), 0, &b, 0, 0) == 0);
	sockaddr_in pn; int pl = sizeof(pn);
	CHECK(getpeername(u, (sockaddr *)&pn, &pl) == 0 && pn.sin_port == a.sin_port && pn.sin_addr.s_addr == a.sin_addr.s_addr);
	sockaddr_in zz; memset(&zz, 0, sizeof(zz));
	CHECK(WSAConnect(u, (sockaddr *)&zz, sizeof(zz), 0, 0, 0, 0) == 0);                      // dissolve
	CHECK(getpeername(u, (sockaddr *)&pn, &pl) == SOCKET_ERROR && WSAGetLastError() == WSAENOTCONN);
	CHECK(WSAConnect(u, (sockaddr *)&a, sizeof(a), 0, 0, 0, &gq) == SOCKET_ERROR && WSAGetLastError() == WSAEINVAL);
	CHECK(listen(u, 5) == SOCKET_ERROR && WSAGetLastError() == WSAEOPNOTSUPP);
	CHECK(accept(u, 0, 0) == INVALID_SOCKET && WSAGetLastError() == WSAEOPNOTSUPP);
	CHECK(WSASend(u, &b, 1, &n, 0, 0, 0) == SOCKET_ERROR && WSAGetLastError() == WSAENOTCONN);
	CHECK(WSARecv(u, &b, 1, &n, &fl, 0, 0) == SOCKET_ERROR && WSAGetLastError() == WSAENOTCONN);
	CHECK(AcceptEx(u, as, out, 0, 16 + sizeof(sockaddr_in), 16 + sizeof(sockaddr_in), &got, &o) == FALSE && WSAGetLastError() == WSAEOPNOTSUPP);
	CHECK(WSAEventSelect(u, ev, FD_WRITE) == 0 && WaitForSingleObject(ev, 0) == WAIT_OBJECT_0);
	CHECK(WSAEnumNetworkEvents(u, ev, &ne) == 0 && ne.lNetworkEvents == FD_WRITE && ne.iErrorCode[FD_WRITE_BIT] == 0);
	CHECK(WSAEventSelect(u, ev, FD_READ) == SOCKET_ERROR && WSAGetLastError() == WSAEOPNOTSUPP); // documented limit
	closesocket(u);
	CHECK(WSACloseEvent(ev) == TRUE);

	// I/O completion ports: a port exists, associates sockets, never completes anything.
	SetLastError(0);
	HANDLE port = CreateIoCompletionPort(INVALID_HANDLE_VALUE, NULL, 0, 0);
	CHECK(port != NULL);
	CHECK(CreateIoCompletionPort((HANDLE)t, port, 0, 0) == port);
	HANDLE own = CreateIoCompletionPort((HANDLE)as, NULL, 0, 0);
	CHECK(own != NULL && own != port);
	CHECK(CreateIoCompletionPort(INVALID_HANDLE_VALUE, port, 0, 0) == NULL && GetLastError() == ERROR_INVALID_PARAMETER);
	CHECK(CreateIoCompletionPort((HANDLE)(uintptr_t)0x7777, NULL, 0, 0) == NULL && GetLastError() == ERROR_INVALID_HANDLE);
	DWORD bytes = 1; ULONG_PTR key = 1; OVERLAPPED *po = &o;
	CHECK(GetQueuedCompletionStatus(port, &bytes, &key, &po, 0) == FALSE && po == NULL && GetLastError() == WAIT_TIMEOUT);
	DWORD t0 = GetTickCount();
	po = &o;
	CHECK(GetQueuedCompletionStatus(own, &bytes, &key, &po, 50) == FALSE && po == NULL && GetLastError() == WAIT_TIMEOUT);
	CHECK(GetTickCount() - t0 >= 40);
	po = &o;
	CHECK(GetQueuedCompletionStatus(INVALID_HANDLE_VALUE, &bytes, &key, &po, 0) == FALSE && po == NULL && GetLastError() == ERROR_INVALID_HANDLE);
	CHECK(CloseHandle(port) == TRUE && CloseHandle(own) == TRUE);
	closesocket(as);
	closesocket(ls);
	closesocket(ud);
	closesocket(t);
	CHECK(WSACleanup() == 0);
}

// The remote-debug client path. SharedRemoteDebugServer::install (useRemoteDebug=true) ends in
// RemoteDebugServer::open("127.0.0.1", 4444) -> new SharedRemoteDebugServerConnection(server, port)
// -> Connection(a, p, NetworkSetupData()), which takes the TCP branch because useTcp defaults to true.
// Probe is a Connection built exactly the same way, so the callbacks can be observed.
class Probe : public Connection
{
public:
	Probe(std::string const &a, unsigned short p) : Connection(a, p, NetworkSetupData()), opened(0), closed(0), received(0) {}
	virtual void onConnectionClosed() { ++closed; }
	virtual void onConnectionOpened() { ++opened; }
	virtual void onReceive(Archive::ByteStream const &) { ++received; }
	int opened, closed, received;
};

static char const s_cfg[] = "[SharedNetwork]\nuseTcp=true\n";

static void testRemoteDebugConnect()
{
	ConfigFile::install();
	CHECK(ConfigFile::loadFromBuffer(s_cfg, static_cast<int>(strlen(s_cfg))));
	ConfigSharedNetwork::install(0);
	CHECK(ConfigSharedNetwork::getUseTcp());
	NetworkHandler::install();
	TcpClient::install();

	WSASetLastError(0);
	Probe *probe = new Probe("127.0.0.1", 4444);
	// TcpClient.cpp:88-123 as on Windows: the stream socket exists, WSAConnect with &s_gqos fails WSAEINVAL so no
	// attempt starts, the socket stays unbound (getsockname WSAEINVAL is the last call), FD_CONNECT never comes.
	CHECK(WSAGetLastError() == WSAEINVAL);
	CHECK(probe->getTcpClient() != 0);
	SharedRemoteDebugServerConnection *rd = new SharedRemoteDebugServerConnection("127.0.0.1", 4444);
	CHECK(rd->getTcpClient() != 0);
	for (int i = 0; i < 50; ++i)
	{
		NetworkHandler::update();                     // Connection::update -> TcpClient::update -> queryConnect
		NetworkHandler::dispatch();
		TcpClient::flushPendingWrites();
	}
	CHECK(probe->opened == 0 && probe->closed == 0 && probe->received == 0);
	// Remote-debug sends queue in the never-connected TcpClient (TcpClient::send/flush, as natively).
	probe->send(Archive::ByteStream(reinterpret_cast<unsigned char const *>("ping"), 4), true);
	NetworkHandler::update();
	CHECK(probe->opened == 0 && probe->closed == 0);

	// The listening side SharedRemoteDebugServer::install creates (Service -> TcpServer, TcpServer.cpp:24-44):
	// bound, listening, one AcceptEx pending that never completes; update() finds no completion.
	TcpServer *server = new TcpServer(0, "127.0.0.1", 0);
	CHECK(server->getBindPort() >= 49152);
	for (int i = 0; i < 10; ++i)
		server->update();
	CHECK(server->accept() == 0);
	delete server;
	delete rd;
	delete probe;
	NetworkHandler::update();
	TcpClient::remove();
	NetworkHandler::remove();
	printf("remote debug connect (TCP 127.0.0.1:4444): WSAConnect lpGQOS -> WSAEINVAL as on Windows; 50 network frames, never opened, never closed; TcpServer listening, no accept; no crash\n");
}

int main()
{
	testEntryPoints();
	testRemoteDebugConnect();
	printf("tcp_test: %d checks, %d failures\n", s_checks, s_failures);
	return s_failures ? 1 : 0;
}
