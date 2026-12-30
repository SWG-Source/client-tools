#ifndef INCLUDED_WasmPalette_H
#define INCLUDED_WasmPalette_H

#include <string>

class UIPage;

// The browser supplies one pair of palettes before main. Only the game thread
// accesses the UI objects. They belong to the current root, not the profile.
namespace WasmPalette
{
	void seal();
	void install(UIPage & root);
	void remove();
	bool isActive();
	std::string const & name();
	bool apply(bool space);
}

#endif
