//===================================================================
//
// ShownGround.h
//
// Ground areas whose drawn tile changed since the plants last looked,
// kept as a small field of cells around the plant circle. One answer
// costs one lookup, however many areas changed. No engine types, so it
// can be tested on its own.
//
//===================================================================

#ifndef INCLUDED_ShownGround_H
#define INCLUDED_ShownGround_H

//===================================================================

#include <math.h>
#include <vector>

//===================================================================

class ShownGround
{
public:

	ShownGround () : m_cells (), m_cell (8.f), m_x (0.f), m_z (0.f), m_count (0), m_any (false) {}

	// Cells are never smaller than the smallest ground tile, and there are
	// never more than 256 x 256. Larger cells only report more.
	void begin (float const originX, float const originZ, float const radius)
	{
		m_cell = 8.f;
		while (2.f * radius > 252.f * m_cell)
			m_cell *= 2.f;
		m_x = floorf ((originX - radius) / m_cell) - 1.f;
		m_z = floorf ((originZ - radius) / m_cell) - 1.f;
		m_count = static_cast<int> (ceilf (2.f * radius / m_cell)) + 3;
		m_any = false;
	}

	void add (float const x0, float const z0, float const x1, float const z1)
	{
		// A spot exactly on the upper edge falls into the next cell; isMarked looks at both.
		int const ax = clip (floorf (x0 / m_cell) - m_x);
		int const az = clip (floorf (z0 / m_cell) - m_z);
		int const bx = clip (ceilf (x1 / m_cell) - m_x);
		int const bz = clip (ceilf (z1 / m_cell) - m_z);
		if (ax >= bx || az >= bz)
			return;

		if (!m_any)
		{
			m_cells.assign (static_cast<size_t> (m_count * m_count), 0);
			m_any = true;
		}

		for (int x = ax; x < bx; ++x)
			for (int z = az; z < bz; ++z)
				m_cells [static_cast<size_t> (x * m_count + z)] = 1;
	}

	void end ()       { m_any = false; }
	bool any () const { return m_any; }

	bool isMarked (float const x, float const z) const
	{
		if (!m_any)
			return false;

		float const cellX = floorf (x / m_cell);
		float const cellZ = floorf (z / m_cell);
		int const ix = static_cast<int> (cellX - m_x);
		int const iz = static_cast<int> (cellZ - m_z);
		bool const edgeX = cellX * m_cell == x;
		bool const edgeZ = cellZ * m_cell == z;
		return at (ix, iz) || (edgeX && at (ix - 1, iz)) || (edgeZ && at (ix, iz - 1)) || (edgeX && edgeZ && at (ix - 1, iz - 1));
	}

private:

	int clip (float const value) const
	{
		return value <= 0.f ? 0 : value >= static_cast<float> (m_count) ? m_count : static_cast<int> (value);
	}

	bool at (int const x, int const z) const
	{
		return x >= 0 && z >= 0 && x < m_count && z < m_count && m_cells [static_cast<size_t> (x * m_count + z)] != 0;
	}

private:

	std::vector<unsigned char> m_cells;
	float                      m_cell;
	float                      m_x;
	float                      m_z;
	int                        m_count;
	bool                       m_any;
};

//===================================================================

#endif
