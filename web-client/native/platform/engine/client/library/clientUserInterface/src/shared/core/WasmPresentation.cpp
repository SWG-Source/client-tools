#include "clientUserInterface/FirstClientUserInterface.h"
#include "clientUserInterface/WasmPresentation.h"

#include "clientAudio/WasmSoundTag.h"
#include "sharedFoundation/Clock.h"
#include "sharedFoundation/FormattedString.h"
#include "sharedFoundation/Os.h"
#include "UICanvas.h"
#include "UIImage.h"
#include "UIImageStyle.h"
#include "UIManager.h"
#include "UIPage.h"
#include "UIText.h"
#include "UITextStyleManager.h"
#include "UITooltipStyle.h"
#include "UnicodeUtils.h"
#include <algorithm>
#include <list>
#include <string.h>

namespace
{
	using namespace WasmPresentation;
	unsigned const custom = 255, sealed = 0x100, used = 0x200, invalid = 0x400, writing = 0x800;
	// The longest accepted payload is a 24-character Latin-1 label. The
	// additional byte stays zero for the native formatted string reader.
	unsigned const maximum = 24;
	struct Selection { unsigned word; unsigned choice; unsigned char data[maximum + 1]; };
	Selection requests[Captions + 1] = {};

	bool letter(unsigned ch)
	{
		return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') ||
			(ch >= 0xc0 && ch <= 0xd6) || (ch >= 0xd8 && ch <= 0xf6) || (ch >= 0xf8 && ch <= 0xff);
	}

	bool validRecord(int slot, unsigned char const * bytes, unsigned length)
	{
		if (length < 3 || length > maximum + 3 || bytes[0] != 1 || bytes[1] != slot)
			return false;
		if (length == 3)
			return bytes[2] == 1 || bytes[2] == 2;
		if (bytes[2] != custom)
			return false;
		unsigned char const * const p = bytes + 3;
		unsigned const n = length - 3;
		switch (slot)
		{
		case Readout:
		case Icons:
		case MapStyle:
			return n == 3 && (p[0] >= 128 || p[1] >= 128 || p[2] >= 128) &&
				!(p[0] == 255 && p[1] == 213 && p[2] == 116) &&
				!(p[0] == 137 && p[1] == 234 && p[2] == 255);
		case Layout:
			// Anchor, x + 8 and y + 8. Never move the bottom anchor below its cell.
			return n == 3 && p[0] <= 1 && p[1] <= 16 && p[2] <= (p[0] ? 8 : 16) &&
				!(p[1] == 8 && p[2] == (p[0] ? 7 : 8));
		case Strings:
			// The radar uses narrowToWide, which copies unsigned octets
			// one-for-one. Leave control codes and substitutions impossible.
			if (!n || n > maximum || !letter(p[0]) || !letter(p[n - 1]))
				return false;
			for (unsigned i = 1; i + 1 < n; ++i)
				if (!letter(p[i]) && ((p[i] != ' ' && p[i] != '-' && p[i] != 39) || !letter(p[i - 1])))
					return false;
			return !(n == 8 && memcmp(p, "Distance", 8) == 0) && !(n == 5 && memcmp(p, "Range", 5) == 0);
		case InputHints:
			return n == 2 && p[0] <= 3 && p[1] <= 1 && (p[0] >= 2 || p[1]);
		case Captions:
			if (n == 2)
			{
				unsigned const duration = p[0] + 256u * p[1];
				return duration >= 1000 && duration <= 8000 && duration != 2000 && duration != 4000;
			}
			return false;
		default:
			return false;
		}
	}

	unsigned choice(Slot slot) { return requests[slot].choice; }
	void applied(Slot slot)
	{
		if (requests[slot].choice && !(__atomic_load_n(&requests[slot].word, __ATOMIC_RELAXED) & used))
			__atomic_fetch_or(&requests[slot].word, used, __ATOMIC_RELEASE);
	}
	void incompatible(Slot slot)
	{
		requests[slot].choice = 0;
		__atomic_fetch_or(&requests[slot].word, invalid, __ATOMIC_RELEASE);
	}

	UIColor tint(Slot slot)
	{
		if (choice(slot) == custom)
		{
			unsigned char const * const rgb = requests[slot].data;
			return UIColor(rgb[0], rgb[1], rgb[2]);
		}
		return choice(slot) == 1 ? UIColor(255, 213, 116) : UIColor(137, 234, 255);
	}

