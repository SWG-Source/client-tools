//======================================================================
//
// UITextStyleWrappedText.h
// copyright (c) 2002 Sony Online Entertainment
//
//======================================================================

#ifndef INCLUDED_UITextStyleWrappedText_H
#define INCLUDED_UITextStyleWrappedText_H

//======================================================================

#include <vector>

typedef std::vector<long>                           LongVector;
typedef std::vector<Unicode::String::const_iterator>       UIStringConstIteratorVector;

class UITextStyleWrappedText
{
public:

	UIStringConstIteratorVector linePointers;
	LongVector                  lineWidths;
	long                        wrapWidth;     // the width every stored line was wrapped with, -1 when mixed or unknown

	UITextStyleWrappedText () : linePointers (), lineWidths (), wrapWidth (-1) {}

	//----------------------------------------------------------------------
	
	void clear ()
	{
		linePointers.clear ();
		lineWidths.clear   ();
	}
	
	//----------------------------------------------------------------------
	
	int size ()
	{
		return static_cast<int>(linePointers.size ());
	}
};

//======================================================================

#endif
