// persist_probe (worker): the client's own write/read code across a real page reload.
// argv[1] == "write": OptionManager-style Iff::write of local_machine_options.iff, a profiles/ settings file via
// Os::writeFile, a screenshot-named file via fopen, and stale root configuration files from a previous launch.
// Otherwise: read them back through TreeFile (SearchAbsolute -> OsFile) and print one JSON line.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedFoundation/Os.h"
#include "sharedFile/FileStreamer.h"
#include "sharedFile/FileStreamerFile.h"
#include "sharedFile/Iff.h"
#include "sharedFile/MemoryFile.h"
#include "sharedFile/OsFile.h"
#include "sharedFile/TreeFile.h"
#include "sharedFile/ZlibFile.h"
#include <string>
#include <stdio.h>
#include <string.h>

static std::string slurp(char const *name)
{
	AbstractFile *const f = TreeFile::open(name, AbstractFile::PriorityData, true);
	if (!f) return "<missing>";
	std::string out(static_cast<size_t>(f->length()), '\0');
	if (!out.empty()) IGNORE_RETURN(f->read(&out[0], static_cast<int>(out.size())));
	delete f;
	return out;
}

int main(int argc, char **argv)
{
	ExitChain::install();
	FileStreamerFile::install();
	FileStreamer::install(false);
	OsFile::install();
	MemoryFile::install();
	ZlibFile::install();
	TreeFile::addSearchAbsolute(0);
	bool const write = argc > 1 && !strcmp(argv[1], "write");
	if (write)
	{
		Iff out(1024);
		out.insertForm(TAG(O,P,T,N));
		out.insertChunk(TAG_0001);
		out.insertChunkData(static_cast<int32>(1234));
		out.insertChunkString("ClientGraphics.screenShotNumber");
		out.exitChunk(TAG_0001);
		out.exitForm(TAG(O,P,T,N));
		bool ok = out.write("local_machine_options.iff", true);
		ok = Os::createDirectories("profiles/Acct/Galaxy") && ok;
		ok = Os::writeFile("profiles/Acct/Galaxy/1234567.uis", "ui-settings", 11) && ok;
		ok = Os::createDirectories("screenshots/") && ok;
		FILE *const f = fopen("./screenshots/screenShot0001.tga", "wb");
		ok = f && fwrite("TGA-BYTES", 1, 9, f) == 9 && fclose(f) == 0 && ok;
		ok = Os::writeFile("OPTIONS.CFG", "stale", 5) && ok;
		ok = Os::writeFile("Options.INC", "stale", 5) && ok;
		printf("PROBE {\"phase\":\"write\",\"ok\":%s}\n", ok ? "true" : "false");
		return ok ? 0 : 1;
	}
	int value = -1;
	char key[64] = "<none>";
	if (TreeFile::exists("local_machine_options.iff") && Iff::isValid("local_machine_options.iff"))
	{
		Iff in;
		if (in.open("local_machine_options.iff", true))
		{
			in.enterForm(TAG(O,P,T,N));
			in.enterChunk(TAG_0001);
			value = in.read_int32();
			in.read_string(key, sizeof key);
			in.exitChunk(TAG_0001);
			in.exitForm(TAG(O,P,T,N));
		}
	}
	std::string const uis = slurp("PROFILES/acct/galaxy/1234567.UIS"), shot = slurp("screenshots/screenshot0001.tga");
	std::string const settings = slurp("options.cfg");
	int width = 0;
	sscanf(settings.c_str(), "[ClientGraphics]\nscreenWidth=%d", &width);
	printf("PROBE {\"phase\":\"read\",\"options\":%d,\"key\":\"%s\",\"uis\":\"%s\",\"shot\":\"%s\",\"width\":%d,\"stale\":%s}\n",
	       value, key, uis.c_str(), shot.c_str(), width, TreeFile::exists("options.inc") ? "true" : "false");
	return 0;
}
