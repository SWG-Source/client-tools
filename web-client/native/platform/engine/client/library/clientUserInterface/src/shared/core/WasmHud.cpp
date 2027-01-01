#include "clientUserInterface/FirstClientUserInterface.h"
#include "clientUserInterface/WasmHud.h"

#include "UIPage.h"
#include "UIText.h"
#include "UITextStyleManager.h"
#include "UnicodeUtils.h"
#include <algorithm>
#include <list>
#include <stdio.h>
#include <stdlib.h>
#include <string>

namespace
{
	unsigned const validMask = WasmHud::Vitals | WasmHud::PrecisionTarget | WasmHud::Compass;
	unsigned s_request = 0;
	int s_status = 0;
	unsigned s_mask = 0; // Immutable on the game thread after main starts.
	unsigned s_bound = 0;

	unsigned const typographySeal = 1u << 31;
	unsigned const stepDownFlag = 4;
	unsigned s_typographyRequest = 0;
	int s_typographyStatus = WasmHud::Unset;
	unsigned s_typography = 0; // Game thread only, set once at seal.

	void reportTypography(WasmHud::TypographyStatus status)
	{
		__atomic_store_n(&s_typographyStatus, int(status), __ATOMIC_RELEASE);
	}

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

	// The logical font resolver can fall back to another point size and writes
	// the resolved style's shared logical name. Walk the actual installed bold
	// face's siblings instead. Never mutate a style used by another widget.
	void largerFaces(UITextStyle & base, UITextStyle * (&faces)[3])
	{
		faces[0] = &base;
		faces[1] = faces[2] = 0;
		UIBaseObject * const fonts = base.GetParent();
		std::string const & name = base.GetName();
		size_t const split = name.rfind('_');
		if (!fonts || split == std::string::npos || !split)
			return;
		char * end = 0;
		long const point = strtol(name.c_str() + split + 1, &end, 10);
		if (*end || point < 11 || point >= 20)
			return;
		std::string const family = name.substr(0, split + 1);
		unsigned slot = 1;
		for (long p = point + 1; p <= 20 && slot <= WasmHud::Largest; ++p)
		{
			char suffix[4];
			snprintf(suffix, sizeof(suffix), "%ld", p);
			UITextStyle * const face = dynamic_cast<UITextStyle *>(fonts->GetChild((family + suffix).c_str()));
			if (face && face->GetLeading() > faces[slot - 1]->GetLeading())
				faces[slot++] = face;
		}
	}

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

		// Only the two Outpost labels on the ground self page receive faces.
		// Rebinding a mediator also invalidates measurements for the old face.
		void configure(UITextStyle * const (&faces)[3])
		{
			for (unsigned i = 0; i <= WasmHud::Largest; ++i)
				m_faces[i] = faces[i];
			if (GetTextStyle() != faces[0])
				SetStyle(faces[0]);
			m_maximum = 0; // All visible meters have a positive maximum.
			m_fits = m_pending = false;
			m_stock = 0;
			SetVisible(false);
		}

		bool configured() const { return m_faces[0].pointer() != 0; }

		// Either readout can be removed when a skin rebuilds its page. Keep
		// the sibling's hidden stock value reachable for the surviving label.
		void rememberPartner(Readout & other)
		{
			m_partnerStock = other.m_replaced.pointer();
		}

		static void restore(UIPage const & page, UISmartPointer<UIText> & replaced)
		{
			if (UIText * stock = replaced.pointer())
			{
				UIWidget const * owner = stock->GetParentWidget();
				while (owner && owner != &page)
					owner = owner->GetParentWidget();
				if (owner == &page && !stock->IsVisible())
					stock->SetVisible(true);
				replaced = 0;
			}
		}

		// On the UI thread only. If this readout hid a skin's value, hand
		// it back to that page. Never unhide a replacement owned elsewhere.
		void withdraw(UIPage const & page)
		{
			SetVisible(false);
			if (configured() && GetTextStyle() != m_faces[0].pointer())
				SetStyle(m_faces[0].pointer());
			restore(page, m_replaced);
			restore(page, m_partnerStock);
			m_stock = 0;
			m_pending = false;
		}

		void releaseFaces(UIPage const & page)
		{
			if (!configured())
				return;
			withdraw(page);
			for (auto & face : m_faces)
				face = 0;
			m_maximum = 0;
		}

