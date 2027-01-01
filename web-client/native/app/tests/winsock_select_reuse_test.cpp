// winsock_select_reuse_test: select() must not report a socket that was
// closed while it waited and whose handle socket() then reused. swg_ws_select releases s_lock in waitChange();
// it re-looked the handle up by value only, so a replacement socket in the same slot was taken for the original
// (here: the replacement's refused non-blocking connect appeared in exceptfds of the original handle).
// The fixed select treats a changed generation as the closed socket it is: -1, WSAENOTSOCK (what it already
// returned when it re-took the lock before the reuse). Thread B closes, re-creates and connects while thread A
// waits; each round is a race, so the result counts rounds. Exit 0 = pass (no round reports the replacement).
#include <winsock2.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static int checks, fails;
#define CHECK(c) do { ++checks; if (!(c)) { ++fails; printf("FAIL %s:%d %s (WSAGetLastError=%d)\n", __FILE__, __LINE__, #c, WSAGetLastError()); } } while (0)

struct Waiter { SOCKET s; int result; int error; u_int count; SOCKET reported; volatile int started; };

static void *waitExcept(void *p)
{
	Waiter &w = *static_cast<Waiter *>(p);
	fd_set e;
	FD_ZERO(&e);
	FD_SET(w.s, &e);
	w.started = 1;
	timeval tv = {3, 0};   // long enough for the reuse; the old select waits it out on the replacement
	w.result = select(0, 0, 0, &e, &tv);
	w.error = w.result == SOCKET_ERROR ? WSAGetLastError() : 0;
	w.count = e.fd_count;
	w.reported = e.fd_count ? e.fd_array[0] : INVALID_SOCKET;
	return 0;
}

int main()
{
	WSADATA d;
	CHECK(WSAStartup(MAKEWORD(2, 2), &d) == 0);
	int const rounds = 40;
	int reportedReplacement = 0, notSock = 0, other = 0;
	for (int r = 0; r < rounds; ++r)
	{
		SOCKET const s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
		CHECK(s != INVALID_SOCKET);
		Waiter w = {s, 0, 0, 0, INVALID_SOCKET, 0};
		pthread_t t;
		CHECK(pthread_create(&t, 0, waitExcept, &w) == 0);
		while (!w.started) usleep(500);
		usleep(20000);   // A is inside select's wait
		// B: close, reuse the slot, and give the replacement an exceptfds event (refused non-blocking connect)
		CHECK(closesocket(s) == 0);
		SOCKET const s2 = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
		u_long nb = 1;
		ioctlsocket(s2, FIONBIO, &nb);
		sockaddr_in a;
		memset(&a, 0, sizeof a);
		a.sin_family = AF_INET;
		a.sin_port = htons(44453);
		a.sin_addr.s_addr = htonl(0x7f000001);
		WSAConnect(s2, (sockaddr *)&a, sizeof a, 0, 0, 0, 0);
		pthread_join(t, 0);
		if (s2 == s && w.result == 1 && w.count == 1 && w.reported == s)
			++reportedReplacement;
		else if (w.result == SOCKET_ERROR && w.error == WSAENOTSOCK)
			++notSock;
		else
			++other;
		closesocket(s2);
	}
	printf("rounds %d: replacement reported %d, WSAENOTSOCK %d, other %d\n", rounds, reportedReplacement, notSock, other);
	CHECK(reportedReplacement == 0);
	CHECK(other == 0);
	CHECK(notSock == rounds);
	// select on a live socket still works: the replacement's own refused connect is reported for its own handle
	{
		SOCKET const s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
		u_long nb = 1;
		ioctlsocket(s, FIONBIO, &nb);
		sockaddr_in a;
		memset(&a, 0, sizeof a);
		a.sin_family = AF_INET;
		a.sin_port = htons(44453);
		a.sin_addr.s_addr = htonl(0x7f000001);
		CHECK(WSAConnect(s, (sockaddr *)&a, sizeof a, 0, 0, 0, 0) == SOCKET_ERROR && WSAGetLastError() == WSAEWOULDBLOCK);
		fd_set e;
		FD_ZERO(&e);
		FD_SET(s, &e);
		timeval tv = {1, 0};
		CHECK(select(0, 0, 0, &e, &tv) == 1 && e.fd_count == 1 && e.fd_array[0] == s);
		closesocket(s);
	}
	WSACleanup();
	printf("winsock_select_reuse_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
