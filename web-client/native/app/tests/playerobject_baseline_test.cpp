// playerobject_baseline_test: PlayerObject ('PLAY') baselines/deltas on wasm64.
// The loading screen waits for Game::getPlayerObject(); this checks that every PLAY package the server sends can be
// unpacked to the last byte by the wasm64 (LP64) archive codecs, as it is on native x64 Windows (LLP64).
//
// Mirror: one Archive::AutoDeltaByteStream per PLAY package, holding the same member types in the same order as
// ClientObject + IntangibleObject + PlayerObject register them (clientGame/src/shared/object/*.cpp constructors).
// The Callback/Owner template variants are wire-identical to the plain AutoDelta types used here.
//   1. Round trip: populated mirror -> pack -> unpack into a fresh mirror (all bytes consumed) -> pack again (same bytes).
//   2. Width: an AutoDeltaVariable<unsigned long> (ClientObject::m_authServerProcessId) packs like a uint32 (native 4).
//   3. Replay (when present): every PLAY baseline/delta captured from the live server by the dbg-loading debug app.
//      The capture bytes stay in app/online (never synced to the fork); this file only includes them if the private
//      fixture exists on this machine (PLAY_FIXTURE overrides the path).
// R3-LINK: ${SWG_PORT_ROOT}/build/current64/sharedGame.a ${SWG_PORT_ROOT}/build/current64/sharedObject.a ${SWG_PORT_ROOT}/build/current64/localizationArchive.a ${SWG_PORT_ROOT}/build/current64/localization.a ${SWG_PORT_ROOT}/build/current64/unicodeArchive.a ${SWG_PORT_ROOT}/build/current64/unicode.a ${SWG_PORT_ROOT}/build/current64/sharedMath.a ${SWG_PORT_ROOT}/build/current64/sharedMessageDispatch.a ${SWG_PORT_ROOT}/build/current64/sharedUtility.a -sERROR_ON_UNDEFINED_SYMBOLS=0 -Wl,--unresolved-symbols=ignore-all
#include "sharedFoundation/FirstSharedFoundation.h"
#include "Archive/AutoDeltaByteStream.h"
#include "archive/AutoDeltaMap.h"
#include "archive/AutoDeltaPackedMap.h"
#include "archive/AutoDeltaSet.h"
#include "archive/AutoDeltaVector.h"
#include "localizationArchive/StringIdArchive.h"
#include "sharedFoundation/BitArray.h"
#include "sharedFoundation/NetworkIdArchive.h"
#include "sharedGame/CraftingDataArchive.h"
#include "sharedGame/MatchMakingId.h"
#include "sharedGame/PlayerQuestData.h"
#include "sharedGame/Waypoint.h"
#include "sharedObject/CachedNetworkIdArchive.h"
#include "unicodeArchive/UnicodeArchive.h"
#include "StringId.h"
#include "Unicode.h"
#include "UnicodeUtils.h"
#include <cstdio>
#include <cstring>
#include <string>
#include <utility>
#include <vector>

#ifndef PLAY_FIXTURE
#define PLAY_FIXTURE "${SWG_PORT_ROOT}/app/online/dbg-loading/fixtures/play-captures.inc"
#endif

using namespace Archive;

