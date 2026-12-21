#pragma once
#include "NativeSceneHandles.h"
#include "SceneVisibility.h"
#include <cfloat>

namespace SceneVisibility
{
	// One entry per fully covered tile. The farthest vertex gives an upper
	// bound on depth everywhere inside a projected convex face.
	class NativeDepth
	{
		enum { Width = 80, Height = 45 };
		struct Point { double x, y, z; };
		float tiles[Height][Width];
		std::vector<Point> projected;
		int remaining = 0;
		bool populated = false;
		View view;

		Point project(DPVS::Vector3 const &v) const
		{
			double const z = v.v[2];
			if (!(z > view.nearZ && z < view.farZ)) return {};
			double const x = Width * (double(view.nearZ)*v.v[0]/z-view.left)/(view.right-view.left);
			double const y = Height * (double(view.nearZ)*v.v[1]/z-view.bottom)/(view.top-view.bottom);
			if (!(x > -4096 && x < 4096 && y > -4096 && y < 4096)) return {};
			return {x,y,z};
		}

		static double edge(Point a, Point b, Point p)
		{
			return (b.x-a.x)*(p.y-a.y) - (b.y-a.y)*(p.x-a.x);
		}

		bool cover(int const *indices, int n)
		{
			Point p[4];
			double left = Width, right = 0, top = 0, bottom = Height, farthest = 0;
			for (int i = 0; i < n; ++i)
			{
				p[i] = projected[indices[i]];
				if (!p[i].z) return false;
				left = (std::min)(left,p[i].x);
				right = (std::max)(right,p[i].x);
				bottom = (std::min)(bottom,p[i].y);
				top = (std::max)(top,p[i].y);
				farthest = (std::max)(farthest,p[i].z);
			}
			double const sign = edge(p[0],p[1],p[2]) > 0 ? 1 : -1;
			for (int i = 0; i < n; ++i)
				if (sign*edge(p[i],p[(i+1)%n],p[(i+2)%n]) <= .00001) return false;

			for (int y = (std::max)(0,int(bottom)); y < Height && y < top; ++y)
				for (int x = (std::max)(0,int(left)); x < Width && x < right; ++x)
				{
					if (tiles[y][x] <= farthest) continue;
					// Test the least covered corner against each edge.
					int i = 0;
					for (; i < n; ++i)
					{
						Point const a = p[i], b = p[(i+1)%n];
						Point const corner = {x + (sign*(b.y-a.y)>0 ? 1.0 : 0.0),
							y + (sign*(b.x-a.x)<0 ? 1.0 : 0.0),0};
						if (sign*edge(a,b,corner) <= .00001) break;
					}
					if (i == n)
					{
						tiles[y][x] = float(farthest);
						populated = true;
					}
				}
			return true;
		}

		// Merge only a convex pair with a shared, oppositely directed edge.
		// This avoids a diagonal crack without filling gaps between surfaces.
		bool pairFaces(int const *a, int const *b)
		{
			for (int i = 0; i < 3; ++i)
				for (int j = 0; j < 3; ++j)
					if (a[i] == b[(j+1)%3] && a[(i+1)%3] == b[j])
					{
						int const quad[] = {a[i],b[(j+2)%3],a[(i+1)%3],a[(i+2)%3]};
						return cover(quad,4);
					}
			return false;
		}

	public:
		void reset(View const &v)
		{
			view = v;
			populated = false;
			remaining = v.viewport.occlusion && v.viewport.frustum && v.viewport.width > 0 &&
				v.viewport.height > 0 && v.nearZ > 0 && v.farZ > v.nearZ &&
				v.right > v.left && v.top > v.bottom ? 32768 : 0;
			for (auto &row : tiles) for (float &z : row) z = FLT_MAX;
		}

		template<class TransformPoint>
		void add(DPVS::MeshModel const &mesh, TransformPoint transform)
		{
			if (mesh.faces.empty() || mesh.faces.size() > size_t(remaining)) return;
			remaining -= int(mesh.faces.size());
			projected.resize(mesh.points.size());
			for (size_t i = 0; i < mesh.points.size(); ++i)
				projected[i] = project(transform(mesh.points[i]));
			for (size_t i = 0; i < mesh.faces.size(); ++i)
			{
				auto a = mesh.faces[i].v;
				if (i+1 < mesh.faces.size() && pairFaces(a,mesh.faces[i+1].v)) ++i;
				else cover(a,3);
			}
		}

		bool hidden(DPVS::Vector3 c, float radius) const
		{
			if (!populated || !(radius > 0) || radius > FLT_MAX) return false;
			double left = Width, right = 0, bottom = Height, top = 0;
			for (int i = 0; i < 8; ++i)
			{
				auto p = project({c.v[0]+(i&1 ? radius : -radius),c.v[1]+(i&2 ? radius : -radius),
					c.v[2]+(i&4 ? radius : -radius)});
				if (!p.z) return false;
				left = (std::min)(left,p.x);
				right = (std::max)(right,p.x);
				bottom = (std::min)(bottom,p.y);
				top = (std::max)(top,p.y);
			}
			double const dx = 2.0*Width/view.viewport.width, dy = 2.0*Height/view.viewport.height;
			if (left <= dx || bottom <= dy || right >= Width-dx || top >= Height-dy) return false;
			double const nearest = double(c.v[2])-radius;
			for (int y = int(bottom-dy); y <= top+dy; ++y)
				for (int x = int(left-dx); x <= right+dx; ++x)
					if (tiles[y][x]+.01+nearest*.001 >= nearest) return false;
			return true;
		}
	};
}
