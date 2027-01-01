//===================================================================
//
// FreeChaseCamera.cpp
// asommers 5-31-2000
//
// copyright 2000, verant interactive, inc.
//
//===================================================================

#include "clientGame/FirstClientGame.h"
#include "clientGame/FreeChaseCamera.h"
#include "CameraZoom.h"

#include "UnicodeUtils.h"
#include "clientGame/ConfigClientGame.h"
#include "clientGame/ClientWorld.h"
#include "clientGame/CreatureObject.h"
#include "clientGame/Game.h"
#include "clientGame/GroundScene.h"
#include "clientGame/PlayerCreatureController.h"
#include "clientGame/PlayerShipController.h"
#include "clientGame/ShipObject.h"
#include "clientGraphics/DebugPrimitive.h"
#include "clientGraphics/RenderWorld.h"
#include "clientSkeletalAnimation/SkeletalAppearance2.h"
#include "clientUserInterface/CuiIoWin.h"
#include "clientUserInterface/CuiManager.h"
#include "clientUserInterface/CuiPreferences.h"
#include "clientUserInterface/CuiStringIds.h"
#include "clientUserInterface/CuiSystemMessageManager.h"
#include "sharedCollision/CollideParameters.h"
#include "sharedCollision/CollisionInfo.h"
#include "sharedDebug/DebugFlags.h"
#include "sharedDebug/Profiler.h"
#include "sharedFile/Iff.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/ConstCharCrcLowerString.h"
#include "sharedFoundation/FrameRule.h"
#include "sharedFoundation/GameControllerMessage.h"
#include "sharedFoundation/MessageQueue.h"
#include "sharedGame/GameObjectTypes.h"
#include "sharedGame/SharedObjectTemplate.h"
#include "sharedObject/AlterResult.h"
#include "sharedObject/Appearance.h"
#include "sharedObject/CellProperty.h"
#include "sharedTerrain/TerrainObject.h"
#include "sharedUtility/LocalMachineOptionManager.h"

#include "CameraEase.h"
#include "CameraTransition.h"

#include <cmath>
#include <map>
#include <emscripten/emscripten.h>
#include "clientGame/OutpostLookout.h"
#include "clientUserInterface/CuiDataDrivenPageManager.h"
#include "sharedObject/NetworkIdManager.h"
#include "sharedGame/SuiCommand.h"
#include "sharedGame/SuiPageData.h"

#ifdef SWG_NEXTGEN_GAMEFEEL_LINKED
#include "../../../../../../../nextgen/Wave3Integration/GameFeelNextGenWire.h"
#endif

namespace OutpostLookout
{
    namespace
    {
        struct View
        {
            int page = -1;
            ConstWatcher<Object> station;
            ConstWatcher<Object> actor;
            ConstWatcher<Object> room;
            double expires = 0;
            float reach = 0;
            float radius = 0;
            float yawLimit = 0;
            float pitchLimit = 0;
            float fov = 0;
        };

        View view;

        // Only the fixed decimal fields sent by the lookout script. The server
        // supplies limits, never an arbitrary transform or a world coordinate.
        bool limits(Unicode::String const &line, int (&values)[6])
        {
            if (line.empty() || line.size() > 32) return false;
            size_t index = 0;
            int const lo[] = {1,1,1,1,10,1};
            int const hi[] = {1600,6400,180,89,100,300};
            for (int i = 0; i < 6; ++i)
            {
                if (index == line.size() || line[index] < '1' || line[index] > '9') return false;
                int n = 0;
                while (index < line.size() && line[index] >= '0' && line[index] <= '9')
                {
                    n = n * 10 + (line[index++] - '0');
                    if (n > hi[i]) return false;
                }
                if (n < lo[i]) return false;
                values[i] = n;
                if (i < 5 && (index == line.size() || line[index++] != ',')) return false;
            }
            return index == line.size();
        }

        bool present()
        {
            Object const * const a = view.actor.getPointer();
            Object const * const s = view.station.getPointer();
            return a && s && view.page >= 0 && a == Game::getPlayer() && !Game::isSpace() &&
                a->isInWorld() && s->isInWorld() && a->getParentCell() &&
                a->getParentCell() == s->getParentCell() && !a->getParentCell()->isWorldCell() &&
                view.room.getPointer() == &a->getParentCell()->getOwner() &&
                (a->getPosition_w() - s->getPosition_w()).magnitudeSquared() <= view.reach * view.reach &&
                emscripten_get_now() < view.expires;
        }
    }

    void cancel()
    {
        view.page = -1;
        view.station = 0;
        view.actor = 0;
        view.room = 0;
    }

    // A local zoom or camera switch must also release the server's station.
    // Clear the handle before closing. The normal SUI close callback may be synchronous.
    static void dismiss()
    {
        int const page = view.page;
        cancel();
        if (page >= 0) CuiDataDrivenPageManager::closePage(page);
    }

    static bool active() { return view.page >= 0; }

    void closed(int pageId)
    {
        if (pageId == view.page) cancel();
    }