namespace
{
	struct PlayPackages
	{
		// pkg 1 BASELINES_CLIENT_SERVER: ClientObject
		AutoDeltaByteStream p1;
		AutoDeltaVariable<int> bankBalance, cashBalance;
		// pkg 3 BASELINES_SHARED: ClientObject, IntangibleObject, PlayerObject
		AutoDeltaByteStream p3;
		AutoDeltaVariable<float> complexity; AutoDeltaVariable<StringId> nameStringId; AutoDeltaVariable<Unicode::String> objectName;
		AutoDeltaVariable<int> volume, count;
		AutoDeltaVariable<MatchMakingId> mmCharacter, mmPersonal; AutoDeltaVariable<std::string> skillTitle;
		AutoDeltaVariable<int> bornDate; AutoDeltaVariable<uint32> playedTime; AutoDeltaVariable<int> roleIconChoice;
		AutoDeltaVariable<std::string> skillTemplate; AutoDeltaVariable<int32> currentGcwPoints, currentPvpKills;
		AutoDeltaVariable<int64> lifetimeGcwPoints; AutoDeltaVariable<int32> lifetimePvpKills;
		AutoDeltaVariable<BitArray> collections, collections2; AutoDeltaVariable<bool> showBackpack, showHelmet;
		// pkg 6 BASELINES_SHARED_NP
		AutoDeltaByteStream p6;
		AutoDeltaVariable<unsigned long> authServerProcessId; AutoDeltaVariable<StringId> descriptionStringId;
		AutoDeltaVariable<int8> privledgedTitle; AutoDeltaVariable<int> currentGcwRank; AutoDeltaVariable<float> currentGcwRankProgress;
		AutoDeltaVariable<int> maxGcwImperialRank, maxGcwRebelRank; AutoDeltaVariable<int32> gcwRatingCalcTime;
		AutoDeltaVariable<std::string> citizenshipCity; AutoDeltaVariable<int8> citizenshipType;
		AutoDeltaVariable<std::pair<std::string, std::pair<bool, bool> > > cityGcwDefender, guildGcwDefender;
		AutoDeltaVariable<NetworkId> squelchedById; AutoDeltaVariable<std::string> squelchedByName;
		AutoDeltaVariable<int32> squelchExpire, environmentFlags; AutoDeltaVariable<std::string> defaultAttackOverride;
		// pkg 8 BASELINES_FIRST_PARENT_CLIENT_SERVER
		AutoDeltaByteStream p8;
		AutoDeltaMap<std::string, int> experiencePoints; AutoDeltaMap<NetworkId, Waypoint> waypoints;
		AutoDeltaVariable<int> forcePower, maxForcePower; AutoDeltaVariable<BitArray> completedQuests, activeQuests;
		AutoDeltaVariable<uint32> currentQuest; AutoDeltaPackedMap<uint32, PlayerQuestData> quests; AutoDeltaVariable<std::string> workingSkill;
		// pkg 9 BASELINES_FIRST_PARENT_CLIENT_SERVER_NP
		AutoDeltaByteStream p9;
		AutoDeltaVariable<int> craftingLevel; AutoDeltaVariable<Crafting::CraftingStage> craftingStage;
		AutoDeltaVariable<CachedNetworkId> craftingStation; AutoDeltaMap<std::pair<uint32, uint32>, int> draftSchematics;
		AutoDeltaVariable<NetworkId> bioLink; AutoDeltaVariable<int> experimentPoints, expModified;
		AutoDeltaVector<std::string> friendList, ignoreList; AutoDeltaVariable<int> spokenLanguage;
		AutoDeltaVariable<int> food, maxFood, drink, maxDrink, meds, maxMeds;
		AutoDeltaMap<NetworkId, Waypoint> groupWaypoints; AutoDeltaSet<NetworkId> hateList;
		AutoDeltaVariable<int32> killMeter; AutoDeltaVariable<int> lotsSpam; AutoDeltaVariable<NetworkId> petId;
		AutoDeltaVector<std::string> petCommandList, petToggledCommands; AutoDeltaVariable<BitArray> guildRank, citizenRank;
		AutoDeltaVariable<int8> galacticReserveDeposit; AutoDeltaVariable<int64> pgcRatingCount, pgcRatingTotal;
		AutoDeltaVariable<int> pgcLastRatingTime, jediState;

