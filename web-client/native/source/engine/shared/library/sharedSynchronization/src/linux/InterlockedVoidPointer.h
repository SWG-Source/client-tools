// ======================================================================
// InterlockedVoidPointer.h  (Emscripten platform layer for the WASM port)
// Win32 version uses InterlockedCompareExchange (atomic CAS, returns the
// prior value). SWG Source Linux used a Mutex; this uses the atomic CAS.
// ======================================================================

#ifndef INCLUDED_InterlockedVoidPointer_h
#define INCLUDED_InterlockedVoidPointer_h

class InterlockedVoidPointer
{
public:
	explicit InterlockedVoidPointer(void * initialValue=0);

	void * compareExchange(void * compare, void * exchange); // compare and exchange if same

	operator void * () const { return __atomic_load_n(&value, __ATOMIC_SEQ_CST); }

private:
	InterlockedVoidPointer(const InterlockedVoidPointer &o);
	InterlockedVoidPointer &operator =(const InterlockedVoidPointer &o);

protected:
	void * volatile value;
};

template <class T>
class InterlockedPointer: public InterlockedVoidPointer
{
public:
	explicit InterlockedPointer(T * initialValue): InterlockedVoidPointer(initialValue) {}
	operator T * () const { return static_cast<T *>(static_cast<void *>(*this)); }
};

inline InterlockedVoidPointer::InterlockedVoidPointer(void * initialValue)
: value(initialValue)
{
}

inline void * InterlockedVoidPointer::compareExchange(void * compare, void * exchange)
{
	void * expected = compare;
	__atomic_compare_exchange_n(&value, &expected, exchange, false, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST);
	return expected;
}

#endif