    void opened(SuiPageData const &page)
    {
        if (page.getPageName() != "Script.CountdownTimerBar" || page.getPageId() < 0 ||
            !page.getAssociatedObjectId().isValid()) return;
        bool selected = false;
        int v[6] = {};
        for (SuiCommand const &op : page.getCommands())
        {
            if (op.getType() != SuiCommand::SCT_setProperty || op.getTargetWidget() != "this") continue;
            std::string name;
            Unicode::String value;
            op.getSetProperty(name,value);
            if (name != "outpostLookoutV1") continue;
            if (selected || !limits(value,v)) return;
            selected = true;
        }
        if (!selected || !(page.getMaxRangeFromObject() > 0.0f) ||
            std::fabs(page.getMaxRangeFromObject() - v[0] * 0.01f) > 0.001f) return;
        Object const * const actor = Game::getPlayer();
        Object const * const station = NetworkIdManager::getObjectById(page.getAssociatedObjectId());
        if (!actor || !actor->getParentCell() || !station || actor == station) return;
        if (view.page != page.getPageId()) dismiss();
        view.actor = actor;
        view.room = &actor->getParentCell()->getOwner();
        view.station = station;
        view.page = page.getPageId();
        view.reach = v[0] * 0.01f;
        view.radius = v[1] * 0.01f;
        view.yawLimit = convertDegreesToRadians(static_cast<float>(v[2]));
        view.pitchLimit = convertDegreesToRadians(static_cast<float>(v[3]));
        view.fov = convertDegreesToRadians(static_cast<float>(v[4]));
        view.expires = emscripten_get_now() + v[5] * 1000.0;
        // First-frame validation also closes the page if loading was interrupted.
    }

    // Evaluate after the ordinary camera has found its pivot. Stay at that
    // collision-aware eye point, in the actor's current cell. Retain no camera
    // transform that could be reapplied after a scene change.
    static bool frame(CreatureObject const *actor, Object const &camera, float &yawDelta, float &pitch, float &fov)
    {
        if (view.page < 0) return false;
        if (!present() || !actor || actor != view.actor.getPointer() || actor->getState(States::RidingMount) ||
            camera.getParentCell() != actor->getParentCell() ||
            !((camera.getPosition_w() - view.station->getPosition_w()).magnitudeSquared() <= view.radius * view.radius))
        {
            dismiss();
            return false;
        }
        float const center = view.station->getObjectFrameK_w().theta();
        float const relative = camera.getObjectFrameK_w().theta() - center;
        float const offset = std::atan2(std::sin(relative),std::cos(relative));
        if (!std::isfinite(offset) || !std::isfinite(pitch))
        {
            dismiss();
            return false;
        }
        yawDelta = clamp(-view.yawLimit,offset,view.yawLimit) - offset;
        pitch = clamp(-view.pitchLimit,pitch,view.pitchLimit);
        fov = view.fov;
        return true;
    }
}

//===================================================================

namespace
{
	// - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

	const float MAX_PITCH_FABS = PI_OVER_2 - PI / 64.0f;

	const ConstCharCrcLowerString ms_headName ("head");

	float ms_spinYawPerSecond = PI_OVER_4 * 0.5f;

	const Tag TAG_DEFH = TAG (D,E,F,H);
	const Tag TAG_FCHS = TAG (F,C,H,S);
	const Tag TAG_FRST = TAG (F,R,S,T);
	const Tag TAG_PSHM = TAG (P,S,H,M);
	const Tag TAG_PSTM = TAG (P,S,T,M);
	const Tag TAG_ZOOM = TAG (Z,O,O,M);
	const Tag TAG_INZM = TAG (I,N,Z,M);

	// - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

#ifdef _DEBUG
	bool ms_debugReport;
	bool ms_renderPivotFrame;
#endif

	int   ms_cameraMode = FreeChaseCamera::CM_chase;

	constexpr FreeChaseCamera::CameraMode effectiveMode(int preference, bool modeless)
	{
		return modeless || preference != FreeChaseCamera::CM_free ? FreeChaseCamera::CM_chase : FreeChaseCamera::CM_free;
	}
	static_assert(effectiveMode(FreeChaseCamera::CM_free, false) == FreeChaseCamera::CM_free, "free preference");
	static_assert(effectiveMode(FreeChaseCamera::CM_free, true) == FreeChaseCamera::CM_chase, "temporary chase");
	static_assert(effectiveMode(FreeChaseCamera::CM_chase, false) == FreeChaseCamera::CM_chase, "chase preference");
	int   ms_currentSetting = -1;
	float ms_pitch;
	float ms_cameraZoomSpeed;
	bool  ms_cameraSimpleCollision;
	bool  ms_useCameraOffset;
	bool  ms_cameraOffsetChanged = false;
	float ms_defaultCameraHeight = 1.0f;

	// The quickTurn and quickGlide speeds are per second. Zero uses the default response.
	float ms_turnSpeed  = 0.0f;
	float ms_glideSpeed = 0.0f;

	bool s_installed = false;

	// - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

	CreatureObject const * getCreatureObject (Object const * const object)
	{
		ClientObject const * const clientObject = object ? object->asClientObject() : 0;
		CreatureObject const * const creatureObject = clientObject ? clientObject->asCreatureObject() : 0;

		return creatureObject;
	}

	// - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

	bool shouldBeInvisibleInFirstPerson(CreatureObject const * const mount)
	{
		// Note: this function is a hack to remove a bug with the jetpacks.  What this function
		// should really do is look up a boolean on the object template.
		return strstr(mount->getObjectTemplate()->getName(), "jetpack") != NULL;
	}

	static const float cs_cameraSnapBackSpeedModifier = 6.5f; // <-- this is arbitrary

	// - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -
}

//----------------------------------------------------------------------

float        FreeChaseCamera::ms_vehicleCameraOffsetY = 0.0f;

//===================================================================
// PUBLIC FreeChaseCamera
//===================================================================

// Called before the first save of the options, which comes when a character is chosen, before the first camera:
// a save writes only the options it knows.

