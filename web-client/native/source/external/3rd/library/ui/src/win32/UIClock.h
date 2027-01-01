#ifndef __UICLOCK_H__
#define __UICLOCK_H__

#include "UIBaseObject.h"
#include "UINotification.h"

//-----------------------------------------------------------------

class UIClock : public UIBaseObject, public UINotificationServer
{
public:
	
	static const char      *TypeName; //lint !e1516 // data m ember hides inherited member
	
	UIClock  ();
	~UIClock ();
	
	bool                   IsA              (const UITypeID) const;
	const char *           GetTypeName      () const;
	UIBaseObject  *        Clone            () const;
	
	UITime                 GetTime          () const { return mTime; };
	void                   Advance          (UITime AdvanceBy);
	void                   Reset            ();
	UITime                 GetLastFrameTime () const;

	static UIClock *       GetSingleton     ();
	
	// Access the global clock object
	static UIClock &gUIClock ()
	{ 
		if( !gSingleton )
			gSingleton = new UIClock; 
		
		return *gSingleton; 
	};
	
	static void ExplicitDestroy ();

	// Interface animations move one step per notice and are tuned for 60 notices per second.
	// If set, a frame that covers several 60ths of a second sends that many notices, so they last as long as at 60.
	static void            SetRepeatMissedTicks (bool repeat);
	// True while a notice is a repeat within the same frame.
	static bool            IsRepeatedTick       ();
	
private:
	
	UIClock & operator= (const UIClock &);
	UIClock   (const UIClock &);
	
	UITime mTime;
	UITime mLastFrameTime;

	static UIClock *gSingleton;
	static bool     ms_repeatMissedTicks;
	static bool     ms_repeatedTick;
};

//----------------------------------------------------------------------

inline UITime UIClock::GetLastFrameTime () const
{
	return mLastFrameTime;
}

//----------------------------------------------------------------------

inline UIClock * UIClock::GetSingleton     ()
{
	return gSingleton;
}


//-----------------------------------------------------------------

#endif // __UICLOCK_H__
