// wchar_test.cpp (shared-libs worker): the native /Zc:wchar_t- layout under flags.sh WCHARFLAGS.
#include "Unicode.h"
#include "UnicodeUtils.h"
#include <string>
#include <wchar.h>
#include <stdio.h>
#include <string.h>

template <class A, class B> struct Same { enum { value = 0 }; };
template <class A> struct Same<A, A> { enum { value = 1 }; };

// Compile-time: the native types.
static_assert(sizeof(wchar_t) == 2, "wchar_t is 16-bit");
static_assert(Same<wchar_t, unsigned short>::value, "wchar_t is a typedef of unsigned short");
static_assert(Same<decltype(L"abc"), const unsigned short (&)[4]>::value, "L\"abc\" is const unsigned short[4]");
static_assert(Same<decltype(L'a'), unsigned short>::value, "L'a' is unsigned short");
static_assert(Same<wint_t, unsigned short>::value, "wint_t is unsigned short (MSVC CRT)");
static_assert(Same<Unicode::String, std::basic_string<unsigned short> >::value, "Unicode::String is basic_string<unsigned short>");
static_assert(Same<Unicode::String, std::wstring>::value, "std::wstring is the same type, as natively");
static_assert(Same<std::char_traits<wchar_t>::int_type, unsigned short>::value, "char_traits<wchar_t>::int_type is wint_t = unsigned short");
static_assert(Same<std::char_traits<wchar_t>::char_type, unsigned short>::value, "char_type");

static int s_checks = 0, s_failures = 0;
#define CHECK(c) do { ++s_checks; if (!(c)) { ++s_failures; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

int main()
{
	unsigned short const expect[4] = { 'a', 'b', 'c', 0 };
	CHECK(sizeof(L"abc") == 8 && memcmp(L"abc", expect, sizeof(expect)) == 0);

	Unicode::String const s(L"abc\x00e9\x4e2d");          // a, b, c, e-acute, a CJK ideograph
	CHECK(s.size() == 5 && s[3] == 0x00e9 && s[4] == 0x4e2d);
	CHECK(s == Unicode::String(L"abc\x00e9\x4e2d"));
	CHECK(Unicode::wideToNarrow(Unicode::String(L"abc")) == "abc");
	CHECK(Unicode::narrowToWide("abc") == Unicode::String(L"abc"));
	std::string const u8 = Unicode::wideToUTF8(s);
	CHECK(u8 == "abc\xc3\xa9\xe4\xb8\xad");
	CHECK(Unicode::utf8ToWide(u8) == s);                   // round trip through UTF-8
	CHECK(wcslen(L"abc") == 3);                           // the 16-bit wide CRT (WasmWide)
	CHECK(std::char_traits<wchar_t>::length(L"abcd") == 4);
	CHECK(std::char_traits<wchar_t>::eof() == 0xFFFF);    // WEOF as int_type, as MSVC
	printf("wchar_test: %d checks, %d failures\n", s_checks, s_failures);
	return s_failures ? 1 : 0;
}
