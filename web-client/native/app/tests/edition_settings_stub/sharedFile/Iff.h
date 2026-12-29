#pragma once
#include "stub.h"
// enough of the settings file: chunks in order, kept in memory by name
struct Chunk { Tag tag; std::vector<char> data; };
struct Saved { std::vector<Chunk> chunks; };
extern std::map<std::string, Saved> g_saved;
class Iff {
	Saved s; size_t at, pos; int forms;
	void put (void const * p, size_t n) { char const * c=(char const*)p; s.chunks.back ().data.insert (s.chunks.back ().data.end (), c, c+n); }
	template<class T> T get () { T v; memcpy (&v, &s.chunks[at].data[pos], sizeof v); pos+=sizeof v; return v; }
public:
	explicit Iff (int=0) : at (0), pos (0), forms (0) {}
	static bool isValid (char const *) { return true; }
	bool open (char const * f, bool) { s=g_saved[f]; at=0; forms=0; return true; }
	Tag getCurrentName () { return forms==0?TAG (O,P,T,N):forms==1?TAG_0003:s.chunks[at].tag; }
	void enterForm (Tag) { ++forms; } void exitForm (Tag, bool=false) { --forms; } void insertForm (Tag) {}
	int getNumberOfBlocksLeft () { return int (s.chunks.size ()-at); }
	void enterChunk (Tag=0) { pos=0; } void exitChunk (Tag) { if (forms>0) ++at; } void exitChunk (bool) { ++at; }
	void formatLocation (char*,int) {}
	void insertChunk (Tag t) { Chunk c; c.tag=t; s.chunks.push_back (c); }
	template<class T> void insertChunkData (T const & v) { put (&v, sizeof v); }
	void insertChunkString (char const * t) { put (t, strlen (t)+1); }
	void insertChunkString (Unicode::String const &) {}
	bool read_bool8 () { return get<int8> ()!=0; } float read_float () { return get<float> (); } int read_int32 () { return get<int> (); }
	char * read_string () { char * r=DuplicateString (&s.chunks[at].data[pos]); pos+=strlen (r)+1; return r; }
	std::string read_stdstring () { char * r=read_string (); std::string t (r); delete [] r; return t; }
	Unicode::String read_unicodeString () { return Unicode::String (); }
	Saved const * getRawData () const { return &s; } int getRawDataSize () const { return 1; }
};
