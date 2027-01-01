//
// GameNetwork.cpp
// jrandall 8 September 2000
//
// copyright 2000, verant interactive, inc.
//

//-----------------------------------------------------------------------

#include "clientGame/FirstClientGame.h"
#include "clientGame/GameNetwork.h"

#include "clientGame/ClientController.h"
#include "clientGame/ClientObject.h"
#include "clientGame/ClientWorld.h"
#include "clientGame/ConfigClientGame.h"
#include "clientGame/ConnectionServerConnection.h"
#include "clientGame/Game.h"
#include "clientGame/GroundScene.h"
#include "clientGame/LoginConnection.h"
#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#include <emscripten/heap.h>
#include "MessageCost.h"
#include "MessageReadAhead.h"
#endif
#include "clientGame/ObjectAttributeManager.h"
#include "clientGame/ResourceTypeManager.h"
#include "clientGame/TaskConnection.h"
#include "clientUserInterface/CuiActionManager.h"
#include "clientUserInterface/CuiActions.h"
#include "clientUserInterface/CuiLoadingManager.h"
#include "clientUserInterface/CuiLoginManager.h"
#include "clientUserInterface/CuiLoginManagerAvatarInfo.h"
#include "clientUserInterface/CuiPreferences.h"
#include "clientUserInterface/CuiStringIds.h"
#include "sharedDebug/InstallTimer.h"
#include "sharedFile/TreeFile.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/CrashReportInformation.h"
#include "sharedFoundation/GameControllerMessage.h"
#include "sharedFoundation/NetworkIdArchive.h"
#include "sharedMathArchive/VectorArchive.h"
#include "sharedMessageDispatch/Receiver.h"
#include "sharedMessageDispatch/Transceiver.h"
#include "sharedNetwork/NetworkSetupData.h"
#include "sharedNetworkMessages/ClientCentralMessages.h"
#include "sharedNetworkMessages/ClientLoginMessages.h"
#include "sharedNetworkMessages/CommandChannelMessages.h"
#include "sharedNetworkMessages/ConsoleChannelMessages.h"
#include "sharedNetworkMessages/GenericValueTypeMessage.h"
#include "sharedNetworkMessages/PlayCutSceneMessage.h"
#include "sharedNetworkMessages/ErrorMessage.h"
#include "sharedNetworkMessages/ObjectChannelMessages.h"
#include "sharedNetworkMessages/ParametersMessage.h"
#include "sharedObject/AppearanceTemplateList.h"
#include "sharedObject/NetworkIdManager.h"
#include "sharedObject/Object.h"
#include "sharedRemoteDebugServer/SharedRemoteDebugServer.h"
#include "sharedUtility/FileName.h"

#include <vector>

//----------------------------------------------------------------------
// The login token opens the player's account. When it is no longer needed it is overwritten, and with it every copy that the
// buffers of the network have left in freed memory. It is never written, logged or shown.

namespace LoginTokenNamespace
{
	bool s_wasInWorld = false;

	void overwrite (void * const memory, size_t const size)
	{
		volatile unsigned char * const p = static_cast<unsigned char *> (memory);
		for (size_t i = 0; i < size; ++i)
			p[i] = 0;
	}

#ifdef __EMSCRIPTEN__
	unsigned char const cs_turn = 0x5a;

	// Other threads go on working meanwhile. Reading does not disturb them. Wiping is done by compare and swap, eight bytes at a
	// time and only while the token still stands there: if a thread has taken the place for itself in between, its data stay.
	void wipeIfStill (unsigned char * const here, unsigned char const * const turned, int const length)
	{
		size_t const begin = reinterpret_cast<size_t> (here), end = begin + static_cast<size_t> (length);
		for (size_t word = begin & ~static_cast<size_t> (7); word < end; word += 8)
		{
			uint64_t * const place = reinterpret_cast<uint64_t *> (word);
			uint64_t old = __atomic_load_n (place, __ATOMIC_SEQ_CST);
			for (int tries = 0; tries < 4; ++tries)
			{
				uint64_t mask = 0;
				bool still = true;
				for (size_t b = 0; b < 8; ++b)
					if (word + b >= begin && word + b < end)
					{
						still = still && static_cast<unsigned char> (static_cast<unsigned char> (old >> (8 * b)) ^ cs_turn) == turned[word + b - begin];
						mask |= static_cast<uint64_t> (0xff) << (8 * b);
					}
				if (!still || __atomic_compare_exchange_n (place, &old, old & ~mask, false, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST))
					break;
			}
		}
	}

	// Freed memory may have been taken again right up to what is left of a copy, and a byte of the new owner can be the same as
	// the token's by chance. So these many bytes at both ends of whatever matches are always left alone.
	int const cs_margin = 8;

	// A copy is what still has these many bytes of the token in a row, from any part of it: the start of a buffer is often in use
	// again while its end still stands. A token has 56 or 72 bytes.
	int const cs_run = 24;

