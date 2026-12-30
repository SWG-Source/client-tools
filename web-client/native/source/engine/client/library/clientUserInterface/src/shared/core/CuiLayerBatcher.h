//======================================================================
//
// CuiLayerBatcher.h
//
// Collects the quads of the interface and joins quads of one sheet although others were drawn in between. A quad may move
// back to an earlier batch only when it touches no quad of any batch opened later, so at every pixel the quads still arrive
// in the old order and the picture is the same. Needs no other engine header, so it can be tested alone.
//
//======================================================================

#ifndef INCLUDED_CuiLayerBatcher_H
#define INCLUDED_CuiLayerBatcher_H

#include <vector>

//----------------------------------------------------------------------

template <class Key> class CuiLayerBatcher
{
public:

	struct Vertex
	{
		float        x, y, z, ooz;
		unsigned int color;
		float        u, v;
	};

	struct Rect
	{
		float left, top, right, bottom;
	};

	typedef std::vector<Vertex> VertexVector;

	enum
	{
		MAX_BATCHES  = 16,
		MAX_RECTS    = 16,
		MAX_VERTICES = 16384
	};

	CuiLayerBatcher () : m_count (0), m_numberOfVertices (0) {}

	int                  getCount            () const          { return m_count; }
	int                  getNumberOfVertices () const          { return m_numberOfVertices; }
	Key const &          getKey              (int i) const     { return m_batches [i].key; }
	VertexVector const & getVertices         (int i) const     { return m_batches [i].vertices; }

	bool has (Key const & key) const
	{
		for (int i = 0; i < m_count; ++i)
			if (m_batches [i].key == key)
				return true;
		return false;
	}

	// The batch this quad may join, m_count for a new one, or -1 when everything must be drawn first.
	int find (Key const & key, Rect const & rect) const
	{
		if (m_numberOfVertices + 4 > MAX_VERTICES)
			return -1;

		for (int i = m_count - 1; i >= 0; --i)
		{
			if (m_batches [i].key == key)
				return i;
			if (touches (m_batches [i], rect))
				break;
		}

		return m_count < MAX_BATCHES ? m_count : -1;
	}

	// index comes from find; returns true when a new batch was opened
	bool add (int const index, Key const & key, Rect const & rect, Vertex const vertices [4])
	{
		bool const opened = index == m_count;
		Batch & batch = m_batches [index];
		if (opened)
		{
			++m_count;
			batch.key = key;
			batch.numberOfRects = 0;
			batch.vertices.clear ();
			batch.bounds = rect;
		}
		else
			join (batch.bounds, rect);

		batch.vertices.insert (batch.vertices.end (), vertices, vertices + 4);
		m_numberOfVertices += 4;

		// letters of a line grow one rectangle, distant quads get their own
		if (batch.numberOfRects > 0)
		{
			Rect grown = batch.rects [batch.numberOfRects - 1];
			float const separate = area (grown) + area (rect);
			join (grown, rect);
			if (batch.numberOfRects == MAX_RECTS || area (grown) <= separate * 1.5f)
			{
				batch.rects [batch.numberOfRects - 1] = grown;
				return opened;
			}
		}
		batch.rects [batch.numberOfRects++] = rect;
		return opened;
	}

	void clear ()
	{
		m_count = 0;
		m_numberOfVertices = 0;
	}

	static Rect getRect (Vertex const v [4])
	{
		Rect r = { v [0].x, v [0].y, v [0].x, v [0].y };
		for (int i = 1; i < 4; ++i)
		{
			Rect const p = { v [i].x, v [i].y, v [i].x, v [i].y };
			join (r, p);
		}
		return r;
	}

private:

	struct Batch
	{
		Key          key;
		VertexVector vertices;
		Rect         bounds;
		Rect         rects [MAX_RECTS];
		int          numberOfRects;
	};

	static void join (Rect & a, Rect const & b)
	{
		if (!(a.left   <= b.left))   a.left   = b.left;
		if (!(a.top    <= b.top))    a.top    = b.top;
		if (!(a.right  >= b.right))  a.right  = b.right;
		if (!(a.bottom >= b.bottom)) a.bottom = b.bottom;
	}

	static float area (Rect const & r)
	{
		return (r.right - r.left) * (r.bottom - r.top);
	}

	// Edge on edge is apart: the card gives each pixel on a shared edge to one side only.
	static bool overlap (Rect const & a, Rect const & b)
	{
		return !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
	}

	static bool touches (Batch const & batch, Rect const & rect)
	{
		if (!overlap (batch.bounds, rect))
			return false;
		for (int i = 0; i < batch.numberOfRects; ++i)
			if (overlap (batch.rects [i], rect))
				return true;
		return false;
	}

	CuiLayerBatcher (CuiLayerBatcher const &);
	CuiLayerBatcher & operator= (CuiLayerBatcher const &);

	Batch m_batches [MAX_BATCHES];
	int   m_count;
	int   m_numberOfVertices;
};

//======================================================================

#endif
