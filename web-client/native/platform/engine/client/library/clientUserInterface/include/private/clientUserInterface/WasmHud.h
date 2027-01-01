#ifndef INCLUDED_WasmHud_H
#define INCLUDED_WasmHud_H

class UIPage;
class UIText;

// Stage after web.hud/1 vitals and before seal(). No style names or pointers
// cross this boundary. Both roles always use one requested size and policy.
extern "C" int swg_typography_set_v1(unsigned step, unsigned overflow);
extern "C" int swg_typography_status_v1();

namespace WasmHud
{
	// Independent web.hud/1 options. The browser sends only their combined mask.
	enum Feature { Vitals = 1, PrecisionTarget = 2, Compass = 4 };
	enum Meter { Health, Action, TargetHealth };
	enum TypographyStep { Larger = 1, Largest = 2 };
	enum TypographyOverflow { Stock = 0, StepDown = 1 };
	enum TypographyStatus
	{
		MissingVitals = -1, Unset = 0, Waiting = 1, Applied = 2,
		StockFallback = 3, SmallerFallback = 4, NoRoom = 5
	};

	void seal();
	bool enabled(Feature feature);
	void bindStatus(UIPage & page, Feature feature, bool supported);
	void suspendVitals(UIPage & page);
	void bindCompass(UIPage & page, UIText * range);
	void showMeter(UIPage & page, Meter meter, UIPage * bar, UIText * stockText,
		int current, int maximum, UIPage * sibling);
	void showCompass(UIPage & page, UIText & range, float theta, int meters);
}

#endif