		PlayPackages()
		{
			p1.addVariable(bankBalance); p1.addVariable(cashBalance);
			AutoDeltaVariableBase *const s3[] = {&complexity, &nameStringId, &objectName, &volume, &count, &mmCharacter, &mmPersonal, &skillTitle,
				&bornDate, &playedTime, &roleIconChoice, &skillTemplate, &currentGcwPoints, &currentPvpKills, &lifetimeGcwPoints,
				&lifetimePvpKills, &collections, &collections2, &showBackpack, &showHelmet};
			for (size_t i = 0; i < sizeof(s3) / sizeof(*s3); ++i) p3.addVariable(*s3[i]);
			AutoDeltaVariableBase *const s6[] = {&authServerProcessId, &descriptionStringId, &privledgedTitle, &currentGcwRank,
				&currentGcwRankProgress, &maxGcwImperialRank, &maxGcwRebelRank, &gcwRatingCalcTime, &citizenshipCity, &citizenshipType,
				&cityGcwDefender, &guildGcwDefender, &squelchedById, &squelchedByName, &squelchExpire, &environmentFlags, &defaultAttackOverride};
			for (size_t i = 0; i < sizeof(s6) / sizeof(*s6); ++i) p6.addVariable(*s6[i]);
			AutoDeltaVariableBase *const s8[] = {&experiencePoints, &waypoints, &forcePower, &maxForcePower, &completedQuests, &activeQuests,
				&currentQuest, &quests, &workingSkill};
			for (size_t i = 0; i < sizeof(s8) / sizeof(*s8); ++i) p8.addVariable(*s8[i]);
			AutoDeltaVariableBase *const s9[] = {&craftingLevel, &craftingStage, &craftingStation, &draftSchematics, &bioLink, &experimentPoints,
				&expModified, &friendList, &ignoreList, &spokenLanguage, &food, &maxFood, &drink, &maxDrink, &meds, &maxMeds, &groupWaypoints,
				&hateList, &killMeter, &lotsSpam, &petId, &petCommandList, &petToggledCommands, &guildRank, &citizenRank,
				&galacticReserveDeposit, &pgcRatingCount, &pgcRatingTotal, &pgcLastRatingTime, &jediState};
			for (size_t i = 0; i < sizeof(s9) / sizeof(*s9); ++i) p9.addVariable(*s9[i]);
		}

		AutoDeltaByteStream *package(int id)
		{
			switch (id) { case 1: return &p1; case 3: return &p3; case 6: return &p6; case 8: return &p8; case 9: return &p9; default: return 0; }
		}

		void populate()
		{
			bankBalance = 1234; cashBalance = -5;
			complexity = 1.5f; nameStringId = StringId("species", "human"); objectName = Unicode::narrowToWide("Test Name"); volume = 1; count = 7;
			std::vector<int> ints; ints.push_back(0x11); ints.push_back(-1); MatchMakingId mm; mm.setBits(ints); mmCharacter = mm; mmPersonal = mm;
			skillTitle = "title"; bornDate = 4000; playedTime = 0xFFFFFFF0u; roleIconChoice = 3; skillTemplate = "tmpl";
			currentGcwPoints = -2; currentPvpKills = 9; lifetimeGcwPoints = int64(0x123456789ALL); lifetimePvpKills = 11;
			BitArray b; b.setBit(0); b.setBit(77); collections = b; collections2 = b; showBackpack = false; showHelmet = true;
			authServerProcessId = 0xA1B2C3D4ul; descriptionStringId = StringId("t", "d"); privledgedTitle = int8(-3); currentGcwRank = 4;
			currentGcwRankProgress = 0.25f; maxGcwImperialRank = 5; maxGcwRebelRank = 6; gcwRatingCalcTime = 77;
			citizenshipCity = "city"; citizenshipType = 2; cityGcwDefender = std::make_pair(std::string("r"), std::make_pair(true, false));
			guildGcwDefender = cityGcwDefender.get(); squelchedById = NetworkId(NetworkId::NetworkIdType(0x1122334455667788LL));
			squelchedByName = "sq"; squelchExpire = -1; environmentFlags = 0x40; defaultAttackOverride = "atk";
			experiencePoints.set("combat", 10); experiencePoints.set("crafting", 20);
			forcePower = 1; maxForcePower = 2; completedQuests = b; activeQuests = b; currentQuest = 0x80000001u;
			quests.set(42u, PlayerQuestData()); workingSkill = "ws";
			craftingLevel = 1; craftingStage = Crafting::CraftingStage(0); craftingStation = CachedNetworkId(NetworkId(NetworkId::NetworkIdType(99)));
			draftSchematics.set(std::make_pair(1u, 0xFFFFFFFFu), 3); bioLink = NetworkId(NetworkId::NetworkIdType(5));
			experimentPoints = 4; expModified = 1; friendList.push_back("friend"); ignoreList.push_back("ignore"); spokenLanguage = 1;
			food = 1; maxFood = 2; drink = 3; maxDrink = 4; meds = 5; maxMeds = 6; hateList.insert(NetworkId(NetworkId::NetworkIdType(12)));
			killMeter = 3; lotsSpam = 0; petId = NetworkId(NetworkId::NetworkIdType(13)); petCommandList.push_back("follow");
			petToggledCommands.push_back("stay"); guildRank = b; citizenRank = b; galacticReserveDeposit = 1;
			pgcRatingCount = int64(-7); pgcRatingTotal = int64(0x7FFFFFFFFFFFLL); pgcLastRatingTime = 100; jediState = 0;
		}
	};

