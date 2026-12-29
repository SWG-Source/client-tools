//======================================================================
//
// SwgCuiOptGraphics.cpp
// copyright (c) 2003 Sony Online Entertainment
//
//======================================================================

#include "swgClientUserInterface/FirstSwgClientUserInterface.h"
#include "swgClientUserInterface/SwgCuiOptGraphics.h"

#include "UICheckbox.h"
#include "UIPage.h"
#include "UISliderbar.h"
#include "UIUtils.h"
#include "clientAnimation/ConfigClientAnimation.h"
#include "clientGame/Bloom.h"
#include "clientGame/ConfigClientGame.h"
#include "clientGame/FreeChaseCamera.h"
#include "clientGame/Game.h"
#include "clientGame/GroundScene.h"
#include "clientGame/NebulaManagerClient.h"
#include "clientGraphics/Graphics.h"
#include "clientGraphics/PostProcessingEffectsManager.h"
#include "clientGraphics/ShaderCapability.h"
#include "clientGraphics/ShaderPrimitiveSorter.h"
#include "clientObject/ConfigClientObject.h"
#include "clientObject/DetailAppearance.h"
#include "clientObject/ShadowManager.h"
#include "clientParticle/ConfigClientParticle.h"
#include "clientParticle/ParticleEffectAppearance.h"
#include "clientSkeletalAnimation/CharacterLodManager.h"
#include "clientSkeletalAnimation/ConfigClientSkeletalAnimation.h"
#include "clientSkeletalAnimation/SkeletalAppearance2.h"
#include "clientUserInterface/ConfigClientUserInterface.h"
#include "clientUserInterface/CuiPreferences.h"

//======================================================================

extern bool classicShippedOption(char const *section, char const *name, bool original);
extern int classicShippedOption(char const *section, char const *name, int original);
extern float classicShippedOption(char const *section, char const *name, float original);

namespace SwgCuiOptGraphicsNamespace
{

	void setScreenShotTypeBmp (bool screenShotTypeBmp)
	{
		if (screenShotTypeBmp)
			Graphics::setScreenShotFormat (GSSF_bmp);
	}

	bool getScreenShotTypeBmp ()
	{
		return Graphics::getScreenShotFormat () == GSSF_bmp;
	}

	void setScreenShotTypeTga (bool screenShotTypeTga)
	{
		if (screenShotTypeTga)
			Graphics::setScreenShotFormat (GSSF_tga);
	}

	bool getScreenShotTypeTga ()
	{
		return Graphics::getScreenShotFormat () == GSSF_tga;
	}

	void setScreenShotTypeJpg (bool screenShotTypeJpg)
	{
		if (screenShotTypeJpg)
			Graphics::setScreenShotFormat (GSSF_jpg);
	}

	bool getScreenShotTypeJpg ()
	{
		return Graphics::getScreenShotFormat () == GSSF_jpg;
	}

	int getDefaultScreenShotQuality ()
	{
		return 100;
	}

	void setEnableBatchRenderer (bool enableBatchRenderer)
	{
		bool enabled = true;
		float screenFraction = 0.f;
		SkeletalAppearance2::getBatchRenderScreenFraction (enabled, screenFraction);
		SkeletalAppearance2::setBatchRenderScreenFraction(enableBatchRenderer, screenFraction);
	}

	bool getEnableBatchRenderer ()
	{
		bool enabled = true;
		float screenFraction = 0.f;
		SkeletalAppearance2::getBatchRenderScreenFraction (enabled, screenFraction);

		return enabled;
	}

	void setEnableCharacterLodManager (bool enableCharacterLodManager)
	{
		bool enabled = ConfigClientSkeletalAnimation::getLodManagerEnable ();
		float firstLodCount = ConfigClientSkeletalAnimation::getLodManagerFirstLodCount ();
		int everyOtherFrameSkinningCharacterCount = ConfigClientSkeletalAnimation::getLodManagerEveryOtherFrameSkinningCharacterCount ();
		int hardSkinningCharacterCount = ConfigClientSkeletalAnimation::getLodManagerHardSkinningCharacterCount ();
		CharacterLodManager::getConfiguration (enabled, firstLodCount, everyOtherFrameSkinningCharacterCount, hardSkinningCharacterCount);
		CharacterLodManager::setConfiguration (enableCharacterLodManager, firstLodCount, everyOtherFrameSkinningCharacterCount, hardSkinningCharacterCount);
	}

