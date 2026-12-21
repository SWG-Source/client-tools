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
class Transform;
class RenderWorldCamera;

#include "dpvsCommander.hpp"

// ======================================================================

class RenderWorldCommander : public DPVS::Commander
{
public:

#ifdef _DEBUG
	static int getNumberOfVisibleObjects();
	static int getNumberOfPortalsCrossed();
#endif

	static void setCamera(const RenderWorldCamera * camera, CellProperty const * cameraCell, Transform const & cameraToWorld);

public:

	explicit RenderWorldCommander(SceneVisibility::Callbacks &callbacks);

	virtual void command(DPVS::Commander::Command command);

private:

	SceneVisibility::Callbacks &m_callbacks;
	RenderWorldCommander(const RenderWorldCommander &);
	RenderWorldCommander &operator =(const RenderWorldCommander &);
};

// ======================================================================

#endif
