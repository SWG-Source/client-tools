// Replays a browser-port detail queue with both implementations in one executable.
// Synthetic queue work only. No game, renderer, browser, file reads or frame counters.
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <vector>
#include "DetailWanted.h"

#if defined(__wasm64__)
#define TARGET "memory64"
#elif defined(__x86_64__)
#define TARGET "x86_64"
#else
#error This comparison requires a native x86-64 or wasm64 target.
#endif

namespace
{
	// The earlier browser queue, copied without its header guard and renamed
	// to compile next to the current implementation. Desktop had no such queue.
	template <class T>
	class LinearWanted
	{
	public:

		struct Entry
		{
			T    *item;
			int   level;
			float distance;
			bool operator <(Entry const &rhs) const { return distance < rhs.distance; }
		};

		bool isEmpty() const { return m_entries.empty(); }

		void want(T *const item, int const level, float const distance)
		{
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
			size_t kept = 0;
			for (size_t i = 0; i < m_entries.size(); ++i)
				if (m_entries[i].item != item)
					m_entries[kept++] = m_entries[i];
			m_entries.erase(m_entries.begin() + kept, m_entries.end());
		}

		bool takeNearest(Entry &nearest)
		{
			if (m_entries.empty())
				return false;
			typename std::vector<Entry>::iterator const i = std::min_element(m_entries.begin(), m_entries.end());
			nearest = *i;
			m_entries.erase(i);
			return true;
		}

	private:

		std::vector<Entry> m_entries;
	};

	struct alignas(16) Object { unsigned char padding[96]; };
	// A fixed stride and a common, aligned base keep the address hash's
	// collision pattern comparable even when the host randomizes addresses.
	alignas(1 << 20) Object objects[4096];
	using Linear = LinearWanted<Object>;
	using Current = DetailWanted<Object>;
	using Clock = std::chrono::steady_clock;

	static_assert(sizeof(void *) == 8 && sizeof(Object) == 96, "expected 64-bit pointers and 96-byte stride");
	static_assert(sizeof(Linear::Entry) == 16 && sizeof(Current::Entry) == 16, "expected the same entry size");

	struct Sample { double us; unsigned long long checksum; };

	template <class Queue>
	Sample replay(int count, int repeats)
	{
		std::uint32_t seed = 30267;
		unsigned long long sum = 0;
		Queue queue;
		const auto start = Clock::now();
		for (int pass = 0; pass < repeats; ++pass)
		{
			for (int i = 0; i < count; ++i)
			{
				seed = seed * 1664525u + 1013904223u;
				queue.want(objects + i, 2, static_cast<float>((seed >> 9) % 1024));
			}
			typename Queue::Entry entry;
			for (int i = 0; i < count; ++i)
			{
				if (!queue.takeNearest(entry))
					std::abort();
				sum = sum * 65599u + (entry.item - objects) + entry.level + static_cast<unsigned>(entry.distance);
			}
			if (!queue.isEmpty())
				std::abort();
		}
		double us = std::chrono::duration<double, std::micro>(Clock::now() - start).count();
		return {us / repeats, sum};
	}
}

int main(int argc, char **argv)
{
	if (argc != 2)
		return 2;
	const int run = std::atoi(argv[1]);
	const struct { int count, repeats; } batches[] = {
		{4, 100000}, {16, 12000}, {64, 1000}, {65, 1000},
		{128, 500}, {512, 40}, {1024, 15}, {4096, 1}
	};
	for (const auto &batch : batches)
	{
		for (int trial = -2; trial < 7; ++trial)
		{
			const bool currentFirst = (run + trial + 2) % 2 != 0;
			Sample current;
			if (currentFirst)
				current = replay<Current>(batch.count, batch.repeats);
			const Sample linear = replay<Linear>(batch.count, batch.repeats);
			if (!currentFirst)
				current = replay<Current>(batch.count, batch.repeats);
			if (linear.checksum != current.checksum)
				std::abort();
			if (trial >= 0)
				std::printf("%s,%d,%d,%d,%d,%s,%.7f,%.7f,%016llx\n", TARGET, run,
					batch.count, batch.repeats, trial, currentFirst ? "current" : "linear",
					linear.us, current.us, current.checksum);
		}
	}
}