	bool english()
	{
		return UIManager::gUIManager().GetLocale() == UIManager::L_usa;
	}

	bool inside(UIRect const & inner, UIRect const & outer)
	{
		return inner.left < inner.right && inner.top < inner.bottom &&
			inner.left >= outer.left && inner.right <= outer.right &&
			inner.top >= outer.top && inner.bottom <= outer.bottom;
	}

	bool overlaps(UIRect const & a, UIRect const & b)
	{
		return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
	}

	bool visible(UIWidget const * widget, UIRect const & rect)
	{
		UIPage const * const root = UIManager::gUIManager().GetRootPage();
		for (; widget; widget = widget->GetParentWidget())
		{
			if (!widget->WillDraw() || widget->GetOpacity() <= 0.f || !inside(rect, widget->GetWorldRect()))
				return false;
			if (widget == root)
				return true;
		}
		return false;
	}

	// Keep the stock label unless the installed face covers the whole
	// replacement at the player's current scale, including its shadow.
	bool measure(UITextStyle * face, Unicode::String const & value, UISize & size)
	{
		if (!face || value.empty() || value.size() > 64)
			return false;
		for (auto c : value)
			if (!face->GetCharacter(c) || face->GetCharacter(c) == face->GetCharacter(0))
				return false;
		UISize ink;
		face->MeasureText(value, size);
		face->MeasureText(value, ink, UITextStyle::UseLastCharWidth);
		size.x = std::max(ink.x, size.x) + 2;
		size.y = std::max(ink.y, size.y) + 1;
		return true;
	}

	bool fits(UIText & widget, Unicode::String const & value, UISize const & bounds)
	{
		UISize size;
		UIRect const & margin = widget.GetMargin();
		return measure(widget.GetTextStyle(), value, size) &&
			size.x + margin.left + margin.right <= bounds.x &&
			size.y + margin.top + margin.bottom <= bounds.y;
	}

	// Match UIManager's inherited tooltip style. Check the custom label
	// with the exact numeric suffix that this radar contact will display.
	bool tooltipFits(UIPage const & radar, char const * label, float metres)
	{
		UITooltipStyle const * style = nullptr;
		for (UIWidget const * widget = &radar; widget && !style; widget = widget->GetParentWidget())
			style = widget->GetTooltipStyle();
		UIString font;
		if (!style || !style->GetProperty(UITooltipStyle::PropertyName::TextStyle, font) || font.empty())
			return false;
		UITextStyle * const face = UITextStyleManager::GetInstance()->GetFontForLogicalFont(font);
		FormattedString<128> text;
		UIString const line = Unicode::narrowToWide(text.sprintf("%s: %.0fm", label, metres));
		UISize size;
		if (!measure(face, line, size))
			return false;
		UISize const rendered = style->Measure(line);
		return rendered.y > 0 && rendered.y == style->Measure(Unicode::narrowToWide("Distance")).y;
	}

	bool positionTimer(UIText & timer, UIWidget const & button, UIPage const & keys,
		Unicode::String const & value)
	{
		// Place the unmodified native widget around the requested 30 by 16
		// content box. Do not resize a skin's widget or write saved positions.
		UISize const extent(30, 16);
		UISize const size = timer.GetSize();
		UISize const available(std::min(extent.x, size.x), std::min(extent.y, size.y));
		if (!fits(timer, value, available))
			return false;
		UIRect const cell = button.GetWorldRect();
		UIPoint const center = cell.GetCenter();
		bool const adjusted = choice(Layout) == custom;
		unsigned char const * const offsets = requests[Layout].data;
		bool const bottom = adjusted ? offsets[0] != 0 : choice(Layout) == 2;
		long const x = center.x + (adjusted ? int(offsets[1]) - 8 : 0);
		long const y = (bottom ? cell.bottom : center.y) + (adjusted ? int(offsets[2]) - 8 : bottom ? -1 : 0);
		UIRect const box(UIPoint(x - extent.x / 2, y - (bottom ? extent.y : extent.y / 2)), extent);
		UIRect const target(UIPoint(x - size.x / 2, y - (bottom ? size.y : size.y / 2)), size);
		UIWidget const * const parent = timer.GetParentWidget();
		if (!inside(box, cell) || !inside(target, cell) || !visible(parent, target))
			return false;
		if (keys.WillDraw() && keys.GetOpacity() > 0.f)
		{
			for (auto * child : keys.GetChildrenRef())
			{
				UIText const * const legend = dynamic_cast<UIText const *>(child);
				if (legend && legend->WillDraw() && legend->GetOpacity() > 0.f &&
					!legend->GetLocalText().empty() && overlaps(legend->GetWorldRect(), target))
					return false;
			}
		}
		UIPoint const stock = timer.GetLocation();
		timer.SetLocation(target.Location() - parent->GetWorldLocation() + parent->GetScrollLocation());
		if (timer.GetWorldRect() == target)
			return true;
		timer.SetLocation(stock);
		return false;
	}

