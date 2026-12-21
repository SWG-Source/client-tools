// PRIVATE ==============================================================
//
// RenderWorld_Commander.h
// Copyright 2002, Sony Online Entertainment Inc.
// All Rights Reserved.
//
// ======================================================================

#ifndef INCLUDED_RenderWorld_Commander_H
#define INCLUDED_RenderWorld_Commander_H

// ======================================================================

class CellProperty;
namespace SceneVisibility { class Callbacks; }
#include "sharedMath/Transform.h"
class RenderWorldCamera;

#include "dpvsCommander.hpp"

// ======================================================================

class RenderWorldCommander : public DPVS::Commander
{
public:

#ifdef _DEBUG
	int getNumberOfVisibleObjects() const;
	int getNumberOfPortalsCrossed() const;
#endif

	void beginQueryProfile();
	void setCamera(const RenderWorldCamera * camera, CellProperty const * cameraCell, Transform const & cameraToWorld);

public:

	explicit RenderWorldCommander(SceneVisibility::Callbacks &callbacks);

	virtual void command(DPVS::Commander::Command command);

private:

	SceneVisibility::Callbacks &m_callbacks;
	RenderWorldCamera const *m_camera;
	CellProperty const *m_cameraCell;
	Transform m_cameraToWorld;
#ifdef _DEBUG
	int m_numberOfVisibleObjects;
	int m_numberOfPortalsCrossed;
#endif

	RenderWorldCommander(const RenderWorldCommander &);
	RenderWorldCommander &operator =(const RenderWorldCommander &);
};

// ======================================================================

#endif