	int s_fail = 0, s_checks = 0;
	void check(bool ok, char const *what, int a = 0, int b = 0)
	{
		++s_checks;
		if (!ok) { ++s_fail; printf("FAIL %s (%d vs %d)\n", what, a, b); }
	}

	std::string packed(AutoDeltaByteStream &s)
	{
		ByteStream out; s.pack(out);
		return std::string(reinterpret_cast<char const *>(out.getBuffer()), out.getSize());
	}

	// unpack (baseline) or unpackDeltas (delta) of bytes into package id of a fresh mirror; returns bytes left, -1 on throw
	int consume(char kind, int pkg, unsigned char const *bytes, unsigned int size, std::string *repacked)
	{
		PlayPackages m; AutoDeltaByteStream *const s = m.package(pkg);
		if (!s) return -2;
		ByteStream in(bytes, size); ReadIterator ri = in.begin();
		try { if (kind == 'D') s->unpackDeltas(ri); else s->unpack(ri); }
		catch (...) { return -1; }
		if (repacked) *repacked = packed(*s);
		return static_cast<int>(ri.getSize());
	}

#if __has_include(PLAY_FIXTURE)
#define HAVE_PLAY_FIXTURE 1
	// struct PlayCapture { char kind; int pkg; unsigned int size; unsigned char const *bytes; }; s_playCaptures[], s_playCaptureCount
	struct PlayCapture { char kind; int pkg; unsigned int size; unsigned char const *bytes; };
#include PLAY_FIXTURE
#endif
}

int main()
{
	// 1. round trip of every package
	PlayPackages a; a.populate();
	int const ids[] = {1, 3, 6, 8, 9};
	for (int i = 0; i < 5; ++i)
	{
		std::string const first = packed(*a.package(ids[i]));
		std::string again;
		int const left = consume('B', ids[i], reinterpret_cast<unsigned char const *>(first.data()), static_cast<unsigned int>(first.size()), &again);
		char what[64]; snprintf(what, sizeof what, "round trip pkg %d consumed", ids[i]); check(left == 0, what, left, 0);
		snprintf(what, sizeof what, "round trip pkg %d repack identical", ids[i]); check(again == first, what, int(again.size()), int(first.size()));
		printf("pkg %d: %u bytes, left %d\n", ids[i], unsigned(first.size()), left);
	}

	// 2. unsigned long (m_authServerProcessId) is 4 bytes on the wire, as native LLP64
	{
		AutoDeltaByteStream l, u; AutoDeltaVariable<unsigned long> lv(0xA1B2C3D4ul); AutoDeltaVariable<uint32> uv(0xA1B2C3D4u);
		l.addVariable(lv); u.addVariable(uv);
		std::string const lp = packed(l), up = packed(u);
		check(lp == up, "unsigned long packs like uint32", int(lp.size()), int(up.size()));
	}

	// 3. replay of the private captures
#ifdef HAVE_PLAY_FIXTURE
	int replayed = 0, incomplete = 0, identical = 0, skipped = 0;
	for (int i = 0; i < s_playCaptureCount; ++i)
	{
		PlayCapture const &c = s_playCaptures[i];
		std::string again;
		int const left = consume(c.kind, c.pkg, c.bytes, c.size, &again);
		if (left == -2) { ++skipped; continue; }
		++replayed;
		if (c.kind == 'B' && again.size() == c.size && memcmp(again.data(), c.bytes, c.size) == 0) ++identical;
		if (left != 0) { ++incomplete; printf("capture %d: %c pkg %d size %u left %d%s\n", i, c.kind, c.pkg, c.size, left, left == -1 ? " (threw)" : ""); }
		char what[64]; snprintf(what, sizeof what, "capture %d %c pkg %d consumed", i, c.kind, c.pkg); check(left == 0, what, left, 0);
	}
	printf("replay: %d captures, %d replayed, %d skipped (pkg without mirror), %d incomplete, %d baselines repack byte-identical\n",
		s_playCaptureCount, replayed, skipped, incomplete, identical);
#else
	printf("replay: no private fixture on this machine (round trip and width checks only)\n");
#endif

	printf("playerobject_baseline_test: %s (%d checks, %d failed)\n", s_fail ? "FAIL" : "PASS", s_checks, s_fail);
	return s_fail ? 1 : 0;
}