	bool sourceFits(UIImage & image)
	{
		UICanvas const * canvas = image.GetCanvas();
		UIRect rect;
		bool region = image.GetSourceRect(rect);
		if (UIImageStyle const * style = image.GetImageStyle())
		{
			// This one-state tint does not claim an animated atlas family.
			if (style->GetChildCount() > 1)
				return false;
			canvas = style->GetSourceCanvas();
			rect = style->GetSourceRect();
			region = true;
		}
		if (!canvas)
			return false;
		UISize bounds;
		canvas->GetSize(bounds);
		return bounds.x > 0 && bounds.y > 0 && (!region || inside(rect, UIRect(bounds)));
	}

	char const captionName[] = "OutpostBackpackCaption";
	bool toolbarFocused = false;
	UISize toolbarSize(0, 0);
	unsigned captionSince = 0;
	bool showingCaption = false;

	class Caption : public UIText
	{
	public:
		Caption(UITextStyle & style, Unicode::String const & phrase)
		{
			SetName(captionName);
			SetTransient(true);
			SetSelectable(false);
			SetTextSelectable(false);
			SetGetsInput(false);
			SetAbsorbsInput(false);
			SetVisible(false);
			SetStyle(&style);
			SetTextAlignment(UITextStyle::Center);
			SetTextAlignmentVertical(TAV_center);
			SetMaxLines(1);
			SetTextColor(UIColor::white);
			SetDropShadow(true);
			SetBackgroundColor(UIColor::black);
			SetBackgroundOpacity(0.85f);
			SetPreLocalized(true);
			SetLocalText(phrase);
		}
	};

	void removeCaption(UIPage & toolbar)
	{
		if (!showingCaption)
			return;
		showingCaption = false;
		UIPage * const parent = dynamic_cast<UIPage *>(toolbar.GetParentWidget());
		if (parent)
			if (Caption * const label = dynamic_cast<Caption *>(parent->GetChild(captionName)))
			{
				label->SetVisible(false);
				parent->RemoveChild(label);
			}
	}

	// Check only six bounded positions in the owning workspace. Never move
	// another mediator, force its contents visible or intercept a click.
	bool positionCaption(UIPage & parent, UIPage & toolbar, Caption & label)
	{
		UIRect const bounds = toolbar.GetWorldRect();
		UISize const size = label.GetSize();
		long const x[] = {bounds.GetCenter().x - size.x / 2, bounds.left, bounds.right - size.x};
		long const y[] = {bounds.top - size.y - 4, bounds.bottom + 4};
		for (long top : y)
			for (long left : x)
			{
				UIRect const target(UIPoint(left, top), size);
				if (!visible(&parent, target))
					continue;
				bool free = true;
				for (auto * child : parent.GetChildrenRef())
				{
					UIWidget const * const widget = dynamic_cast<UIWidget const *>(child);
					// CuiWorkspace's full-page GlassPane animates window bounds.
					// Keep it in front of the caption without treating it as a window.
					if (widget && widget->IsName("GlassPane") && !widget->GetsInput() && !widget->GetStyle())
						continue;
					if (widget && widget != &label && widget->WillDraw() && widget->GetOpacity() > 0.f &&
						overlaps(target, widget->GetWorldRect()))
					{
						free = false;
						break;
					}
				}
				if (free)
				{
					label.SetLocation(target.Location() - parent.GetWorldLocation() + parent.GetScrollLocation());
					if (label.GetWorldRect() == target)
						return true;
				}
			}
		return false;
	}

