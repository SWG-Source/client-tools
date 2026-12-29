// ======================================================================
//
// MessageCost.cpp
//
// ======================================================================

#include "clientGame/FirstClientGame.h"
#include "MessageCost.h"

#ifdef __EMSCRIPTEN__

#include "sharedFoundation/ConfigFile.h"

#include <emscripten/emscripten.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>

// ======================================================================

namespace MessageCostNamespace
{
	// Fixed tables: a probe on another thread may read them at any time. It can catch a row half written, never a
	// freed one.
	struct Kind
	{
		unsigned int kind;
		unsigned int count;
		double       bytes;
		double       ownMs;        // without messages handled inside it
		double       longestMs;
		char         name[48];
	};
	int const cms_kinds = 512;
	Kind      ms_kinds[cms_kinds];

	struct Long
	{
		double       at;
		double       ms;
		unsigned int kind;
		int          size;
	};
	int const    cms_long = 256;       // the last ones
	double const cms_longMs = 4.0;
	Long         ms_long[cms_long];
	unsigned int ms_longCount;

	int const    cms_depth = 8;
	double       ms_insideMs[cms_depth];   // of finished messages inside each running one
	int          ms_depth;
	double       ms_turns;
	double       ms_turnMs;
	double       ms_longestTurnMs;
	int          ms_mostWaiting;
	double       ms_turnsCutShort;     // left messages for the next turn

	Kind *find(unsigned int kind);
	void  append(char *out, int size, int &length, char const *format, ...);
}

using namespace MessageCostNamespace;

bool MessageCost::ms_enabled = false;

// ======================================================================

Kind *MessageCostNamespace::find(unsigned int const kind)
{
	for (int i = 0; i < cms_kinds; ++i)
	{
		Kind * const row = &ms_kinds[(kind + i) % cms_kinds];
		if (row->count == 0 || row->kind == kind)
			return row;
	}
	return 0;
}

// ----------------------------------------------------------------------
// Text that does not fit is cut. The return value of vsnprintf then differs between the C library and Windows' one.

void MessageCostNamespace::append(char * const out, int const size, int &length, char const * const format, ...)
{
	int const room = size - length;
	if (room <= 1)
		return;

	va_list arguments;
	va_start(arguments, format);
	int const written = vsnprintf(out + length, room, format, arguments);
	va_end(arguments);

	length = written >= 0 && written < room ? length + written : size - 1;
	out[length] = '\0';
}

// ======================================================================

void MessageCost::install()
{
	ms_enabled = ConfigFile::getKeyBool("ClientGame", "messageCost", false);
}

// ----------------------------------------------------------------------

double MessageCost::begin()
{
	if (ms_depth < cms_depth)
		ms_insideMs[ms_depth] = 0.0;
	++ms_depth;
	return emscripten_get_now();
}

// ----------------------------------------------------------------------

void MessageCost::end(double const begun, unsigned int const kind, char const * const name, int const size)
{
	double const now = emscripten_get_now();
	double const whole = now - begun;

	--ms_depth;
	double const own = ms_depth < cms_depth ? whole - ms_insideMs[ms_depth] : whole;
	if (ms_depth > 0 && ms_depth <= cms_depth)
		ms_insideMs[ms_depth - 1] += whole;

	Kind * const row = find(kind);
	if (!row)
		return;
	if (row->count == 0)
	{
		row->kind = kind;
		strncpy(row->name, name ? name : "", sizeof(row->name) - 1);
	}
	++row->count;
	row->bytes += size;
	row->ownMs += own;
	if (own > row->longestMs)
		row->longestMs = own;

	if (own >= cms_longMs)
	{
		Long &entry = ms_long[ms_longCount % cms_long];
		entry.at = now;
		entry.ms = own;
		entry.kind = kind;
		entry.size = size;
		++ms_longCount;
	}
}

// ----------------------------------------------------------------------

void MessageCost::endTurn(double const begun, int const waitingBefore, int const waitingAfter)
{
	double const ms = emscripten_get_now() - begun;
	ms_depth = 0;    // a handler that threw left its level behind
	++ms_turns;
	ms_turnMs += ms;
	if (ms > ms_longestTurnMs)
		ms_longestTurnMs = ms;
	if (waitingBefore > ms_mostWaiting)
		ms_mostWaiting = waitingBefore;
	if (waitingAfter > 0)
		++ms_turnsCutShort;
}

// ======================================================================
/**
 * For probes, any thread. Tab separated lines: one "turns" line, a "kind" line for each kind, a "long" line for each of
 * the last messages that took 4 ms or more. reset empties the tables.
 *
 * @return The length of the text; 0 if switched off.
 */

extern "C" EMSCRIPTEN_KEEPALIVE int swg_message_cost_report(char * const out, int const size, int const reset)
{
	if (!MessageCost::isEnabled() || !out || size <= 0)
		return 0;

	int length = 0;
	out[0] = '\0';
	append(out, size, length, "turns\t%.0f\ttotalMs\t%.3f\tlongestMs\t%.3f\tmostWaiting\t%d\tcutShort\t%.0f\n",
		ms_turns, ms_turnMs, ms_longestTurnMs, ms_mostWaiting, ms_turnsCutShort);

	for (int i = 0; i < cms_kinds; ++i)
		if (ms_kinds[i].count)
			append(out, size, length, "kind\t%08x\t%s\t%u\t%.0f\t%.3f\t%.3f\n",
				ms_kinds[i].kind, ms_kinds[i].name, ms_kinds[i].count, ms_kinds[i].bytes, ms_kinds[i].ownMs, ms_kinds[i].longestMs);

	unsigned int const count = ms_longCount;
	for (unsigned int i = count > static_cast<unsigned int>(cms_long) ? count - cms_long : 0; i < count; ++i)
		append(out, size, length, "long\t%.1f\t%08x\t%d\t%.3f\n",
			ms_long[i % cms_long].at, ms_long[i % cms_long].kind, ms_long[i % cms_long].size, ms_long[i % cms_long].ms);

	if (reset)
	{
		memset(ms_kinds, 0, sizeof(ms_kinds));
		ms_longCount = 0;
		ms_turns = ms_turnMs = ms_longestTurnMs = ms_turnsCutShort = 0.0;
		ms_mostWaiting = 0;
	}
	return length;
}

// ======================================================================

#endif