void FreeChaseCamera::install ()
{
	if (s_installed)
		return;

	ms_spinYawPerSecond = convertDegreesToRadians (ConfigFile::getKeyFloat ("ClientGame", "spinYawDegreesPerSecond", convertRadiansToDegrees (ms_spinYawPerSecond)));
	ms_cameraZoomSpeed = ConfigClientGame::getFreeChaseCameraZoomSpeed ();

	const char * const section = "ClientGame/FreeChaseCamera";
	LocalMachineOptionManager::registerOption (ms_cameraMode,      section, "cameraMode", 1);
	LocalMachineOptionManager::registerOption (ms_currentSetting,  section, "currentSetting");
	LocalMachineOptionManager::registerOption (ms_pitch,           section, "pitch");
	LocalMachineOptionManager::registerOption (ms_cameraZoomSpeed, section, "cameraZoomSpeed");
	LocalMachineOptionManager::registerOption (ms_cameraSimpleCollision, section, "cameraSimpleCollision");

	ms_turnSpeed  = ConfigFile::getKeyBool (section, "quickTurn", false) ? 12.0f : 0.0f;
	ms_glideSpeed = ConfigFile::getKeyBool (section, "quickGlide", false) ? 8.0f : 0.0f;

	s_installed = true;
}

//----------------------------------------------------------------------

//lint -esym(1926, FreeChaseCamera::m_offsets) // (Note -- Symbol 'FreeChaseCamera::m_offsets's default constructor implicitly called -- Effective C++ #12) // C-style arrays cannot appear in constructor list.

FreeChaseCamera::FreeChaseCamera () : 
	GameCamera (),
	m_queue (0),
	m_target (0),
	m_currentPosture (Postures::Invalid),
	m_currentStates (0),
	m_currentFirstPerson(false),
	m_desiredOffset (),
	m_offset (),
	m_yaw_w (0),
	m_offsetYaw_w (0),
	m_zoom (0),
	m_zoomMultiplier(1.0f),
	m_radius (0),
	m_currentZoom (0),
	m_firstPerson (false),
	m_lastTurnRate (0.0f),
	m_numberOfSettings (0),
	m_settings (0),
	m_firstPersonDistance (0.5f),
	m_offsetDefault (),
	m_thirdPersonXOffset(0.f),
	m_offsetPostureMap (new PostureMap),
	m_offsetPostureStateMap (new PostureStateMap),
	m_modeCallback (0),
	m_context (0),
	m_currentMode (false),
	m_spinning (false),
	m_colliding (false)
{
#ifdef _DEBUG
	DebugFlags::registerFlag (ms_debugReport, "ClientGame/FreeChaseCamera", "debugReport");
	DebugFlags::registerFlag (ms_renderPivotFrame, "ClientGame/FreeChaseCamera", "renderPivotFrame");
#endif

	install ();

	Iff iff;
	if (iff.open ("camera/freechasecamera.iff"))
	{
		iff.enterForm (TAG_FCHS);
			iff.enterForm (TAG_0000);

				iff.enterChunk (TAG_ZOOM);
				{		
					m_numberOfSettings = iff.getChunkLengthTotal () / static_cast<int> (sizeof (float));
					m_settings = new float [static_cast<size_t> (m_numberOfSettings)];

					int i;
					for (i = 0; i < m_numberOfSettings; ++i)
						m_settings [i] = iff.read_float () * ConfigClientGame::getFreeChaseCameraMaximumZoom ();
				}
				iff.exitChunk (TAG_ZOOM);

				iff.enterChunk (TAG_INZM);
					ms_currentSetting = iff.read_int32();
				iff.exitChunk (TAG_INZM);

				iff.enterChunk (TAG_FRST);
					m_firstPersonDistance = iff.read_float ();
				iff.exitChunk (TAG_FRST);

				iff.enterChunk (TAG_DEFH);
					{
						float const x = iff.read_float();
						m_reticleOffsetShoulder = iff.read_float();
						float const z = iff.read_float();
		
						m_thirdPersonXOffset = iff.read_float();
						m_reticleOffsetCenter = iff.read_float();

						ms_defaultCameraHeight = m_reticleOffsetCenter;

						m_offsetDefault.set(x, (CuiPreferences::getOffsetCamera() ? m_reticleOffsetShoulder : m_reticleOffsetCenter), z);
					}
				iff.exitChunk (TAG_DEFH);

				iff.enterChunk (TAG_PSHM);
				{
					while (iff.getChunkLengthLeft ())
					{
						const int posture = iff.read_int32 ();
						const int state = iff.read_int32 ();
						const int key = (posture << 16) | state;
						const Vector offset (0.f, iff.read_float (), 0.f);

						if (posture >= 0 && posture < Postures::NumberOfPostures && state >= 0 && state < States::NumberOfStates)
							m_offsetPostureStateMap->insert (std::make_pair (key, offset));
					}
				}
				iff.exitChunk (TAG_PSHM);

				iff.enterChunk (TAG_PSTM);
				{
					while (iff.getChunkLengthLeft ())
					{
						const int posture = iff.read_int32 ();
						const Vector offset (0.f, iff.read_float (), 0.f);

						if (posture >= 0 && posture < Postures::NumberOfPostures)
							(*m_offsetPostureMap) [posture] = offset;
					}
				}
				iff.exitChunk (TAG_PSTM);

			iff.exitForm (TAG_0000);
		iff.exitForm (TAG_FCHS);
	}

	if (ms_currentSetting < 0 || ms_currentSetting >= m_numberOfSettings)
		ms_currentSetting = m_numberOfSettings / 2;
}

