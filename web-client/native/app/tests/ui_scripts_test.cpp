// ui_scripts_test.cpp: R2-GU-01/02/03. The real ui.a, headless (no renderer).
//   unit <native_hash.tsv>    hash equals the native x64 instructions' value; scripts, effectors, attribute order, fonts
//   load <ui dir>             load the shipped ui_root.ui like CuiManager::install, then fire every event on every widget
#include "_precompile.h"
#include "UIStlFwd.h"
#include <map>
#include <vector>
#include <list>
#include <string>
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <emscripten.h>
#include <emscripten/threading.h>
#include "UILowerString.h"
#include "UIBaseObject.h"
#include "UIWidget.h"
#include "UIPage.h"
#include "UIButton.h"
#include "UICheckbox.h"
#include "UICanvas.h"
#include "UICanvasGenerator.h"
#include "UICursorInterface.h"
#include "UIEffector.h"
#include "UILoader.h"
#include "UILoaderToken.h"
#include "UIManager.h"
#ifndef UNREF
#define UNREF(x) ((void)(x))
#endif
#include "UINullIMEManager.h"
#include "UIPacking.h"
#include "UIScriptEngine.h"
#include "UISoundCanvas.h"
#include "UIStandardLoader.h"
#include "UITextStyle.h"
#include "UITextStyleManager.h"
#include "UIUtils.h"
#include "SetupUi.h"
extern "C" FILE * __real_fopen(const char *, const char *);

static int checks, failures;
static std::map<std::string, int> s_asserts;
extern "C" void swg_assert_log(const char * x, const char * f, int l) // only with an ui.a built against t/shim/assert.h
{ const char * b = strrchr(f, '/'); char t[512]; snprintf(t, sizeof t, "%s:%d %s", b ? b + 1 : f, l, x); if (s_asserts[t]++ == 0) { printf("ASSERT %s\n", t); fflush(stdout); } }
static void ck(bool ok, const char * what, const std::string & got = std::string())
{ ++checks; if (!ok) ++failures; printf("%s %s%s%s\n", ok ? "ok" : "FAIL", what, got.empty() ? "" : ": ", got.c_str()); fflush(stdout); }

static bool slurp(const std::string & p, std::string & out)
{
	FILE * f = __real_fopen(p.c_str(), "rb"); if (!f) return false;
	char b[65536]; size_t n; out.erase(); while ((n = fread(b, 1, sizeof b, f)) > 0) out.append(b, n);
	fclose(f); return true;
}

static std::string s_dir; static int s_missing;
static const UIStandardLoader<UIPage> s_pageLoader;
struct Loader : public UILoader
{
	Loader() { static const char * const n[] = {"CuiWidget3dObjectViewer","CuiWidget3dPaperdoll","CuiWidgetGroundRadar","CuiWidget3dObjectListViewer","CuiGenericRenderer"};
		for (int i = 0; i < 5; ++i) AddToken(n[i], &s_pageLoader); }
	virtual bool LoadStringFromResource(const UINarrowString & r, UINarrowString & out)
	{ if (slurp(s_dir + "/" + r, out) && !out.empty()) return true; ++s_missing; printf("missing include %s\n", r.c_str()); return false; }
};
struct Canvas : public UICanvas { long blts; virtual UIBaseObject * Clone() const { return 0; } Canvas(const UISize & s) : UICanvas(s), blts(0) {}
	virtual void BltFrom(const UICanvas * const, const UIPoint &, const UIPoint &, const UISize &) { ++blts; }
	virtual void BltFromNoScaleOrRotate(const UICanvas * const, const UIPoint &, const UIPoint &, const UISize &) { ++blts; } 
	virtual void RenderQuad(const UICanvas * const, const UIFloatPoint[4], const UIFloatPoint[4], const UIColor[4]) { ++blts; }
	virtual void RenderQuad(const UICanvas * const, const UIFloatPoint[4], const UIFloatPoint[4]) { ++blts; } };
struct Factory : public UICanvasFactory { virtual UICanvas * CreateCanvas(const std::string &, const std::string &) const { return new Canvas(UISize(256,256)); } };
struct Sound : public UISoundCanvas { virtual void Play(const char *) {} };

