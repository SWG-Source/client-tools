#pragma once

#include "SceneVisibility.h"
#include "sharedMath/Transform.h"

class Object;

namespace SceneVisibility
{
	// The cell is borrowed for this update only. Movement leaves the binding alone.
	struct Placement
	{
		CellProperty const *cell;
		Transform objectToCell;
		Vector scale;
	};

	Vector const &placementScale(Object const &owner, PlacementChange change);
	Placement placement(Object const &owner, PlacementChange change);
}
