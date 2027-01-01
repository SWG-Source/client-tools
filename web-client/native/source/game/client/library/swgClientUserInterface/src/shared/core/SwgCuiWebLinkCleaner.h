// ======================================================================
//
// SwgCuiWebLinkCleaner.h
// Reduces a web address to scheme, host and path. Header only, no engine
// includes, so that the test can build it alone.
//
// ======================================================================

#ifndef INCLUDED_SwgCuiWebLinkCleaner_H
#define INCLUDED_SwgCuiWebLinkCleaner_H

#include <string>

namespace SwgCuiWebLinkCleaner
{
	inline bool startsWithNoCase (std::string const & text, char const * lowerPrefix)
	{
		std::string::size_type i = 0;
		for (; lowerPrefix[i]; ++i)
		{
			if (i >= text.size ())
				return false;
			char c = text[i];
			if (c >= 'A' && c <= 'Z')
				c = static_cast<char>(c - 'A' + 'a');
			if (c != lowerPrefix[i])
				return false;
		}
		return true;
	}

	// Empty result: do not open. Only http, https and scheme-less www. addresses are accepted.
	inline std::string clean (std::string const & url)
	{
		std::string scheme;
		std::string::size_type begin = 0;
		if (startsWithNoCase (url, "https://"))
		{
			scheme = "https://";
			begin = 8;
		}
		else if (startsWithNoCase (url, "http://"))
		{
			scheme = "http://";
			begin = 7;
		}
		else if (startsWithNoCase (url, "www."))
			scheme = "http://";
		else
			return std::string ();

		for (std::string::size_type i = 0; i < url.size (); ++i)
			if (static_cast<unsigned char>(url[i]) <= 32 || url[i] == 127 || url[i] == '\\')
				return std::string ();

		std::string rest (url, begin, std::string::npos);
		std::string::size_type const cut = rest.find_first_of ("?#;");
		if (cut != std::string::npos)
			rest.erase (cut);

		// no user name or password in front of the host
		std::string::size_type const slash = rest.find ('/');
		std::string host (rest, 0, slash);
		std::string::size_type const at = host.rfind ('@');
		if (at != std::string::npos)
			host.erase (0, at + 1);
		if (host.empty ())
			return std::string ();

		return scheme + host + (slash == std::string::npos ? std::string () : std::string (rest, slash, std::string::npos));
	}
}

#endif
