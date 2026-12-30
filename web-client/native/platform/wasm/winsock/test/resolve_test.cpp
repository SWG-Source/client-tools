// resolve_test.cpp: gethostbyname of a host name (loginServerAddress / a cluster address
// given as a name) resolves through the page's gateway resolver hook SWG_UDP_RESOLVE and blocks for the answer, as
// the Windows resolver does. Red (before): any name that is not dotted IPv4/"localhost" fails WSAHOST_NOT_FOUND at
// once, so UdpManager::EstablishConnection returns NULL. Literals and localhost never reach the hook.
// NET-01 (shim half): sendto reaches the destinations the page's relay allows (SWG_UDP_ALLOW, mirrored from the
// relay's server allow-list) besides loopback/RFC 1918; anything else still fails WSAENETUNREACH (no open proxy).
#include <winsock.h>
#include <emscripten/emscripten.h>
#include <stdio.h>
#include <string.h>

static int s_checks, s_failures;
#define CHECK(c) do { ++s_checks; if (!(c)) { ++s_failures; printf("FAIL %s:%d: %s (WSAGetLastError=%d)\n", __FILE__, __LINE__, #c, WSAGetLastError()); } } while (0)

static int js(const char *code) { return MAIN_THREAD_EM_ASM_INT({ return eval(UTF8ToString($0)) | 0; }, code); }

static bool resolvesTo(const char *name, const char *ip)
{
	hostent const *const h = gethostbyname(name);
	if (!h || h->h_addrtype != AF_INET || h->h_length != 4 || !h->h_addr_list[0] || h->h_addr_list[1])
		return false;
	return *reinterpret_cast<const unsigned *>(h->h_addr_list[0]) == inet_addr(ip);
}

int main()
{
	WSADATA d; CHECK(WSAStartup(MAKEWORD(2, 2), &d) == 0);
	CHECK(resolvesTo("login.example.test", "10.0.0.5"));
	CHECK(resolvesTo("list.example.test", "192.168.1.20"));
	CHECK(js("Module.swgResolveCalls.length") == 2);
	// UdpLibrary.cpp / Address.cpp: literals and localhost never ask the resolver
	CHECK(resolvesTo("127.0.0.1", "127.0.0.1"));
	CHECK(resolvesTo("localhost", "127.0.0.1"));
	CHECK(js("Module.swgResolveCalls.length") == 2);
	// unknown names, garbage answers, a throwing or rejecting resolver: WSAHOST_NOT_FOUND
	const char *const bad[] = { "nowhere.example.test", "bad.example.test", "big.example.test", "throw.example.test", "reject.example.test" };
	for (size_t i = 0; i < sizeof(bad) / sizeof(bad[0]); ++i)
	{
		WSASetLastError(0);
		CHECK(gethostbyname(bad[i]) == 0 && WSAGetLastError() == WSAHOST_NOT_FOUND);
	}
	// NET-01: the mirrored allow-list
	SOCKET const u = socket(AF_INET, SOCK_DGRAM, 0);
	CHECK(u != INVALID_SOCKET);
	const char *const allowed[] = { "203.0.113.7", "198.51.100.1", "198.51.100.254", "10.1.2.3", "127.0.0.1" };
	const char *const refused[] = { "203.0.113.8", "198.51.101.1", "8.8.8.8", "1.2.3.4" };
	for (size_t i = 0; i < sizeof(allowed) / sizeof(allowed[0]); ++i)
	{
		sockaddr_in a; memset(&a, 0, sizeof(a)); a.sin_family = AF_INET; a.sin_addr.s_addr = inet_addr(allowed[i]); a.sin_port = htons(44453);
		CHECK(sendto(u, "x", 1, 0, reinterpret_cast<const sockaddr *>(&a), sizeof(a)) == 1);
	}
	for (size_t i = 0; i < sizeof(refused) / sizeof(refused[0]); ++i)
	{
		sockaddr_in a; memset(&a, 0, sizeof(a)); a.sin_family = AF_INET; a.sin_addr.s_addr = inet_addr(refused[i]); a.sin_port = htons(44453);
		WSASetLastError(0);
		CHECK(sendto(u, "x", 1, 0, reinterpret_cast<const sockaddr *>(&a), sizeof(a)) == SOCKET_ERROR && WSAGetLastError() == WSAENETUNREACH);
	}
	CHECK(closesocket(u) == 0);

	// no resolver hook on the page: fails at once, as before
	js("delete Module.SWG_UDP_RESOLVE");
	WSASetLastError(0);
	double const t0 = emscripten_get_now();
	CHECK(gethostbyname("login.example.test") == 0 && WSAGetLastError() == WSAHOST_NOT_FOUND);
	CHECK(emscripten_get_now() - t0 < 1000.0);
	WSACleanup();
	printf("resolve_test: %d checks, %d failures\n", s_checks, s_failures);
	return s_failures ? 1 : 0;
}