	bool getEnableCharacterLodManager ()
	{
		bool enabled = ConfigClientSkeletalAnimation::getLodManagerEnable ();
		float firstLodCount = ConfigClientSkeletalAnimation::getLodManagerFirstLodCount ();
		int everyOtherFrameSkinningCharacterCount = ConfigClientSkeletalAnimation::getLodManagerEveryOtherFrameSkinningCharacterCount ();
		int hardSkinningCharacterCount = ConfigClientSkeletalAnimation::getLodManagerHardSkinningCharacterCount ();
		CharacterLodManager::getConfiguration (enabled, firstLodCount, everyOtherFrameSkinningCharacterCount, hardSkinningCharacterCount);

		return enabled;
	}

	void setParticleLodBias (float particleLodBias)
	{
		ParticleEffectAppearance::setGlobalLodBias (particleLodBias);
	}

	float getParticleLodBias ()
	{
		return ParticleEffectAppearance::getGlobalLodBias ();
	}

	void setNebulaDensity(float density)
	{
		CuiPreferences::setGlobalNebulaDensity(density);
		NebulaManagerClient::Config::setRegenerate(true);
	}

	void setParticleUserLimit(int userLimit)
	{
		ParticleEffectAppearance::setGlobalUserLimit(userLimit);
	}

	int getParticleUserLimit()
	{
		return ParticleEffectAppearance::getGlobalUserLimit();
	}

	// Controls that have no effect yet. A control comes back by deleting its line here.
	// Headings of the group go when nothing under them is left.
	char const * const s_withoutEffect[] =
	{
		"checkDisableFog",
		"sliderWorldDetailBias",
		"comboNextGenPreset",
		"checkNextGenGl08",
		"checkNextGenD3D9ExSm30",
		"checkNextGenCsmShadows",
		"checkNextGenSsaoGtao",
		"checkNextGenHdrAces",
		"checkNextGenBloom",
		"checkNextGenFxaaSmaa",
		"checkNextGenSsrProbes",
		"checkNextGenVolumetricAtmo",
		"checkNextGenFoliageWind",
		"checkNextGenProjectedDecals",
		"checkNextGenAudioEfxHrtf",
		"checkNextGenGameFeelCamera",
		"checkNextGenGameFeelHaptics",
		"sliderNextGenUiScale",
		0
	};

	// What Default gives back: the shipped value, or the original game's default
	// when the settings files do not name the option.
	namespace Shipped
	{
		int characterShadows () { return classicShippedOption ("ClientObject", "skeletalShadows", 1); }
		bool shadows () { return classicShippedOption ("ClientObject", "renderShadows", ShadowManager::getEnabledDefault ()); }
		bool characterNone () { return characterShadows () == 0; }
		bool characterSimple () { return characterShadows () == 1; }
		bool characterVolumetric () { return characterShadows () == 2; }
		bool meshVolumetric () { return classicShippedOption ("ClientObject", "meshShadows", ShadowManager::getMeshShadowsVolumetricDefault ()); }
		bool meshNone () { return !meshVolumetric (); }
		float shadowDetail () { return classicShippedOption ("ClientObject", "shadowDetailLevel", ShadowManager::getShadowDetailLevelDefault ()); }
		float characterDetail () { return classicShippedOption ("ClientSkeletalAnimation", "lodBias", ConfigClientObject::getDetailLevelBias ()); }
		bool fadeIn () { return classicShippedOption ("ClientObject", "fadeInEnabled", true); }
		bool crossFade () { return classicShippedOption ("ClientObject", "crossFadeEnabled", false); }
		bool heat () { return classicShippedOption ("ClientGraphics/ShaderPrimitiveSorter", "heatShadersEnabled", false); }
		bool antialias () { return Graphics::supportsAntialias () && classicShippedOption ("ClientGraphics/Antialias", "enable", false); }
		bool postProcess () { return PostProcessingEffectsManager::isSupported () && classicShippedOption ("ClientGraphics/PostProcessingEffectsManager", "enable", true); }
		bool bloom () { return PostProcessingEffectsManager::isSupported () && Bloom::isSupported () && classicShippedOption ("ClientGame/Bloom", "enable", true); }
	}

	// A slider that ends below the shipped value would lower it at the first touch.
	float atLeast (float const end, float const shipped)
	{
		return shipped > end ? shipped : end;
	}
}

using namespace SwgCuiOptGraphicsNamespace;

//======================================================================

