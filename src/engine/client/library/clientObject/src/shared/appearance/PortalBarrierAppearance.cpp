// ======================================================================
//
// PortalBarrierAppearance.cpp
// copyright (c) 2001 Sony Online Entertainment
//
// ======================================================================

#include "clientObject/FirstClientObject.h"
#include "clientObject/PortalBarrierAppearance.h"

#include "clientGraphics/SimplePolyPrimitive.h"

#include "sharedCollision/BarrierObject.h"
#include "sharedMath/AxialBox.h"


// ======================================================================

PortalBarrierAppearance::PortalBarrierAppearance(VertexList const & verts, const VectorArgb &newColor)
{
	attachPrimitive( new SimplePolyPrimitive(*this, verts, newColor) );

	AxialBox box;
	box.add(verts);
	m_visibility.createOrUpdateBox(*this, box);
}

// ----------------------------------------------------------------------

PortalBarrierAppearance::~PortalBarrierAppearance()
{
	m_visibility.reset();
}

// ----------------------------------------------------------------------

DPVS::Object * PortalBarrierAppearance::getDpvsObject() const
{
	return m_visibility.borrow();
}

// ----------------------------------------------------------------------

void PortalBarrierAppearance::render() const
{
	BarrierObject const * barrier = safe_cast<BarrierObject const *>(getOwner());

	if(barrier && barrier->isActive())
	{
		SimpleAppearance::render();
	}
}

// ======================================================================