//----------------------------------------------------------------------

FreeChaseCamera::~FreeChaseCamera ()
{
#ifdef _DEBUG
	DebugFlags::unregisterFlag (ms_debugReport);
	DebugFlags::unregisterFlag (ms_renderPivotFrame);
#endif

	m_queue  = 0;
	m_target = 0;

	delete [] m_settings;
	m_settings = 0;

	delete m_offsetPostureMap;
	delete m_offsetPostureStateMap;
}

//-------------------------------------------------------------------

void FreeChaseCamera::restoreLookoutView()
{
	if (m_lookoutAppliedFov > 0.0f && std::fabs(getHorizontalFieldOfView() - m_lookoutAppliedFov) < 0.0001f)
		setHorizontalFieldOfView(m_lookoutOriginalFov);
	m_lookoutOriginalFov = 0.0f;
	m_lookoutAppliedFov = 0.0f;
}

void FreeChaseCamera::setActive (const bool active)
{
	if (!active && isActive())
	{
		OutpostLookout::dismiss();
		restoreLookoutView();
	}
	if (active && !isActive () && m_target)
		setTarget (m_target);

	GameCamera::setActive (active);
}

//----------------------------------------------------------------------

void FreeChaseCamera::alterCheckPostureOffsets ()
{
	CreatureObject const * const creatureObject = getCreatureObject (m_target.getPointer ());
	if (creatureObject)
	{
		bool const ridingMount = creatureObject->getState (States::RidingMount);

		const Postures::Enumerator posture = creatureObject->getVisualPosture ();
		const uint64               states  = creatureObject->getStates ();
		float const scale = ridingMount ? 1.f : creatureObject->getScaleFactor ();
		const CreatureObject * const mountCreature = ridingMount ? creatureObject->getMountedCreature () : 0;
		float const cameraHeight = mountCreature ? mountCreature->getCameraHeight (): 0.f;

		if (m_currentPosture != posture || m_currentStates != states || m_currentFirstPerson != m_firstPerson || ms_cameraOffsetChanged)
		{
			m_currentPosture = posture;
			m_currentStates  = states;
			m_currentFirstPerson = m_firstPerson;
			
			bool set = false;

			m_offsetDefault.y = (!CuiPreferences::getOffsetCamera() && !m_firstPerson) ? CuiPreferences::getPlayerCameraHeight() : m_reticleOffsetShoulder;
			
			//-- is the posture/state combination in the state map?
			{
				PostureStateMap::iterator iter = m_offsetPostureStateMap->begin ();
				PostureStateMap::iterator end = m_offsetPostureStateMap->end ();
				for (; iter != end && !set; ++iter)
				{
					//-- for every posture
					if (iter->first >> 16 == posture)
					{
						//-- check the state
						if (creatureObject->getState (static_cast<int8> (iter->first & 0x0FFFF)))
						{
							m_desiredOffset = iter->second * scale;
							if (ridingMount)
							{
								m_desiredOffset += Vector::unitY * cameraHeight;
							}
							
							set = true;
						}
					}
				}
			}
			
			//-- check the posture map
			if (!set)
			{
				PostureStateMap::iterator iter = m_offsetPostureMap->find (posture);
				if (iter != m_offsetPostureMap->end () && !set)
				{
					m_desiredOffset = iter->second * scale;
					if (ridingMount)
					{
						m_desiredOffset += Vector::unitY * cameraHeight;
					}
					
					set = true;
				}
			}
			
			//-- use the default
			if (!set)
			{
				m_desiredOffset = m_offsetDefault * scale;
				if (ridingMount)
				{
					m_desiredOffset += Vector::unitY * cameraHeight;
				}
			}

			if (!m_firstPerson || m_colliding)
			{
				const float offsetToUse = CuiPreferences::getOffsetCamera() ? m_thirdPersonXOffset : 0.0f;
				m_desiredOffset.x += offsetToUse * scale;
			}
		}

		ms_cameraOffsetChanged = false;
	}
	else
	{
		m_desiredOffset = m_target && m_target->getAppearance () ? m_target->getAppearanceSphereCenter () : Vector::zero;
	}
}

//-------------------------------------------------------------------

