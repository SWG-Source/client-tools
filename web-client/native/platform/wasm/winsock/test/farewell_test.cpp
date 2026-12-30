// NET-06: the farewell PublishFarewell hands over must be a Terminate the server accepts.
// Native Linux build of the patched UdpLibrary with the browser hook stubbed. The client connects
// (XOR encryption + 2 CRC bytes, like SWG), its farewell is captured, the client's process "dies"
// (silent manager delete, port released), and the farewell is replayed raw from the client's port:
// the server's connection must end with OtherSideTerminated at once.
#include "UdpLibrary.hpp"
#include "UdpHandler.hpp"
#include <arpa/inet.h>
#include <sys/socket.h>
#include <unistd.h>
#include <cstdio>
#include <cstring>
#include <vector>

static std::vector<unsigned char> g_farewell;
static int g_calls = 0, g_withdraw = 0;
extern "C" int swg_winsock_web_farewell(SOCKET, unsigned ipNet, unsigned short portNet, void const *data, int len)
{
	g_calls++;
	if (!len) { g_withdraw++; g_farewell.clear(); return 0; }
	g_farewell.assign((unsigned char const *)data, (unsigned char const *)data + len);
	return 0;
}

static UdpConnection *g_serverCon = NULL;
struct Accept : UdpManagerHandler { void OnConnectRequest(UdpConnection *con) { g_serverCon = con; con->AddRef(); } } g_accept;

static int fails = 0;
#define CHECK(c, m) do { if (!(c)) { printf("FAIL %s\n", m); fails++; } else printf("ok   %s\n", m); } while (0)

int main()
{
	UdpManager::Params sp;
	sp.port = 0;
	sp.crcBytes = 2;
	sp.encryptMethod[0] = UdpManager::cEncryptMethodXor;
	sp.handler = &g_accept;
	sp.noDataTimeout = 0;
	UdpManager *server = new UdpManager(&sp);
	int const serverPort = server->GetLocalPort();

	UdpManager::Params cp;
	cp.port = 0;
	UdpManager *client = new UdpManager(&cp);
	UdpConnection *con = client->EstablishConnection("127.0.0.1", serverPort);
	for (int i = 0; i < 200 && (con->GetStatus() != UdpConnection::cStatusConnected || !g_serverCon); i++)
	{
		server->GiveTime(); client->GiveTime(); usleep(5000);
	}
	CHECK(con->GetStatus() == UdpConnection::cStatusConnected && g_serverCon, "client connected");
	CHECK(g_calls == 1 && g_farewell.size() == 10, "one farewell published on connect (8 B Terminate + 2 CRC)");
	CHECK(g_farewell.size() >= 2 && g_farewell[0] == 0 && g_farewell[1] == 5, "it is a Terminate packet (00 05)");
	unsigned long long const sentBefore = 0;
	(void)sentBefore;

	// The tab dies: the relay still holds the farewell; the client sends nothing, its port is released.
	std::vector<unsigned char> const held = g_farewell;
	int const clientPort = client->GetLocalPort();
	con->SetSilentDisconnect(true);
	con->Release();
	client->Release();
	int const afterDeath = g_calls;
	for (int i = 0; i < 20; i++) { server->GiveTime(); usleep(2000); }
	CHECK(g_serverCon->GetStatus() == UdpConnection::cStatusConnected, "without the farewell the server keeps the connection");

	// The relay sends the farewell from the connection's own port.
	int s = socket(AF_INET, SOCK_DGRAM, 0);
	sockaddr_in me = {}; me.sin_family = AF_INET; me.sin_port = htons(clientPort); me.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
	CHECK(bind(s, (sockaddr *)&me, sizeof(me)) == 0, "bound the client's old port");
	sockaddr_in to = {}; to.sin_family = AF_INET; to.sin_port = htons(serverPort); to.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
	long const sent = sendto(s, held.data(), held.size(), 0, (sockaddr *)&to, sizeof(to)); printf("sent %ld bytes, size %zu\n", sent, held.size());
	for (int i = 0; i < 50 && g_serverCon->GetStatus() != UdpConnection::cStatusDisconnected; i++) { server->GiveTime(); usleep(2000); }
	CHECK(g_serverCon->GetStatus() == UdpConnection::cStatusDisconnected, "the server ends the connection at once");
	CHECK(g_serverCon->GetOtherSideDisconnectReason() == UdpConnection::cDisconnectReasonApplication, "reason: application (like a normal quit)");
	CHECK(g_withdraw == 1 && afterDeath == 2, "the silent local disconnect withdrew it (relay would not send it after a normal end)");

	g_serverCon->Release(); g_serverCon = NULL;
	close(s);
	server->Release();
	printf(fails ? "FAILED %d\n" : "all ok\n", fails);
	return fails ? 1 : 0;
}
