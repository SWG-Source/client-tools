#include "CommandRegex.h"
#include <assert.h>
#include <stdio.h>

int main()
{
	CommandRegex mount("^(bantha|dewback)_[0-9]+$");
	assert(mount.valid());
	assert(mount.match("ronto_1") == -1);
	assert(mount.match("bantha_2") >= 0);
	assert(mount.match("Bantha_2") == -1);
	assert(mount.match("dewback_10") >= 0);

	CommandRegex animation("(?i)run.*\\.ans$");
	assert(animation.valid());
	assert(animation.match("animation/Run_forward.ans") >= 0);
	assert(animation.match("animation/idle.ans") == -1);

	CommandRegex invalid("(");
	assert(!invalid.valid() && invalid.offset() == 1 && invalid.error()[0]);
	CommandRegex captures("(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)(k)(l)");
	assert(captures.valid() && captures.match("abcdefghijkl") >= 0);
	CommandRegex empty("");
	assert(empty.valid() && empty.match("") >= 0);
	CommandRegex disabled(NULL);
	assert(!disabled.valid());
	puts("PCRE2 command filter checks passed");
}