float FreeChaseCamera::alter (float elapsedTime)
{
	PROFILER_AUTO_BLOCK_DEFINE ("FreeChaseCamera::alter");

	if (!isActive ())
	{
		// @todo consider returning no alter, then have setActive put us on the alter scheduler.
		return AlterResult::cms_alterNextFrame;
	}

	if (!m_target)
	{
		OutpostLookout::dismiss();
		restoreLookoutView();
		return AlterResult::cms_alterNextFrame;
	}

	const bool useModeless = CuiPreferences::getUseModelessInterface();

	// Modeless input requires chase behavior without changing the stored preference.
	CameraMode mode = effectiveMode(ms_cameraMode, useModeless);

	alterCheckPostureOffsets ();
	
	//-- handle camera specific messages
	NOT_NULL (m_queue);
	
	CreatureObject* const creatureObject = const_cast<CreatureObject *>(getCreatureObject (m_target.getPointer ()));
	ShipObject* const shipObject         = const_cast<ShipObject *>(dynamic_cast<const ShipObject*>(m_target.getPointer ()));
	PlayerCreatureController* const playerCreatureController = dynamic_cast<PlayerCreatureController*> (creatureObject ? creatureObject->getController () : 0);
	const bool isTurnStrafe = CuiPreferences::isTurnStrafe ();

	float  turnRate           = 0.0f;
	float  currentSpeed       = 0.0f;
	
	if (playerCreatureController)
	{
		currentSpeed        = playerCreatureController->getCurrentSpeed ();
		turnRate = creatureObject->getMaximumTurnRate (currentSpeed);
	}

	const float maximumYawThisFrame = convertDegreesToRadians (turnRate) * elapsedTime;

	float turnTotal = 0.0f;

	bool shouldLock = false;
	float yawMod = 0.f;
	float pitchMod = 0.f;
	
	int i;
	for (i = 0; i < m_queue->getNumberOfMessages (); i++)
	{
		int   message = 0;
		float value = 0.0f;

		m_queue->getMessage (i, &message, &value);

		switch (message)
		{
		case CM_spinCamera:
			m_spinning = !m_spinning;
			break;

		case CM_chaseCamera:
			if (!useModeless)
			{
				mode = mode == CM_free ? CM_chase : CM_free;
				setCameraMode(mode);
			}
			m_spinning = false;
			break;

		case CM_cameraYawMouse:   
			yawMod += value; 
			m_spinning = false;
			break;

		case CM_cameraPitchMouse: 
			pitchMod += value;                
			m_spinning = false;
			break;

		case CM_cameraYaw:        
			yawMod += value * elapsedTime;
			m_spinning = false;
			break;

		case CM_cameraPitch:      
			pitchMod += value * elapsedTime;  
			m_spinning = false;
			break;
			
		case CM_turn:
			if (!isTurnStrafe)
				turnTotal += value;
			
			m_spinning = false;
			break;

		case CM_cameraZoom:
		case CM_mouseWheel:
			{
				OutpostLookout::dismiss();
				ms_currentSetting = CameraZoom::nextSetting(ms_currentSetting, m_numberOfSettings - 1, value, message == CM_mouseWheel);
				
				if (m_settings)
					m_zoom = m_settings [ms_currentSetting];
			}
			break;
	
		case CM_cameraLock:
			{
				if (mode == CM_chase)
					shouldLock = true;

				m_spinning = false;
			}
			break;

		case CM_cameraReset:
			m_spinning = false;
			m_offsetYaw_w = 0.f;
			break;

		default:
			break;
		}
	}

	if (m_spinning)
		yawMod += ms_spinYawPerSecond * elapsedTime;

	const CuiIoWin::MouseLookState mouseLookState = CuiIoWin::getMouseLookState();

	if ( useModeless )
	{
		if ( mouseLookState == CuiIoWin::MouseLookState_Camera )
		{
			shouldLock = true;
		}
		else if ( mouseLookState == CuiIoWin::MouseLookState_Move || mouseLookState == CuiIoWin::MouseLookState_Avatar )
		{
			m_yaw_w += m_offsetYaw_w;
			m_offsetYaw_w = 0;
		}
		else if (currentSpeed > 0.f)
		{
			// Only a moving avatar should pull the camera back behind it.
			m_offsetYaw_w *= 1.0f - std::min( elapsedTime * cs_cameraSnapBackSpeedModifier, 1.0f );
		}
	}

	if (shouldLock)
	{
		m_offsetYaw_w += yawMod;
	}
	else
	{
		m_yaw_w += yawMod;
	}

	if ( m_offsetYaw_w > PI )
	{
		m_offsetYaw_w = m_offsetYaw_w - 2.0f * PI;
	}
	else if ( m_offsetYaw_w < -PI )
	{
		m_offsetYaw_w = m_offsetYaw_w + 2.0f * PI;
	}

	ms_pitch += pitchMod;	
	
	turnTotal = std::max (-maximumYawThisFrame, std::min (maximumYawThisFrame, turnTotal));

	if (turnTotal > 0.0f && m_lastTurnRate >= 0.0f && turnTotal > m_lastTurnRate)
	{
		turnTotal = linearInterpolate (m_lastTurnRate, turnTotal, CameraEase::share (ms_turnSpeed, elapsedTime));
	}
	else if (turnTotal < 0.0f && m_lastTurnRate <= 0.0f && turnTotal < m_lastTurnRate)
	{
		turnTotal = linearInterpolate (m_lastTurnRate, turnTotal, CameraEase::share (ms_turnSpeed, elapsedTime));
	}
	
	if ( playerCreatureController )
	{
		if ( !m_firstPerson && mode != CM_chase )
		{
			turnTotal *= std::min (1.0f, currentSpeed);
		}

		m_yaw_w += turnTotal;

		if ( mouseLookState == CuiIoWin::MouseLookState_Camera )
		{
			m_offsetYaw_w -= turnTotal;
		}
	}

	// A queued camera switch, lock or turn can still change the offset this frame.
	CameraTransition::resolveYaw(mode == CM_chase, m_yaw_w, m_offsetYaw_w);

	if (playerCreatureController)
	{
		playerCreatureController->setDesiredYaw_w(
			m_yaw_w,
			mode == CM_chase && mouseLookState != CuiIoWin::MouseLookState_Camera  );

	}
	
	m_lastTurnRate = turnTotal;

	//-- clamp values to the acceptable range
	m_zoom = m_settings [ms_currentSetting];
	ms_pitch = clamp (m_firstPerson ? -MAX_PITCH_FABS : -1.f, ms_pitch, MAX_PITCH_FABS);
	if (m_settings)
	{
		if (isFirstPerson ())
			m_zoom = clamp (0.f, m_zoom, m_settings [m_numberOfSettings - 1]);
		else
			m_zoom = clamp (ms_pitch > 0.f ? 0.f : -ms_pitch, m_zoom, m_settings [m_numberOfSettings - 1]);
	}

	bool haveMount = creatureObject ? creatureObject->getState (States::RidingMount) : false;

	if ((haveMount || shipObject) && m_numberOfSettings > 1)
	{
		const float settingPercent = static_cast<float>(ms_currentSetting) / (m_numberOfSettings - 1);
		float zoomMultiplier = 1.0f + settingPercent * m_zoomMultiplier;
		m_zoom *= zoomMultiplier;
	}

	m_currentZoom = linearInterpolate (m_currentZoom, m_zoom, FrameRule::blend (ms_cameraZoomSpeed));
	bool viewing = false;
	//-- move camera to the avatar's cell and position
	{
		const CellProperty* const targetCell = m_target->getParentCell ();
		if (getParentCell () != targetCell)
			setParentCell (const_cast<CellProperty*> (targetCell));

		//-- move camera up to the offset position
		CellProperty::setPortalTransitionsEnabled (false);

		const Object * targetObject = NULL;
		if(shipObject)
			targetObject = shipObject;
		else
			targetObject = creatureObject;

		if (creatureObject && (creatureObject->getState (States::RidingMount)))
		{
			const CreatureObject * const mountCreature = creatureObject->getMountedCreature ();
			if (mountCreature && !(mountCreature->getGameObjectType () == SharedObjectTemplate::GOT_vehicle_hover))
				targetObject = mountCreature;
		}

		setTransform_o2p (targetObject->getTransform_o2c ());
		//-- Wave 3 seam: apply CameraFollowSmoother + CameraLookAhead offset here using
		//   GameFeelNextGenWireBridge::instance().getFollow() / getLookAhead()
		//   (guarded by SWG_NEXTGEN_GAMEFEEL_LINKED once snapTo() is wired on teleport/zone).

		CellProperty::setPortalTransitionsEnabled (true);

		//-- reset rotation (we're now in cell space)
		resetRotate_o2p ();

		//-- reverse yaw to get world space transform
		if (!Game::isSpace())
			yaw_o (-getObjectFrameK_w ().theta ());

		//-- yaw the world yaw amount
		yaw_o (m_yaw_w + (mode == CM_chase ? m_offsetYaw_w : 0.f));

		m_offset = Vector::linearInterpolate(m_offset, m_desiredOffset, CameraEase::share (ms_glideSpeed, elapsedTime));

		move_o(Vector(m_offset.x, m_offset.y + ms_vehicleCameraOffsetY, m_offset.z));

#ifdef _DEBUG
		if (ms_renderPivotFrame)
			addDebugPrimitive (new FrameDebugPrimitive (FrameDebugPrimitive::S_none,  getTransform_o2w (), 0.25f));
#endif

		//-- pitch the camera
		pitch_o(ms_pitch);
	}

	//-- don't show the m_target if zoom distance is less than first person distance
	const float scaledFirstPersonDistance = m_firstPersonDistance * (creatureObject ? creatureObject->getScaleFactor () : 1.f);
	m_colliding = false;
	
	// prevent shoulder cam from clipping geometry (due to near plane)
	if (creatureObject && m_currentZoom >= scaledFirstPersonDistance)
	{
		CollisionInfo result;
		Vector startPos_w = creatureObject->getPosition_w();
		startPos_w.y += m_desiredOffset.y;
		Vector endPos_w = startPos_w + (creatureObject->rotate_o2w(Vector::unitX) * (m_desiredOffset.x + 0.25f));
		if(ClientWorld::collide(getParentCell(),startPos_w,endPos_w,CollideParameters::cms_default,result,ClientWorld::CF_allCamera))
		{
			move_o(Vector(-m_offset.x * elapsedTime, 0.0f, 0.0f));
			m_offset.x = 0.0f;
		}
	}
			
	
	// Bound the corrected eye, including any shoulder collision adjustment.
	// Preserve the stock pitch, follow distance and the user's preferences.
	if (OutpostLookout::active())
	{
		float yawDelta = 0.0f;
		float pitch = ms_pitch;
		float requestedFov = 0.0f;
		viewing = OutpostLookout::frame(creatureObject,*this,yawDelta,pitch,requestedFov);
		if (viewing)
		{
			pitch_o(-ms_pitch);
			yaw_o(yawDelta);
			pitch_o(pitch);
			float const current = getHorizontalFieldOfView();
			if (m_lookoutAppliedFov == 0.0f || std::fabs(current-m_lookoutAppliedFov) >= 0.0001f)
				m_lookoutOriginalFov = current;
			m_lookoutAppliedFov = std::min(m_lookoutOriginalFov,requestedFov);
			if (current != m_lookoutAppliedFov) setHorizontalFieldOfView(m_lookoutAppliedFov);
		}
	}
	if (!viewing && m_lookoutAppliedFov > 0.0f)
		restoreLookoutView();

	// Test the position this frame will render, including the simple camera's near-plane margin.
	if (!viewing && m_currentZoom >= scaledFirstPersonDistance && m_currentZoom > 0.f)
	{
		CameraTransition::ZoomLimit zoom(m_currentZoom, ms_cameraSimpleCollision);
		const Vector start_w = getPosition_w ();
		const Vector end_w = start_w + rotate_o2w (Vector::negativeUnitZ * zoom.rayLength ());

		if (ms_cameraSimpleCollision)
		{
			CollisionInfo result;
			if (ClientWorld::collide (getParentCell (), start_w, end_w, CollideParameters::cms_default, result, ClientWorld::CF_allCamera))
				zoom.hit (start_w.magnitudeBetween (result.getPoint ()));
		}
		else
		{
			//-- we're going to fire 4 rays in a diamond pattern to see what gets collided with
			const Vector offsets [4] =
			{
				Vector::unitX * 0.25f,
				Vector::negativeUnitX * 0.25f,
				Vector::unitY * 0.25f,
				Vector::negativeUnitY * 0.25f
			};

			for (int i = 0; i < 4; ++i)
			{
				const Vector offset_w = rotate_o2w (offsets [i]);
				const Vector interimStart_w = start_w + offset_w;
				const Vector interimEnd_w = end_w + offset_w;

				CollisionInfo result;
				if (ClientWorld::collide (getParentCell (), interimStart_w, interimEnd_w, CollideParameters::cms_default, result, ClientWorld::CF_allCamera))
					zoom.hit (interimStart_w.magnitudeBetween (result.getPoint ()));
			}
		}
		m_colliding = zoom.colliding ();
		m_currentZoom = zoom.distance (shipObject != 0);
	}

	setFirstPerson (viewing || m_currentZoom < scaledFirstPersonDistance);
	if (!m_firstPerson)
		move_o (Vector::negativeUnitZ * m_currentZoom);

	//-- handle the mode callback
	if (m_modeCallback)
	{
		if (m_currentMode != isFirstPerson ())
		{
			m_modeCallback (m_context);

			m_modeCallback = 0;
			m_context = 0;
		}
	}

#ifdef _DEBUG
	DEBUG_REPORT_PRINT (ms_debugReport, ("firstPerson = %s\n", isFirstPerson () ? "yes" : "no"));
	DEBUG_REPORT_PRINT (ms_debugReport, ("mode        = %s\n", mode ? "chase" : "free"));
	DEBUG_REPORT_PRINT (ms_debugReport, ("yaw         = %1.2f\n", m_yaw_w));
	DEBUG_REPORT_PRINT (ms_debugReport, ("offsetYaw   = %1.2f\n", m_offsetYaw_w));
	DEBUG_REPORT_PRINT (ms_debugReport, ("pitch       = %1.2f\n", ms_pitch));
	DEBUG_REPORT_PRINT (ms_debugReport, ("zoom        = %1.2f\n", m_currentZoom));
	DEBUG_REPORT_PRINT (ms_debugReport, ("desiredZoom = %1.2f\n", m_zoom));
	DEBUG_REPORT_PRINT (ms_debugReport, ("near        = %1.2f\n", getNearPlane ()));
	DEBUG_REPORT_PRINT (ms_debugReport, ("far         = %1.2f\n", getFarPlane ()));
#endif

	if (viewing)
	{
		// Advance flash and camera-shake timers, but do not project their
		// translation or jitter past the signed limits of a fixed instrument.
		CellProperty const * const eyeCell = getParentCell();
		Transform const boundedEye = getTransform_o2p();
		IGNORE_RETURN (GameCamera::alter (elapsedTime));
		if (eyeCell == getParentCell() && OutpostLookout::active())
			setTransform_o2p(boundedEye);
	}
	else
		IGNORE_RETURN (GameCamera::alter (elapsedTime));
	return AlterResult::cms_alterNextFrame;
}

