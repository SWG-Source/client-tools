#ifndef INCLUDED_WasmPresentation_H
#define INCLUDED_WasmPresentation_H

class UIImage;
class UIPage;
class UIText;
class UIWidget;

extern "C" int swg_presentation_set_v1(int slot, unsigned char const * bytes, int length);
extern "C" int swg_presentation_status_v1(int slot);
extern "C" int swg_presentation_revision_v1();

namespace WasmPresentation
{
	// The setter publishes an immutable record with one atomic word. Only
	// sealed choices reach the UI. No native text is returned to the browser.
	enum Slot { Readout = 6, Layout, Icons, Strings, InputHints, MapStyle, Captions };
	void seal();
	bool enabled(Slot slot);
	void cooldown(UIText & timer, UIWidget const & button, UIPage const & keys, int seconds);
	void radarIcon(UIImage & image, UIWidget & owner);
	char const * distanceLabel(UIPage const & radar, char const * original, float metres);
	void binding(UIText & label);
	void mapMarker(UIWidget & button, UIText & name, UIText const & original, bool city);
	bool updateToolbar(UIPage & toolbar);
	void hideToolbar(UIPage & toolbar);
}

#endif
