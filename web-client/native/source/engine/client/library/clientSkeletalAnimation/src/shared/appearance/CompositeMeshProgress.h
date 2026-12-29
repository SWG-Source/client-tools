// ======================================================================
//
// CompositeMeshProgress.h
//
// How far a mesh has come that is built one mesh generator after the other,
// and which zones the outer layers hide until then.  The shader primitives of
// a mesh generator stay here until all of them are there.
//
// ======================================================================

#ifndef INCLUDED_CompositeMeshProgress_H
#define INCLUDED_CompositeMeshProgress_H

#include "clientSkeletalAnimation/CompositeMesh.h"
#include "clientSkeletalAnimation/OcclusionZoneSet.h"

#include <vector>

class MeshConstructionHelper;
class ShaderPrimitive;

// ======================================================================

class CompositeMesh::Progress
{
public:

	Progress();
	~Progress();

	// Vertices the next step has to deal with, given those of the whole mesh generator.
	int getNextVertexCount(int vertexCount) const;

	int              m_next;
	OcclusionZoneSet m_zonesCurrentlyOccluded;
	OcclusionZoneSet m_zonesOccludedByThisLayer;

	// Of the mesh generator that was begun: what was collected (0 = not begun), and its shader primitives so far.
	MeshConstructionHelper          *m_collected;
	std::vector<ShaderPrimitive *>   m_unfinished;

private:

	Progress(Progress const &);
	Progress &operator =(Progress const &);
};

// ======================================================================

#endif