//-------------------------------------------------------------------

void FreeChaseCamera::setMessageQueue (const MessageQueue* const queue)
{
	m_queue = queue;
}

//-------------------------------------------------------------------

void FreeChaseCamera::setTarget (const Object* const target, bool force, bool overwriteYaw)
{
	if (target != m_target.getPointer() || force)
	{
		m_target         = target;
		m_radius         = m_target && m_target->getAppearance () ? m_target->getAppearanceSphereRadius () : 0.f;
 		
		// allow yaw forcing to be turned off while forcing the rest
		// This is needed to allow the camera to remain in place when
		// exiting a vehicle or mount
 		if (target != m_target.getPointer () || overwriteYaw)
 		{
			m_yaw_w      = m_target ? m_target->getObjectFrameK_w ().theta () : 0.f;
		}
		
		m_currentPosture = Postures::Invalid;
		m_currentStates  = 0;
		m_desiredOffset  = m_offsetDefault;
		m_offset         = m_offsetDefault;
	}
}

//-------------------------------------------------------------------

const Object* FreeChaseCamera::getTarget () const
{
	return m_target;
}

//-------------------------------------------------------------------

const Vector& FreeChaseCamera::getOffset () const
{
	return m_offset;
}

//-------------------------------------------------------------------

float FreeChaseCamera::getPitch () const
{
	return ms_pitch;
}

