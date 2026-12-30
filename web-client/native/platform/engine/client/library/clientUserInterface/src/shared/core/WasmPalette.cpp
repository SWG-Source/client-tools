#include "clientUserInterface/FirstClientUserInterface.h"
#include "clientUserInterface/WasmPalette.h"

#include "clientGame/Game.h"
#include "clientUserInterface/ConfigClientUserInterface.h"
#include "UIManager.h"
#include "UINamespace.h"
#include "UIPage.h"
#include "UIPalette.h"
#include "UIUtils.h"

namespace
{
	// Only the status crosses threads after main starts. The browser can poll it
	// without touching the game thread's UI or the player's saved options.
	enum Status { S_open = -3, S_writing = -2, S_failed = -1, S_disabled = 0, S_pending = 1, S_ground = 2, S_space = 3 };
	int s_status = S_open;
	bool s_registered = false; // Game thread only, until the current root is removed.

	bool transition(int from, int to)
	{
		return __atomic_compare_exchange_n(&s_status, &from, to, false, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE);
	}

	UILowerString const * const s_fields[] =
	{
		&UIPalette::PropertyName::AccentDark, &UIPalette::PropertyName::AccentLight,
		&UIPalette::PropertyName::BaseDark, &UIPalette::PropertyName::BaseLight,
		&UIPalette::PropertyName::Highlight,
		&UIPalette::PropertyName::TextDark, &UIPalette::PropertyName::TextLight
	};
	constexpr int fieldCount = sizeof(s_fields) / sizeof(*s_fields);
	static_assert(fieldCount == 7, "web.palette/1 fields");
	struct Colors
	{
		unsigned rgb[fieldCount];
	};
	Colors s_colors[2];

	UIColor color(unsigned rgb)
	{
		return UIColor(int(rgb >> 16), int((rgb >> 8) & 255), int(rgb & 255));
	}

	UINamespace * folder(UIPage & root, bool space)
	{
		return UI_ASOBJECT(UINamespace, root.GetObjectFromPath(space ? "/styles.space.palette" : "/styles.palette"));
	}

	// Resolve only direct, unrestricted children of the installed game's palette
	// folders. Use the game's configured ground default or its stock space fallback
	// when present. A custom installation may have a different set of names.
	UIPalette const * basePalette(UINamespace const & parent, bool space)
	{
		char const * const preferred = space ? "Alpha_Blue" : ConfigClientUserInterface::getPaletteName().c_str();
		UIPalette const * first = 0;
		for (UIBaseObject * child : parent.GetChildrenRef())
		{
			UIPalette const * const palette = UI_ASOBJECT(UIPalette, child);
			if (!palette || (space && !palette->IsSpaceEnabled()))
				continue;
			std::string const & name = palette->GetName();
			if (name.empty() || name.find('.') != std::string::npos || !_strnicmp(name.c_str(), "force_", 6))
				continue;
			if (palette->IsName(preferred))
				return palette;
			if (!first)
				first = palette;
		}
		return first;
	}

	bool matches(UIPalette const & palette, bool space)
	{
		if (palette.IsSpaceEnabled() != space)
			return false;
		UIColor actual;
		for (int i = 0; i < fieldCount; ++i)
			if (!palette.FindColor(*s_fields[i], actual) || actual != color(s_colors[space].rgb[i]))
				return false;
		return true;
	}

	bool prepare(UIPalette & palette, UINamespace const & parent, bool space)
	{
		if (parent.GetChild(WasmPalette::name().c_str()))
			return false;
		UIPalette const * const base = basePalette(parent, space);
		if (!base)
			return false;

		palette.CopyPropertiesFrom(*base);
		palette.SetName(WasmPalette::name());
		if (!palette.SetPropertyBoolean(UIPalette::PropertyName::IsSpaceEnabled, space))
			return false;
		for (int i = 0; i < fieldCount; ++i)
			if (!palette.SetPropertyColor(*s_fields[i], color(s_colors[space].rgb[i])))
				return false;
		return matches(palette, space);
	}

	bool selectPalette(UIPage & root, UIPalette & palette)
	{
		UILowerString const property("palette");
		std::string previous;
		bool const hadPrevious = root.GetPropertyNarrow(property, previous);
		if (!root.SetPropertyNarrow(property, palette.GetFullPath()))
			return false;
		if (UIPalette::GetInstance() == &palette)
		{
			palette.Reset();
			return true;
		}
		if (hadPrevious)
			root.SetPropertyNarrow(property, previous);
		else
			root.RemoveProperty(property);
		return false;
	}