		UITextStyle * baseline()
		{
			return m_faces[0].pointer() ? m_faces[0].pointer() : GetTextStyle();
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
			baseline()->MeasureText(text, size);
			size.x += 6;
			size.y += 1;
			if (size.x > m_width)
				return false;
			SetLocalText(text);
			if (m_faces[0].pointer())
			{
				// Cache only the current v1 string. A larger style must never
				// force a shorter number format or lose the compact H/A prefix.
				m_sizes[0] = size;
				for (unsigned i = 1; i <= WasmHud::Largest; ++i)
				{
					UITextStyle * const face = m_faces[i].pointer();
					m_sizes[i] = UISize(0, 0);
					if (!face)
						continue;
					bool complete = true;
					for (auto c : text)
						if (!face->GetCharacter(c) || face->GetCharacter(c) == face->GetCharacter(0))
							complete = false;
					if (!complete)
						continue;
					UISize ink;
					face->MeasureText(text, size);
					face->MeasureText(text, ink, UITextStyle::UseLastCharWidth);
					m_sizes[i] = UISize(std::max(size.x, ink.x) + 6, size.y + 1);
				}
			}
			else
				SetSize(size);
			m_fits = true;
			return true;
		}

		void stage(bool active, UIPoint center, UIText * stock)
		{
			m_pending = active;
			m_center = center;
			m_stock = stock;
		}

		bool pending() const { return m_pending; }
		UIText const * stock() const { return m_stock.pointer(); }

		bool project(UIPage const & page, unsigned step, UIRect & bounds) const
		{
			if (!m_fits || !m_faces[step].pointer() || !m_faces[0]->GetParent()
				|| m_faces[step]->GetParent() != m_faces[0]->GetParent())
				return false;
			UISize const & size = m_sizes[step];
			if (size.x <= 0 || size.x > m_width || size.x > page.GetWidth() || size.y > page.GetHeight())
				return false;
			UIPoint point = m_center - page.GetWorldLocation() - size / 2L;
			point.x = clamp(0L, point.x, page.GetWidth() - size.x);
			point.y = clamp(0L, point.y, page.GetHeight() - size.y);
			bounds = UIRect(point + page.GetWorldLocation() - page.GetScrollLocation(), size);
			for (UIWidget const * w = &page; w; w = w->GetParentWidget())
			{
				UIRect const view = w->GetWorldRect();
				if (bounds.left < view.left || bounds.top < view.top
					|| bounds.right > view.right || bounds.bottom > view.bottom)
					return false;
			}
			return true;
		}

