// Just enough of the engine for SwgCuiOptTerrain.cpp, compiled unchanged. Distances and config are plain variables.
#pragma once
#include <map>
#include <string>
#include <cstring>
#include <cstdio>
namespace Unicode { typedef std::string String; inline String narrowToWide(char const *s) { return s; } inline String narrowToWide(std::string const &s) { return s; } }
enum { TUISliderbar, TUICheckbox, TUIText };
struct UIText; struct UIBaseObject { bool grass = false; UIText *area = 0; UIBaseObject const *GetParent() const { return parent; } UIBaseObject *GetObjectFromPath(char const *p, int) const; bool IsName(char const *) const { return grass; } UIBaseObject *parent = 0; virtual ~UIBaseObject() {} };
struct UIWidget : UIBaseObject { void SetEnabled(bool) {} void SetLocalTooltip(Unicode::String const &) {} };
struct UIText : UIWidget { void SetLocalText(Unicode::String const &) {} };
inline UIBaseObject *UIBaseObject::GetObjectFromPath(char const *, int) const { return area; }
struct UISliderbar : UIWidget {}; struct UICheckbox : UIWidget { void SetChecked(bool) {} void SetLocalText(Unicode::String const &) {} };
struct UIPage : UIWidget {};
struct ConfigFile { static std::map<std::string, float> v; static bool getKeyBool(char const *, char const *k, bool d) { return v.count(k) ? v[k] != 0 : d; } static float getKeyFloat(char const *, char const *k, float d) { return v.count(k) ? v[k] : d; } };
#define B(n) static void set##n(bool) {} static bool get##n() { return true; }
struct ClientProceduralTerrainAppearance { static float grass, bush;
 B(DynamicFarFloraEnabled) B(DynamicNearFloraEnabled) B(StaticNonCollidableFloraEnabled) B(DeferredSpecularTerrainEnabled) static bool getSpecularTerrainCapable() { return true; }
 static float getMaximumThresholdHigh() { return 10; } static float getMaximumThreshold() { return 10; }
 static void setDynamicNearFloraDistance(float f) { grass = f; } static float getDynamicNearFloraDistance() { return grass; }
 static void setStaticNonCollidableFloraDistance(float f) { bush = f; } static float getStaticNonCollidableFloraDistance() { return bush; } };
struct ConfigClientTerrain { static float getHighLevelOfDetailThreshold() { return 4; } static float getThreshold() { return 4; } static bool getDynamicFarFloraEnabled() { return true; } static bool getDynamicNearFloraEnabled() { return true; } static bool getStaticNonCollidableFloraEnabled() { return true; }
 static float getDynamicNearFloraDistanceDefault() { return 32; } static float getStaticNonCollidableFloraDistanceDefault() { return 64; } };
struct TerrainObject { static void setHighLevelOfDetailThreshold(float) {} static float getHighLevelOfDetailThreshold() { return 4; } static void setLevelOfDetailThreshold(float) {} static float getLevelOfDetailThreshold() { return 4; } };
typedef void (*SliderFuncFloat)(int);
float const cs_temporaryStaticPlantDefaultMeters = 192.f;
class SwgCuiOptBase { public: struct S { void (*set)(float); float (*get)(); float (*def)(); float lo, hi; }; static std::map<std::string, S> sliders; static std::map<std::string, UISliderbar> bars; static UICheckbox box; std::string last;
 SwgCuiOptBase(char const *, UIPage &) {} virtual ~SwgCuiOptBase() {}
 void getCodeDataObject(int, UISliderbar *&s, char const *n, bool = false) { last = n; s = &bars[n]; } void getCodeDataObject(int, UICheckbox *&c, char const *, bool = false) { c = &box; }
 template <class R> void registerSlider(UISliderbar &, void (*s)(float), float (*g)(), float (*d)(), float lo, float hi, SliderFuncFloat, R) { S x = {s, g, d, lo, hi}; sliders[last] = x; }
 void registerSlider(UISliderbar &, void (*s)(float), float (*g)(), float (*d)(), float lo, float hi, float) { S x = {s, g, d, lo, hi}; sliders[last] = x; }
 void registerCheckbox(UICheckbox &, void (*)(bool), bool (*)(), bool (*)()) {}
 void setSliderRange(UISliderbar &, float (*d)(), float, float hi) { sliders[last].def = d; sliders[last].hi = hi; } virtual void performActivate() {}
 virtual void queryWidgetValues() {} virtual void resetDefaults(bool c) { if (c) for (auto &i : sliders) i.second.set(i.second.def()); } };
class SwgCuiOptTerrain : public SwgCuiOptBase { public: explicit SwgCuiOptTerrain(UIPage &); void queryWidgetValues(); void resetDefaults(bool); void performActivate(); ~SwgCuiOptTerrain() {} };
