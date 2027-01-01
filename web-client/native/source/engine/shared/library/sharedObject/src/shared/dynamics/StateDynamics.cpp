//===================================================================
//
// StateDynamics.cpp
// asommers 6-19-99
//
// copyright 1999, bootprint entertainment
//
//===================================================================

#include "sharedObject/FirstSharedObject.h"
#include "sharedObject/StateDynamics.h"

#include "sharedFoundation/ConfigFile.h"
#include "sharedObject/AlterResult.h"
#include "sharedObject/AlterScheduler.h"
#include "sharedObject/Object.h"
#include "sharedRandom/Random.h"

#include <algorithm>

//===================================================================
// PUBLIC StateDynamics
//===================================================================

StateDynamics::StateDynamics (Object* const owner) :
	Dynamics (owner),
	m_state (S_off),
	m_stateTimer (5.f),
	m_asleep (false)
{
}

//-------------------------------------------------------------------

StateDynamics::~StateDynamics ()
{
}

//-------------------------------------------------------------------

static bool letOffStateSleep ()
{
	static bool const sleep = ConfigFile::getKeyBool ("SharedObject", "offMovementsSleep", false);
	return sleep;
}

//-------------------------------------------------------------------

float StateDynamics::alter (float elapsedTime)
{
	//-- The time slept through is not part of the movement: the first step is one frame long, as for an object that never slept.
	if (m_asleep && m_state != S_off)
	{
		m_asleep = false;
		elapsedTime = std::min (elapsedTime, AlterScheduler::getTimeSinceLastFrame ());
	}

	float const baseAlterResult = Dynamics::alter (elapsedTime);
	UNREF (baseAlterResult);

	Object* const owner = getOwner ();
	if (!owner)
	{
		// @todo should we request a kill in this condition?
		return AlterResult::cms_alterNextFrame;
	}

	switch (m_state)
	{
	case S_off:
		//-- Nothing to do until setState(): say so, so that an object with no other reason to update can rest.
		if (letOffStateSleep ())
		{
			m_asleep = true;
			return AlterResult::cms_keepNoAlter;
		}
		break;

	case S_offToOn:
		{
			if (m_stateTimer.updateZero (elapsedTime))
			{
				m_state = S_on;
				realAlter (elapsedTime);
			}
			else
				realAlter (elapsedTime * m_stateTimer.getElapsedRatio ());
		}
		break;

	case S_on:
		realAlter (elapsedTime);
		break;

	case S_onToOff:
		{
			if (m_stateTimer.updateZero (elapsedTime))
				m_state = S_off;
			else
				realAlter (elapsedTime * m_stateTimer.getRemainingRatio ());
		}
		break;
	}

	// @todo if worthwhile, come up with a way to have this only alter when
	//       necessary.
	//
	//       For now, alter every frame.
	return AlterResult::cms_alterNextFrame;
}

//-------------------------------------------------------------------

void StateDynamics::setState (const bool on)
{
	if (on)
		m_state = S_offToOn;
	else
		m_state = S_onToOff;

	m_stateTimer.reset ();

	if (m_asleep && getOwner () && getOwner ()->isInitialized ())
		getOwner ()->scheduleForAlter ();
}

//===================================================================
// PROTECTED StateDynamics
//===================================================================

void StateDynamics::realAlter (const float /*elapsedTime*/)
{
}

//===================================================================
