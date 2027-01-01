// ======================================================================
//
// WinMainStartup.cpp  (win32 worker)
//
// The MSVC CRT's WinMainCRTStartup for the wasm SwgClient: builds the
// process command line from main()'s arguments (as CreateProcess would
// have received it), then calls the unchanged WinMain with the CRT's
// lpCmdLine (the command line after the program name, leading blanks
// skipped) and STARTUPINFO's default show state.
//
// The page calls callMain([...args]) after mounting the game directory and
// making it the current directory; argv[0] is the executable path.
//
// ======================================================================

#include "sharedFoundation/FirstSharedFoundation.h"
#include "clientUserInterface/WasmHud.h"
#include "clientUserInterface/WasmPalette.h"
#include "clientUserInterface/WasmPresentation.h"
#include "WasmResources.h"
#include "WasmAdmission.h"

#include <stdio.h>
#include <string.h>
#include <string>

extern "C" void swg_win32_set_command_line(const char *commandLine);
extern "C" void swg_win32_set_identity(const char *exeUnixPath, const char *userName, const char *computerName);
namespace WasmPainting { void seal(); }

int WINAPI WinMain(HINSTANCE hInstance, HINSTANCE hPrevInstance, LPSTR lpCmdLine, int nCmdShow);

namespace
{
	// Quotes an argument the way the C runtime parses it back (CommandLineToArgvW rules).
	std::string quote(char const *a)
	{
		if (*a && !strpbrk(a, " \t\""))
			return a;
		std::string out = "\"";
		size_t backslashes = 0;
		for (char const *p = a; *p; ++p)
		{
			if (*p == '\\')
				++backslashes;
			else if (*p == '"')
			{
				// the n backslashes are already in out: n more plus one make 2n+1, which the CRT reads back as n
				// backslashes and a literal quote
				out.append(backslashes + 1, '\\');
				out += '"';
				backslashes = 0;
				continue;
			}
			else
				backslashes = 0;
			if (*p != '\\')
				out += *p;
			else
				out += '\\';
		}
		out.append(backslashes, '\\');
		out += '"';
		return out;
	}
}

int main(int argc, char **argv)
{
	WasmHud::seal();
	WasmPalette::seal();
	WasmPainting::seal();
	WasmPresentation::seal();
	WasmResources::seal();
	if (!WasmAdmission::seal())
		return 1;

	// argv[0]: the executable (Unix path in the mounted game directory)
	char const *const exe = (argc > 0 && argv[0] && argv[0][0] == '/') ? argv[0] : 0;
	if (exe)
		swg_win32_set_identity(exe, 0, 0);

	char exeWin[1024];
	GetModuleFileNameA(0, exeWin, sizeof(exeWin));
	std::string commandLine = quote(exeWin);
	for (int i = 1; i < argc; ++i)
	{
		commandLine += ' ';
		commandLine += quote(argv[i]);
	}
	swg_win32_set_command_line(commandLine.c_str());

	// CRT: lpCmdLine skips the (possibly quoted) program name and following blanks
	char *p = GetCommandLineA();
	if (*p == '"')
	{
		++p;
		while (*p && *p != '"')
			++p;
		if (*p == '"')
			++p;
	}
	else
		while (*p > ' ')
			++p;
	while (*p && *p <= ' ')
		++p;

	fprintf(stderr, "[win32] WinMainCRTStartup: command line \"%s\", lpCmdLine \"%s\"\n", GetCommandLineA(), p);
	int const result = WinMain(GetModuleHandleA(0), 0, p, SW_SHOWDEFAULT);
	fprintf(stderr, "[win32] WinMain returned %d\n", result);
	return result;
}
