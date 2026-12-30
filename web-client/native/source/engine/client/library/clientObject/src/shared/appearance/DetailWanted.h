// ======================================================================
//
// DetailWanted.h
//
// Detail levels that objects in view have asked for. Making one can read a file, so it is not done while drawing but
// before the next frame, nearest first. Kept apart from DetailAppearance so that it can be tested alone.
//
// ======================================================================

#ifndef INCLUDED_DetailWanted_H
#define INCLUDED_DetailWanted_H

#include <algorithm>
#include <stddef.h>
#include <vector>

template <class T>
class DetailWanted
{
public:

	struct Entry
	{
		T    *item;
		int   level;
		float distance;
		bool operator <(Entry const &rhs) const { return distance < rhs.distance; }
	};

	DetailWanted() : m_removed(0), m_linearOnly(false) {}

	bool isEmpty() const { return m_entries.empty(); }

	void want(T *const item, int const level, float const distance)
	{
		if (distance != distance)
		{
			// NaN has no heap order. Keep the original scan for the rest of this batch.
			compact();
			m_linearOnly = true;
		}
		if (!m_next.empty() || (m_entries.size() >= threshold && !m_linearOnly))
		{
			wantIndexed(item, level, distance);
			return;
		}

		for (size_t i = 0; i < m_entries.size(); ++i)
			if (m_entries[i].item == item && m_entries[i].level == level)
			{
				m_entries[i].distance = std::min(m_entries[i].distance, distance);
				return;
			}
		Entry entry;
		entry.item = item;
		entry.level = level;
		entry.distance = distance;
		m_entries.push_back(entry);
	}

	void forget(T const *const item)
	{
		if (!m_next.empty())
		{
			forgetIndexed(item);
			return;
		}
		size_t kept = 0;
		while (kept < m_entries.size() && m_entries[kept].item != item)
			++kept;
		if (kept == m_entries.size())
			return;
		for (size_t i = kept + 1; i < m_entries.size(); ++i)
			if (m_entries[i].item != item)
				m_entries[kept++] = m_entries[i];
		m_entries.erase(m_entries.begin() + kept, m_entries.end());
		if (!kept)
			m_linearOnly = false;
	}

	bool takeNearest(Entry &nearest)
	{
		if (m_entries.empty())
			return false;
		if (!m_next.empty())
		{
			takeIndexed(nearest);
			return true;
		}
		typename std::vector<Entry>::iterator const i = std::min_element(m_entries.begin(), m_entries.end());
		nearest = *i;
		m_entries.erase(i);
		if (m_entries.empty())
			m_linearOnly = false;
		return true;
	}

private:

	// Small queues stay linear. During a burst look up duplicates by object and take the
	// nearest from a heap. Entries never move until a rebuild, so indices also break ties.
	enum { threshold = 64 };

	struct Priority
	{
		size_t index;
		float distance;
		bool operator <(Priority const &rhs) const
		{
			return distance != rhs.distance ? distance > rhs.distance : index > rhs.index;
		}
	};

	void wantIndexed(T *const item, int const level, float const distance)
	{
		// Bound the space for cancelled requests and superseded distances.
		if (m_next.empty() || m_entries.size() >= m_heads.size() || m_order.size() >= m_heads.size())
			rebuild();
		for (size_t i = m_heads[bucket(item)]; i; i = m_next[i - 1])
		{
			Entry &entry = m_entries[i - 1];
			if (entry.item == item && entry.level == level)
			{
				if (distance < entry.distance)
				{
					entry.distance = distance;
					offer(i - 1, distance);
				}
				return;
			}
		}
		Entry const entry = {item, level, distance};
		m_entries.push_back(entry);
		link(m_entries.size() - 1, item);
		offer(m_entries.size() - 1, distance);
	}

	void forgetIndexed(T const *item)
	{
		size_t *at = &m_heads[bucket(item)];
		while (*at)
		{
			if (m_entries[*at - 1].item != item)
				at = &m_next[*at - 1];
			else
			{
				unlink(*at);
				if (m_entries.empty())
					return;
			}
		}
	}

	void takeIndexed(Entry &nearest)
	{
		size_t i;
		do
		{
			// A closer offer wins first. Skip its old offer and any cancelled entries.
			std::pop_heap(m_order.begin(), m_order.end());
			i = m_order.back().index;
			m_order.pop_back();
		} while (m_next[i] == removed());
		nearest = m_entries[i];
		size_t *at = &m_heads[bucket(nearest.item)];
		while (*at != i + 1)
			at = &m_next[*at - 1];
		unlink(*at);
	}

	void offer(size_t i, float distance)
	{
		Priority const p = {i, distance};
		m_order.push_back(p);
		std::push_heap(m_order.begin(), m_order.end());
	}

	// Large batches use a table of object pointers. Links are one-based so zero ends a chain.
	static size_t removed() { return size_t(-1); }
	size_t bucket(T const *item) const
	{
		size_t const address = reinterpret_cast<size_t>(item);
		return ((address >> 4) ^ (address >> 11)) & (m_heads.size() - 1);
	}

	void link(size_t i, T const *item)
	{
		size_t &head = m_heads[bucket(item)];
		m_next.push_back(head);
		head = i + 1;
	}

	void unlink(size_t &link)
	{
		size_t const i = link - 1;
		link = m_next[i];
		m_next[i] = removed();
		m_entries[i].item = 0; // forget() can be called from the object's destructor
		if (++m_removed == m_entries.size())
		{
			m_entries.clear();
			m_order.clear();
			m_next.clear();
			m_removed = 0;
		}
	}

	void compact()
	{
		if (m_removed)
		{
			size_t kept = 0;
			for (size_t i = 0; i < m_entries.size(); ++i)
				if (m_next[i] != removed())
					m_entries[kept++] = m_entries[i];
			m_entries.resize(kept);
			m_removed = 0;
		}
		m_order.clear();
		m_next.clear();
	}

	void rebuild()
	{
		compact();
		size_t count = threshold * 2;
		while (count < 2 * m_entries.size())
			count *= 2;
		m_heads.assign(count, 0);
		m_next.reserve(count);
		m_order.reserve(count);
		for (size_t i = 0; i < m_entries.size(); ++i)
		{
			link(i, m_entries[i].item);
			Priority const p = {i, m_entries[i].distance};
			m_order.push_back(p);
		}
		std::make_heap(m_order.begin(), m_order.end());
	}

	std::vector<Entry> m_entries;
	std::vector<size_t> m_heads;
	std::vector<size_t> m_next; // empty while using the linear scan
	std::vector<Priority> m_order;
	size_t m_removed;
	bool m_linearOnly;
};

#endif