// counts and times every script; keeps the real engine underneath
struct Engine : public UIScriptEngine
{
	long runs, errors, unresolved; int depth, maxDepth; std::map<std::string, int> errs;
	Engine() : runs(0), errors(0), unresolved(0), depth(0), maxDepth(0) {}
	virtual bool Execute(const UINarrowString & s, UIBaseObject * c, UINarrowString & e)
	{
		++runs; ++depth; maxDepth = std::max(maxDepth, depth);
		if (depth > 200) { printf("FAIL script recursion over 200 on %s: %.120s\n", c ? c->GetName().c_str() : "?", s.c_str()); fflush(stdout); abort(); }
		bool const r = UIScriptEngine::Execute(s, c, e); --depth;
		if (!e.empty()) { ++errors; ++errs[e]; }
		return r;
	}
	virtual bool AssignmentHook(ExpressionTree * l, ExpressionTree *) { ++unresolved; ++errs["unresolved assignment: " + l->value]; return true; }
};
static Engine * engine;

static void install()
{
	SetupUi::Data d; d.m_reportSetFlagsFunction = 0; d.m_reportPrintfFunction = 0; d.m_profilerEnterFunction = 0; d.m_profilerLeaveFunction = 0; d.m_memoryManagerVerifyFunction = 0;
	SetupUi::install(d);
	UIManager & m = UIManager::gUIManager();
	m.SetLocaleByString("en"); m.setUIIMEManager(new UINullIMEManager()); m.SetTooltipDelaySecs(0.5f); m.DrawCursor(false);
	m.SetSoundCanvas(new Sound); engine = new Engine; m.SetScriptEngine(engine); m.AddCanvasFactory(new Factory);
}

static UIPage * loadPage(Loader & l, const char * xml)
{
	UIBaseObject::UIObjectList o; l.LoadFromString(xml, o);
	return o.empty() ? 0 : static_cast<UIPage *>(o.front());
}
static std::string prop(UIBaseObject * o, const char * n) { UIString v; return o->GetProperty(UILowerString(n), v) ? UIUnicode::wideToNarrow(v) : std::string("(none)"); }
static void heartbeat(int ms) { double const t = emscripten_get_now(); while (emscripten_get_now() - t < ms) { emscripten_thread_sleep(17); UIManager::gUIManager().SendHeartbeats(); } }

