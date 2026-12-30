//===================================================================
//
// TerrainModificationHelper.cpp
// copyright 2001, sony online entertainment
//
//
//===================================================================

#include "sharedTerrain/FirstSharedTerrain.h"
#include "sharedTerrain/TerrainModificationHelper.h"

#include "sharedTerrain/AffectorHeight.h"
#include "sharedTerrain/Boundary.h"
#include "sharedTerrain/Filter.h"
#include "sharedFile/Iff.h"

//===================================================================

void TerrainModificationHelper::setHeight (TerrainGenerator::Layer* layer, float height)
{
	layer->setModificationHeight (height);

	{
		int i;
		for (i = 0; i < layer->getNumberOfAffectors (); ++i)
			if (layer->getAffector (i)->isActive () && layer->getAffector (i)->getType () == TGAT_heightConstant)
				safe_cast<AffectorHeightConstant*> (layer->getAffector (i))->setHeight (height);
	}

	{
		int i;
		for (i = 0; i < layer->getNumberOfLayers (); ++i)
			if (layer->getLayer (i)->isActive ())
				setHeight (layer->getLayer (i), height);
	}
}

//-------------------------------------------------------------------

void TerrainModificationHelper::setPosition (TerrainGenerator::Layer* layer, const Vector2d& position)
{
	{
		int i;
		for (i = 0; i < layer->getNumberOfBoundaries (); ++i)
			if (layer->getBoundary (i)->isActive ())
				layer->getBoundary (i)->setCenter (position);
	}

	{
		int i;
		for (i = 0; i < layer->getNumberOfLayers (); i++)
			if (layer->getLayer (i)->isActive ())
				setPosition (layer->getLayer (i), position);
	}
}

//-------------------------------------------------------------------

void TerrainModificationHelper::setRotation (TerrainGenerator::Layer* layer, float angle)
{
	{
		int i;
		for (i = 0; i < layer->getNumberOfBoundaries (); ++i)
			if (layer->getBoundary (i)->isActive ())
				layer->getBoundary (i)->setRotation (angle);
	}

	{
		int i;
		for (i = 0; i < layer->getNumberOfLayers (); i++)
			if (layer->getLayer (i)->isActive ())
				setRotation (layer->getLayer (i), angle);
	}
}

//-------------------------------------------------------------------

TerrainGenerator::Layer* TerrainModificationHelper::importLayer (const char* filename)
{
	Iff iff;
	if (iff.open (filename, true))
	{
		ShaderGroup* shaderGroup = new ShaderGroup;
		shaderGroup->load (iff);
		delete shaderGroup;

		FloraGroup* floraGroup = new FloraGroup;
		floraGroup->load (iff);
		delete floraGroup;

		RadialGroup* radialGroup = new RadialGroup;
		radialGroup->load (iff);
		delete radialGroup;

		EnvironmentGroup* environmentGroup = new EnvironmentGroup;
		environmentGroup->load (iff);
		delete environmentGroup;

		FractalGroup* fractalGroup = new FractalGroup;
		fractalGroup->load (iff);
		delete fractalGroup;

		TerrainGenerator::Layer* const newLayer = new TerrainGenerator::Layer;
		newLayer->load (iff, 0);

		return newLayer;
	}

	return 0;
}

//-------------------------------------------------------------------

namespace
{
	// What a layer does not save, or saves in other units
	void copyUnsaved (const TerrainGenerator::Layer& layer, TerrainGenerator::Layer& copy)
	{
		copy.setModificationHeight (layer.getModificationHeight ());

		int i;
		for (i = 0; i < layer.getNumberOfBoundaries (); ++i)
			if (layer.getBoundary (i)->getType () == TGBT_rectangle)
				safe_cast<BoundaryRectangle*> (copy.getBoundary (i))->copyTransform (*safe_cast<const BoundaryRectangle*> (layer.getBoundary (i)));

		for (i = 0; i < layer.getNumberOfFilters (); ++i)
		{
			if (layer.getFilter (i)->getType () == TGFT_slope)
			{
				const FilterSlope* const from = safe_cast<const FilterSlope*> (layer.getFilter (i));
				FilterSlope* const to = safe_cast<FilterSlope*> (copy.getFilter (i));
				to->setMinimumAngle (from->getMinimumAngle ());
				to->setMaximumAngle (from->getMaximumAngle ());
			}
			else if (layer.getFilter (i)->getType () == TGFT_direction)
			{
				const FilterDirection* const from = safe_cast<const FilterDirection*> (layer.getFilter (i));
				FilterDirection* const to = safe_cast<FilterDirection*> (copy.getFilter (i));
				to->setMinimumAngle (from->getMinimumAngle ());
				to->setMaximumAngle (from->getMaximumAngle ());
			}
		}

		for (i = 0; i < layer.getNumberOfLayers (); ++i)
			copyUnsaved (*layer.getLayer (i), *copy.getLayer (i));
	}
}

//-------------------------------------------------------------------
/**
 * A layer that makes the same ground, for a thread that needs its own. The caller owns the result.
 */
TerrainGenerator::Layer* TerrainModificationHelper::copyLayer (const TerrainGenerator::Layer& layer)
{
	Iff saved (4096);
	layer.save (saved);

	Iff iff (saved.getRawDataSize (), saved.getRawData (), false);
	TerrainGenerator::Layer* const copy = new TerrainGenerator::Layer;
	copy->load (iff, 0);
	copyUnsaved (layer, *copy);

	return copy;
}

//===================================================================