		void present(UIPage const & page, unsigned step)
		{
			if (GetTextStyle() != m_faces[step].pointer())
				SetStyle(m_faces[step].pointer());
			if (m_pending)
			{
				if (m_fits && GetSize() != m_sizes[step])
					SetSize(m_sizes[step]);
				position(page, m_center, m_stock.pointer());
			}
			else
				SetVisible(false);
			m_stock = 0;
			m_pending = false;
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
		UISmartPointer<UIText> m_partnerStock;
		UISmartPointer<UITextStyle> m_faces[3];
		UISize m_sizes[3];
		UIPoint m_center;
		UISmartPointer<UIText> m_stock;
		bool m_pending = false;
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

	bool overlaps(UIRect const & a, UIRect const & b)
	{
		return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
	}

	// Keep neighboring native labels legible. The two stock bar values are
	// already replaced by web.hud/1 and can be visible during a meter update.
	bool coversText(UIPage const & page, UIRect const & h, UIRect const & a,
		Readout const & health, Readout const & action)
	{
		for (auto * child : page.GetChildrenRef())
		{
			UIWidget const * const widget = dynamic_cast<UIWidget const *>(child);
			if (!widget || widget == &health || widget == &action || widget == health.stock()
				|| widget == action.stock() || !widget->WillDraw() || widget->GetOpacity() <= 0.f)
				continue;
			UIRect const rect = widget->GetWorldRect();
			if (!overlaps(h, rect) && !overlaps(a, rect))
				continue;
			if (UIText const * text = dynamic_cast<UIText const *>(widget))
			{
				if (!text->GetLocalText().empty())
					return true;
			}
			else if (UIPage const * nested = dynamic_cast<UIPage const *>(widget))
			{
				if (coversText(*nested, h, a, health, action))
					return true;
			}
		}
		return false;
	}

	void missingVitals(UIPage & page)
	{
		// A rebuilt skin can remove a child after the original bind. Restore
		// either survivor before letting it follow the ordinary v1 path.
		for (unsigned i = WasmHud::Health; i <= WasmHud::Action; ++i)
			if (Readout * label = dynamic_cast<Readout *>(page.GetChild(meterNames[i])))
				label->releaseFaces(page);
		reportTypography(WasmHud::MissingVitals);
	}

	void presentVitals(UIPage & page, Readout & action)
	{
		Readout * const health = dynamic_cast<Readout *>(page.GetChild(meterNames[WasmHud::Health]));
		if (!health || !health->configured())
		{
			missingVitals(page);
			return;
		}
		bool ready = health->pending() && action.pending();
		for (UIWidget const * w = &page; ready && w; w = w->GetParentWidget())
			ready = w->WillDraw() && w->GetOpacity() > 0.f;
		unsigned const requested = s_typography & ~stepDownFlag;
		unsigned step = ready ? requested : 0;
		bool placed = false;
		// Check the original size as well. The visible flag alone does not
		// account for clipping, overlap or a sibling obscuring a readout.
		while (ready)
		{
			UIRect h, a;
			placed = health->project(page, step, h) && action.project(page, step, a)
				&& !overlaps(h, a) && !coversText(page, h, a, *health, action);
			if (placed || !step)
				break;
			step = (s_typography & stepDownFlag) ? step - 1 : 0;
		}
		// The ground mediator calls Health then Action in one synchronous
		// update. Commit one decision before drawing or publishing the status.
		if (placed)
		{
			health->present(page, step);
			action.present(page, step);
			health->rememberPartner(action);
			action.rememberPartner(*health);
		}
		// A stock-sized replacement can still collide. In that case return
		// both labels to the skin and try the complete pair on the next tick.
		if (!placed || !health->WillDraw() || !action.WillDraw()
			|| health->GetOpacity() <= 0.f || action.GetOpacity() <= 0.f)
		{
			health->withdraw(page);
			action.withdraw(page);
			reportTypography(ready ? WasmHud::NoRoom : WasmHud::Waiting);
		}
		else if (step == requested)
			reportTypography(WasmHud::Applied);
		else
			reportTypography(step ? WasmHud::SmallerFallback : WasmHud::StockFallback);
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

extern "C" int swg_typography_set_v1(unsigned step, unsigned overflow)
{
	unsigned const hud = __atomic_load_n(&s_request, __ATOMIC_ACQUIRE);
	if (hud > validMask || !(hud & WasmHud::Vitals)
		|| (step != WasmHud::Larger && step != WasmHud::Largest) || overflow > WasmHud::StepDown)
		return 0;
	unsigned empty = 0;
	unsigned const request = step | (overflow == WasmHud::StepDown ? stepDownFlag : 0);
	return __atomic_compare_exchange_n(&s_typographyRequest, &empty, request, false, __ATOMIC_RELEASE, __ATOMIC_RELAXED);
}

extern "C" int swg_typography_status_v1()
{
	int const status = __atomic_load_n(&s_typographyStatus, __ATOMIC_ACQUIRE);
	if (status)
		return status;
	return (__atomic_load_n(&s_typographyRequest, __ATOMIC_ACQUIRE) & ~typographySeal) ? WasmHud::Waiting : WasmHud::Unset;
}

void WasmHud::seal()
{
	s_typography = __atomic_fetch_or(&s_typographyRequest, typographySeal, __ATOMIC_ACQ_REL) & ~typographySeal;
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
	{
		bool const attached = supported && attach(page, meterNames[Health]) && attach(page, meterNames[Action]);
		bound(feature, attached);
		if (s_typography)
		{
			if (!attached)
			{
				missingVitals(page);
				return;
			}
			Readout & health = *static_cast<Readout *>(page.GetChild(meterNames[Health]));
			Readout & action = *static_cast<Readout *>(page.GetChild(meterNames[Action]));
			UITextStyle * faces[3];
			UITextStyle * const base = health.baseline()->GetParent() ? health.baseline()
				: UITextStyleManager::GetInstance()->GetFontForLogicalFont("bold_13");
			if (!base)
			{
				missingVitals(page);
				return;
			}
			largerFaces(*base, faces);
			health.withdraw(page);
			action.withdraw(page);
			health.configure(faces);
			action.configure(faces);
			reportTypography(Waiting);
		}
	}
	else
		bound(feature, supported && attach(page, meterNames[TargetHealth]));
}

void WasmHud::suspendVitals(UIPage & page)
{
	if (!s_typography)
		return;
	// The hidden mediator can stop updating entirely. Clear an earlier
	// placement before the bootstrap thread samples it as current.
	bool complete = true;
	for (unsigned i = Health; i <= Action; ++i)
	{
		Readout * const label = dynamic_cast<Readout *>(page.GetChild(meterNames[i]));
		if (label && label->configured())
			label->withdraw(page);
		else
			complete = false;
	}
	reportTypography(complete ? Waiting : MissingVitals);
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
	{
		if (s_typography && meter != TargetHealth)
			missingVitals(page);
		return;
	}
	bool const paired = s_typography && meter != TargetHealth && label->configured();
	if (!bar || maximum <= 0 || !visibleIn(page, bar) || bar->GetWidth() <= 0 || bar->GetHeight() <= 0)
	{
		if (paired)
		{
			label->stage(false, UIPoint(0, 0), 0);
			if (meter == Action)
				presentVitals(page, *label);
		}
		else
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
		if (labs(center.y - otherY) < label->baseline()->GetLeading() + 1)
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
	if (paired)
	{
		label->stage(true, center, stockText);
		if (meter == Action)
			presentVitals(page, *label);
	}
	else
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
