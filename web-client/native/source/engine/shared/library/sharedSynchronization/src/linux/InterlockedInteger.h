// ======================================================================
// InterlockedInteger.h  (Emscripten platform layer for the WASM port)
// Win32 version uses InterlockedExchange/Increment/Decrement (atomic,
// full barrier, lock-free). SWG Source Linux used a pthread mutex and a
// plain read. This uses the same sequentially consistent atomics as Win32.
// ======================================================================

#ifndef INCLUDED_InterlockedInteger_h
#define INCLUDED_InterlockedInteger_h

class InterlockedInteger
{
public:
	explicit InterlockedInteger(int initialValue=0);

	int operator =(int); // returns prior value (exchange)
	int operator ++(); // returns new value
	int operator --(); // returns new value

	operator int() const { return __atomic_load_n(&value, __ATOMIC_SEQ_CST); }

private:
	InterlockedInteger(const InterlockedInteger &o);
	InterlockedInteger &operator =(const InterlockedInteger &o);

	volatile int value;
};

inline InterlockedInteger::InterlockedInteger(int i_value)
: value(i_value)
{
}

inline int InterlockedInteger::operator =(int i_value)
{
	return __atomic_exchange_n(&value, i_value, __ATOMIC_SEQ_CST);
}

inline int InterlockedInteger::operator ++()
{
	return __atomic_add_fetch(&value, 1, __ATOMIC_SEQ_CST);
}

inline int InterlockedInteger::operator --()
{
	return __atomic_sub_fetch(&value, 1, __ATOMIC_SEQ_CST);
}

#endif