//-------------------------------------------------------------------

float FreeChaseCamera::getYaw () const
{
	return m_yaw_w;
}

//-------------------------------------------------------------------

float FreeChaseCamera::getRadius () const
{
	return m_radius;
}

//-------------------------------------------------------------------

float FreeChaseCamera::getZoom () const
{
	return m_zoom;
}

//----------------------------------------------------------------------

bool FreeChaseCamera::isFirstPerson () const
{
	return m_firstPerson;
}

//----------------------------------------------------------------------

void FreeChaseCamera::setModeCallback (ModeCallback modeCallback, void* const context)
{
	m_modeCallback = modeCallback;
	m_context = context;
	m_currentMode = isFirstPerson ();
}

//----------------------------------------------------------------------

void FreeChaseCamera::setCameraMode (const CameraMode mode)
{
	ms_cameraMode = mode;
	if (ms_cameraMode)
		CuiSystemMessageManager::sendFakeSystemMessage (CuiStringIds::chase_camera_on.localize ());
	else
		CuiSystemMessageManager::sendFakeSystemMessage (CuiStringIds::chase_camera_off.localize ());
}

//----------------------------------------------------------------------

FreeChaseCamera::CameraMode  FreeChaseCamera::getCameraMode ()
{
	return effectiveMode(ms_cameraMode, CuiPreferences::getUseModelessInterface());
}

