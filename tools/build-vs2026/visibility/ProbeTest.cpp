#include "VisibilityProbe.h"

int main(int argc, char **)
{
	using namespace VisibilityProbe;
	int cells[3] = {};
	Projection const projection = {-1,-1,1,1,1};
	Frame *f = begin(cells, false, projection);
	if (argc == 1)
		return f || useAuxiliaryWearables() ? 1 : 0;
	if (useAuxiliaryWearables() != (argc == 3))
		return 5;
	if (useAuxiliaryWearables())
		recordAuxiliaryWearable(true, false);
	if (!f || nextCell(f) != cells || begin(cells, false, projection))
		return 2;
	Point const door[] = {{-1.8f,-1,2},{-.2f,-1,2},{-.2f,1,2},{-1.8f,1,2}};
	portal(f, cells+1, door, 4, false);
	portal(f, cells+2, door, 4, true);
	if (nextCell(f) != cells+1 || nextCell(f))
		return 3;
	for (int &cell : cells)
		reportCell(f, &cell);
	Matrix const m = {{{1,0,0,0},{0,1,0,0},{0,0,1,0},{0,0,0,1}}};
	Point const wall[] = {{-2,-2,4},{2,-2,4},{2,2,4},{-2,2,4}};
	int const indices[] = {0,1,2,0,2,3};
	if (requestTerrain(f, cells+1) || !requestTerrain(f, cells))
		return 4;
	// Deliberately inconsistent bounds to exercise the own-mesh replay.
	reportObject(f, cells, m, {0,0,8}, .2f, false, false, "class TestChunk", cells, false, &m);
	occluder(f, cells, m, wall, 4, indices, 6, true);
	reportObject(f, cells, m, {20,0,2}, .2f, true);
	reportObject(f, cells, m, {0,0,8}, .2f, true, true);
	reportObject(f, cells, m, {0,0,8}, .2f);
	// A narrow depth gap should be rescued by the margin; a deep
	// skeletal target should be retained only by the animation rule.
	reportObject(f, cells, m, {0,0,4.5f}, .2f, false, false, "Edge");
	Matrix owner = m;
	owner.m[0][0] = 1.2f;
	reportObject(f, cells, m, {0,0,8}, .2f, false, false, "Actor", nullptr, true, &owner, &m);
	// One alternate pose moves a model in front of the wall, the other behind.
	Matrix closer = m, farther = m;
	closer.m[2][3] = -6;
	farther.m[2][3] = 6;
	CellPose const localError = {m, closer, true, true, true, true, false};
	CellPose const localMatch = {m, m, true, false, true, false, true};
	recordWrite(cells+1, cells, closer.m, WritePath::Registration);
	recordWrite(cells+1, cells, m.m, WritePath::Transform);
	reportObject(f, cells, m, {0,0,8}, .2f, false, false, "Moving", cells+1, true, &closer, &closer, &localError, cells);
	reportObject(f, cells, m, {0,0,2}, .2f, false, false, "Moving", nullptr, true, &farther, &farther, &localMatch);
	reportObject(f, cells, m, {0,0,2}, .2f);
	reportObject(f, cells, m, {0,0,.9f}, .2f);
	reportObject(f, cells+1, m, {-4,0,8}, .2f);
	reportObject(f, cells+1, m, {4,0,8}, .2f);
	reportObject(f, cells+2, m, {0,0,8}, .2f);
	finish(f);
	return 0;
}
