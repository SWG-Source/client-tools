// relay_test.cpp (shared-libs worker): one datagram round trip through the REAL gateway relay
// (swg-web-client-live lib/udp-relay.js, imported read-only by run_real_relay.mjs) to a node dgram
// echo socket. Checks framing in both directions, the source address, and that the relay's own
// UDP port (opaque to the page) differs from the emulated local port.
#include <winsock.h>
#include <emscripten/emscripten.h>
#include <stdio.h>
#include <string.h>

int main()
{
	int fails = 0;
#define CHECK(c) do { if (!(c)) { ++fails; printf("FAIL line %d: %s (WSAGetLastError=%d)\n", __LINE__, #c, WSAGetLastError()); } } while (0)
	int const echoPort = MAIN_THREAD_EM_ASM_INT({ return Number(process.env.SWG_ECHO_PORT); });
	WSADATA d;
	CHECK(WSAStartup(MAKEWORD(1, 1), &d) == 0);
	SOCKET s = socket(AF_INET, SOCK_DGRAM, 0);
	sockaddr_in to; memset(&to, 0, sizeof(to));
	to.sin_family = AF_INET; to.sin_port = htons(echoPort); to.sin_addr.s_addr = inet_addr("127.0.0.1");
	unsigned char msg[300];
	for (int i = 0; i < 300; ++i) msg[i] = (unsigned char)(i * 13);
	CHECK(sendto(s, (const char *)msg, sizeof(msg), 0, (sockaddr *)&to, sizeof(to)) == 300); // queued until the WebSocket opens
	fd_set r; FD_ZERO(&r); FD_SET(s, &r);
	timeval tv = { 5, 0 };
	CHECK(select(0, &r, 0, 0, &tv) == 1);
	char buf[1024]; sockaddr_in from; int fl = sizeof(from);
	int n = recvfrom(s, buf, sizeof(buf), 0, (sockaddr *)&from, &fl);
	CHECK(n == 303 && memcmp(buf, "re:", 3) == 0 && memcmp(buf + 3, msg, 300) == 0);
	CHECK(from.sin_addr.s_addr == inet_addr("127.0.0.1") && ntohs(from.sin_port) == echoPort);
	sockaddr_in to8 = to; to8.sin_addr.s_addr = inet_addr("8.8.8.8");
	CHECK(sendto(s, "x", 1, 0, (sockaddr *)&to8, sizeof(to8)) == SOCKET_ERROR && WSAGetLastError() == WSAENETUNREACH);
	CHECK(closesocket(s) == 0);
	WSACleanup();
	printf("relay_test: %s\n", fails ? "FAILED" : "ok");
	return fails ? 1 : 0;
}