	void updateCaption(UIPage & toolbar, bool active)
	{
		UIPage * const parent = dynamic_cast<UIPage *>(toolbar.GetParentWidget());
		bool const eligible = active && parent && english();
		WasmSoundTag::listenForCaption(eligible);
		if (!eligible)
		{
			removeCaption(toolbar);
			return;
		}

		unsigned const now = static_cast<unsigned>(Clock::timeMs());
		bool const heard = WasmSoundTag::takeCaption();
		if (heard)
			captionSince = now;
		unsigned const duration = choice(Captions) == custom ?
			requests[Captions].data[0] + 256u * requests[Captions].data[1] : choice(Captions) == 1 ? 2000u : 4000u;
		if (showingCaption && now - captionSince >= duration)
			removeCaption(toolbar);
		if (!heard && !showingCaption)
			return;

		Caption * label = dynamic_cast<Caption *>(parent->GetChild(captionName));
		if (!label)
		{
			showingCaption = false;
			if (!heard || parent->GetChild(captionName))
				return;
			UITextStyle * const face = UITextStyleManager::GetInstance()->GetFontForLogicalFont("bold_13");
			Unicode::String const phrase = Unicode::narrowToWide("[Backpack opens]");
			UISize size;
			if (!measure(face, phrase, size))
				return;
			UISmartPointer<Caption> fresh(new Caption(*face, phrase));
			fresh->SetSize(size + UISize(14, 8));
			if (!parent->AddChild(fresh))
				return;
			label = fresh.pointer();
			parent->MoveChild(label, UIBaseObject::Bottom);
			showingCaption = true;
		}
		if (!positionCaption(*parent, toolbar, *label))
		{
			removeCaption(toolbar);
			return;
		}
		label->SetVisible(true);
		applied(Captions);
	}
}

extern "C" int swg_presentation_revision_v1()
{
	return 2;
}

extern "C" int swg_presentation_set_v1(int slot, unsigned char const * bytes, int length)
{
	if (slot < WasmPresentation::Readout || slot > WasmPresentation::Captions)
		return -1;
	unsigned char record[3 + maximum + 1] = {};
	if (bytes && length >= 3 && length <= int(3 + maximum))
		memcpy(record, bytes, length);
	bool const valid = validRecord(slot, record, static_cast<unsigned>(length));
	Selection & request = requests[slot];
	unsigned empty = 0;
	if (!__atomic_compare_exchange_n(&request.word, &empty, valid ? writing : invalid,
		false, __ATOMIC_ACQ_REL, __ATOMIC_RELAXED))
		return -2;
	if (!valid)
		return -1;
	memcpy(request.data, record + 3, sizeof(request.data));
	unsigned pending = writing;
	if (!__atomic_compare_exchange_n(&request.word, &pending, unsigned(record[2]), false, __ATOMIC_RELEASE, __ATOMIC_RELAXED))
	{
		// The game sealed the module during this request. No partial
		// payload may become visible through the UI-thread selection.
		__atomic_fetch_or(&request.word, invalid, __ATOMIC_RELEASE);
		return -2;
	}
	return 1;
}

extern "C" int swg_presentation_status_v1(int slot)
{
	if (slot < WasmPresentation::Readout || slot > WasmPresentation::Captions)
		return -1;
	unsigned const word = __atomic_load_n(&requests[slot].word, __ATOMIC_ACQUIRE);
	if ((word & invalid) || (word & (writing | sealed)) == (writing | sealed))
		return -1;
	if (!(word & 0xff))
		return 0;
	// Registration is distinct from a visible or audible first use.
	return (word & used) ? 2 : (word & sealed) ? 3 : 1;
}

void WasmPresentation::seal()
{
	for (int i = Readout; i <= Captions; ++i)
	{
		unsigned const word = __atomic_fetch_or(&requests[i].word, sealed, __ATOMIC_ACQ_REL);
		if (!(word & sealed))
			requests[i].choice = word & 0xff;
	}
}

bool WasmPresentation::enabled(Slot slot)
{
	return choice(slot) != 0;
}

void WasmPresentation::cooldown(UIText & timer, UIWidget const & button, UIPage const & keys, int seconds)
{
	if ((!enabled(Readout) && !enabled(Layout)) || !timer.WillDraw() || seconds <= 0)
		return;
	Unicode::String value = Unicode::intToWide(seconds);
	if (timer.IsPreLocalized() || timer.IsEditable() || timer.GetLocalText() != value)
		return;
	bool formattedReadout = false;
	if (enabled(Readout))
	{
		Unicode::String const formatted = value + Unicode::narrowToWide("s");
		if (fits(timer, formatted, timer.GetSize()))
		{
			timer.SetText(formatted);
			if (timer.GetLocalText() == formatted)
			{
				timer.SetTextColor(tint(Readout));
				value = formatted;
				formattedReadout = true;
			}
			else
				timer.SetText(value);
		}
	}
	if (enabled(Layout) && positionTimer(timer, button, keys, value))
		applied(Layout);
	if (formattedReadout && visible(&timer, timer.GetWorldRect()))
		applied(Readout);
}

