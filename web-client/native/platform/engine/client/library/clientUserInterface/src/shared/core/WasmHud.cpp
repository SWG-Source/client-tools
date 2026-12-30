#include "clientUserInterface/FirstClientUserInterface.h"
#include "clientUserInterface/WasmHud.h"

#include "UIPage.h"
#include "UIText.h"
#include "UITextStyleManager.h"
#include "UnicodeUtils.h"
#include <algorithm>
#include <stdio.h>
#include <stdlib.h>

namespace
{
	unsigned const validMask = WasmHud::Vitals | WasmHud::PrecisionTarget | WasmHud::Compass;
	unsigned s_request = 0;
	int s_status = 0;
	unsigned s_mask = 0; // Immutable on the game thread after main starts.
	unsigned s_bound = 0;

	void bound(WasmHud::Feature feature, bool success)
	{
		if (!success)
		{
			__atomic_store_n(&s_status, -1, __ATOMIC_RELEASE);
			return;
		}
		s_bound |= feature;
		if (s_bound == s_mask)
		{
			int pending = 1;
			__atomic_compare_exchange_n(&s_status, &pending, 2, false, __ATOMIC_RELEASE, __ATOMIC_RELAXED);
		}
	}

	char const * const meterNames[] = {"OutpostHealth", "OutpostAction", "OutpostTargetHealth"};
	char const compassName[] = "OutpostCompass";

	// A readout is a normal, passive child of its HUD window. Use the game's
	// logical font and virtual coordinates so UI scaling and dragging still work.
	// Keep the text on the status page because some bar skins are thinner than
	// a single line of text and would clip native child widgets.
	class Readout : public UIText
	{
	public:
		Readout(char const * name, UITextStyle & style)
		{
			SetName(name);
			SetStyle(&style);
			SetPreLocalized(true);
			SetTextColor(UIColor::white);
			SetDropShadow(true);
			SetBackgroundColor(UIColor::black);
			SetBackgroundOpacity(0.5f);
			SetTextAlignment(UITextStyle::Center);
			SetTextAlignmentVertical(TAV_center);
			SetMaxLines(1);
			SetTransient(true);
			SetSelectable(false);
			SetTextSelectable(false);
			SetGetsInput(false);
			SetAbsorbsInput(false);
			SetVisible(false);
		}

		bool changed(int value, int maximum, long width, bool compact = false)
		{
			if (m_width == width && m_value == value && m_maximum == maximum && m_compact == compact)
				return false;
			m_width = width;
			m_value = value;
			m_maximum = maximum;
			m_compact = compact;
			m_fits = false;
			return true;
		}

		bool fit(Unicode::String const & text)
		{
			UISize size;
			GetTextStyle()->MeasureText(text, size);
			size.x += 6;
			size.y += 1;
			if (size.x > m_width)
				return false;
			SetLocalText(text);
			SetSize(size);
			m_fits = true;
			return true;
		}

		void position(UIPage const & page, UIPoint center, UIText * stock)
		{
			if (!m_fits || GetHeight() > page.GetHeight() || GetWidth() > page.GetWidth())
			{
				SetVisible(false);
				// A resize may leave only enough room for the original text.
				if (stock && m_replaced.pointer() == stock)
				{
					stock->SetVisible(true);
					m_replaced = 0;
				}
				return;
			}
			UIPoint point = center - page.GetWorldLocation() - GetSize() / 2L;
			point.x = clamp(0L, point.x, page.GetWidth() - GetWidth());
			point.y = clamp(0L, point.y, page.GetHeight() - GetHeight());
			if (GetLocation() != point)
				SetLocation(point);
			if (!IsVisible())
				SetVisible(true);
			if (stock && stock->IsVisible())
			{
				m_replaced = stock;
				stock->SetVisible(false);
			}
		}

	private:
		UISmartPointer<UIText> m_replaced;
		long m_width = -1;
		int m_value = 0;
		int m_maximum = 0;
		bool m_compact = false;
		bool m_fits = false;
	};

	bool attach(UIPage & page, char const * name)
	{
		// The player status mediator can be rebuilt on the same page, e.g. on
		// a profession change. Reuse our label, never replace a skin's widget.
		if (UIBaseObject * existing = page.GetChild(name))
			return dynamic_cast<Readout *>(existing) != 0;
		UITextStyle * const style = UITextStyleManager::GetInstance()->GetFontForLogicalFont("bold_13");
		if (!style)
			return false;
		UISmartPointer<Readout> label(new Readout(name, *style));
		if (!page.AddChild(label))
			return false;
		page.MoveChild(label, UIBaseObject::Top);
		return page.GetChild(name) == label.pointer();
	}

	bool visibleIn(UIPage const & page, UIWidget const * widget)
	{
		while (widget && widget != &page)
		{
			if (!widget->WillDraw() || widget->GetOpacity() <= 0.f)
				return false;
			widget = widget->GetParentWidget();
		}
		return widget == &page && page.WillDraw();
	}
}

