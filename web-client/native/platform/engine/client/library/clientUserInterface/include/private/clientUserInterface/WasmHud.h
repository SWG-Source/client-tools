#ifndef INCLUDED_WasmHud_H
#define INCLUDED_WasmHud_H

class UIPage;
class UIText;

namespace WasmHud
{
	// Independent web.hud/1 options. The browser sends only their combined mask.
	enum Feature { Vitals = 1, PrecisionTarget = 2, Compass = 4 };
	enum Meter { Health, Action, TargetHealth };

	void seal();
	bool enabled(Feature feature);
	void bindStatus(UIPage & page, Feature feature, bool supported);
	void bindCompass(UIPage & page, UIText * range);
	void showMeter(UIPage & page, Meter meter, UIPage * bar, UIText * stockText,
		int current, int maximum, UIPage * sibling);
	void showCompass(UIPage & page, UIText & range, float theta, int meters);
}

#endif
