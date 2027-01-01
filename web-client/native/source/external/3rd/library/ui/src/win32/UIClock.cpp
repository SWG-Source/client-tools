#include "_precompile.h"

#include "UIClock.h"
#include "UIManager.h"

//-----------------------------------------------------------------

UIClock *UIClock::gSingleton = 0;
bool     UIClock::ms_repeatMissedTicks = false;
bool     UIClock::ms_repeatedTick = false;

namespace
{
	// 10 frames per second; a longer stall does not jump animations further.
	UITime const cs_maxTicksPerFrame = 6;
}

//-----------------------------------------------------------------

const char *UIClock::TypeName = "Clock";

//-----------------------------------------------------------------

UIClock::UIClock     () : 
UIBaseObject         (),
UINotificationServer (),
mTime                (0),
mLastFrameTime       (0)
{
	if (UIManager::isUIReady())
	{
		UIManager::gUIManager ().AddClock (this);
	}
}

//-----------------------------------------------------------------

UIClock::~UIClock ()
{
	if (UIManager::isUIReady())
	{
		UIManager::gUIManager ().RemoveClock (this);
	}
}

//-----------------------------------------------------------------

bool UIClock::IsA (const UITypeID Type) const
{
	return (Type == TUIClock) || UIBaseObject::IsA( Type );
}

//-----------------------------------------------------------------

const char *UIClock::GetTypeName () const
{
	return TypeName;
}

//-----------------------------------------------------------------

UIBaseObject *UIClock::Clone () const
{
	return new UIClock;
}

//-----------------------------------------------------------------

void UIClock::Advance( UITime AdvanceBy )
{
	if (!AdvanceBy)
		return;

	mLastFrameTime = AdvanceBy;

	mTime += AdvanceBy;

	SendNotification( UINotification::ObjectChanged, this, false );

	if (ms_repeatMissedTicks && AdvanceBy > 1)
	{
		UITime const ticks = (AdvanceBy < cs_maxTicksPerFrame) ? AdvanceBy : cs_maxTicksPerFrame;

		ms_repeatedTick = true;
		for (UITime i = 1; i < ticks; ++i)
			SendNotification( UINotification::ObjectChanged, this, true );
		ms_repeatedTick = false;
	}
}

//-----------------------------------------------------------------

void UIClock::SetRepeatMissedTicks (bool const repeat)
{
	ms_repeatMissedTicks = repeat;
}

//-----------------------------------------------------------------

bool UIClock::IsRepeatedTick ()
{
	return ms_repeatedTick;
}

//-----------------------------------------------------------------

void UIClock::Reset ()
{
	mTime          = 0;
	mLastFrameTime = 0;
};

//----------------------------------------------------------------------

void UIClock::ExplicitDestroy () 
{
	delete gSingleton; 
	gSingleton = 0;
};

//-----------------------------------------------------------------