SwgCuiOptGraphics::SwgCuiOptGraphics (UIPage & page) :
SwgCuiOptBase          ("SwgCuiOptGraphics", page),
m_sliderBrightness     (0),
m_sliderContrast       (0),
m_sliderGamma          (0)
{
	UISliderbar * slider = 0;
	UICheckbox * checkbox = 0;

	getCodeDataObject (TUISliderbar, m_sliderBrightness, "brightnessSlider");
	registerSlider (*m_sliderBrightness, Game::setBrightness, Game::getBrightness, Game::getDefaultBrightness, 0.5f, 1.5f);

	getCodeDataObject (TUISliderbar, m_sliderContrast, "contrastSlider");
	registerSlider (*m_sliderContrast, Game::setContrast, Game::getContrast, Game::getDefaultContrast, 0.5f, 1.5f);

	getCodeDataObject (TUISliderbar, m_sliderGamma, "gammaSlider");
	registerSlider (*m_sliderGamma, Game::setGamma, Game::getGamma, Game::getDefaultGamma, 0.5f, 1.5f);

	getCodeDataObject (TUISliderbar, slider, "sliderFov");
	registerSlider (*slider, GroundScene::setCameraFieldOfViewDegrees, GroundScene::getCameraFieldOfViewDegrees, ConfigClientGame::getCameraFieldOfView, 60.0f, 120.0f);

	getCodeDataObject (TUISliderbar, slider, "sliderFarPlane");
	registerSlider (*slider, GroundScene::setCameraFarPlane, GroundScene::getCameraFarPlane, ConfigClientGame::getCameraFarPlane, 1024.0f, atLeast (4096.0f, ConfigClientGame::getCameraFarPlane ()));

	getCodeDataObject (TUISliderbar, slider, "sliderStaticLodBias");
	registerSlider (*slider, DetailAppearance::setDetailLevelBias, DetailAppearance::getDetailLevelBias, ConfigClientObject::getDetailLevelBias, 0.5f, 2.0f);

	getCodeDataObject (TUISliderbar, slider, "sliderCharacterLodBias");
	registerSlider (*slider, SkeletalAppearance2::setDetailLevelBias, SkeletalAppearance2::getDetailLevelBias, Shipped::characterDetail, 0.5f, 2.0f);

	getCodeDataObject (TUISliderbar, slider, "sliderParticleLodBias");
	registerSlider (*slider, setParticleLodBias, getParticleLodBias, ConfigClientObject::getDetailLevelBias, 0.25f, 1.0f);

	getCodeDataObject (TUISliderbar, slider, "sliderNebulaDensity");
	registerSlider (*slider, SwgCuiOptGraphicsNamespace::setNebulaDensity, CuiPreferences::getGlobalNebulaDensity, CuiPreferences::getGlobalNebulaDensityDefault, 1.0f, 120.0f);

	getCodeDataObject (TUICheckbox, checkbox, "checkRenderShadows");
	registerCheckbox (*checkbox, ShadowManager::setEnabled, ShadowManager::getEnabled, Shipped::shadows);

	getCodeDataObject (TUICheckbox, checkbox, "radioShadowsCharNone");
	registerCheckbox (*checkbox, ShadowManager::setSkeletalShadowsNone, ShadowManager::getSkeletalShadowsNone, Shipped::characterNone);

	getCodeDataObject (TUICheckbox, checkbox, "radioShadowsCharSimple");
	registerCheckbox (*checkbox, ShadowManager::setSkeletalShadowsSimple, ShadowManager::getSkeletalShadowsSimple, Shipped::characterSimple);

	getCodeDataObject (TUICheckbox, checkbox, "radioShadowsCharVolume");
	registerCheckbox (*checkbox, ShadowManager::setSkeletalShadowsVolumetric, ShadowManager::getSkeletalShadowsVolumetric, Shipped::characterVolumetric);

	getCodeDataObject (TUICheckbox, checkbox, "radioShadowsNonCharNone");
	registerCheckbox (*checkbox, ShadowManager::setMeshShadowsNone, ShadowManager::getMeshShadowsNone, Shipped::meshNone);

	getCodeDataObject (TUICheckbox, checkbox, "radioShadowsNonCharVolume");
	registerCheckbox (*checkbox, ShadowManager::setMeshShadowsVolumetric, ShadowManager::getMeshShadowsVolumetric, Shipped::meshVolumetric);

	getCodeDataObject (TUISliderbar, slider, "sliderShadowDetail");
	registerSlider (*slider, ShadowManager::setShadowDetailLevel, ShadowManager::getShadowDetailLevel, Shipped::shadowDetail, 0.f, 1.f);

	getCodeDataObject (TUICheckbox, checkbox, "checkBatchRenderer");
	registerCheckbox (*checkbox, setEnableBatchRenderer, getEnableBatchRenderer, SwgCuiOptBase::getFalse);

	getCodeDataObject (TUICheckbox, checkbox, "checkCharacterLodManager");
	registerCheckbox (*checkbox, setEnableCharacterLodManager, getEnableCharacterLodManager, ConfigClientSkeletalAnimation::getLodManagerEnable);

	getCodeDataObject (TUICheckbox, checkbox, "checkSimpleCameraCollision");
	registerCheckbox (*checkbox, FreeChaseCamera::setCameraSimpleCollision, FreeChaseCamera::getCameraSimpleCollision, FreeChaseCamera::getCameraSimpleCollisionDefault);

	getCodeDataObject (TUICheckbox, checkbox, "checkScreenshotTypeBmp");
	registerCheckbox (*checkbox, setScreenShotTypeBmp, getScreenShotTypeBmp, SwgCuiOptBase::getFalse);

	getCodeDataObject (TUICheckbox, checkbox, "checkScreenshotTypeTga");
	registerCheckbox (*checkbox, setScreenShotTypeTga, getScreenShotTypeTga, SwgCuiOptBase::getFalse);

	getCodeDataObject (TUICheckbox, checkbox, "checkScreenshotTypeJpg");
	registerCheckbox (*checkbox, setScreenShotTypeJpg, getScreenShotTypeJpg, SwgCuiOptBase::getTrue);

	getCodeDataObject (TUISliderbar, slider, "sliderScreenShotQuality");
	registerSlider (*slider, Graphics::setScreenShotQuality, Graphics::getScreenShotQuality, getDefaultScreenShotQuality, 1, 100);

	getCodeDataObject (TUICheckbox, checkbox, "checkFadeObjects");
	registerCheckbox (*checkbox, DetailAppearance::setFadeInEnabled, DetailAppearance::getFadeInEnabled, Shipped::fadeIn);
	if(Graphics::getShaderCapability() < ShaderCapability(1, 1))
	{
		checkbox->SetEnabled(false);
	}

	getCodeDataObject (TUICheckbox, checkbox, "checkCrossFadeDetailLevels");
	registerCheckbox (*checkbox, DetailAppearance::setGlobalCrossFadeEnabled, DetailAppearance::getGlobalCrossFadeEnabled, Shipped::crossFade);
	if(Graphics::getShaderCapability() < ShaderCapability(1, 1))
	{
		checkbox->SetEnabled(false);
	}

	bool const canBloom = PostProcessingEffectsManager::isSupported() && Bloom::isSupported();

	getCodeDataObject(TUICheckbox, checkbox, "checkEnableBloom");
	registerCheckbox (*checkbox, Bloom::setEnabled, Bloom::isEnabled, Shipped::bloom);
	if (!canBloom)
	{
		checkbox->SetChecked(false);
	}

	getCodeDataObject(TUICheckbox, checkbox, "checkEnableHeatShimmer");
	registerCheckbox (*checkbox, ShaderPrimitiveSorter::setHeatShadersEnabled, ShaderPrimitiveSorter::getHeatShadersEnabled, Shipped::heat);
	if (!PostProcessingEffectsManager::isSupported() || !ShaderPrimitiveSorter::getHeatShadersCapable())
	{
		checkbox->SetChecked(false);
	}

	//-- Post-processing and antialiasing are mutually exclusive.
	DEBUG_FATAL(PostProcessingEffectsManager::isEnabled() && PostProcessingEffectsManager::getAntialiasEnabled(),
		("FATAL: both post processing and antialiasing are enabled at the same time!"));
	//Just in case
	if(PostProcessingEffectsManager::isEnabled() && PostProcessingEffectsManager::getAntialiasEnabled())
		PostProcessingEffectsManager::setAntialiasEnabled(false);

	bool const canPostProcess = PostProcessingEffectsManager::isSupported();
	getCodeDataObject(TUICheckbox, checkbox, "checkEnablePostProcess");
	registerCheckbox (*checkbox, PostProcessingEffectsManager::setEnabled, PostProcessingEffectsManager::isEnabled, Shipped::postProcess);
	if (!canPostProcess)
	{
		checkbox->SetProperty(UILowerString("OnSet"), Unicode::emptyString);
		checkbox->SetProperty(UILowerString("OnUnset"), Unicode::emptyString);
		checkbox->SetChecked(false);
		checkbox->SetEnabled(false);
	}
	UICheckbox *postProcessCheckbox = checkbox;

	bool const canAntiAlias = Graphics::supportsAntialias();
	if (canAntiAlias)
	{
		getCodeDataObject(TUICheckbox, checkbox, "checkEnableAntialias");
		checkbox->SetEnabled(true);
		registerCheckbox (*checkbox, PostProcessingEffectsManager::setAntialiasEnabled, PostProcessingEffectsManager::getAntialiasEnabled, Shipped::antialias);
	}
	else
	{
		getCodeDataObject(TUICheckbox, checkbox, "checkEnableAntialias");
		checkbox->SetProperty(UILowerString("OnSet"), Unicode::emptyString);
		checkbox->SetProperty(UILowerString("OnUnset"), Unicode::emptyString);
		checkbox->SetChecked(false);
		checkbox->SetEnabled(false);
		postProcessCheckbox->SetProperty(UILowerString("OnSet"), Unicode::emptyString);
		postProcessCheckbox->SetProperty(UILowerString("OnUnset"), Unicode::emptyString);
	}
	if(!canPostProcess)
	{
		checkbox->SetProperty(UILowerString("OnSet"), Unicode::emptyString);
		checkbox->SetProperty(UILowerString("OnUnset"), Unicode::emptyString);
	}
	if(PostProcessingEffectsManager::isEnabled())
	{
		checkbox->SetChecked(false);
		checkbox->SetEnabled(false);
	}

	getCodeDataObject (TUICheckbox, checkbox, "checkEnableGlare");
	registerCheckbox (*checkbox, GameCamera::setUserEnableGlare, GameCamera::getUserEnableGlare, SwgCuiOptBase::getTrue);

	getCodeDataObject (TUICheckbox, checkbox, "checkDisableAnimationPriorities");
	registerCheckbox (*checkbox, CuiPreferences::setDisableAnimationPriorities, CuiPreferences::getDisableAnimationPriorities, ConfigClientAnimation::getEnableCombatTrumping);

	getCodeDataObject (TUISliderbar, slider, "sliderParticleLimit");
	registerSlider (*slider, setParticleUserLimit, getParticleUserLimit, ConfigClientParticle::getParticleUserLimit, 0, 2048);

	getCodeDataObject (TUISliderbar, slider, "sliderCameraHeight");
	registerSlider (*slider, FreeChaseCamera::setCameraHeight, FreeChaseCamera::getCameraHeight, FreeChaseCamera::getCameraHeightDefault, 1.4f, 3.5f);

	//-- camera offset
	getCodeDataObject (TUICheckbox, checkbox, "checkOffsetCamera");
	registerCheckbox (*checkbox, FreeChaseCamera::setOffsetCamera, FreeChaseCamera::getOffsetCamera, ConfigClientUserInterface::getOffsetCamera);

	hideWithoutEffect ();
}

