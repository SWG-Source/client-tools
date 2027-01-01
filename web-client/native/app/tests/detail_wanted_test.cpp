// Differential test for DetailWanted.h. No engine, graphics or files are needed.
#include <algorithm>
#include <cassert>
#include <cstdio>
#include <limits>
#include <new>
#include <vector>
#include "DetailWanted.h"

namespace
{
	struct Object {};
	typedef DetailWanted<Object> Queue;
	typedef Queue::Entry Entry;

	struct Check
	{
		Queue queue;
		std::vector<Entry> pending;
		Object objects[512];
		unsigned checks;

		Check() : objects(), checks(0) {}

		void want(int id, int level, float distance)
		{
			queue.want(objects + id, level, distance);
			for (Entry &entry : pending)
				if (entry.item == objects + id && entry.level == level)
				{
					entry.distance = std::min(entry.distance, distance);
					return;
				}
			pending.push_back(Entry{objects + id, level, distance});
		}

		void forget(int id)
		{
			Object *const object = objects + id;
			queue.forget(object);
			pending.erase(std::remove_if(pending.begin(), pending.end(), [=](Entry const &entry) {
				return entry.item == object;
			}), pending.end());
			object->~Object();
			new (object) Object(); // the next request reuses the same address
			assert(queue.isEmpty() == pending.empty());
		}

		void take()
		{
			++checks;
			Entry actual = {};
			assert(queue.isEmpty() == pending.empty());
			bool const found = queue.takeNearest(actual);
			assert(found == !pending.empty());
			if (found)
			{
				// Strictly closer wins. Equal distances keep their first request's position.
				auto const first = std::min_element(pending.begin(), pending.end());
				assert(actual.item == first->item && actual.level == first->level);
				assert(actual.distance == first->distance || (actual.distance != actual.distance && first->distance != first->distance));
				pending.erase(first);
			}
			assert(queue.isEmpty() == pending.empty());
		}

		void drain()
		{
			while (!pending.empty())
				take();
			take();
		}
	};

	unsigned seed = 781;
	unsigned next(unsigned count)
	{
		seed = seed * 1664525u + 1013904223u;
		return (seed >> 8) % count;
	}
}

int main()
{
	Check check;
	check.take();
	int const sizes[] = {1, 4, 16, 31, 32, 63, 64, 65, 127, 128, 129, 511};
	for (int n : sizes)
	{
		for (int i = 0; i < n; ++i)
			check.want(i, 1, 10.f);
		for (int i = n; i-- > 0; )
		{
			check.want(i, 1, 20.f);
			check.want(i, 2, 10.f);
		}
		check.want(n - 1, 2, 1.f);
		check.take();
		check.forget(0);
		check.forget(0);
		check.want(0, 1, 10.f);
		check.drain();
	}

	// Interleave decreases, partial drains and destruction while the queue stays large.
	for (int i = 0; i < 512; ++i)
		check.want(i, 1, 2000.f);
	for (int i = 1600; i > 0; --i)
		check.want(500, 1, float(i));
	check.forget(500);
	check.want(500, 1, 2000.f);
	for (int i = 0; i < 4096; ++i)
	{
		check.take();
		check.want((i + 7) % 512, 2, float(i % 7));
	}
	for (int i = 0; i < 512; ++i)
		check.forget(i);
	check.drain();

	// Non-finite distances keep the original scan's behavior.
	for (int i = 0; i < 128; ++i)
		check.want(i, 1, float(i % 7));
	check.take();
	check.want(200, 0, std::numeric_limits<float>::quiet_NaN());
	check.want(201, 0, std::numeric_limits<float>::infinity());
	check.drain();

	for (int round = 0; round < 64; ++round)
	{
		unsigned const count = 1 + next(512);
		for (unsigned i = 0; i < count; ++i)
			check.want(i, 0, float(next(8)));
		for (int i = 0; i < 1024; ++i)
		{
			int const id = next(count);
			unsigned const op = next(12);
			if (op < 7)
			{
				int const level = next(4);
				check.want(id, level, float(next(32)));
			}
			else if (op < 9)
				check.forget(id);
			else
				check.take();
		}
		check.drain();
	}
	std::printf("detail_wanted_test: %u matching pops and empty checks\n", check.checks);
}