	// A short token, or one of few different bytes, stands in other data by chance: it must not be searched for. And eight bytes 0
	// in a row could not be wiped, they would be found again and again.
	bool canBeSearched (std::vector<unsigned char> const & turned)
	{
		if (turned.size () < 32 || turned.size () > 256)
			return false;
		bool seen[256] = { false };
		int different = 0, zeros = 0, most = 0;
		for (size_t i = 0; i < turned.size (); ++i)
		{
			if (!seen[turned[i]])
				++different;
			seen[turned[i]] = true;
			zeros = turned[i] == cs_turn ? zeros + 1 : 0;
			if (zeros > most)
				most = zeros;
		}
		return different >= 8 && most < 8;
	}

	// Once through the whole memory. Such a run always covers the eight bytes at an address that can be divided by 16, so one
	// look at every 16 bytes is enough: are these eight bytes in the token? A table of 65536 bits says "no" at once nearly always.
	uint64_t eightBytes (unsigned char const * const from)
	{
		uint64_t result;
		memcpy (&result, from, sizeof (result));
		return result;
	}

	unsigned int bitOf (uint64_t const eight)
	{
		return static_cast<unsigned int> ((eight * 0x9e3779b97f4a7c15ull) >> 48);
	}

	int wipeCopies (unsigned char const * const turned, int const length)
	{
		uint64_t const turn = 0x0101010101010101ull * cs_turn;
		std::vector<unsigned char> table (65536 / 8);
		for (int i = 0; i + 8 <= length; ++i)
		{
			unsigned int const bit = bitOf (eightBytes (turned + i));
			table[bit >> 3] |= static_cast<unsigned char> (1 << (bit & 7));
		}
		unsigned char const * const bits = &table[0];

		int found = 0;
		unsigned char * const end = reinterpret_cast<unsigned char *> (emscripten_get_heap_size ());
		for (unsigned char * at = reinterpret_cast<unsigned char *> (1024); at + 16 <= end; at += 16)
		{
			uint64_t const eight = *reinterpret_cast<uint64_t const volatile *> (at) ^ turn;
			unsigned int const bit = bitOf (eight);
			if (!(bits[bit >> 3] & (1 << (bit & 7))))
				continue;

			for (int i = 0; i + 8 <= length; ++i)
			{
				if (eightBytes (turned + i) != eight)
					continue;
				int first = i, last = i; // of the token, last not included
				while (first > 0 && static_cast<unsigned char> (at[first - 1 - i] ^ cs_turn) == turned[first - 1])
					--first;
				while (last < length && at + (last - i) < end && static_cast<unsigned char> (at[last - i] ^ cs_turn) == turned[last])
					++last;
				if (last - first < cs_run)
					continue;
				wipeIfStill (at + (first + cs_margin - i), &turned[first + cs_margin], last - first - 2 * cs_margin);
				++found;
				break;
			}
		}
		overwrite (&table[0], table.size ()); // with it and the first eight bytes the token could be worked out again
		return found;
	}
#endif

	// frees the token
	void wipe (unsigned char * & token, uint16 & length)
	{
#ifdef __EMSCRIPTEN__
		//-- kept turned round, or the search would find its own copy
		std::vector<unsigned char> turned (token, token + (token ? length : 0));
		for (size_t i = 0; i < turned.size (); ++i)
			turned[i] ^= cs_turn;
#endif
		if (token)
			overwrite (token, length);
		delete[] token;
		token  = 0;
		length = 0;

#ifdef __EMSCRIPTEN__
		if (turned.empty ())
			return;
		if (!canBeSearched (turned))
		{
			overwrite (&turned[0], turned.size ());
			printf ("Login token wiped in its own place only, copies not searched for: too short, too long or too plain\n");
			return;
		}

		//-- until nothing is found any more
		double const begun = emscripten_get_now ();
		int found = 0, left = 0;
		for (int rounds = 0; rounds < 4; ++rounds)
		{
			left = wipeCopies (&turned[0], static_cast<int> (turned.size ()));
			if (left == 0)
				break;
			found += left;
		}
		overwrite (&turned[0], turned.size ());
		printf ("Login token wiped: found %d, left %d, %.0f ms for %d MB\n", found, left, emscripten_get_now () - begun, static_cast<int> (emscripten_get_heap_size () >> 20));
#endif
	}

	// takes over a new token. It can be the same as the old one, have parts of it, or stand in memory that the search wipes: it is
	// copied first, and turned round while the old one is searched for
	void replace (unsigned char * & token, uint16 & length, unsigned char const * const other, size_t const size)
	{
		std::vector<unsigned char> fresh (other, other + size);
		for (size_t i = 0; i < size; ++i)
			fresh[i] ^= 0xa5;
		wipe (token, length);
		length = static_cast<uint16> (size);
		token  = new unsigned char[size];
		for (size_t i = 0; i < size; ++i)
			token[i] = fresh[i] ^ 0xa5;
		if (size)
			overwrite (&fresh[0], size);
	}
}

//----------------------------------------------------------------------

namespace
{
	namespace Transceivers
	{
		MessageDispatch::Transceiver<const GameNetwork::Messages::LoginServerConnectionChanged::Payload &, GameNetwork::Messages::LoginServerConnectionChanged >
			loginServerConnectionChanged;

