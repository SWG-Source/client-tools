// udp_real.cpp (win32 worker, parity/net): the native parity harness's round trip
// (udp_parity_native.cpp: same Params, 40 messages, 30 s budget, Sleep(2) pacing, QPC clock),
// compiled for wasm. Instead of an in-process relay thread, the client connects to an external
// loss relay (run_real.mjs, node dgram) that applies native's rule (one counter over every datagram
// in both directions, drop when counter % n == 0). Every socket is real loopback UDP through the
// gateway's actual relay (swg-web-client-live lib/udp-relay.js over WebSocket).
#include <winsock.h>
#include <windows.h>
#include "UdpLibrary.hpp"
#include <emscripten/emscripten.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <vector>
#include <string>
#ifndef SWG_ROUNDTRIP_MS
#define SWG_ROUNDTRIP_MS 30000
#endif
static int s_checks = 0, s_failures = 0;
#define CHECK(c) do { ++s_checks; if (!(c)) { ++s_failures; printf("FAIL %s:%d: %s (WSAGetLastError=%d)\n", __FILE__, __LINE__, #c, WSAGetLastError()); } } while (0)
static double nowMs()
{
	static LARGE_INTEGER f = {};
	if (!f.QuadPart) QueryPerformanceFrequency(&f);
	LARGE_INTEGER c; QueryPerformanceCounter(&c);
	return 1000.0 * (double)c.QuadPart / (double)f.QuadPart;
}
static int s_lossPort;
static long relayFrames() { return 0; }   // the loss relay (parent process) prints its own frame count
// ---------------------------------------------------------------- the round trip (logic of winsock_test.cpp testRoundTrip)
struct ServerConnHandler : public UdpConnectionHandler
{
	std::vector<std::string> got;
	virtual void OnRoutePacket(UdpConnection *con, const uchar *data, int len)
	{
		got.push_back(std::string(reinterpret_cast<const char *>(data), len));
		con->Send(cUdpChannelReliable1, data, len); // echo
	}
};
struct ServerHandler : public UdpManagerHandler
{
	ServerConnHandler connHandler; UdpConnection *con;
	ServerHandler() : con(0) {}
	virtual void OnConnectRequest(UdpConnection *c) { con = c; c->AddRef(); c->SetHandler(&connHandler); }
};
struct ClientConnHandler : public UdpConnectionHandler
{
	std::vector<std::string> got; int connected;
	ClientConnHandler() : connected(0) {}
	virtual void OnRoutePacket(UdpConnection *, const uchar *data, int len) { got.push_back(std::string(reinterpret_cast<const char *>(data), len)); }
	virtual void OnConnectComplete(UdpConnection *) { ++connected; }
};
static UdpManager::Params clientLikeParams()
{
	UdpManager::Params p;
	p.crcBytes = 2;
	p.incomingBufferSize = 4 * 1024 * 1024;
	p.outgoingBufferSize = 4 * 1024 * 1024;
	p.maxRawPacketSize = 496;
	p.keepAliveDelay = 15000;
	p.noDataTimeout = 46000;
	for (int j = 0; j < UdpManager::cReliableChannelCount; ++j)
	{
		p.reliable[j].fragmentSize = 496;
		p.reliable[j].resendDelayAdjust = 500;
		p.reliable[j].maxInstandingPackets = 400;
		p.reliable[j].maxOutstandingBytes = 200 * 1024;
		p.reliable[j].maxOutstandingPackets = 400;
	}
	return p;
}

static void testRoundTrip(const char *mode, int n)
{
	long const framesBefore = relayFrames();

	ServerHandler serverHandler;
	UdpManager::Params sp = clientLikeParams();
	sp.handler = &serverHandler; sp.maxConnections = 10;
	UdpManager *server = new UdpManager(&sp);
	UdpManager::Params cp = clientLikeParams();
	cp.maxConnections = 1; cp.hashTableSize = 1;
	UdpManager *client = new UdpManager(&cp);
	CHECK(server->GetLocalPort() > 0 && client->GetLocalPort() > 0 && server->GetLocalPort() != client->GetLocalPort());

	ClientConnHandler clientHandler;
	UdpConnection *con = client->EstablishConnection("127.0.0.1", s_lossPort, 0); // via the loss relay (node, real UDP)
	CHECK(con != 0);
	if (!con) return;
	con->SetHandler(&clientHandler);
	double const t0 = nowMs();
	while (con->GetStatus() == UdpConnection::cStatusNegotiating && nowMs() - t0 < 10000)
	{
		client->GiveTime(); server->GiveTime(); Sleep(2);
	}
	CHECK(con->GetStatus() == UdpConnection::cStatusConnected && clientHandler.connected == 1 && serverHandler.con != 0);

	std::vector<std::string> sent;
	for (int i = 0; i < 40; ++i)
	{
		std::string m(1 + (i * 397) % 6000, '\0');
		for (size_t k = 0; k < m.size(); ++k) m[k] = static_cast<char>((i * 31 + k * 7) & 0xff);
		sent.push_back(m);
		CHECK(con->Send(cUdpChannelReliable1, m.data(), static_cast<int>(m.size())));
	}
	double const t1 = nowMs();
	double lastPrint = t1;
	while (clientHandler.got.size() < sent.size() && nowMs() - t1 < SWG_ROUNDTRIP_MS)
	{
		client->GiveTime(); server->GiveTime(); Sleep(2);
		if (nowMs() - lastPrint > 5000)
		{
			lastPrint = nowMs();
			printf("  t=%.0f frames=%ld server=%u client=%u\n", lastPrint - t1, relayFrames() - framesBefore,
				(unsigned)serverHandler.connHandler.got.size(), (unsigned)clientHandler.got.size());
		}
	}
	double const t2 = nowMs();
	CHECK(serverHandler.connHandler.got == sent);
	CHECK(clientHandler.got == sent);
	// JSON line for the comparer, then the wasm test's human line
	printf("{\"side\":\"wasm-real-relay\",\"mode\":\"%s\",\"n\":%d,\"connectMs\":%.0f,\"serverGot\":%u,\"echoed\":%u,\"sent\":%u,\"ms\":%.0f,\"relayFrames\":%ld}\n",
		mode, n, t1 - t0, (unsigned)serverHandler.connHandler.got.size(), (unsigned)clientHandler.got.size(), (unsigned)sent.size(), t2 - t1, relayFrames() - framesBefore);
	printf("round trip [%s %d]: connect %.0f ms, %u/%u echoed in %.0f ms, relay frames %ld\n", mode, n,
		t1 - t0, (unsigned)clientHandler.got.size(), (unsigned)sent.size(), t2 - t1, relayFrames() - framesBefore);
	fflush(stdout);

	con->Disconnect(); con->Release();
	if (serverHandler.con) serverHandler.con->Release();
	client->Release(); server->Release();
	Sleep(50);
}

int main(int argc, char **argv)
{
	s_lossPort = MAIN_THREAD_EM_ASM_INT({ return Number(process.env.SWG_LOSS_PORT); });
	WSADATA d;
	CHECK(WSAStartup(MAKEWORD(1, 1), &d) == 0);
	for (int i = 1; i + 1 < argc; i += 2)
		testRoundTrip(argv[i], atoi(argv[i + 1]));
	WSACleanup();
	printf("udp_real: %d checks, %d failures\n", s_checks, s_failures);
	return s_failures ? 1 : 0;
}
