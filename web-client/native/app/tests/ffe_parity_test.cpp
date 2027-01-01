// ffe_parity_test: DirectInput force feedback with the shipped data.
// Native path: ForceFeedbackEffectTemplateList::fetch -> TreeFile::getPathName(file) -> new
// ForceFeedbackEffectTemplate(path) -> DirectInput::enumForceFeedbackEffectIntoTemplate -> (joystick only)
// IDirectInputDevice8::EnumEffectsInFile(path) -> callback -> CreateEffect (DirectInput.cpp:1573-1584, 1667-1686,
// 2395-2413; ForceFeedbackEffectTemplateList.cpp:74-101). EnumEffectsInFile is an OS-file API (dinput8 opens the
// named file). Every .ffe the client ships lives inside a TRE/TOC (35 members in patch_11_00/11_02/12_00.tre, listed by sku0_client.toc;
// no loose forcefeedback/ folder), and for an archive member TreeFile::getPathName returns the pseudo path
// "<archive>[<member>]" (TreeFile_SearchNode.cpp:455-474, 813-838). That path is not a file, so EnumEffectsInFile
// enumerates nothing, no effect is created and every template is empty: native x64 never plays force feedback
// with the shipped data, with or without a force-feedback joystick. This test runs the same TreeFile code on a real
// archive and checks each link of that chain in the port.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedFile/FileStreamer.h"
#include "sharedFile/FileStreamerFile.h"
#include "sharedFile/MemoryFile.h"
#include "sharedFile/OsFile.h"
#include "sharedFile/TreeFile.h"
#include "sharedFile/ZlibFile.h"
#include "fileInterface/AbstractFile.h"
#include <stdio.h>
#include <string.h>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

int main()
{
	ExitChain::install();
	FileStreamerFile::install();
	FileStreamer::install(false);
	OsFile::install();
	MemoryFile::install();
	ZlibFile::install();
	// the archive is in the game folder, as in the install (live.cfg searchTree_* entries)
	CHECK(OsFile::exists("patch_12_00.tre") && FileStreamer::exists("patch_12_00.tre"));
	if (!OsFile::exists("patch_12_00.tre"))
		fprintf(stderr, "  archive not visible: OsFile size %d\n", OsFile::getFileSize("patch_12_00.tre"));
	TreeFile::addSearchTree("patch_12_00.tre", 0);

	// the weapon-fire effects (ShipWeaponGroupManager); patch_12_00.tre is in sku0_client.toc, whose SearchTOC
	// pseudo path has the same "<archive>[<member>]" form as SearchTree's
	static char const *const files[] = {
		"forcefeedback/wpn_fire_hvy.ffe", "forcefeedback/wpn_fire_lit.ffe", "forcefeedback/wpn_fire_med.ffe"
	};
	for (size_t i = 0; i < sizeof(files) / sizeof(files[0]); ++i)
	{
		char const *const name = files[i];
		// the member is real: a DirectInput effect file (RIFF 'FORC'), readable through TreeFile
		CHECK(TreeFile::exists(name));
		AbstractFile *const f = TreeFile::open(name, AbstractFile::PriorityData, true);
		CHECK(f != 0);
		if (f)
		{
			unsigned char header[12] = { 0 };
			int const n = f->read(header, sizeof(header));
			CHECK(n == 12 && memcmp(header, "RIFF", 4) == 0 && memcmp(header + 8, "FORC", 4) == 0);
			delete f;
		}
		// ForceFeedbackEffectTemplateList::fetch: the name handed to EnumEffectsInFile
		char path[1024];
		CHECK(TreeFile::getPathName(name, path, sizeof(path)));
		char expected[1024];
		snprintf(expected, sizeof(expected), "patch_12_00.tre[%s]", name);
		bool const pseudo = strstr(path, expected) != 0;
		CHECK(pseudo);
		if (!pseudo)
			fprintf(stderr, "  path for %s: %s\n", name, path);
		// dinput8 opens that name as a file: no such file, so no effect is enumerated or created
		HANDLE const h = CreateFileA(path, GENERIC_READ, FILE_SHARE_READ, 0, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, 0);
		CHECK(h == INVALID_HANDLE_VALUE);
		if (h != INVALID_HANDLE_VALUE)
			CloseHandle(h);
		// and nothing at the plain member name either (no loose forcefeedback/ folder ships)
		HANDLE const loose = CreateFileA(name, GENERIC_READ, FILE_SHARE_READ, 0, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, 0);
		CHECK(loose == INVALID_HANDLE_VALUE);
		if (loose != INVALID_HANDLE_VALUE)
			CloseHandle(loose);
	}
	printf("ffe_parity_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