		MessageDispatch::Transceiver<const GameNetwork::Messages::ConnectionServerConnectionChanged::Payload &, GameNetwork::Messages::ConnectionServerConnectionChanged >
			connectionServerConnectionChanged;
	}

	GameNetwork * s_instance = 0;

	char ms_clusterName[128];
	char ms_userName[128];

	// client Epoch time = server Epoch time + s_serverEpochTimeDifference
	int s_serverEpochTimeDifference = 0;

	// std::map<planetName, std::map<gcwScoreCategory, std::pair<std::pair<regionCenterX, regionCenterZ>, regionRadius> > >
	std::map<std::string, std::map<std::string, std::pair<std::pair<float, float>, float> > > s_gcwScoreCategoryRegions;

	// std::map<gcwScoreGroup, std::map<gcwScoreCategory, % contribution> >
	// % contribution is expressed as a value out of 1,000,000,000
	std::map<std::string, std::map<std::string, int> > s_gcwScoreCategoryGroups;
}

//----------------------------------------------------------------------

class GameNetwork::Listener :
public MessageDispatch::Receiver
{
public:
	Listener ();
	void receiveMessage(const MessageDispatch::Emitter & source, const MessageDispatch::MessageBase & message);
};

//----------------------------------------------------------------------

GameNetwork::Listener::Listener () :
MessageDispatch::Receiver ()
{
	connectToMessage("LoginConnectionOpened");
	connectToMessage("LoginConnectionClosed");
	connectToMessage("ConnectionServerConnectionOpened");
	connectToMessage("ConnectionServerConnectionClosed");
	connectToMessage("LoginClientToken");
	connectToMessage("SetSessionKey");
	connectToMessage("LoginIncorrectClientId");
	connectToMessage("GameConnectionClosed");
	connectToMessage("CmdStartScene");
	connectToMessage("PlayCutSceneMessage");
	connectToMessage("ObjControllerMessage");
	connectToMessage("ErrorMessage");
	connectToMessage("ParametersMessage");
	connectToMessage("ServerNowEpochTime");
	connectToMessage("CollectionServerFirstListResponse");
	connectToMessage("CharacterChangedUnlocked");
	connectToMessage("CharacterChangedNormal");
	connectToMessage("CharacterNameChanged");
	connectToMessage("GcwRegionsRsp");
	connectToMessage("GcwGroupsRsp");
	connectToMessage("OpenExamineWindow");
}

//-----------------------------------------------------------------------

