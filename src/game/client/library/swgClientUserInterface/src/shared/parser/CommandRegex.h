#pragma once

#ifdef SWG_PCRE2
#define PCRE2_STATIC
#define PCRE2_CODE_UNIT_WIDTH 8
#include <pcre2.h>
#else
#include "pcre/pcre.h"
#include "sharedRegex/RegexServices.h"
#endif
#include <string.h>

// One compiled byte pattern per command. Neither filter consumes captures.
class CommandRegex
{
public:
	explicit CommandRegex(char const *pattern)
	{
		if (!pattern)
			return;
#ifdef SWG_PCRE2
		int error = 0;
		PCRE2_SIZE offset = 0;
		m_code = pcre2_compile(reinterpret_cast<PCRE2_SPTR>(pattern), PCRE2_ZERO_TERMINATED, 0, &error, &offset, NULL);
		if (m_code)
			m_data = pcre2_match_data_create_from_pattern(m_code, NULL);
		else
		{
			m_offset = static_cast<int>(offset);
			if (pcre2_get_error_message(error, m_message, sizeof(m_message)) >= 0)
				m_error = reinterpret_cast<char const *>(m_message);
		}
#else
		m_code = pcre_compile(pattern, 0, &m_error, &m_offset, NULL);
#endif
	}

	~CommandRegex()
	{
#ifdef SWG_PCRE2
		pcre2_match_data_free(m_data);
		pcre2_code_free(m_code);
#else
		if (m_code)
			RegexServices::freeMemory(m_code);
#endif
	}

	bool valid() const
	{
#ifdef SWG_PCRE2
		return m_data != NULL;
#else
		return m_code != NULL;
#endif
	}

	char const *error() const { return m_error; }
	int offset() const { return m_offset; }

	// Both APIs return -1 for no match and nonnegative values for success.
	int match(char const *subject) const
	{
#ifdef SWG_PCRE2
		return pcre2_match(m_code, reinterpret_cast<PCRE2_SPTR>(subject), strlen(subject), 0, 0, m_data, NULL);
#else
		return pcre_exec(m_code, NULL, subject, static_cast<int>(strlen(subject)), 0, 0, NULL, 0);
#endif
	}

private:
	CommandRegex(CommandRegex const &);
	CommandRegex &operator=(CommandRegex const &);
	char const *m_error = "Unable to allocate regular expression match data";
	int m_offset = 0;
#ifdef SWG_PCRE2
	pcre2_code *m_code = NULL;
	pcre2_match_data *m_data = NULL;
	PCRE2_UCHAR m_message[256];
#else
	pcre *m_code = NULL;
#endif
};
