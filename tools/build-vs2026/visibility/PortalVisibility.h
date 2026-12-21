#pragma once

#include <algorithm>
#include <cmath>
#include <cfloat>
#include <vector>

// Independent visibility experiment. Inputs are conservative projected bounds
// in normalized device coordinates, with positive clip W in front of the eye.
namespace Visibility
{
	struct Rect
	{
		float left, bottom, right, top;
	};

	// Both walks use the same input, order and clipping math.
	constexpr bool operator==(Rect const &a, Rect const &b)
	{
		return a.left == b.left && a.bottom == b.bottom && a.right == b.right && a.top == b.top;
	}

	struct Bounds
	{
		Rect rect;
		float nearestW;
	};

	struct Portal
	{
		size_t target;
		Bounds opening;
		bool open;
	};

	struct Cell
	{
		std::vector<Portal> exits;
		std::vector<Bounds> objects;
	};

	constexpr bool finiteValue(float value)
	{
		return value >= -FLT_MAX && value <= FLT_MAX;
	}

	inline bool uncertain(Bounds const &b, float nearW)
	{
		Rect const &r = b.rect;
		return !finiteValue(b.nearestW) || b.nearestW <= nearW ||
			!finiteValue(r.left) || !finiteValue(r.bottom) ||
			!finiteValue(r.right) || !finiteValue(r.top) ||
			r.left >= r.right || r.bottom >= r.top;
	}

	constexpr bool intersect(Rect const &a, Rect const &b, Rect &out)
	{
		out = {a.left > b.left ? a.left : b.left, a.bottom > b.bottom ? a.bottom : b.bottom,
			a.right < b.right ? a.right : b.right, a.top < b.top ? a.top : b.top};
		return out.left < out.right && out.bottom < out.top;
	}

	using Candidates = std::vector<std::vector<bool>>;
	using Windows = std::vector<std::vector<Rect>>;

	// Match the clear-depth query without merging disjoint paths to a room.
	inline bool inWindows(std::vector<Rect> const &windows, Bounds const &bounds, float nearW)
	{
		if (windows.empty())
			return false;
		if (uncertain(bounds, nearW))
			return true;
		Rect clipped;
		for (auto const &window : windows)
			if (intersect(window, bounds.rect, clipped))
				return true;
		return false;
	}

	// Breadth-first order makes earlier visits at least as useful as later ones.
	// Skip an opening only if one earlier window covers it completely. Combining
	// two disjoint windows could hide another route through the gap.
	struct Visit
	{
		size_t cell;
		Rect window;
		unsigned depth;
	};

	inline bool contains(Rect const &a, Rect const &b)
	{
		return a.left <= b.left && a.bottom <= b.bottom && a.right >= b.right && a.top >= b.top;
	}

	inline bool covered(std::vector<Rect> const &windows, Rect const &next)
	{
		for (auto const &r : windows)
			if (contains(r, next)) return true;
		return false;
	}

	// Request exits only when a path first reaches a room. A second window
	// through that room reuses its exits, even after a different route failed.
	class PortalWalk
	{
	public:
		enum class Result { NeedExits, Done, Invalid };

		template<class Pad>
		Result next(std::vector<Cell> const &cells, float nearW, Pad pad, size_t &source, size_t budget = 4096)
		{
			if (!budget || cells.empty() || !(nearW > 0) || !finiteValue(nearW))
				return Result::Invalid;
			paths.resize(cells.size());
			loaded.resize(cells.size());
			if (queue.empty())
			{
				queue.push_back({0, {-1,-1,1,1}, 0});
				paths.front().push_back(queue.front().window);
			}
			while (head < queue.size())
			{
				Visit const visit = queue[head];
				if (visit.depth == 8)
				{
					++head;
					continue;
				}
				if (!loaded[visit.cell])
				{
					loaded[visit.cell] = true;
					source = visit.cell;
					++expanded;
					return Result::NeedExits;
				}
				++head;
				for (auto const &exit : cells[visit.cell].exits)
				{
					if (!exit.open)
						continue;
					if (exit.target >= cells.size())
						return Result::Invalid;
					Rect window = visit.window;
					if (!uncertain(exit.opening, nearW) && !intersect(visit.window, pad(exit.opening.rect), window))
						continue;
					auto &seen = paths[exit.target];
					if (covered(seen, window))
						continue;
					if (queue.size() >= budget)
						return Result::Invalid;
					seen.push_back(window);
					queue.push_back({exit.target, window, visit.depth + 1});
				}
			}
			return Result::Done;
		}

		Windows paths;
		unsigned expanded = 0;
	private:
		std::vector<Visit> queue;
		std::vector<bool> loaded;
		size_t head = 0;
	};

	// Use the client's eight-portal query limit. A malformed graph or excessive
	// work invalidates the entire result. The caller must retain its control path.
	template<class Occluded>
	bool query(std::vector<Cell> const &cells, size_t cameraCell, float nearW,
		Occluded hidden, Candidates &result, size_t budget = 4096, Windows *paths = nullptr)
	{
		result.clear();
		if (paths)
			paths->clear();
		if (!budget || cameraCell >= cells.size() || !finiteValue(nearW) || nearW <= 0)
			return false;
		Candidates candidates;
		for (auto const &cell : cells)
			candidates.push_back(std::vector<bool>(cell.objects.size(), false));
		std::vector<std::vector<Rect>> windows(cells.size());
		std::vector<Visit> queue(1, Visit{cameraCell, {-1,-1,1,1}, 0});
		windows[cameraCell].push_back(queue.front().window);
		for (size_t head = 0; head < queue.size(); ++head)
		{
			Visit const current = queue[head];
			Cell const &cell = cells[current.cell];
			for (size_t i = 0; i < cell.objects.size(); ++i)
			{
				Bounds const &b = cell.objects[i];
				Rect clipped;
				if (uncertain(b, nearW) || (intersect(current.window, b.rect, clipped) &&
					!hidden(current.cell, clipped, b.nearestW)))
					candidates[current.cell][i] = true;
			}
			if (current.depth == 8)
				continue;
			for (Portal const &exit : cell.exits)
			{
				if (!exit.open)
					continue;
				if (exit.target >= cells.size())
					return false;
				Rect next = current.window;
				if (!uncertain(exit.opening, nearW) && !intersect(current.window, exit.opening.rect, next))
					continue;
				auto &seen = windows[exit.target];
				if (covered(seen, next))
					continue;
				if (queue.size() >= budget)
					return false;
				seen.push_back(next);
				queue.push_back({exit.target, next, current.depth+1});
			}
		}
		if (paths)
			paths->swap(windows);
		result.swap(candidates);
		return true;
	}
}