void GameNetwork::Listener::receiveMessage(const MessageDispatch::Emitter & , const MessageDispatch::MessageBase & message)
{
	NOT_NULL (s_instance);
	if(message.isType("LoginConnectionOpened"))
	{
		DEBUG_REPORT_LOG(true, ("Connection with Login Server established\n"));
		Transceivers::loginServerConnectionChanged.emitMessage (true);
	}
	else if(message.isType("LoginConnectionClosed"))
	{
		s_instance->receiveLoginServerClosed ();
	}
	else if(message.isType("ConnectionServerConnectionOpened"))
	{
		s_instance->receiveConnectionServerConnectionOpened ();
	}
	else if(message.isType("ConnectionServerConnectionClosed"))
	{
		s_instance->receiveConnectionServerConnectionClosed ();
	}
	else if(message.isType("LoginClientToken"))
	{
		Archive::ReadIterator ri = NON_NULL (safe_cast<const GameNetworkMessage *>(&message))->getByteStream().begin();
		const LoginClientToken t(ri);
		s_instance->receiveLoginClientToken (t);
	}
	else if(message.isType("SetSessionKey"))
	{
		Archive::ReadIterator ri = NON_NULL (safe_cast<const GameNetworkMessage *>(&message))->getByteStream().begin();
		const GenericValueTypeMessage<std::string> m(ri);
		CuiLoginManager::setOverrideSessionIdKey(m.getValue());
	}
	else if(message.isType("LoginIncorrectClientId"))
	{
		Archive::ReadIterator ri = NON_NULL (safe_cast<const GameNetworkMessage *>(&message))->getByteStream().begin();
		const LoginIncorrectClientId msg(ri);
		DEBUG_REPORT_LOG(true,("Client / server network version mismatch, client: %s server: %s\n", (GameNetworkMessage::NetworkVersionId).c_str(), msg.getServerId().c_str()));
		s_instance->disconnectLoginServer ();
	}
	else if(message.isType("CmdStartScene"))
	{
		Archive::ReadIterator ri = NON_NULL (safe_cast<const GameNetworkMessage *>(&message))->getByteStream().begin();
		const CmdStartScene s(ri);
		setServerEpochTimeDifference(static_cast<time_t>(s.getServerEpoch()));
		s_instance->receiveCmdStartScene (s);
	}
	else if(message.isType("PlayCutSceneMessage"))
	{
		Archive::ReadIterator ri = NON_NULL (safe_cast<const GameNetworkMessage *>(&message))->getByteStream().begin();
		const PlayCutSceneMessage s(ri);
		const std::string &cutScene = s.getCutSceneName();
		Game::playCutScene(cutScene.c_str(), true);
	}
	else if(message.isType("ObjControllerMessage"))
	{
		Archive::ReadIterator ri = NON_NULL (safe_cast<const GameNetworkMessage *>(&message))->getByteStream().begin();
		ObjControllerMessage c(ri);

		s_instance->receiveObjControllerMessage (c);
	}

	else if (message.isType("ErrorMessage"))
	{
		Archive::ReadIterator ri = NON_NULL (safe_cast<const GameNetworkMessage *>(&message))->getByteStream().begin();
		const ErrorMessage e(ri);
		FATAL(e.getFatal(), ("Server Forced Fatal: %s : %s", e.getErrorName().c_str(), e.getDescription().c_str()));
		DEBUG_REPORT_LOG(true,("%s: %s\n", e.getErrorName().c_str(), e.getDescription().c_str()));
	}
	else if (message.isType("ParametersMessage"))
	{
		Archive::ReadIterator ri = NON_NULL (safe_cast<const GameNetworkMessage *>(&message))->getByteStream().begin();
		const ParametersMessage msg(ri);

		s_instance->receiveParametersMessage (msg);
	}
	else if (message.isType("ServerNowEpochTime"))
	{
		Archive::ReadIterator ri = NON_NULL (safe_cast<const GameNetworkMessage *>(&message))->getByteStream().begin();
		const GenericValueTypeMessage<int32> serverNowEpochTime(ri);

		setServerEpochTimeDifference(static_cast<time_t>(serverNowEpochTime.getValue()));
	}
	else if (message.isType("CollectionServerFirstListResponse"))
	{
		Archive::ReadIterator ri = NON_NULL (safe_cast<const GameNetworkMessage *>(&message))->getByteStream().begin();
		const GenericValueTypeMessage<std::pair<std::string, std::set<std::pair<std::pair<int32, std::string>, std::pair<NetworkId, Unicode::String> > > > > collectionServerFirst(ri);
		Game::responseCollectionServerFirstList(collectionServerFirst.getValue().first, collectionServerFirst.getValue().second);
	}
	else if (message.isType("CharacterChangedUnlocked"))
	{
		Archive::ReadIterator ri = NON_NULL (safe_cast<const GameNetworkMessage *>(&message))->getByteStream().begin();
		GenericValueTypeMessage<std::pair<std::string, NetworkId> > const characterChangedUnlocked(ri);
		CuiLoginManager::characterChangedUnlocked(characterChangedUnlocked.getValue().first, characterChangedUnlocked.getValue().second);
	}
	else if (message.isType("CharacterChangedNormal"))
	{
		Archive::ReadIterator ri = NON_NULL (safe_cast<const GameNetworkMessage *>(&message))->getByteStream().begin();
		GenericValueTypeMessage<std::pair<std::string, NetworkId> > const characterChangedNormal(ri);
		CuiLoginManager::characterChangedNormal(characterChangedNormal.getValue().first, characterChangedNormal.getValue().second);
	}
	else if (message.isType("CharacterNameChanged"))
	{
		Archive::ReadIterator ri = NON_NULL (safe_cast<const GameNetworkMessage *>(&message))->getByteStream().begin();
		GenericValueTypeMessage<std::pair<std::pair<std::string, NetworkId>, Unicode::String> > const characterNameChanged(ri);
		CuiLoginManager::characterNameChanged(characterNameChanged.getValue().first.first, characterNameChanged.getValue().first.second, characterNameChanged.getValue().second);
	}
	else if (message.isType("GcwRegionsRsp"))
	{
		Archive::ReadIterator ri = NON_NULL (safe_cast<const GameNetworkMessage *>(&message))->getByteStream().begin();
		GenericValueTypeMessage<std::map<std::string, std::map<std::string, std::pair<std::pair<float, float>, float> > > > const gcwRegionsRsp(ri);
		s_gcwScoreCategoryRegions = gcwRegionsRsp.getValue();
	}
	else if (message.isType("GcwGroupsRsp"))
	{
		Archive::ReadIterator ri = NON_NULL (safe_cast<const GameNetworkMessage *>(&message))->getByteStream().begin();
		GenericValueTypeMessage<std::map<std::string, std::map<std::string, int> > > const gcwGroupsRsp(ri);
		s_gcwScoreCategoryGroups = gcwGroupsRsp.getValue();
	}
	else if (message.isType("OpenExamineWindow"))
	{
		Archive::ReadIterator ri = NON_NULL (safe_cast<const GameNetworkMessage *>(&message))->getByteStream().begin();
		GenericValueTypeMessage<NetworkId> const openExamineWindowMsg(ri);
		CuiActionManager::performAction(CuiActions::examine, Unicode::narrowToWide(openExamineWindowMsg.getValue().getValueString()));
	}
}

//-----------------------------------------------------------------------

