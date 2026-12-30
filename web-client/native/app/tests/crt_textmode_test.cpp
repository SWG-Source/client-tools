// crt_textmode_test: MSVC text-mode streams. msvcr120 fopen without
// 'b' translates '\n' <-> "\r\n" and stops reads at Ctrl-Z; binary mode is byte-exact. Checks: "w"/"wt"/"a" write
// CRLF on disk (read back with "rb"); "rt"/"r" read CRLF as LF, keep a lone '\r', stop at Ctrl-Z; fgets/fprintf/fputs/
// fputc; ftell is the physical offset and fseek to it resumes; _filelength(_fileno(fp)) works on a text "a" stream
// (ChatLogManager); "rb"/"wb" untouched. Links with -Wl,--wrap=fopen (SWG_CRT_WRAP). Exit 0 = pass.
#include <stdio.h>
#include <string.h>
#include <string>
extern "C" int _fileno(FILE *);
extern "C" long _filelength(int);
#include <emscripten/em_js.h>
// R2-FILES-02: every FS.write is one blocking call to the browser's main thread in the client.
EM_JS(void, countWrites, (), { var w = FS.write; globalThis.__fsWrites = 0; FS.write = function() { ++globalThis.__fsWrites; return w.apply(FS, arguments); }; });
EM_JS(int, fsWrites, (), { return globalThis.__fsWrites; });
static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)
static std::string raw(char const *path)
{
	FILE *const f = fopen(path, "rb"); std::string s; if (!f) return "<none>";
	char b[256]; size_t n; while ((n = fread(b, 1, sizeof b, f)) > 0) s.append(b, n); fclose(f); return s;
}
static void putRaw(char const *path, std::string const &s) { FILE *const f = fopen(path, "wb"); fwrite(s.data(), 1, s.size(), f); fclose(f); }
static std::string readText(char const *path, char const *mode)
{
	FILE *const f = fopen(path, mode); std::string s; if (!f) return "<none>";
	char b[5]; size_t n; while ((n = fread(b, 1, sizeof b, f)) > 0) s.append(b, n); fclose(f); return s;
}
int main()
{
	// Writes.
	{ FILE *f = fopen("t1.txt", "wt"); CHECK(f); fprintf(f, "line %d\n", 1); fputs("two\nthree\n", f); fputc('\n', f); fwrite("x\ny", 1, 3, f); fclose(f); }
	CHECK(raw("t1.txt") == "line 1\r\ntwo\r\nthree\r\n\r\nx\r\ny");
	{ FILE *f = fopen("t2.txt", "w"); fputs("a\n", f); fclose(f); }
	CHECK(raw("t2.txt") == "a\r\n");
	{ FILE *f = fopen("t3.txt", "wb"); fputs("a\nb\r\n", f); fclose(f); }
	CHECK(raw("t3.txt") == "a\nb\r\n");
	// Append (ChatLogManager: fopen(name, "a"), _filelength(_fileno(fp)) == 0 -> header).
	{ FILE *f = fopen("chat.txt", "a"); CHECK(f); CHECK(_filelength(_fileno(f)) == 0); fprintf(f, "hdr\n"); fclose(f); }
	{ FILE *f = fopen("chat.txt", "a"); CHECK(_fileno(f) >= 0 && _filelength(_fileno(f)) == 5); fprintf(f, "msg\n"); fflush(f); CHECK(_filelength(_fileno(f)) == 10); fclose(f); }
	CHECK(raw("chat.txt") == "hdr\r\nmsg\r\n");
	// Reads.
	putRaw("r.txt", std::string("a\r\nb\rc\r\n\r\nd\x1A" "after"));
	CHECK(readText("r.txt", "rt") == "a\nb\rc\n\nd");
	CHECK(readText("r.txt", "r") == "a\nb\rc\n\nd");
	CHECK(readText("r.txt", "rb") == std::string("a\r\nb\rc\r\n\r\nd\x1A" "after"));
	{
		FILE *f = fopen("r.txt", "rt"); char line[64];
		CHECK(fgets(line, sizeof line, f) && !strcmp(line, "a\n"));
		long const at = ftell(f);
		CHECK(at == 3);   // physical offset after "a\r\n"
		CHECK(fgets(line, sizeof line, f) && !strcmp(line, "b\rc\n"));
		CHECK(fseek(f, at, SEEK_SET) == 0 && fgets(line, sizeof line, f) && !strcmp(line, "b\rc\n"));
		CHECK(fgets(line, sizeof line, f) && !strcmp(line, "\n"));
		CHECK(fgets(line, sizeof line, f) && !strcmp(line, "d"));
		CHECK(!fgets(line, sizeof line, f) && feof(f));
		fclose(f);
	}
	// A CR split across reads ("\r" as the last byte of one read, "\n" first of the next) still folds.
	putRaw("s.txt", std::string("ab\r\ncd"));
	{ FILE *f = fopen("s.txt", "r"); std::string s; int c; while ((c = fgetc(f)) != EOF) s += static_cast<char>(c); fclose(f); CHECK(s == "ab\ncd"); }
	// R2-FILES-02: buffered as msvcr120 (4096 bytes), and visible in the file when natively it would be.
	countWrites();
	{
		std::string want;
		FILE *f = fopen("log.txt", "a");
		for (int i = 0; i < 50; ++i) { char l[100]; snprintf(l, sizeof l, "[12:00:%02d] Somebody says, 'a line of chat text of normal length'", i); fprintf(f, "%s\n", l); want += l; want += "\r\n"; }
		int const before = fsWrites(); fclose(f);
		printf("chat log flush, 50 lines (%d bytes): %d file writes\n", static_cast<int>(want.size()), fsWrites());
		CHECK(fsWrites() <= 8 && before < fsWrites());
		CHECK(raw("log.txt") == want);
	}
	{
		std::string want; int const at = fsWrites();
		FILE *f = fopen("table.html", "w");
		for (int i = 0; i < 2000; ++i) { fprintf(f, "<td>cell %d</td>\n", i); char l[40]; snprintf(l, sizeof l, "<td>cell %d</td>\r\n", i); want += l; }
		fclose(f);
		printf("table export, 2000 cells (%d bytes): %d file writes\n", static_cast<int>(want.size()), fsWrites() - at);
		CHECK(fsWrites() - at <= static_cast<int>(want.size()) / 4096 + 2);
		CHECK(raw("table.html") == want);
	}
	{
		FILE *f = fopen("fl.txt", "w"); fputs("a\nb\n", f);
		CHECK(_filelength(_fileno(f)) == 0);           // still in the buffer, as natively
		CHECK(ftell(f) == 6);                          // physical offset, buffered bytes included
		fputs("c\n", f); CHECK(fflush(f) == 0); CHECK(raw("fl.txt") == "a\r\nb\r\nc\r\n");
		fputs("d\n", f); CHECK(fflush(NULL) == 0); CHECK(raw("fl.txt") == "a\r\nb\r\nc\r\nd\r\n");
		CHECK(fseek(f, 0, SEEK_SET) == 0); fputs("A", f); fclose(f);
		CHECK(raw("fl.txt") == "A\r\nb\r\nc\r\nd\r\n");
	}
	{	// r+: reads and writes on one stream (a seek between them, as the CRT requires)
		FILE *f = fopen("fl.txt", "r+"); char l[8]; CHECK(fgets(l, sizeof l, f) && !strcmp(l, "A\n"));
		long const at = ftell(f); CHECK(fseek(f, at, SEEK_SET) == 0); fputs("B", f); fclose(f);
		CHECK(raw("fl.txt") == "A\r\nB\r\nc\r\nd\r\n");
	}
	printf("crt_textmode_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
