//======================================================================
//
// SwgCuiOptTerrain.cpp
// copyright (c) 2003 Sony Online Entertainment
//
//======================================================================

#include "swgClientUserInterface/FirstSwgClientUserInterface.h"
#include "swgClientUserInterface/SwgCuiOptTerrain.h"

#include "UICheckbox.h"
#include "UIPage.h"
#include "UISliderbar.h"
#include "clientObject/ShadowVolume.h"
#include "clientTerrain/ClientProceduralTerrainAppearance.h"
#include "clientTerrain/ConfigClientTerrain.h"
#include "sharedTerrain/TerrainObject.h"

//======================================================================

extern float classicShippedOption(char const *section, char const *name, float original);

namespace
{
	// A slider that ends below the shipped value would lower it at the first touch.
	float atLeast (float const end, float const shipped)
	{
		return shipped > end ? shipped : end;
	}

	float shippedHighThreshold ()
	{
		return classicShippedOption ("ClientProceduralTerrainAppearance_LevelOfDetail", "forceHighThreshold", ConfigClientTerrain::getHighLevelOfDetailThreshold ());
	}

	float shippedThreshold ()
	{
		return classicShippedOption ("ClientProceduralTerrainAppearance_LevelOfDetail", "threshold", ConfigClientTerrain::getThreshold ());
	}

	float highEndAllowed () { return atLeast (ClientProceduralTerrainAppearance::getMaximumThresholdHigh (), shippedHighThreshold ()); }
	float highEnd        () { return atLeast (30.0f, shippedHighThreshold ()); }
	float lowEndAllowed  () { return atLeast (ClientProceduralTerrainAppearance::getMaximumThreshold (), shippedThreshold ()); }
	float lowEnd         () { return atLeast (8.0f, shippedThreshold ()); }
}

SwgCuiOptTerrain::SwgCuiOptTerrain (UIPage & page) :
SwgCuiOptBase ("SwgCuiOptTerrain", page)
{
	UISliderbar * slider = 0;
	UICheckbox * checkbox = 0;

	getCodeDataObject (TUISliderbar, slider, "sliderTerrainThresholdHigh");
	registerSlider (*slider, TerrainObject::setHighLevelOfDetailThreshold, TerrainObject::getHighLevelOfDetailThreshold, shippedHighThreshold, 1.f, highEndAllowed (), highEnd ());

	getCodeDataObject (TUISliderbar, slider, "sliderTerrainThreshold");
	registerSlider (*slider, TerrainObject::setLevelOfDetailThreshold, TerrainObject::getLevelOfDetailThreshold, shippedThreshold, 1.f, lowEndAllowed (), lowEnd ());

	getCodeDataObject (TUICheckbox, checkbox, "checkFloraFarRadial");
	registerCheckbox (*checkbox, ClientProceduralTerrainAppearance::setDynamicFarFloraEnabled, ClientProceduralTerrainAppearance::getDynamicFarFloraEnabled, ConfigClientTerrain::getDynamicFarFloraEnabled);

	getCodeDataObject (TUICheckbox, checkbox, "checkFloraNearRadial");
	registerCheckbox (*checkbox, ClientProceduralTerrainAppearance::setDynamicNearFloraEnabled, ClientProceduralTerrainAppearance::getDynamicNearFloraEnabled, ConfigClientTerrain::getDynamicNearFloraEnabled);

	getCodeDataObject (TUICheckbox, checkbox, "checkFloraNonCollidable");
	registerCheckbox (*checkbox, ClientProceduralTerrainAppearance::setStaticNonCollidableFloraEnabled, ClientProceduralTerrainAppearance::getStaticNonCollidableFloraEnabled, ConfigClientTerrain::getStaticNonCollidableFloraEnabled);

	getCodeDataObject (TUISliderbar, slider, "sliderFloraNearRadialDistance");
	registerSlider (*slider, ClientProceduralTerrainAppearance::setDynamicNearFloraDistance, ClientProceduralTerrainAppearance::getDynamicNearFloraDistance, ConfigClientTerrain::getDynamicNearFloraDistanceDefault, 16.f, 64.f, 64.f);

	getCodeDataObject (TUISliderbar, slider, "sliderFloraNonCollidableDistance");
	registerSlider (*slider, ClientProceduralTerrainAppearance::setStaticNonCollidableFloraDistance, ClientProceduralTerrainAppearance::getStaticNonCollidableFloraDistance, ConfigClientTerrain::getStaticNonCollidableFloraDistanceDefault, 32.f, 128.f, 128.f);

	getCodeDataObject (TUICheckbox, checkbox, "checkSpecular");
	registerCheckbox (*checkbox, ClientProceduralTerrainAppearance::setDeferredSpecularTerrainEnabled, ClientProceduralTerrainAppearance::getDeferredSpecularTerrainEnabled, ClientProceduralTerrainAppearance::getSpecularTerrainCapable);

	if (!ClientProceduralTerrainAppearance::getSpecularTerrainCapable())
	{
		checkbox->SetEnabled(false);
		checkbox->SetChecked(false);
	}
	else
		checkbox->SetEnabled(true);
}

//======================================================================

void SwgCuiOptTerrain::performActivate()
{
	UISliderbar * slider = 0;
	getCodeDataObject (TUISliderbar, slider, "sliderTerrainThresholdHigh");
	setSliderRange (*slider, shippedHighThreshold, highEndAllowed (), highEnd ());
	getCodeDataObject (TUISliderbar, slider, "sliderTerrainThreshold");
	setSliderRange (*slider, shippedThreshold, lowEndAllowed (), lowEnd ());
	getCodeDataObject (TUISliderbar, slider, "sliderFloraNearRadialDistance");
	setSliderRange (*slider, ConfigClientTerrain::getDynamicNearFloraDistanceDefault, 64.f, 64.f);
	getCodeDataObject (TUISliderbar, slider, "sliderFloraNonCollidableDistance");
	setSliderRange (*slider, ConfigClientTerrain::getStaticNonCollidableFloraDistanceDefault, 128.f, 128.f);

	SwgCuiOptBase::performActivate();
}

//======================================================================

void SwgCuiOptTerrain::queryWidgetValues()
{
	SwgCuiOptBase::queryWidgetValues();
}

void SwgCuiOptTerrain::resetDefaults(bool confirmed)
{
	SwgCuiOptBase::resetDefaults(confirmed);
}