static unsigned char hexv(char c) { return c <= '9' ? c - '0' : c - 'a' + 10; }
static int unit(const char * tsv)
{
	std::string t; if (!slurp(tsv, t)) { ck(false, "native_hash.tsv readable"); return 1; }
	long n = 0, bad = 0, empty = 0; std::string first; std::vector<std::pair<unsigned long long, std::string> > native;
	for (size_t p = 0; p < t.size(); )
	{
		size_t const e = t.find('\n', p); std::string const l = t.substr(p, e - p); p = e + 1;
		std::string s; for (size_t i = 34; i + 1 < l.size(); i += 2) s += static_cast<char>(hexv(l[i]) << 4 | hexv(l[i+1]));
		unsigned long long const q = strtoull(l.substr(0,16).c_str(), 0, 16), h = strtoull(l.substr(17,16).c_str(), 0, 16);
		UILowerString const u(s); unsigned long long v[2]; memcpy(v, &u, 16); // m_hashQuick, m_hashEqu
		bool const ok = (v[0] == q && v[1] == h) || (v[1] == q && v[0] == h);
		++n; if (!ok) { ++bad; if (first.empty()) { char b[400]; snprintf(b, sizeof b, "'%s' native %016llx/%016llx browser %016llx/%016llx", s.c_str(), q, h, v[0], v[1]); first = b; } }
		if (u.empty()) ++empty;
		native.push_back(std::make_pair(q, s));
	}
	char b[600]; snprintf(b, sizeof b, "%ld names, %ld differ%s%s", n, bad, first.empty() ? "" : ", first ", first.c_str());
	ck(n > 300 && bad == 0, "hash equals native instructions", b);
	snprintf(b, sizeof b, "%ld of %ld report empty", empty, n); ck(empty == 0, "no name reports empty", b);
	ck(!UILowerString("OnShow").empty(), "UILowerString(\"OnShow\").empty() is false");
	ck(UILowerString("").empty() && UILowerString().empty() && UILowerString(static_cast<char const *>("")).startsWith(0), "the empty name still reports empty");
	ck(UILowerString("/Fonts.x").startsWith('/'), "startsWith('/')");

	// order: std::map<UILowerString> iterates exactly as a sort on (native quick hash, stricmp)
	{
		std::map<UILowerString, int> m; for (size_t i = 0; i < native.size(); ++i) m[UILowerString(native[i].second)] = 1;
		std::vector<std::pair<unsigned long long, std::string> > want; std::map<std::string, int> seen;
		for (size_t i = 0; i < native.size(); ++i) { std::string s = native[i].second; for (size_t k = 0; k < s.size(); ++k) s[k] = tolower(s[k]); if (seen[s]++ == 0) want.push_back(std::make_pair(native[i].first, s)); }
		std::sort(want.begin(), want.end());
		size_t i = 0, diff = 0; for (std::map<UILowerString, int>::const_iterator it = m.begin(); it != m.end(); ++it, ++i) if (i >= want.size() || _stricmp(it->first.c_str(), want[i].second.c_str())) ++diff;
		snprintf(b, sizeof b, "%zu names, %zu out of native order", m.size(), diff); ck(diff == 0 && m.size() == want.size(), "attribute order equals native", b);
	}
	install(); Loader l;
	UIPage * p = loadPage(l, "<Page Name='a' Size='10,10' ScrollExtent='10,50'/>");
	ck(p && prop(p, "ScrollExtent") == "10,50", "Size='10,10' ScrollExtent='10,50' keeps 10,50", p ? prop(p, "ScrollExtent") : "no page");

	UIPage * r = loadPage(l, "<Page Name='root' Size='100,100'><Namespace Name='fx'><OpacityEffector Name='fade' Speed='4.00'/></Namespace>"
		"<Page Name='s' Visible='false' Size='20,20' OnShow='parent.t.visible=false&#10;parent.t.opacity=0.5' OnHide='parent.t.visible=true'/>"
		"<Page Name='t' Size='20,20'/><Page Name='e' Visible='false' Size='20,20' OnShowEffector='/fx.fade'/>"
		"<Button Name='b' Size='10,10' OnPress='parent.t.sizey=33'/><Checkbox Name='c1' Checked='true' Size='10,10' OnSet='parent.c2.checked=false'/><Checkbox Name='c2' Checked='true' Size='10,10' OnSet='parent.c1.checked=false'/>"
		"<Page Name='d' Size='9,9' OnDisable='opacity=0.3' OnEnable='opacity=1'/></Page>");
	if (!r) { ck(false, "script page loads"); return 1; }
	r->Link(); UIManager::gUIManager().SetRootPage(r); r->SetVisible(true);
	UIWidget * s = static_cast<UIWidget *>(r->GetChild("s")), * tt = static_cast<UIWidget *>(r->GetChild("t")), * e = static_cast<UIWidget *>(r->GetChild("e"));
	s->SetVisible(true);  ck(!tt->IsVisible(), "OnShow script runs");
	s->SetVisible(false); ck(tt->IsVisible(), "OnHide script runs");
	static_cast<UIButton *>(r->GetChild("b"))->Press(); ck(tt->GetHeight() == 33, "OnPress script runs", prop(tt, "Size"));
	static_cast<UICheckbox *>(r->GetChild("c2"))->SetChecked(false, false); static_cast<UICheckbox *>(r->GetChild("c2"))->SetChecked(true); ck(prop(r->GetChild("c1"), "Checked") == "false", "OnSet clears the other box (commodity search case)", prop(r->GetChild("c1"), "Checked"));
	UIWidget * d = static_cast<UIWidget *>(r->GetChild("d")); d->SetEnabled(false); ck(d->GetOpacity() < 0.31f, "OnDisable script runs"); d->SetEnabled(true); ck(d->GetOpacity() == 1.0f, "OnEnable script runs");
	e->SetVisible(true); heartbeat(600); snprintf(b, sizeof b, "opacity %g", e->GetOpacity()); ck(e->GetOpacity() < 0.05f, "OnShowEffector fades", b);
	return failures != 0;
}

