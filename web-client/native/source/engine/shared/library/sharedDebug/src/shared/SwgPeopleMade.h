// ======================================================================
// SwgPeopleMade.h  (browser client only)
//
// Counts only: what it costs to make the people a server announces, while the page records (SwgPerf::on).
// Read by swg_people_made_stats().  A person's clothes and weapon come inside his own messages and are in his time.
// ======================================================================
#ifndef INCLUDED_SwgPeopleMade_H
#define INCLUDED_SwgPeopleMade_H

#include "SwgPerfParts.h"

namespace SwgPeopleMade
{
	enum Number
	{
		People,         // creatures made
		MostPeople,     // in one picture
		Ms,             // for making them: the create message and the end of the baselines
		MostMs,         // in one picture
		FileMs,         // of Ms: the game thread inside TreeFile::open() and TreeFile::exists()
		Templates,      // object templates asked for meanwhile, the ones they are derived from included
		TemplatesHeld,  // of these already in memory
		Pictures,       // in which somebody was made
		PicturesOver4,  // with more than 4 ms
		PicturesOver16, // with more than 16 ms
		NumberCount
	};

	extern __thread bool handling;   // the game thread handles a message that may make a person

	// One message.  Nothing is booked unless it turns out to be about a person.
	struct Message
	{
		bool const live;
		explicit Message(int picture) : live(__builtin_expect(SwgPerf::on, 0) && !handling) { if (__builtin_expect(live, 0)) begin(picture); }
		~Message() { if (__builtin_expect(live, 0)) end(); }
		void isPerson(int made);
	private:
		void begin(int picture);
		void end();
		Message(Message const &);
		Message &operator=(Message const &);
	};

	// The time for a file.
	struct File
	{
		bool const live;
		File() : live(__builtin_expect(handling, 0) && beginFile()) {}
		~File() { if (__builtin_expect(live, 0)) endFile(); }
	private:
		static bool beginFile();
		static void endFile();
		File(File const &);
		File &operator=(File const &);
	};

	void askedForTemplate(bool held);
}

#endif