extern "C" int swg_hud_set_v1(unsigned mask)
{
	unsigned empty = 0;
	return mask && !(mask & ~validMask)
		&& __atomic_compare_exchange_n(&s_request, &empty, mask, false, __ATOMIC_RELEASE, __ATOMIC_RELAXED);
}

extern "C" int swg_hud_status_v1()
{
	int const state = __atomic_load_n(&s_status, __ATOMIC_ACQUIRE);
	if (state)
		return state;
	unsigned const request = __atomic_load_n(&s_request, __ATOMIC_ACQUIRE);
	return request && request <= validMask ? 1 : 0;
}

void WasmHud::seal()
{
	// Reserve an invalid mask for a launch without mods. This also prevents a
	// later caller from enabling HUD features in an already running instance.
	unsigned requested = 0;
	if (!__atomic_compare_exchange_n(&s_request, &requested, ~0u, false, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE))
	{
		s_mask = requested;
		__atomic_store_n(&s_status, 1, __ATOMIC_RELEASE);
	}
}

bool WasmHud::enabled(Feature feature)
{
	return (s_mask & feature) != 0;
}

void WasmHud::bindStatus(UIPage & page, Feature feature, bool supported)
{
	if (feature == Vitals)
		bound(feature, supported && attach(page, meterNames[Health]) && attach(page, meterNames[Action]));
	else
		bound(feature, supported && attach(page, meterNames[TargetHealth]));
}

void WasmHud::bindCompass(UIPage & page, UIText * range)
{
	bound(Compass, range && attach(page, compassName));
}

void WasmHud::showMeter(UIPage & page, Meter meter, UIPage * bar, UIText * stockText,
	int current, int maximum, UIPage * sibling)
{
	Readout * const label = dynamic_cast<Readout *>(page.GetChild(meterNames[meter]));
	if (!label)
		return;
	if (!bar || maximum <= 0 || !visibleIn(page, bar) || bar->GetWidth() <= 0 || bar->GetHeight() <= 0)
	{
		label->SetVisible(false);
		return;
	}

	UIPoint center = bar->GetWorldRect().GetCenter();
	long width = std::min(bar->GetWidth(), page.GetWidth());
	bool compact = false;
	if (sibling && visibleIn(page, sibling))
	{
		// Separate the readouts horizontally on thin bars to keep both legible.
		long const otherY = sibling->GetWorldRect().GetCenter().y;
		if (labs(center.y - otherY) < label->GetTextStyle()->GetLeading() + 1)
		{
			compact = true;
			center.y = (center.y + otherY) / 2;
			center.x += meter == Health ? -width / 4 : width / 4;
			width = width / 2 - 2;
		}
	}
	if (label->changed(current, maximum, width, compact))
	{
		char buf[64];
		char const * const prefix = compact ? (meter == Health ? "H " : "A ") : "";
		int const percent = int(100LL * clamp(0, current, maximum) / maximum);
		bool fits = false;
		if (meter != TargetHealth)
		{
			snprintf(buf, sizeof(buf), "%s%d/%d  %d%%", prefix, current, maximum, percent);
			fits = label->fit(Unicode::narrowToWide(buf));
			if (!fits)
			{
				snprintf(buf, sizeof(buf), "%s%d  %d%%", prefix, current, percent);
				fits = label->fit(Unicode::narrowToWide(buf));
			}
			if (!fits)
			{
				snprintf(buf, sizeof(buf), "%s%d", prefix, current);
				fits = label->fit(Unicode::narrowToWide(buf));
			}
		}
		if (!fits)
		{
			snprintf(buf, sizeof(buf), "%s%d%%", prefix, percent);
			label->fit(Unicode::narrowToWide(buf));
		}
	}
	label->position(page, center, stockText);
}

void WasmHud::showCompass(UIPage & page, UIText & range, float theta, int meters)
{
	Readout * const label = dynamic_cast<Readout *>(page.GetChild(compassName));
	if (!label)
		return;
	// Vector::theta() is atan2(x, z), the same bearing that rotates the radar.
	int const degrees = (int(floorf(theta * 360.f / PI_TIMES_2 + 0.5f)) + 360) % 360;
	if (label->changed(degrees, meters, page.GetWidth() - 4))
	{
		static char const * const directions[] = {"N", "NE", "E", "SE", "S", "SW", "W", "NW"};
		char buf[32];
		snprintf(buf, sizeof(buf), "%s %03d", directions[((degrees + 22) / 45) % 8], degrees);
		Unicode::String heading = Unicode::narrowToWide(buf);
		heading.push_back(0x00b0);
		snprintf(buf, sizeof(buf), "  %dm", meters);
		if (!label->fit(heading + Unicode::narrowToWide(buf)))
		{
			snprintf(buf, sizeof(buf), "%03d  %dm", degrees, meters);
			label->fit(Unicode::narrowToWide(buf));
		}
	}
	label->position(page, range.GetWorldRect().GetCenter(), &range);
}
