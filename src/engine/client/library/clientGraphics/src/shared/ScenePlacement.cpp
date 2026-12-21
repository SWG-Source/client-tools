#include "clientGraphics/FirstClientGraphics.h"
#include "ScenePlacement.h"

#include "sharedObject/Appearance.h"
#include "sharedObject/Object.h"

namespace SceneVisibility
{
	Vector const &placementScale(Object const &owner, PlacementChange change)
	{
		// Registration uses the raw object scale even for skeletal appearances.
		Appearance const *appearance = change == PlacementChange::Registration ? 0 : owner.getAppearance();
		return usesUnitScale(change, appearance && appearance->asSkeletalAppearance2())
			? Vector::xyz111 : owner.getScale();
	}

	Placement placement(Object const &owner, PlacementChange change)
	{
		return {bindsCell(change) ? owner.getParentCell() : 0,
			owner.getTransform_o2c(), placementScale(owner, change)};
	}
}