void WasmPresentation::radarIcon(UIImage & image, UIWidget & owner)
{
	if (!enabled(Icons))
		return;
	if (image.GetParentWidget() != &owner || image.GetSize() != UISize(32, 32) ||
		!inside(image.GetRect(), UIRect(owner.GetSize())) || !sourceFits(image))
	{
		incompatible(Icons);
		return;
	}
	if (owner.GetLocalTooltip().empty())
	{
		if (!image.GetLocalTooltip().empty())
			owner.SetLocalTooltip(image.GetLocalTooltip());
		else if (english())
			owner.SetLocalTooltip(Unicode::narrowToWide("Radar"));
		else
		{
			incompatible(Icons);
			return;
		}
	}
	if (image.GetLocalTooltip().empty())
		image.SetLocalTooltip(owner.GetLocalTooltip());
	// This image is the workspace icon's own copy. Never tint its source
	// template, the shared atlas, or any live radar contact.
	image.SetColor(tint(Icons));
	applied(Icons);
}

char const * WasmPresentation::distanceLabel(UIPage const & radar, char const * original, float metres)
{
	if (!enabled(Strings))
		return original;
	// SHA-256 of the exact UTF-8 bytes of "Distance" is pinned by the
	// encoder. Compare those same bytes here, leaving format tokens native.
	if (!english() || strcmp(original, "Distance") != 0)
	{
		incompatible(Strings);
		return original;
	}
	char const * const label = choice(Strings) == custom ? reinterpret_cast<char const *>(requests[Strings].data) :
		choice(Strings) == 1 ? "Range" : "Dist.";
	if (choice(Strings) == custom && !tooltipFits(radar, label, metres))
		return original;
	applied(Strings);
	return label;
}

void WasmPresentation::binding(UIText & label)
{
	if (!enabled(InputHints) || !Os::isFocused())
		return;
	Unicode::String const & native = label.GetLocalText();
	bool const adjusted = choice(InputHints) == custom;
	unsigned const frame = adjusted ? requests[InputHints].data[0] : choice(InputHints) - 1;
	bool const pad = adjusted && requests[InputHints].data[1];
	if (native.size() > (pad ? 60 : 62))
		return;
	bool const mapped = !native.empty();
	char const * const left[] = { "[", "(", "{", "|" };
	char const * const right[] = { "]", ")", "}", "|" };
	Unicode::String const gap = Unicode::narrowToWide(pad ? " " : "");
	Unicode::String const framed = native.empty() ? Unicode::narrowToWide("-") :
		Unicode::narrowToWide(left[frame]) + gap + native + gap + Unicode::narrowToWide(right[frame]);
	if (fits(label, framed, label.GetSize()))
	{
		label.SetLocalText(framed);
		if (mapped && label.GetLocalText() == framed && visible(&label, label.GetWorldRect()))
			applied(InputHints);
	}
}

void WasmPresentation::mapMarker(UIWidget & button, UIText & name, UIText const & original, bool city)
{
	if (!enabled(MapStyle))
		return;
	// The mediator reuses text objects across categories. Buttons already
	// restore their sample properties and waypoint colors on each use.
	name.SetTextColor(city ? tint(MapStyle) : original.GetTextColor());
	name.SetDropShadow(city || original.GetDropShadow());
	if (city)
	{
		button.SetColor(tint(MapStyle));
		applied(MapStyle);
	}
}

bool WasmPresentation::updateToolbar(UIPage & toolbar)
{
	if (!enabled(InputHints) && !enabled(Captions))
		return false;
	bool const focused = Os::isFocused() && visible(&toolbar, toolbar.GetWorldRect());
	bool const refresh = focused != toolbarFocused || toolbar.GetSize() != toolbarSize;
	toolbarFocused = focused;
	toolbarSize = toolbar.GetSize();
	if (enabled(Captions))
		updateCaption(toolbar, focused);
	return refresh && enabled(InputHints);
}

void WasmPresentation::hideToolbar(UIPage & toolbar)
{
	toolbarFocused = false;
	if (enabled(Captions))
	{
		WasmSoundTag::listenForCaption(false);
		removeCaption(toolbar);
	}
}