	bool registerPair(UIPage & root, bool useSpace)
	{
		UINamespace * const ground = folder(root, false);
		UINamespace * const space = folder(root, true);
		if (!ground || !space || ground == space)
			return false;

		// Keep the two temporary references until both folders have accepted the
		// pair and the root has resolved it. Never leave a partial registration.
		UISmartPointer<UIPalette> groundPalette(new UIPalette);
		UISmartPointer<UIPalette> spacePalette(new UIPalette);
		if (!prepare(*groundPalette, *ground, false) || !prepare(*spacePalette, *space, true))
			return false;
		if (!ground->AddChild(groundPalette))
			return false;
		if (space->AddChild(spacePalette))
		{
			if (root.GetObjectFromPath(groundPalette->GetFullPath().c_str(), TUIPalette) == groundPalette.pointer()
				&& root.GetObjectFromPath(spacePalette->GetFullPath().c_str(), TUIPalette) == spacePalette.pointer()
				&& selectPalette(root, useSpace ? *spacePalette : *groundPalette))
				return true;
			space->RemoveChild(spacePalette);
		}
		ground->RemoveChild(groundPalette);
		return false;
	}
}

// web.palette/1 uses i32 throughout, including Memory64. No package-provided
// name, path, property, string or pointer enters the UI.
extern "C" int swg_palette_set_v1(
	unsigned groundAccentDark, unsigned groundAccentLight, unsigned groundBaseDark, unsigned groundBaseLight,
	unsigned groundHighlight, unsigned groundTextDark, unsigned groundTextLight,
	unsigned spaceAccentDark, unsigned spaceAccentLight, unsigned spaceBaseDark, unsigned spaceBaseLight,
	unsigned spaceHighlight, unsigned spaceTextDark, unsigned spaceTextLight)
{
	Colors const pair[] =
	{
		{{groundAccentDark, groundAccentLight, groundBaseDark, groundBaseLight, groundHighlight, groundTextDark, groundTextLight}},
		{{spaceAccentDark, spaceAccentLight, spaceBaseDark, spaceBaseLight, spaceHighlight, spaceTextDark, spaceTextLight}}
	};
	for (Colors const & scene : pair)
		for (unsigned rgb : scene.rgb)
			if (rgb > 0xffffffu)
				return 0;
	if (!transition(S_open, S_writing))
		return 0;
	s_colors[0] = pair[0];
	s_colors[1] = pair[1];
	return transition(S_writing, S_pending) ? 1 : 0;
}

extern "C" int swg_palette_status_v1()
{
	int const status = __atomic_load_n(&s_status, __ATOMIC_ACQUIRE);
	return status == S_open || status == S_writing ? S_disabled : status;
}

void WasmPalette::seal()
{
	if (!transition(S_open, S_disabled))
		transition(S_writing, S_failed);
}

std::string const & WasmPalette::name()
{
	static std::string const key("Outpost");
	return key;
}

void WasmPalette::install(UIPage & root)
{
	if (swg_palette_status_v1() != S_pending)
		return;
	bool const space = Game::isHudSceneTypeSpace();
	s_registered = registerPair(root, space);
	__atomic_store_n(&s_status, s_registered ? (space ? S_space : S_ground) : S_failed, __ATOMIC_RELEASE);
}

void WasmPalette::remove()
{
	// The root owns both children. A UI reload gets a new root and the same colors.
	if (s_registered)
	{
		s_registered = false;
		__atomic_store_n(&s_status, S_pending, __ATOMIC_RELEASE);
	}
}

bool WasmPalette::isActive()
{
	// Even a failed HUD refresh must not let the private slot enter user options.
	return s_registered;
}

bool WasmPalette::apply(bool space)
{
	UIPage * const root = UIManager::gUIManager().GetRootPage();
	UINamespace * const parent = root ? folder(*root, space) : 0;
	UIPalette * const palette = parent ? UI_ASOBJECT(UIPalette, parent->GetChild(name().c_str())) : 0;
	bool const success = palette && matches(*palette, space) && selectPalette(*root, *palette);
	__atomic_store_n(&s_status, success ? (space ? S_space : S_ground) : S_failed, __ATOMIC_RELEASE);
	return success;
}
