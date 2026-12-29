// save_checkpoint_test: leaving the page must keep what native's window X keeps, and
// must not close the client. Real parts: Win32User.cpp, library_swg_win32.js, library_swg_userfs.js. The save chain is
// a stand-in with the same shape as app/src/SaveCheckpoint.cpp (hold, several whole-file rewrites, release); that file
// itself is checked by save_checkpoint_app_test.cpp. argv "play": a window and a frame loop, the page side
// (save_checkpoint_pre.js, or a real browser) sends the events. argv "read": the next page load. Exit 0 = pass.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFoundation/Os.h"
#include "sharedFile/OsFile.h"
#include <emscripten/emscripten.h>
#include <stdio.h>
#include <string.h>
#include <string>
#include <unistd.h>

extern "C" void swg_userfs_hold(int);
static volatile int s_state = 1, s_runs, s_closes, s_busy, s_slow, s_quit, s_frames, s_micros, s_osFileBad;
extern "C" {
EMSCRIPTEN_KEEPALIVE void swgt_state(int v) { s_state = v; }
EMSCRIPTEN_KEEPALIVE void swgt_busy(int ms) { s_busy = ms; }
EMSCRIPTEN_KEEPALIVE void swgt_slow(int ms) { s_slow = ms; }
EMSCRIPTEN_KEEPALIVE void swgt_quit(int rc) { s_quit = rc + 1; }
EMSCRIPTEN_KEEPALIVE int swgt_runs() { return s_runs; }
EMSCRIPTEN_KEEPALIVE int swgt_closes() { return s_closes; }
EMSCRIPTEN_KEEPALIVE int swgt_frames() { return s_frames; }
EMSCRIPTEN_KEEPALIVE int swgt_micros() { return s_micros; }
EMSCRIPTEN_KEEPALIVE int swgt_osfile_bad() { return s_osFileBad; }
}
static std::string content(int state, size_t n) { std::string s(n, static_cast<char>('a' + state)); memcpy(&s[0], "FORM", 4); return s; }
static struct { char const *name; size_t size; bool constant; } const cs_files[] = {
	{ "profiles/p/g/1.uis", 9000, false }, { "profiles/p/g/1.cht", 70000, false }, { "profiles/p/g/1.opt", 6000, false },
	{ "local_machine_options.iff", 17448, false }, { "profiles/p/g/1.ca", 4000, true } };

extern "C" void swg_browser_save_checkpoint()
{
	// OsFile (TreeFile's route) keeps its own index of the folder: a file only the chain wrote is there during the chain
	// and gone after it.
	for (unsigned i = 0; i < sizeof cs_files / sizeof cs_files[0]; ++i) s_osFileBad += OsFile::exists(cs_files[i].name);
	double const t = emscripten_get_now();
	swg_userfs_hold(1);
	Os::createDirectories("profiles/p/g");
	int const state = s_state;
	for (unsigned i = 0; i < sizeof cs_files / sizeof cs_files[0]; ++i) {
		std::string const c = content(cs_files[i].constant ? 0 : state, cs_files[i].size);
		Os::writeFile(cs_files[i].name, c.data(), static_cast<int>(c.size()));
		if (s_slow) usleep(s_slow * 1000);
	}
	for (unsigned i = 0; i < sizeof cs_files / sizeof cs_files[0]; ++i) s_osFileBad += !OsFile::exists(cs_files[i].name);
	swg_userfs_hold(0);
	s_micros = static_cast<int>((emscripten_get_now() - t) * 1000);
	for (unsigned i = 0; i < sizeof cs_files / sizeof cs_files[0]; ++i) s_osFileBad += OsFile::exists(cs_files[i].name);
	s_osFileBad += !OsFile::exists("own.txt");
	++s_runs;
}
static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l)
{
	if (m == WM_SYSCOMMAND) { ++s_closes; return 0; }
	return DefWindowProcA(h, m, w, l);
}
int main(int argc, char **argv)
{
	if (argc > 1 && !strcmp(argv[1], "read")) {
		int const want = argc > 2 ? atoi(argv[2]) : 0;
		int bad = 0;
		for (unsigned i = 0; i < sizeof cs_files / sizeof cs_files[0]; ++i) {
			std::string s; char b[4096]; size_t n;
			if (FILE *const f = fopen(cs_files[i].name, "rb")) { while ((n = fread(b, 1, sizeof b, f)) > 0) s.append(b, n); fclose(f); }
			bool const ok = s == content(cs_files[i].constant ? 0 : want, cs_files[i].size);
			printf("%s %s: %d bytes, state %d (want %d)\n", ok ? "ok  " : "FAIL", cs_files[i].name, static_cast<int>(s.size()), s.size() > 4 ? s[4] - 'a' : -1, want);
			bad += !ok;
		}
		printf("save_checkpoint_test(read): %d checks, %d failures\n", static_cast<int>(sizeof cs_files / sizeof cs_files[0]), bad);
		return bad ? 1 : 0;
	}
	Os::writeFile("own.txt", "own", 3);   // an ordinary file: OsFile keeps seeing it
	usleep(200000);
	WNDCLASSEXA wc; memset(&wc, 0, sizeof(wc));
	wc.cbSize = sizeof(wc); wc.lpfnWndProc = proc; wc.lpszClassName = "SaveTest";
	RegisterClassExA(&wc);
	HWND const hwnd = CreateWindowExA(0, "SaveTest", "save", WS_POPUP, 0, 0, 800, 600, 0, 0, 0, 0);
	SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 800, 600, SWP_NOCOPYBITS | SWP_SHOWWINDOW);
	while (!s_quit) {   // Os::update's pump, then the rest of a frame
		MSG msg;
		while (PeekMessageA(&msg, 0, 0, 0, PM_NOREMOVE)) if (GetMessageA(&msg, 0, 0, 0) > 0) DispatchMessageA(&msg); else return 3;
		++s_frames;
		int const busy = s_busy; s_busy = 0;
		usleep((busy ? busy : 8) * 1000);
	}
	return s_quit - 1;
}