//----------------------------------------------------------------------

void SwgCuiOptGraphics::hideWithoutEffect ()
{
	UIPage * list = 0;
	for (size_t i = 0; s_withoutEffect[i]; ++i)
	{
		UIWidget * control = 0;
		getCodeDataObject (TUIWidget, control, s_withoutEffect[i], true);
		if (!control)
			continue;

		// A check box is a row of its own, the others sit in a row with their label.
		UIPage * const parent = UI_ASOBJECT (UIPage, control->GetParent ());
		if (control->IsA (TUICheckbox))
		{
			control->SetVisible (false);
			list = parent;
		}
		else if (parent)
			parent->SetVisible (false);
	}

	char const * const heading[] = { "labelNextGen", "spacerNextGen" };
	for (size_t i = 0; list && i < 2; ++i)
	{
		UIWidget * const title = UI_ASOBJECT (UIWidget, list->GetChild (heading[i]));
		if (title)
			title->SetVisible (false);
	}
}

//----------------------------------------------------------------------

void SwgCuiOptGraphics::performActivate ()
{
	SwgCuiOptBase::performActivate ();
	const bool isWindowed = Graphics::isWindowed ();

	m_sliderBrightness->SetEnabled (!isWindowed);
	m_sliderContrast->SetEnabled   (!isWindowed);
	m_sliderGamma->SetEnabled      (!isWindowed);
}

//======================================================================
