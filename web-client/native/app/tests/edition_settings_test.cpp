// One Classic settings file. Exercise boolean, numeric and unconfigured options
// across launches through ConfigFile and OptionManager, with IFF storage in memory.
#include "stub.h"
#include "ConfigFile.cpp"
#include "OptionManager.cpp"

std::map<std::string, Saved> g_saved;
static char const optionsFile[] = "local_machine_options.iff";
static int checks, failures;
#define CHECK(condition) do { ++checks; if (!(condition)) { ++failures; std::printf("FAIL line %d: %s\n", __LINE__, #condition); } } while (0)

struct Launch
{
	bool shadows = false;
	float gamma = 1.f;
	int quality = 75;
	float contrast = 1.f;
	OptionManager options;

	explicit Launch(int version = 2)
	{
		ConfigFile::install();
		ConfigFile::loadFile("client.cfg");
		ConfigFile::loadFromCommandLine("-s ClientGraphics screenWidth=3840");
		options.load(optionsFile);
		options.registerOption(shadows, "ClientObject", "renderShadows");
		options.registerOption(gamma, "ClientGraphics", "gamma");
		options.registerOption(quality, "ClientGraphics", "screenShotQuality", version);
		options.registerOption(contrast, "ClientGraphics", "contrast");
	}

	~Launch() { ExitChain::run(); }

	void checkDefaults() const
	{
		CHECK(ConfigFile::getKeyInt("ClientGraphics", "screenWidth", 0) == 3840);
		CHECK(classicShippedOption("ClientObject", "renderShadows", false));
		CHECK(classicShippedOption("ClientGraphics", "gamma", 1.f) == 1.25f);
		CHECK(classicShippedOption("ClientGraphics", "screenShotQuality", 75) == 80);
		// A lazy default or saved value is never the shipped setting.
		CHECK(classicShippedOption("ClientGraphics", "contrast", 0.75f) == 0.75f);
	}

	void checkChoices(int mask) const
	{
		CHECK(shadows == !(mask & 1));
		CHECK(gamma == ((mask & 2) ? 1.5f : 1.25f));
		CHECK(quality == ((mask & 4) ? 90 : 80));
		CHECK(contrast == ((mask & 8) ? 1.125f : 1.f));
	}
};

int main()
{
	for (int mask = 0; mask != 16; ++mask)
	{
		g_saved.clear();
		{
			Launch first;
			first.checkDefaults();
			first.checkChoices(0);
			if (mask & 1) first.shadows = false;
			if (mask & 2) first.gamma = 1.5f;
			if (mask & 4) first.quality = 90;
			if (mask & 8) first.contrast = 1.125f;
			first.options.save(optionsFile);
			CHECK(g_saved.size() == 1 && g_saved.count(optionsFile) == 1);
			// Unchanged shipped values are omitted. Contrast has no line in the settings files.
			size_t const expected = 1 + !!(mask & 1) + !!(mask & 2) + !!(mask & 4);
			CHECK(g_saved.at(optionsFile).chunks.size() == expected);
		}
		{
			Launch changedVersion(3);
			changedVersion.checkChoices(mask & ~4);
		}
		{
			Launch restored;
			restored.checkDefaults();
			restored.checkChoices(mask);
			restored.shadows = classicShippedOption("ClientObject", "renderShadows", false);
			restored.gamma = classicShippedOption("ClientGraphics", "gamma", 1.f);
			restored.quality = classicShippedOption("ClientGraphics", "screenShotQuality", 75);
			restored.options.save(optionsFile);
			CHECK(g_saved.at(optionsFile).chunks.size() == 1);
		}
		{
			Launch restarted;
			restarted.checkDefaults();
			restarted.checkChoices(mask & 8);
		}
	}
	std::printf("edition_settings_test: %d checks, %d failures\n", checks, failures);
	return failures ? 1 : 0;
}
