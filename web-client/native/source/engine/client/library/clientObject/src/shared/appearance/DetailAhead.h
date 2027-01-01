// ======================================================================
//
// DetailAhead.h
//
// Which waiting objects get their finest detail level next: the few nearest ones, nearest first.
// Kept apart from DetailAppearance so that it can be tested alone.
//
// ======================================================================

#ifndef INCLUDED_DetailAhead_H
#define INCLUDED_DetailAhead_H

template <class T, int Capacity>
class DetailAhead
{
public:

	DetailAhead() : m_count(0), m_limit(0) {}

	void clear(int const limit) { m_count = 0; m_limit = limit < Capacity ? limit : Capacity; }
	bool isEmpty() const        { return m_count == 0; }

	// Equal distances keep the order in which they were offered.
	void offer(T *const item, float const distance)
	{
		if (m_limit <= 0 || (m_count == m_limit && !(distance < m_distance[m_count - 1])))
			return;
		int at = m_count < m_limit ? m_count++ : m_count - 1;
		for (; at > 0 && distance < m_distance[at - 1]; --at)
		{
			m_item[at] = m_item[at - 1];
			m_distance[at] = m_distance[at - 1];
		}
		m_item[at] = item;
		m_distance[at] = distance;
	}

	T *takeNearest()
	{
		if (m_count == 0)
			return 0;
		T *const item = m_item[0];
		forget(item);
		return item;
	}

	void forget(T const *const item)
	{
		int kept = 0;
		for (int i = 0; i < m_count; ++i)
			if (m_item[i] != item)
			{
				m_item[kept] = m_item[i];
				m_distance[kept] = m_distance[i];
				++kept;
			}
		m_count = kept;
	}

private:

	T    *m_item[Capacity];
	float m_distance[Capacity];
	int   m_count;
	int   m_limit;
};

#endif