GameNetwork::GameNetwork     () :
m_listener                   (new Listener),
m_connectionServer           (0),
m_loginServer                (0),
m_loginToken                 (0),
m_userName                   (ConfigClientGame::getLoginClientID()),
m_userPassword               (ConfigClientGame::getLoginClientPassword()),
m_userIpAddress              (),
m_centralServerName          (),
m_pendingCentralServerName   (),
m_guid						 (),
m_loginTokenLength           (0),
m_userPort                   (0),
m_acceptSceneCommand         (false),
m_stationId                  (static_cast<StationId>(ConfigFile::getKeyInt("Station", "stationId", 0))),
m_taskConnection             (0),
m_weatherUpdateInterval      (0),
m_entertainerCaptchaPercent  (40)
{
	uint16 taskConnectionPort = ConfigClientGame::getTaskConnectionPort();
	if(taskConnectionPort)
	{
		std::string taskConnectionAddress = ConfigClientGame::getTaskConnectionAddress();
		if(taskConnectionAddress.length())
		{
			m_taskConnection = new TaskConnection(taskConnectionAddress, taskConnectionPort);
		}
	}

	SharedRemoteDebugServer::install();
	strcpy(ms_clusterName, "Cluster: unknown\n");
	CrashReportInformation::addDynamicText(ms_clusterName);

	snprintf(ms_userName, sizeof(ms_userName), "User: %d unknown\n", static_cast<int>(m_stationId));
	ms_userName[sizeof(ms_userName)-1] = '\0';
	if (!ConfigClientGame::getAnonymousCrashReports ())
		CrashReportInformation::addDynamicText(ms_userName);

	CrashReportInformation::addStaticText("Contact: %s\n", ConfigClientGame::getAllowCustomerContact() ? "1" : "0");
}

//-----------------------------------------------------------------------

GameNetwork::~GameNetwork()
{
	CrashReportInformation::removeDynamicText(ms_clusterName);
	if (!ConfigClientGame::getAnonymousCrashReports ())
		CrashReportInformation::removeDynamicText(ms_userName);

	delete m_taskConnection;

	delete m_listener;
	m_listener = 0;

	LoginTokenNamespace::wipe (m_loginToken, m_loginTokenLength);
	if (!m_userPassword.empty ())
		LoginTokenNamespace::overwrite (&m_userPassword[0], m_userPassword.size ());

	delete m_connectionServer;
	m_connectionServer = 0;

	if (m_loginServer)
	{
		m_loginServer->disconnect ();
		m_loginServer = 0;
	}

	SharedRemoteDebugServer::remove();
}

//-----------------------------------------------------------------------

void GameNetwork::addObject(Object * object)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	DEBUG_FATAL(object->getObjectType() == 0, ("bad object type from network!\n"));
	ClientWorld::queueObject(object);
}

//-----------------------------------------------------------------------

void GameNetwork::connectConnectionServer(const std::string & address, const unsigned short port, const std::string & name)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	disconnectConnectionServer();
	NetworkSetupData setupData;
	setupData.useTcp = false;
	s_instance->m_connectionServer = new ConnectionServerConnection(address, port, setupData);
	s_instance->m_pendingCentralServerName = name;
}

//-----------------------------------------------------------------------

void GameNetwork::connectLoginServer(const std::string & address, const unsigned short port)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	disconnectLoginServer();
	NetworkSetupData setupData;
	setupData.useTcp = false;
	s_instance->m_loginServer = new LoginConnection(address, port, setupData);
}

//-----------------------------------------------------------------------

void GameNetwork::disconnectConnectionServer()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));

	if (s_instance->m_connectionServer)
	{
		s_instance->m_connectionServer->disconnect();
		s_instance->m_connectionServer = 0;
		Transceivers::connectionServerConnectionChanged.emitMessage (true);
	}
}

//-----------------------------------------------------------------------

void GameNetwork::disconnectLoginServer()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	if (s_instance->m_loginServer)
	{
		s_instance->m_loginServer->disconnect ();
		s_instance->m_loginServer = 0;
	}
}

//-----------------------------------------------------------------------

Object * GameNetwork::findObject(NetworkId id)
{
	return NetworkIdManager::getObjectById(id);
}

//-----------------------------------------------------------------------

void GameNetwork::removeObject(Object * object)
{
	object->removeFromWorld();
}

//-----------------------------------------------------------------------

void GameNetwork::send(const GameNetworkMessage & outboundMessage, bool reliable)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	if(s_instance->m_connectionServer)
	{
		static Archive::ByteStream out;
		out.clear();
		outboundMessage.pack(out);
		s_instance->m_connectionServer->send(out, reliable);
	}
	else
		WARNING (!Game::getSinglePlayer (), ("GameNetwork::send attempt to send message [%s] with no connection server connection.", outboundMessage.getCmdName ().c_str ()));
}

//----------------------------------------------------------------------

void GameNetwork::sendToLoginServer       (const GameNetworkMessage & outboundMessage, bool reliable)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	if (s_instance->m_loginServer)
	{
		static Archive::ByteStream out;
		out.clear();
		outboundMessage.pack(out);
		s_instance->m_loginServer->send(out, reliable);
	}
}

//-----------------------------------------------------------------------

