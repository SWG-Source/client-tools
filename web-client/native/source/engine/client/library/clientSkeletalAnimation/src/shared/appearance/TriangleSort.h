// ======================================================================
//
// TriangleSort.h
//
// Triangles in the order of their three vertex numbers.  Triangles that
// compare equal are the same triangle, so there is only one right result and
// every way of sorting gives the same index buffer.  This one looks at each
// triangle a fixed number of times instead of comparing it with many others.
//
// ======================================================================

#ifndef INCLUDED_TriangleSort_H
#define INCLUDED_TriangleSort_H

#include <algorithm>
#include <vector>

// ======================================================================

struct IndexedTriangle
{
	IndexedTriangle() {}

	IndexedTriangle(int i_i0, int i_i1, int i_i2)
	{
		indeces[0]=i_i0;
		indeces[1]=i_i1;
		indeces[2]=i_i2;
	}

	bool operator<(const IndexedTriangle &o) const
	{
		if (indeces[0]<o.indeces[0])
		{
			return true;
		}
		else if (indeces[0]>o.indeces[0])
		{
			return false;
		}
		else if (indeces[1]<o.indeces[1])
		{
			return true;
		}
		else if (indeces[1]>o.indeces[1])
		{
			return false;
		}
		else
		{
			return indeces[2]<o.indeces[2];
		}

	}
	int indeces[3];
};

// ======================================================================

namespace TriangleSort
{
	typedef unsigned long long         Key;
	typedef std::vector<IndexedTriangle>  IndexedTriangleVector;

	int const cs_bits = 21; // of a vertex number in a key

	// ----------------------------------------------------------------------

	template <typename IndexType>
	void writeKeys(Key const *const keys, size_t const count, IndexType *destination)
	{
		Key const mask = (static_cast<Key>(1) << cs_bits) - 1;
		for (size_t i = 0; i < count; ++i)
		{
			*destination++ = static_cast<IndexType>(keys[i] >> (2 * cs_bits));
			*destination++ = static_cast<IndexType>((keys[i] >> cs_bits) & mask);
			*destination++ = static_cast<IndexType>(keys[i] & mask);
		}
	}

	// ----------------------------------------------------------------------
	/**
	 * Write the vertex numbers of all triangles in sorted order.  The order of the vector afterwards is undefined.
	 */

	template <typename IndexType>
	void writeSorted(IndexedTriangleVector &triangles, IndexType *destination)
	{
		size_t const count = triangles.size();
		if (count == 0)
			return;

		int all   = 0;
		int first = triangles[0].indeces[0];
		int last  = first;
		for (size_t i = 0; i < count; ++i)
		{
			IndexedTriangle const &triangle = triangles[i];
			all   |= triangle.indeces[0] | triangle.indeces[1] | triangle.indeces[2];
			first  = std::min(first, triangle.indeces[0]);
			last   = std::max(last, triangle.indeces[0]);
		}

		if ((all < 0) || ((all >> cs_bits) != 0))
		{
			// Numbers that do not fit into a key.
			std::sort(triangles.begin(), triangles.end());
			for (size_t i = 0; i < count; ++i)
				for (int j = 0; j < 3; ++j)
					*destination++ = static_cast<IndexType>(triangles[i].indeces[j]);
			return;
		}

		//-- Where the triangles of each first vertex begin.
		size_t const range = static_cast<size_t>(last - first) + 1;
		std::vector<unsigned int> next(range + 1, 0u);
		for (size_t i = 0; i < count; ++i)
			++next[static_cast<size_t>(triangles[i].indeces[0] - first) + 1];
		for (size_t i = 1; i <= range; ++i)
			next[i] += next[i - 1];

		std::vector<Key> keys(count);
		for (size_t i = 0; i < count; ++i)
		{
			int const *const v = triangles[i].indeces;
			keys[next[static_cast<size_t>(v[0] - first)]++] = (static_cast<Key>(v[0]) << (2 * cs_bits)) | (static_cast<Key>(v[1]) << cs_bits) | static_cast<Key>(v[2]);
		}

		//-- Now next[i] is where they end.  Only a few triangles share their first vertex.
		size_t begin = 0;
		for (size_t i = 0; i < range; ++i)
		{
			size_t const end = next[i];
			if (end - begin > 24)
				std::sort(&keys[0] + begin, &keys[0] + end);
			else
				for (size_t j = begin + 1; j < end; ++j)
				{
					Key const key = keys[j];
					size_t k = j;
					for (; (k > begin) && (key < keys[k - 1]); --k)
						keys[k] = keys[k - 1];
					keys[k] = key;
				}
			begin = end;
		}

		writeKeys(&keys[0], count, destination);
	}
}

// ======================================================================

#endif
