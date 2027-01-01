// live_allow_test.cpp (R2-NET-LIVE): the relay is the one live decision point. Driven by run_live_allow.mjs
// (the real lib/udp-relay.js with a policy the harness changes, plus UDP echo servers on 127.0.0.2/.3).
// Checks, on one socket and without a reload: a login server on one address and a game server on another;
// the relay refuses the game server and the refusal reaches the client as WSAENETUNREACH; approval later;
// revocation; and an address the shim refuses itself is asked about, recorded and opened once approved.
#include <winsock.h>
#include <emscripten/emscripten.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

extern "C" int swg_winsock_debug_verdict(unsigned ip);

static int fails = 0;
#define CHECK(c) do { if (!(c)) { ++fails; printf("FAIL line %d: %s (WSAGetLastError=%d)\n", __LINE__, #c, WSAGetLastError()); } } while (0)

static sockaddr_in addrOf(const char *ip, int port)
{
	sockaddr_in a; memset(&a, 0, sizeof(a));
	a.sin_family = AF_INET; a.sin_port = htons(port); a.sin_addr.s_addr = inet_addr(ip);
	return a;
}

// One datagram in within ms; returns its length (0 on timeout) and the text.
static int receive(SOCKET s, char *buf, int cap, sockaddr_in *from, int ms)
{
	fd_set r; FD_ZERO(&r); FD_SET(s, &r);
	timeval tv = { ms / 1000, (ms % 1000) * 1000 };
	if (select(0, &r, 0, 0, &tv) != 1)
		return 0;
	int fl = sizeof(*from);
	int const n = recvfrom(s, buf, cap - 1, 0, (sockaddr *)from, &fl);
	if (n < 0)
		return 0;
	buf[n] = 0;
	return n;
}

static bool command(SOCKET s, sockaddr_in const &ctl, const char *cmd, char *reply, int cap)
{
	if (sendto(s, cmd, (int)strlen(cmd), 0, (sockaddr const *)&ctl, sizeof(ctl)) != (int)strlen(cmd))
		return false;
	sockaddr_in from;
	for (int i = 0; i < 20; ++i)
		if (receive(s, reply, cap, &from, 250) && from.sin_addr.s_addr == ctl.sin_addr.s_addr && from.sin_port == ctl.sin_port)
			return true;
	return false;
}

static bool waitVerdict(unsigned ip, int want)
{
	for (int i = 0; i < 300; ++i)
	{
		if (swg_winsock_debug_verdict(ip) == want)
			return true;
		usleep(10000);
	}
	return false;
}

int main()
{
	int const loginPort = MAIN_THREAD_EM_ASM_INT({ return Number(process.env.SWG_LOGIN_PORT); });
	int const gamePort = MAIN_THREAD_EM_ASM_INT({ return Number(process.env.SWG_GAME_PORT); });
	int const ctlPort = MAIN_THREAD_EM_ASM_INT({ return Number(process.env.SWG_CTL_PORT); });
	WSADATA d;
	CHECK(WSAStartup(MAKEWORD(1, 1), &d) == 0);
	SOCKET s = socket(AF_INET, SOCK_DGRAM, 0);
	sockaddr_in const login = addrOf("127.0.0.2", loginPort), game = addrOf("127.0.0.3", gamePort), ctl = addrOf("127.0.0.1", ctlPort);
	sockaddr_in const pub = addrOf("203.0.113.9", 44463);
	char buf[512], reply[512];
	sockaddr_in from;

	// Login server: allowed, answers.
	CHECK(sendto(s, "hello", 5, 0, (sockaddr const *)&login, sizeof(login)) == 5);
	CHECK(receive(s, buf, sizeof(buf), &from, 5000) && strcmp(buf, "L:hello") == 0);

	// The login server names a game server on another address. The shim lets the first datagram go (a private
	// address); the relay refuses it, says so, and from then on sendto fails as it always did.
	CHECK(sendto(s, "one", 3, 0, (sockaddr const *)&game, sizeof(game)) == 3);
	CHECK(waitVerdict(game.sin_addr.s_addr, 2));
	CHECK(sendto(s, "two", 3, 0, (sockaddr const *)&game, sizeof(game)) == SOCKET_ERROR && WSAGetLastError() == WSAENETUNREACH);
	CHECK(command(s, ctl, "blocked", reply, sizeof(reply)) && strstr(reply, "127.0.0.3:") != 0);

	// Approved later, same socket, no reload.
	CHECK(command(s, ctl, "approve 127.0.0.3", reply, sizeof(reply)) && strcmp(reply, "ok") == 0);
	CHECK(waitVerdict(game.sin_addr.s_addr, 1));
	CHECK(sendto(s, "three", 5, 0, (sockaddr const *)&game, sizeof(game)) == 5);
	bool gotGame = false;
	for (int i = 0; i < 4 && !gotGame; ++i)
		gotGame = receive(s, buf, sizeof(buf), &from, 1000) && strcmp(buf, "G:three") == 0 && from.sin_addr.s_addr == game.sin_addr.s_addr;
	CHECK(gotGame);

	// Revoked: the running client hears it and sendto fails again.
	CHECK(command(s, ctl, "revoke 127.0.0.3", reply, sizeof(reply)) && strcmp(reply, "ok") == 0);
	CHECK(waitVerdict(game.sin_addr.s_addr, 2));
	CHECK(sendto(s, "four", 4, 0, (sockaddr const *)&game, sizeof(game)) == SOCKET_ERROR && WSAGetLastError() == WSAENETUNREACH);

	// A public address the shim refuses itself: same error, but the relay is asked (approval bar) and can open it.
	CHECK(sendto(s, "x", 1, 0, (sockaddr const *)&pub, sizeof(pub)) == SOCKET_ERROR && WSAGetLastError() == WSAENETUNREACH);
	CHECK(waitVerdict(pub.sin_addr.s_addr, 2));
	CHECK(command(s, ctl, "blocked", reply, sizeof(reply)) && strstr(reply, "203.0.113.9:44463") != 0);
	CHECK(command(s, ctl, "approve 203.0.113.9", reply, sizeof(reply)) && strcmp(reply, "ok") == 0);
	CHECK(waitVerdict(pub.sin_addr.s_addr, 1));
	CHECK(command(s, ctl, "revoke 203.0.113.9", reply, sizeof(reply)) && strcmp(reply, "ok") == 0);
	CHECK(waitVerdict(pub.sin_addr.s_addr, 2));
	CHECK(sendto(s, "x", 1, 0, (sockaddr const *)&pub, sizeof(pub)) == SOCKET_ERROR && WSAGetLastError() == WSAENETUNREACH);

	CHECK(closesocket(s) == 0);
	WSACleanup();
	printf("live_allow_test: %s\n", fails ? "FAILED" : "ok");
	return fails ? 1 : 0;
}