void GameNetwork::setSceneChannel()
{
	if (s_instance->m_connectionServer)
	{
		const CmdSceneReady	s;
		GameNetwork::send(s, true);

		GenericValueTypeMessage<int> const msg1("SetCombatSpamFilter", CuiPreferences::getCombatSpamFilter());
		GameNetwork::send(msg1, true);

		GenericValueTypeMessage<int> const msg2("SetCombatSpamRangeFilter", CuiPreferences::getCombatSpamRangeFilter());
		GameNetwork::send(msg2, true);

		GenericValueTypeMessage<int> const msg3("SetFurnitureRotationDegree", CuiPreferences::getFurnitureRotationDegree());
		GameNetwork::send(msg3, true);

		if (s_gcwScoreCategoryRegions.empty())
		{
			GameNetworkMessage const msg4("GcwRegionsReq");
			GameNetwork::send(msg4, true);
		}

		CuiActionManager::performAction("sendSavedPlayerInterestsToServer", Unicode::String());		

		updateServerWithJediSlotInfo();
	}
}

//-----------------------------------------------------------------------

void GameNetwork::setUserName (const std::string & newUserName)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	s_instance->m_userName = newUserName;
}

//-------------------------------------------------------------------

void GameNetwork::setUserPassword (const std::string & newUserPassword)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	forgetUserPassword ();
	s_instance->m_userPassword = newUserPassword;
}

//-------------------------------------------------------------------

void GameNetwork::forgetUserPassword ()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	std::string & password = s_instance->m_userPassword;
	if (!password.empty ())
		LoginTokenNamespace::overwrite (&password[0], password.size ());
	password.clear ();
}

//-------------------------------------------------------------------

void GameNetwork::forgetLoginToken ()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	LoginTokenNamespace::wipe (s_instance->m_loginToken, s_instance->m_loginTokenLength);
}

//-------------------------------------------------------------------

void GameNetwork::setUserGuid(const std::string& newUserGuid)
{
	s_instance->m_guid = newUserGuid;
}

//-----------------------------------------------------------------------

void GameNetwork::startScene(const std::string & sceneName, const NetworkId & objectId, const std::string & templateName, const Vector & startPosition, const float startYaw, const float timeInSeconds, bool disableSnapshot)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
#ifdef __EMSCRIPTEN__
	// The accepted scene command knows the arrival point before the old scene closes.
	// Copy the borrowed name on the page thread. Only the loading UI can show the art.
	MAIN_THREAD_EM_ASM({
		var notify = Module['SWG_LOADING_ART'];
		if (notify) notify('destination', UTF8ToString(Number($0)), $1, $2);
	}, sceneName.c_str(), double(startPosition.x), double(startPosition.z));
#endif
	//First destroy the old scene if need be.
	{
		GroundScene * const gs = dynamic_cast<GroundScene*> (Game::getScene ());
		if (gs != 0)
		{
#ifdef __EMSCRIPTEN__
			if (ConfigFile::getKeyBool ("ClientGame", "loadingScreenFirst", true))
				CuiLoadingManager::showBeforeSceneEnds (Game::getSceneIdFromTerrainFilename (sceneName.c_str ()));
#endif
			gs->close ();
			delete gs;
			setAcceptSceneCommand(true);
		}
	}

	//@todo we ONLY support ground scenes now so let all messages regardless of type go through
	Game::setScene(
		false,
		sceneName.c_str(), 
		objectId, 
		templateName.c_str(), 
		startPosition, 
		startYaw, 
		timeInSeconds, 
		disableSnapshot
	);
}

//-----------------------------------------------------------------------

void GameNetwork::update(void)
{
	if (!s_instance)
		return;

	NetworkHandler::update();
#ifdef __EMSCRIPTEN__
	int const waiting = NetworkHandler::getInputQueueLength();
	double const begun = MessageCost::isEnabled() ? emscripten_get_now() : 0.0;
#endif
	NetworkHandler::dispatch();
#ifdef __EMSCRIPTEN__
	int const left = NetworkHandler::getInputQueueLength();
	if (MessageCost::isEnabled())
		MessageCost::endTurn(begun, waiting, left);
	if (left == 0)
		MessageReadAhead::caughtUp();
#endif
	if(s_instance->m_connectionServer)
	{
		s_instance->m_connectionServer->updateRates();
		s_instance->m_connectionServer->updateLagStats();
	}
	NetworkHandler::clearBytesThisFrame();

	//-- Signed out, or the connection is lost: whoever goes on from here signs in again and gets a new token. An ordinary change of
	//-- planet keeps its connection, and before the first world the token is still needed.
	if (s_instance->m_connectionServer)
		LoginTokenNamespace::s_wasInWorld = LoginTokenNamespace::s_wasInWorld || Game::getScene ();
	else if (LoginTokenNamespace::s_wasInWorld && !s_instance->m_loginServer)
	{
		LoginTokenNamespace::s_wasInWorld = false;
		forgetLoginToken ();
	}
}

//----------------------------------------------------------------------

const ConnectionServerConnection* GameNetwork::getConnectionServerConnection()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	return s_instance->m_connectionServer;
}

//-------------------------------------------------------------------

const GameNetworkConnection* GameNetwork::getLoginServerConnection()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	return dynamic_cast<GameNetworkConnection*>(s_instance->m_loginServer);
}

//----------------------------------------------------------------------

uint16 GameNetwork::getServerSyncStampShort()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	if (s_instance->m_connectionServer)
		return s_instance->m_connectionServer->getServerSyncStampShort();
	return 0;
}