//----------------------------------------------------------------------

void FreeChaseCamera::setCameraZoomSpeed (float f)
{
	ms_cameraZoomSpeed = f;
}

//----------------------------------------------------------------------

float FreeChaseCamera::getCameraZoomSpeed ()
{
	return ms_cameraZoomSpeed;
}

//----------------------------------------------------------------------

void FreeChaseCamera::setCameraSimpleCollision (bool const cameraSimpleCollision)
{
	ms_cameraSimpleCollision = cameraSimpleCollision;
}

//----------------------------------------------------------------------

bool FreeChaseCamera::getCameraSimpleCollision ()
{
	return ms_cameraSimpleCollision;
}

//----------------------------------------------------------------------

bool FreeChaseCamera::getCameraSimpleCollisionDefault ()
{
	return false;
}

//----------------------------------------------------------------------

void FreeChaseCamera::setFirstPerson (bool const firstPerson)
{
	if (firstPerson)
	{
		m_firstPerson = true;
		if (!ConfigClientGame::getShowAttachmentsInFirstPerson())
		{
			// DBE - this is necessary because this routine is called every frame by
			// alter. In first person mode the target will be inserted into the exclusion list
			// repeatedly.  
			// TODO: The handling of the exclusion list is not clean.  
			// There is no remove call and no way to reject duplicates.  Either the exclusion
			// list needs to be cleared every frame and the list re-built, or each object
			// needs to be responsible for adding and removing entries.
			clearExcludedObjects(); 

			addExcludedObject (m_target);

			//-- This is to make jetpacks both untargetable and invisible when in first person.  
			//   There is a special case for jetpacks in that cannot be dismounted, they can only
			//   be stored and are immediately placed back into the player's inventory.
			ClientObject const * const targetAsClientPointer = m_target.getPointer()->asClientObject();
			CreatureObject const * const targetAsCreaturePointer = targetAsClientPointer ? targetAsClientPointer->asCreatureObject() : 0;			
			if (targetAsCreaturePointer)
			{
				CreatureObject const * const mount = targetAsCreaturePointer->getMountedCreature();
				if (mount && shouldBeInvisibleInFirstPerson(mount))
				{
					addExcludedObject(mount);
					mount->setUntargettableOverride(true);
				}
			}
		}
		else if (m_target)
		{
			//-- shut off the player mesh but continue to draw attachments (i.e. weapons)
			SkeletalAppearance2 *const appearance = const_cast<SkeletalAppearance2 *> (m_target->getAppearance () ? m_target->getAppearance ()->asSkeletalAppearance2 () : 0);
			if (appearance)
				appearance->setShowMesh (false);			
		}		
	}
	else
	{
		m_firstPerson = false;

		if (!ConfigClientGame::getShowAttachmentsInFirstPerson())
		{
			clearExcludedObjects();
			ClientObject const * const targetAsClientPointer = m_target.getPointer()->asClientObject();
			CreatureObject const * const targetAsCreaturePointer = targetAsClientPointer ? targetAsClientPointer->asCreatureObject() : 0;			
			if (targetAsCreaturePointer)
			{
				CreatureObject const * const mount = targetAsCreaturePointer->getMountedCreature();
				if (mount && shouldBeInvisibleInFirstPerson(mount))
				{
					mount->setUntargettableOverride(false);
				}
			}
		}
		else if (m_target)
		{
			ClientObject const * const clientTarget = m_target->asClientObject ();
			ClientObject const * const containedByObject = clientTarget != NULL ? clientTarget->getContainedBy() : NULL;
			if (!containedByObject || containedByObject->asShipObject() == NULL)
			{
				//-- ensure that the player mesh is rendered in addition to attachments.
				SkeletalAppearance2 *const appearance = const_cast<SkeletalAppearance2 *> (m_target->getAppearance () ? m_target->getAppearance ()->asSkeletalAppearance2 () : 0);
				if (appearance)
					appearance->setShowMesh (true);
			}
		}
	}
}

//----------------------------------------------------------------------

void FreeChaseCamera::setZoomMultiplier(float multiplier)
{
	if(multiplier < 0.0f)
		return;
	m_zoomMultiplier = multiplier;
}

//----------------------------------------------------------------------
// these two accessor methods are for the "offset camera" checkbox in the controls ui
void FreeChaseCamera::setOffsetCamera(bool b)
{
	ms_useCameraOffset = b;
	ms_cameraOffsetChanged = true;
	CuiPreferences::setOffsetCamera(ms_useCameraOffset);
}

//----------------------------------------------------------------------

bool FreeChaseCamera::getOffsetCamera()
{
	return CuiPreferences::getOffsetCamera();
}

void FreeChaseCamera::setCameraHeight(float f)
{
	CuiPreferences::setPlayerCameraHeight(f);
	ms_cameraOffsetChanged = true;
}

float FreeChaseCamera::getCameraHeight()
{
	return CuiPreferences::getPlayerCameraHeight();
}

float FreeChaseCamera::getCameraHeightDefault()
{
	return ms_defaultCameraHeight;
}



//===================================================================
