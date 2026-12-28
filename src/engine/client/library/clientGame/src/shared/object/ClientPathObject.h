// ======================================================================
//
// ClientPathObject.h
// asommers
//
// copyright 2003, sony online entertainment
//
// ======================================================================

#ifndef INCLUDED_ClientPathObject_H
#define INCLUDED_ClientPathObject_H

// ======================================================================

#include "sharedObject/Object.h"

class Rectangle2d;

// ======================================================================

class ClientPathObject : public Object
{
public:
	static void install ();
	static void setAppearance(std::string const & appearanceName);
public:

	ClientPathObject (stdvector<Vector>::fwd const & pointList);
	virtual ~ClientPathObject ();

	void resetBoundary ();
	bool resetBoundary (Rectangle2d const & extent);
	virtual float alter(float time);

private:

	void create (stdvector<Vector>::fwd const & pointList);

	bool updatePath(Rectangle2d const * extent = 0);
	void optimizePath();
	void addPathNode(float distance = 0.0f);
	void updateNodes();
	void updateSpeedAndHeight();

private:

	ClientPathObject ();
	ClientPathObject (const ClientPathObject&);
	ClientPathObject& operator= (const ClientPathObject&);
	
private:
	class Implementation;
	Implementation * m_pimpl;
};

// ======================================================================

#endif