//----------------------------------------------------------------------

uint32 GameNetwork::getServerSyncStampLong()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	if (s_instance->m_connectionServer)
		return s_instance->m_connectionServer->getServerSyncStampLong();
	return 0;
}

//----------------------------------------------------------------------

int GameNetwork::syncStampShortDeltaTime(uint16 const time1, uint16 const time2)
{
	uint16 const deltaTimeMilliseconds = static_cast<uint16>(time2-time1);

	if (deltaTimeMilliseconds > 0x7fff)
		return static_cast<int>(0xffff - deltaTimeMilliseconds);
	else
		return static_cast<int>(deltaTimeMilliseconds);
}


//----------------------------------------------------------------------

int GameNetwork::syncStampLongDeltaTime(uint32 const time1, uint32 const time2)
{
	uint32 const deltaTimeMilliseconds = time2-time1;

	if (deltaTimeMilliseconds > 0x7fffffff)
		return static_cast<int>(0xffffffff - deltaTimeMilliseconds);
	else
		return static_cast<int>(deltaTimeMilliseconds);
}

//----------------------------------------------------------------------

float GameNetwork::computeDeltaTimeInSeconds(uint32 const syncStampLong)
{
	return static_cast<float>(syncStampLongDeltaTime(getServerSyncStampLong(), syncStampLong)) / 1000.f;
}

//----------------------------------------------------------------------

void GameNetwork::setAcceptSceneCommand   (bool b)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	s_instance->m_acceptSceneCommand = b;
}

//----------------------------------------------------------------------

void GameNetwork::receiveConnectionServerConnectionOpened ()
{
	m_centralServerName = m_pendingCentralServerName;
	snprintf(ms_clusterName, sizeof(ms_clusterName), "Cluster: %s\n", m_centralServerName.c_str());
	m_pendingCentralServerName.clear ();
	ResourceTypeManager::reset    ();
	ObjectAttributeManager::reset ();
	DEBUG_REPORT_LOG(true, ("Connection with the User Server established\n"));
	Transceivers::connectionServerConnectionChanged.emitMessage (true);
}

//----------------------------------------------------------------------

void GameNetwork::receiveLoginClientToken (const LoginClientToken & t)
{
	LoginTokenNamespace::replace (m_loginToken, m_loginTokenLength, t.getToken (), t.getTokenSize ());
	m_stationId        = static_cast<StationId>(t.getStationId());
	setUserName         (t.getUsername ());

	snprintf(ms_userName, sizeof(ms_userName), "User: %d %s\n", static_cast<int>(m_stationId), t.getUsername().c_str());
	ms_userName[sizeof(ms_userName)-1] = '\0';
}

//----------------------------------------------------------------------

void GameNetwork::receiveCmdStartScene (const CmdStartScene &s)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	if (m_acceptSceneCommand)
	{
		//@todo for now we only support ground scenes.
		startScene(s.getSceneName(), s.getObjectId(), s.getTemplateName(), s.getStartPosition(), s.getStartYaw(), static_cast<float> (s.getTimeSeconds()), s.getDisableWorldSnapshot());
	}
	else
		WARNING (true, ("Discarding CmdStartScene message because we don't want to enter a scene right now."));
}

//----------------------------------------------------------------------

void GameNetwork::receiveObjControllerMessage (ObjControllerMessage & c)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	bool  appended = false;

	Object * const object = NetworkIdManager::getObjectById(c.getNetworkId());
	if(object)
	{
		if(object->asClientObject() && (! object->asClientObject()->getController()))
		{
			object->asClientObject()->createDefaultController();
			object->scheduleForAlter();
		}

		// get the controller
		NetworkController * const networkController = dynamic_cast<NetworkController *>(object->getController());
		if(networkController)
		{
			//	This is a valid controller, message is either allocated or 0.
			//	Append it to the controller's message queue so that it may be
			//	processed during alter.

			ClientController * const clientController = dynamic_cast<ClientController*>(networkController);

			if (clientController)
			{
				uint32 flags = c.getFlags();
				flags &= ~(GameControllerMessageFlags::SEND); //Clear the send flag.  We shouldn't broadcast anything we receive from the network.
				flags |= GameControllerMessageFlags::SOURCE_REMOTE_SERVER;

				networkController->appendMessage(c.getMessage(), c.getValue(), c.getData(), flags);
				appended = true;
			}
		}
	}
	if (!appended)
	{
		delete c.getData();
	}
}

//----------------------------------------------------------------------

void GameNetwork::receiveParametersMessage (const ParametersMessage & msg)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	m_weatherUpdateInterval = msg.getWeatherUpdateInterval();
	m_entertainerCaptchaPercent = msg.getEntertainerCaptchaPercent();
}

//----------------------------------------------------------------------

void GameNetwork::receiveConnectionServerConnectionClosed ()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	m_centralServerName.clear ();
	m_connectionServer = 0;
	DEBUG_REPORT_LOG(true, ("Connection with User server closed\n"));
	Transceivers::connectionServerConnectionChanged.emitMessage (true);
}

//-----------------------------------------------------------------------

