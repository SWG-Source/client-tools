#ifndef	_Archive_H
#define	_Archive_H

//---------------------------------------------------------------------

#include "ArchiveCount.h"
#include "ByteStream.h"
#include <cstdint>
#include <string>
#include <map>
#include <deque>
#include <set>

//---------------------------------------------------------------------

namespace Archive {
	
//---------------------------------------------------------------------
	

inline void get(ReadIterator & source, double & target)
{
	source.get(&target, 8);
}

//---------------------------------------------------------------------

inline void get(ReadIterator & source, float & target)
{
	source.get(&target, 4);
}

//---------------------------------------------------------------------

inline void get(ReadIterator & source, unsigned long int & target)
{
#if defined(__wasm64__)
	// wasm64 (LP64): long is 8 bytes here, 4 natively (and on the wire). Read the native 32-bit value and
	// zero-extend it, instead of filling only the low half of the 8-byte variable.
	unsigned int value;
	source.get(&value, 4);
	target = value;
#else
	source.get(&target, 4);
#endif
#line 38
}

//---------------------------------------------------------------------

inline void get(ReadIterator & source, signed long int & target)
{
#if defined(__wasm64__)
	// wasm64 (LP64): read the native 32-bit value and sign-extend it (see above).
	signed int value;
	source.get(&value, 4);
	target = value;
#else
	source.get(&target, 4);
#endif
#line 45
}

//---------------------------------------------------------------------

inline void get(ReadIterator & source, unsigned int & target)
{
	source.get(&target, 4);
}

//---------------------------------------------------------------------

inline void get(ReadIterator & source, signed int & target)
{
	source.get(&target, 4);
}

//---------------------------------------------------------------------

inline void get(ReadIterator & source, unsigned short int & target)
{
	source.get(&target, 2);
}

//---------------------------------------------------------------------

inline void get(ReadIterator & source, signed short int & target)
{
	source.get(&target, 2);
}

//---------------------------------------------------------------------

inline void get(ReadIterator & source, unsigned char & target)
{
	source.get(&target, 1);
}

//---------------------------------------------------------------------

inline void get(ReadIterator & source, signed char & target)
{
	source.get(&target, 1);
}

//---------------------------------------------------------------------

inline void get(ReadIterator & source, std::string & target)
{
	unsigned short len;
	unsigned int size;
	get(source, len);
	if (len < 65535)
		size = len;
	else
		get(source, size);
	if (size > source.getSize())
		throw ReadException("Archive::get(string) - payload exceeds remaining buffer");
	if (size)
		target.assign(reinterpret_cast<const char *>(source.getBuffer()), size);
	else
		target.clear();
	source.advance(size);
}

//---------------------------------------------------------------------

inline void get(ReadIterator & source, bool & target)
{
	source.get(&target, 1);
}

//-----------------------------------------------------------------------

inline void get(ReadIterator & source, ByteStream & target)
{
	unsigned int s;
	get(source, s);
	if (s > source.getSize())
		throw ReadException("Archive::get(ByteStream) - payload exceeds remaining buffer");
	target.put(source.getBuffer(), s);
	source.advance(s);
}

//----------------------------------------------------------------------

template<typename A, typename B> inline void get(ReadIterator & source, std::pair<A,B> & target)
{
	get(source, target.first);
	get(source, target.second);
}

//---------------------------------------------------------------------

template<typename A> inline void get(ReadIterator & source, std::vector<A>& target)
{
	target.clear();
	signed int length = 0;
	source.get(&length, 4);
	A temp;
	for(int i = 0; i < length; ++i)
	{
		get(source, temp);
		target.push_back(temp);
	}
}

//-----------------------------------------------------------------------

template<typename A> inline void get(ReadIterator & source, std::set<A>& target)
{
	target.clear();
	signed int length = 0;
	source.get(&length, 4);
	A temp;
	for(int i = 0; i < length; ++i)
	{
		get(source, temp);
		target.insert(temp);
	}
}

//-----------------------------------------------------------------------

template<typename A> inline void get(ReadIterator & source, std::deque<A>& target)
{
	target.clear();
	signed int length = 0;
	source.get(&length, 4);
	A temp;
	for(int i = 0; i < length; ++i)
	{
		get(source, temp);
		target.push_back(temp);
	}
}

//-----------------------------------------------------------------------

template<typename A> inline void get_ptr(ReadIterator & source, std::vector<const A *>& target)
{
	target.clear();
	signed int length = 0;
	source.get(&length, 4);
//	A temp;
	for(int i = 0; i < length; ++i)
	{
		A * temp = new A;
		get(source, temp);
		target.push_back(temp);
	}
}

//-----------------------------------------------------------------------

template<typename Key, typename Value> inline void get(ReadIterator & source, std::map<Key, Value> & target)
{
	uint32_t numKeys;
	get(source, numKeys);
	uint32_t i;
	for(i = 0; i < numKeys; ++i)
	{
		Key k;
		get(source, k);
		Value v;
		get(source, v);
		target[k] = v;
	}
}

//---------------------------------------------------------------------

template<typename A> inline void get(ReadIterator & source, A * target, int length)
{
	for(int i = 0; i < length; ++i)
	{
		get(source, target[i]);
	}
}

//---------------------------------------------------------------------

inline void put(ByteStream & target, const double & source)
{
	target.put(&source, 8);
}

//---------------------------------------------------------------------

inline void put(ByteStream & target, const float & source)
{
	target.put(&source, 4);
}

//---------------------------------------------------------------------

inline void put(ByteStream & target, const unsigned long int & source)
{
#if defined(__wasm64__)
	// wasm64 (LP64): write the native 32-bit value (the low 4 bytes, as the little-endian copy did, but explicit).
	unsigned int const value = static_cast<unsigned int>(source);
	target.put(&value, 4);
#else
	target.put(&source, 4);
#endif
#line 243
}

//---------------------------------------------------------------------

inline void put(ByteStream & target, const signed long int & source)
{
#if defined(__wasm64__)
	signed int const value = static_cast<signed int>(source);
	target.put(&value, 4);
#else
	target.put(&source, 4);
#endif
#line 250
}

//---------------------------------------------------------------------

inline void put(ByteStream & target, const unsigned int & source)
{
	target.put(&source, 4);
}

//---------------------------------------------------------------------

inline void put(ByteStream & target, const signed int & source)
{
	target.put(&source, 4);
}

//---------------------------------------------------------------------

inline void put(ByteStream & target, const unsigned short int & source)
{
	target.put(&source, 2);
}

//---------------------------------------------------------------------

inline void put(ByteStream & target, const signed short int & source)
{
	target.put(&source, 2);
}

//---------------------------------------------------------------------

inline void put(ByteStream & target, const unsigned char & source)
{
	target.put(&source, 1);
}

//---------------------------------------------------------------------

inline void put(ByteStream & target, const signed char & source)
{
	target.put(&source, 1);
}

//---------------------------------------------------------------------

inline void put(ByteStream & target, const char & source)
{
	target.put(&source, 1);
}

//---------------------------------------------------------------------

inline void put(ByteStream & target, const std::string & source)
{
	unsigned int const size = ArchiveCount::fromSize<unsigned int>(source.size());
	if (size < 65535)
	{
		unsigned short len = static_cast<unsigned short>(size);
		put(target, len);
	}
	else
	{
		unsigned short len = static_cast<unsigned short>(65535);
		put(target, len);
		put(target, size);
	}
	target.put(source.data(), size);
}

//---------------------------------------------------------------------

inline void put(ByteStream & target, const bool & source)
{
	target.put(&source, 1);
}

//---------------------------------------------------------------------

inline void put(ByteStream & target, Archive::ReadIterator & source)
{
	put(target, source.getSize());
	target.put(source.getBuffer(), source.getSize());
	source.advance(source.getSize());
}

//-----------------------------------------------------------------------

inline void put(ByteStream & target, const ByteStream & source)
{
	put(target, source.begin().getSize());
	target.put(source.begin().getBuffer(), source.begin().getSize());
}

//----------------------------------------------------------------------

template<typename A, typename B> inline void put(ByteStream & target, const std::pair<A,B> & source)
{
	put(target, source.first);
	put(target, source.second);
}

//---------------------------------------------------------------------

template<typename A> inline void put(ByteStream & target, const std::vector<A> & source)
{
	signed int length = ArchiveCount::fromSize<signed int>(source.size());
	target.put(&length, 4);
	for(int i = 0; i < length; ++i)
	{
		put(target, source[i]);
	}
}

//-----------------------------------------------------------------------

template<typename A> inline void put(ByteStream & target, const std::set<A> & source)
{
	signed int length = ArchiveCount::fromSize<signed int>(source.size());
	target.put(&length, 4);
	for (typename std::set<A>::const_iterator i = source.begin(); i != source.end(); ++i)
		put(target, *i);
}

//-----------------------------------------------------------------------

template<typename A> inline void put(ByteStream & target, const std::deque<A> & source)
{
	signed int length = ArchiveCount::fromSize<signed int>(source.size());
	target.put(&length, 4);
	for(int i = 0; i < length; ++i)
	{
		put(target, source[i]);
	}
}

//-----------------------------------------------------------------------

template<typename Key, typename Value> inline void put(ByteStream & target, const std::map<Key, Value> & source)
{
	uint32_t numKeys = ArchiveCount::fromSize<uint32_t>(source.size());
	put(target, numKeys);
	for (typename std::map<Key, Value>::const_iterator i = source.begin(); i != source.end(); ++i)
	{
		put(target, i->first);
		put(target, i->second);
	}
}

//---------------------------------------------------------------------

template<typename A> inline void put(ByteStream & target, const A * source, int length)
{
	for(int i = 0; i < length; ++i)
	{
		put(target, source[i]);
	}
}

//---------------------------------------------------------------------

}//namespace Archive

//---------------------------------------------------------------------

#endif	// _Archive_H