typedef std::vector<UIWidget *> Widgets;
static void collect(UIBaseObject * o, Widgets & w)
{
	if (o->IsA(TUIWidget)) { UIWidget * const x = static_cast<UIWidget *>(o); x->Attach(0); w.push_back(x); }
	UIBaseObject::UIObjectList c; o->GetChildren(c);
	for (UIBaseObject::UIObjectList::iterator i = c.begin(); i != c.end(); ++i) collect(*i, w);
}
static std::map<std::string, std::string> snapshot(const Widgets & w)
{
	std::map<std::string, std::string> r; static const char * const n[] = {"Visible","Enabled","Size","Location","ScrollExtent","Opacity","Checked"};
	for (size_t i = 0; i < w.size(); ++i) { std::string v; for (int k = 0; k < 7; ++k) v += prop(w[i], n[k]) + "|"; char b[24]; snprintf(b, sizeof b, "%06zu ", i); r[b + w[i]->GetFullPath()] = v; }
	return r;
}
static int load(const char * dir)
{
	s_dir = dir; install(); UIManager & m = UIManager::gUIManager(); Loader l;
	double t0 = emscripten_get_now(); UIPage * const root = l.LoadRootPage("ui_root.ui"); if (!root) { ck(false, "ui_root.ui loads"); return 1; }
	double t1 = emscripten_get_now(); UIBaseObject::UIObjectList tops; root->GetChildren(tops); Widgets pages;
	for (UIBaseObject::UIObjectList::iterator i = tops.begin(); i != tops.end(); ++i) if ((*i)->IsA(TUIWidget)) { UIWidget * const w = static_cast<UIWidget *>(*i); w->SetVisible(false); pages.push_back(w); }
	UITextStyleManager::GetInstance()->Initialize(root, l); root->Link(); double t2 = emscripten_get_now();
	root->SetSize(UISize(1920,1080)); root->ForcePackChildren(); m.SetRootPage(root); double t3 = emscripten_get_now();
	printf("load %.0f ms, link %.0f ms, pack %.0f ms, pages %zu, missing includes %d, scripts run while loading %ld\n", t1-t0, t2-t1, t3-t2, pages.size(), s_missing, engine->runs);
	ck(s_missing == 0 && pages.size() > 40, "every include of ui_root.ui loads");
	UITextStyle * const f = UITextStyleManager::GetInstance()->GetFontForLogicalFont(std::string("/Fonts.verdana_bold_12"));
	ck(f && strstr(f->GetName().c_str(), "bold"), "'/Fonts.verdana_bold_12' finds the bold style", f ? f->GetName() : "null");
	Widgets all; collect(root, all); if (const char * o = "/snap") { FILE * fo = __real_fopen(o, "w"); std::map<std::string, std::string> const s = snapshot(all); for (std::map<std::string, std::string>::const_iterator i = s.begin(); i != s.end(); ++i) fprintf(fo, "%s\t%s\n", i->first.c_str(), i->second.c_str()); fclose(fo); }

	static const char * const ev[] = {"OnShow","OnHide","OnEnable","OnDisable","OnPress","OnSet","OnUnset","OnActivate","OnDeactivate","OnHoverIn","OnHoverOut","OnSizeChanged","OnRunScript"};
	std::vector<UILowerString> evn; for (size_t i = 0; i < sizeof ev / sizeof *ev; ++i) evn.push_back(UILowerString(ev[i]));
	Canvas canvas(UISize(1920,1080)); canvas.Attach(0);
	long widgets = 0, natural = 0, effect = 0; double worst = 0, worstFrame = 0; std::string worstN, worstF; long const runs0 = engine->runs;
	root->SetVisible(true); root->SetEnabled(true);
	for (size_t pi = 0; pi < pages.size(); ++pi)
	{
		UIWidget * const page = pages[pi]; Widgets w; collect(page, w); widgets += w.size();
		printf("page %s widgets %zu\n", page->GetName().c_str(), w.size()); fflush(stdout);
#define TIMED(what, code) { double const a = emscripten_get_now(); code; double const z = emscripten_get_now() - a; if (z > worst) { worst = z; worstN = page->GetName() + "." + what; } }
		TIMED("show", page->SetVisible(true));
		for (int fr = 0; fr < 2; ++fr) { double const a = emscripten_get_now(); m.SendHeartbeats(); m.Render(canvas); double const z = emscripten_get_now() - a; if (z > worstFrame) { worstFrame = z; worstF = page->GetName(); } }
		for (size_t i = 0; i < w.size(); ++i)
		{
			UIWidget * const x = w[i]; bool const vis = x->IsVisible(), en = x->IsEnabled(); std::string const nm = x->GetName();
			TIMED(nm + " hide", x->SetVisible(!vis)); TIMED(nm + " show", x->SetVisible(vis));
			TIMED(nm + " disable", x->SetEnabled(!en)); TIMED(nm + " enable", x->SetEnabled(en)); natural += 4;
			if (x->IsA(TUICheckbox)) { UICheckbox * const c = static_cast<UICheckbox *>(x); bool const k = c->IsChecked(); TIMED(nm + " set", c->SetChecked(!k)); TIMED(nm + " unset", c->SetChecked(k)); natural += 2; }
			if (x->IsA(TUIButton)) { TIMED(nm + " press", static_cast<UIButton *>(x)->Press()); ++natural; }
			UIString v; for (size_t k = 0; k < evn.size(); ++k)
			{
				if (x->GetProperty(evn[k], v)) { TIMED(nm + " " + ev[k], m.ExecuteScript(v, x)); }
				if (x->GetProperty(UILowerString(std::string(ev[k]) + "Effector"), v)) { UIEffector * const fx = static_cast<UIEffector *>(x->GetObjectFromPath(v, TUIEffector)); if (fx) { ++effect; x->ExecuteEffector(*fx); } }
			}
		}
		for (int fr = 0; fr < 4; ++fr) { emscripten_thread_sleep(17); double const a = emscripten_get_now(); m.SendHeartbeats(); m.Render(canvas); double const z = emscripten_get_now() - a; if (z > worstFrame) { worstFrame = z; worstF = page->GetName(); } }
		TIMED("hide", page->SetVisible(false));
		for (size_t i = 0; i < w.size(); ++i) m.CancelEffectorsFor(w[i]);
		for (size_t i = 0; i < w.size(); ++i) w[i]->Detach(0);
	}
	printf("events: widgets %ld, state changes %ld, effectors started %ld, scripts run %ld, deepest nesting %d, script errors %ld, unresolved assignments %ld\n", widgets, natural, effect, engine->runs - runs0, engine->maxDepth, engine->errors, engine->unresolved);
	printf("slowest event %.1f ms (%s); slowest frame %.1f ms (%s); blts %ld\n", worst, worstN.c_str(), worstFrame, worstF.c_str(), canvas.blts);
	std::vector<std::pair<int, std::string> > es; for (std::map<std::string, int>::iterator i = engine->errs.begin(); i != engine->errs.end(); ++i) es.push_back(std::make_pair(i->second, i->first));
	std::sort(es.rbegin(), es.rend()); for (size_t i = 0; i < es.size() && i < 25; ++i) printf("  note %d x %s\n", es[i].first, es[i].second.c_str());
	for (std::map<std::string, int>::iterator i = s_asserts.begin(); i != s_asserts.end(); ++i) printf("  assert %d x %s\n", i->second, i->first.c_str());
	ck(engine->runs - runs0 > 1000, "scripts ran on the shipped pages"); ck(worst < 250, "no event over 250 ms"); ck(worstFrame < 250, "no frame over 250 ms");
	return failures != 0;
}
int main(int c, char ** v)
{
	int const r = c > 2 && !strcmp(v[1], "unit") ? unit(v[2]) : c > 2 && !strcmp(v[1], "load") ? load(v[2]) : 2;
	printf("ui_scripts_test %s: %d checks, %d failures\n", c > 1 ? v[1] : "?", checks, failures); fflush(stdout); return r;
}