void GameNetwork::sendTaskCommand(const ConGenericMessage & command)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	if(s_instance->m_taskConnection)
	{
		s_instance->m_taskConnection->send(command);
	}
}

//----------------------------------------------------------------------

void GameNetwork::receiveLoginServerClosed ()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	DEBUG_REPORT_LOG(true, ("Connection with login server closed\n"));
	m_loginServer = 0;
	Transceivers::loginServerConnectionChanged.emitMessage (false);
}

//----------------------------------------------------------------------

void GameNetwork::install()
{
	InstallTimer const installTimer("GameNetwork::install");

	DEBUG_FATAL(s_instance != 0, ("GameNetwork is already installed"));
	s_instance = new GameNetwork;
	ExitChain::add(remove, "GameNetwork::remove");
#ifdef __EMSCRIPTEN__
	MessageCost::install();
	MessageReadAhead::install();
	NetworkHandler::setQueueObserver(MessageReadAhead::queued);
#endif
}

//---------------------------------------------------------------------


void GameNetwork::remove()
{
	delete s_instance;
}

//----------------------------------------------------------------------

bool GameNetwork::isConnectedToLoginServer ()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	return s_instance->m_loginServer != 0;
}

//----------------------------------------------------------------------

bool GameNetwork::isConnectedToConnectionServer()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	return s_instance->m_connectionServer != 0;
}

//-----------------------------------------------------------------------

const NetworkScene * GameNetwork::getCurrentScene(void)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	return s_instance->m_currentScene;
}

//-----------------------------------------------------------------------

const unsigned char * const GameNetwork::getLoginToken(void)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	return s_instance->m_loginToken;
}

//-----------------------------------------------------------------------

const uint16 GameNetwork::getLoginTokenLength(void)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	return s_instance->m_loginTokenLength;
}

//-----------------------------------------------------------------------

const std::string & GameNetwork::getUserName (void)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	return s_instance->m_userName;
}

//-------------------------------------------------------------------

const std::string & GameNetwork::getUserPassword (void)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	return s_instance->m_userPassword;
}

//-------------------------------------------------------------------

const std::string& GameNetwork::getUserGuid(void)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	return s_instance->m_guid;
}

//-------------------------------------------------------------------

const std::string & GameNetwork::getUserIpAddress (void)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	return s_instance->m_userIpAddress;
}

//-------------------------------------------------------------------

uint16 GameNetwork::getUserPort (void)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	return s_instance->m_userPort;
}

//----------------------------------------------------------------------

const std::string & GameNetwork::getCentralServerName    ()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	return s_instance->m_centralServerName;
}

//-------------------------------------------------------------------

StationId const &GameNetwork::getStationId()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	return s_instance->m_stationId;
}

//-------------------------------------------------------------------

int GameNetwork::getServerEpochTimeDifference()
{
	return s_serverEpochTimeDifference;
}

//-------------------------------------------------------------------

void GameNetwork::setServerEpochTimeDifference(time_t serverEpoch)
{
	s_serverEpochTimeDifference = static_cast<int>(::time(NULL) - serverEpoch);
}

//-------------------------------------------------------------------

int GameNetwork::getWeatherUpdateInterval()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	return s_instance->m_weatherUpdateInterval;
}

//-------------------------------------------------------------------

int GameNetwork::getEntertainerCaptchaPercent()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	return s_instance->m_entertainerCaptchaPercent;
}

//-------------------------------------------------------------------

void GameNetwork::updateServerWithJediSlotInfo()
{
	const CuiLoginManagerAvatarInfo * const avatarInfo = CuiLoginManager::findAvatarInfo(CuiLoginManager::getConnectedClusterId(), Game::getPlayerNetworkId());
	bool const playerIsJediSlotCharacter = (avatarInfo && (avatarInfo->characterType == static_cast<int>(EnumerateCharacterId_Chardata::CT_jedi)));

	GenericValueTypeMessage<std::pair<bool, bool> > const msg("SetJediSlotInfo", std::make_pair(CuiLoginManager::hasUnoccupiedJediSlot(), playerIsJediSlotCharacter));
	GameNetwork::send(msg, true);
}

//-------------------------------------------------------------------

std::map<std::string, std::map<std::string, std::pair<std::pair<float, float>, float> > > const & GameNetwork::getGcwScoreCategoryRegions()
{
	return s_gcwScoreCategoryRegions;
}

//-------------------------------------------------------------------

std::map<std::string, std::map<std::string, int> > const & GameNetwork::getGcwScoreCategoryGroups()
{
	return s_gcwScoreCategoryGroups;
}

//-------------------------------------------------------------------

void GameNetwork::beginDeferringConnectionServerMessages()
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	if (s_instance->m_connectionServer)
	{
		s_instance->m_connectionServer->beginDeferringIncomingPackets();
	}
}

//-------------------------------------------------------------------

void GameNetwork::endDeferringConnectionServerMessages(bool emitDeferredPackets)
{
	DEBUG_FATAL(s_instance == 0, ("GameNetwork not installed"));
	if (s_instance->m_connectionServer)
	{
		s_instance->m_connectionServer->endDeferringIncomingPackets(emitDeferredPackets);
	}
}

//-------------------------------------------------------------------
