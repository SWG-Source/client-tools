// Conservative occlusion grid. The idea (one farthest occluder depth per cell, objects tested by their projected bound) comes from
// NativeDepth.h by Russ Andrews, SWG-Source client-tools, feature/win32-release-candidate ba8a0ed3 (f70f69bb).
// The rasteriser is new. NativeDepth fills a cell only when a single face covers it; here the
// connected faces of a mesh count together:
//   A cell that lies wholly inside one face is covered, whatever else the mesh does there. For the rest:
//   Take the faces of one mesh that look the same way (all front or all back). Where two of them share an edge, the picture goes on
//   across it. So the outline of their union lies on edges that are not shared. A cell that no such edge touches is either wholly
//   covered or wholly open, and its centre tells which. Its depth is the farthest that any of these faces reaches inside it.
// Nothing here is a guess that could hide a visible object: every rounding goes towards "open" or "farther".
#pragma once
#include "SwgVisibility.h"
#include <cfloat>
#include <cstring>

namespace SwgVisibility
{
	class DepthTiles
	{
#ifndef SWG_VIS_GRID
#define SWG_VIS_GRID 20   // blocks of 8 cells across the screen: 160x90 cells
#endif
#ifdef SWG_VIS_BROKEN_GRID   // control for the tests: ignores outlines, so it must lose objects
#define SWG_VIS_CLOSED(s) ((s)|1)
#else
#define SWG_VIS_CLOSED(s) 1
#endif
		enum { Block = 8, Width = SWG_VIS_GRID*Block, Height = Width*9/16, Across = Width/Block, Down = (Height+Block-1)/Block, FaceBudget = 65536 };
		struct Point { double x, y, w; };                    // grid position, 1/depth
		struct Corner { Point p; int edge; };                // edge from this corner to the next, as numbered in the face, -1 = cut by the near plane
		float grid[Height][Width];                           // 1/depth of the farthest covering surface; 0 = open
		float second[Height][Width];                         // the same without the mesh that made grid's value
		int owner[Height][Width], secondOwner[Height][Width];   // which mesh made them, counted by add()
		float cover[Height][Width];                          // scratch of one mesh: what single faces cover alone
		float blocks[Down][Across];                          // the smallest value in each block
		float reach[Height][Width];                          // scratch of one mesh: smallest 1/depth of the faces touching a cell
		unsigned char state[Height][Width];                  // scratch: 1 = centre covered, 2 = touched by an outline edge
		std::vector<DPVS::Vector3> camera;
		std::vector<signed char> facing;
		DPVS::Frustum f;
		double scaleX, scaleY, fromX, fromY;                 // from the frustum: grid position = scale*x/z-from
		int remaining, pixelsX, pixelsY;
		int rowL[Height], rowR[Height];                      // scratch: the columns the mesh touches in each row
		int x0, x1, y0, y1;                                  // scratch: the part of the grid the mesh can touch, inclusive
	public:
		bool populated;
		int meshes;                                          // number of the mesh add() takes next
	private:
		Point project(double x, double y, double z) const
		{
			double const w = 1/z;
			Point p = {scaleX*x*w-fromX,scaleY*y*w-fromY,w};
			return p;
		}
		// The two faces of a shared edge must compute the very same cut, so the ends are always taken in the same order.
		Point cut(DPVS::Vector3 const *a, DPVS::Vector3 const *b) const
		{
			if (a->v[2] > b->v[2]) std::swap(a,b);
			double const n = f.zNear, t = (n-a->v[2])/(double(b->v[2])-a->v[2]);
			return project(a->v[0]+t*(double(b->v[0])-a->v[0]),a->v[1]+t*(double(b->v[1])-a->v[1]),n);
		}
		int outline(DPVS::Model::Polygon const &face, Corner *out) const
		{
			int n = 0;
			for (int i = 0; i < face.n; ++i)
			{
				DPVS::Vector3 const &a = camera[face.v[i]], &b = camera[face.v[(i+1)%face.n]];
				bool const inA = a.v[2] >= f.zNear, inB = b.v[2] >= f.zNear;
				if (inA) { out[n].p = project(a.v[0],a.v[1],a.v[2]); out[n++].edge = i; }
				if (inA != inB) { out[n].p = cut(&a,&b); out[n++].edge = inA ? -1 : i; }
			}
			return n;
		}
		static double crossing(Point const &a, Point const &b, double y)   // the same value whichever way the edge runs
		{
			Point const &p = a.y < b.y || (a.y == b.y && a.x < b.x) ? a : b, &q = &p == &a ? b : a;
			return p.x+(q.x-p.x)*((y-p.y)/(q.y-p.y));
		}
		// Range of x that the segment has between the heights y and y+1.
		static bool strip(Point const &a, Point const &b, double y, double &lo, double &hi)
		{
			Point const &p = a.y < b.y ? a : b, &q = a.y < b.y ? b : a;
			if (q.y < y || p.y > y+1) return false;
			double const s = p.y >= y ? p.x : crossing(a,b,y), e = q.y <= y+1 ? q.x : crossing(a,b,y+1);
			lo = (std::min)(s,e); hi = (std::max)(s,e);
			return true;
		}
		int column(double x) const { return x < x0 ? x0 : x > x1+1 ? x1+1 : int(x); }
		void fill(Corner const *c, int n, unsigned open)
		{
			double const slack = 1e-6;
			double low = DBL_MAX, high = -DBL_MAX, least = DBL_MAX;
			for (int i = 0; i < n; ++i) { low = (std::min)(low,c[i].p.y); high = (std::max)(high,c[i].p.y); least = (std::min)(least,c[i].p.w); }
			double turn = 0;
			for (int i = 1; i+1 < n; ++i) turn += (c[i].p.x-c[0].p.x)*(c[i+1].p.y-c[0].p.y)-(c[i].p.y-c[0].p.y)*(c[i+1].p.x-c[0].p.x);
			if (high+slack < y0 || low-slack > y1+1) return;
			// 1/depth is a plane over the screen
			double gx = 0, gy = 0, g0 = least; bool plane = false;
			for (int i = 1; i+1 < n && !plane; ++i)
			{
				Point const &a = c[0].p, &b = c[i].p, &d = c[i+1].p;
				double const area = (b.x-a.x)*(d.y-a.y)-(b.y-a.y)*(d.x-a.x);
				if (std::fabs(area) < 1e-3) continue;
				gx = ((b.w-a.w)*(d.y-a.y)-(d.w-a.w)*(b.y-a.y))/area; gy = ((b.x-a.x)*(d.w-a.w)-(d.x-a.x)*(b.w-a.w))/area;
				g0 = a.w-gx*a.x-gy*a.y; plane = true;
			}
			if (!plane) gx = gy = 0, g0 = least;
			float const floorW = float(least*(1-1e-6));
			int const from = (std::max)(y0,int(std::floor((std::max)(low-slack,-1.0)))), to = (std::min)(y1,int(std::floor((std::min)(high+slack,double(Height)))));
			for (int y = from; y <= to; ++y)
			{
				if (rowR[y] < 0)      // the first face in this row
				{
					std::fill(&reach[y][x0],&reach[y][x1]+1,FLT_MAX); std::fill(&state[y][x0],&state[y][x1]+1,(unsigned char)(0)); std::fill(&cover[y][x0],&cover[y][x1]+1,0.f);
					rowR[y] = 0;
				}
				double lo = DBL_MAX, hi = -DBL_MAX, in = DBL_MAX, out = -DBL_MAX, wallL = -DBL_MAX, wallR = DBL_MAX;
				for (int i = 0; i < n; ++i)
				{
					Point const &a = c[i].p, &b = c[(i+1)%n].p;
					double s, e;
					if (strip(a,b,y,s,e))
					{
						lo = (std::min)(lo,s); hi = (std::max)(hi,e);
						if (b.y != a.y) { if ((b.y < a.y) == (turn > 0)) wallL = (std::max)(wallL,e); else wallR = (std::min)(wallR,s); }
						if (e+slack >= x0 && (c[i].edge < 0 || (open >> c[i].edge & 1)))
							for (int x = column(s-slack), end = (std::min)(x1,column(e+slack)); x <= end; ++x) state[y][x] |= 2;
					}
					double const middle = y+.5;
					if ((a.y <= middle) != (b.y <= middle)) { double const x = crossing(a,b,middle); in = (std::min)(in,x); out = (std::max)(out,x); }
				}
				if (lo > hi || hi+slack < x0 || lo-slack > x1+1) continue;
				double const row = g0+gy*(gy < 0 ? y+1 : y)+(gx < 0 ? gx : 0);
				float const start = float(row), step = float(gx);
				float *const r = reach[y];
				int const a = column(lo-slack), b = (std::min)(x1,column(hi+slack));
				rowL[y] = (std::min)(rowL[y],a); rowR[y] = (std::max)(rowR[y],b);
				#pragma clang loop vectorize(enable)
				for (int x = a; x <= b; ++x)
				{
					float const w = start+step*float(x), safe = w-1e-5f*(std::fabs(w)+std::fabs(start)), v = safe > floorW ? safe : floorW;
					r[x] = r[x] < v ? r[x] : v;
				}
				if (y >= low+slack && y+1 <= high-slack && std::fabs(turn) > 1e-3 && wallL < x1+1 && wallR > x0)
				{
					float *const g = cover[y];
					for (int x = int(std::ceil((std::max)(wallL+slack,double(x0)))), end = int(std::floor((std::min)(wallR-slack,x1+1.0))); x < end; ++x)
					{
						float const w = start+step*float(x), safe = w-1e-5f*(std::fabs(w)+std::fabs(start)), v = safe > floorW ? safe : floorW;
						g[x] = g[x] > v ? g[x] : v;
					}
				}
				for (int x = column(std::ceil((std::max)(in,double(x0))-.5)), end = (std::min)(x1+1,column(std::ceil((std::min)(out,x1+1.0)-.5))); x < end; ++x) state[y][x] |= 1;
			}
		}
	public:
		DepthTiles() : remaining(0), pixelsX(0), pixelsY(0), populated(false), meshes(0) {}
		void reset(DPVS::Frustum const &frustum, int width, int height)
		{
			f = frustum; pixelsX = width; pixelsY = height; populated = false;
			scaleX = double(Width)*f.zNear/double(f.right-f.left); fromX = double(Width)*f.left/double(f.right-f.left);
			scaleY = double(Height)*f.zNear/double(f.top-f.bottom); fromY = double(Height)*f.bottom/double(f.top-f.bottom);
			remaining = f.zNear > 0 && f.zFar > f.zNear && f.right > f.left && f.top > f.bottom ? int(FaceBudget) : 0;
			std::fill(&grid[0][0],&grid[0][0]+Width*Height,0.f);
			std::fill(&second[0][0],&second[0][0]+Width*Height,0.f);
			meshes = 0;                                          // owners are only read where a value says that there is one
		}
		void off() { populated = false; remaining = 0; }
		// Only faces seen from their front hide anything, as in the original: the wall drawn there is not visible from behind.
		template <class ToCamera> void add(DPVS::Model const &mesh, ToCamera toCamera, bool mirrored = false)
		{
			int const self = meshes++;
			size_t const count = mesh.polygons.size();
			if (!count || count > size_t(remaining)) return;
			remaining -= int(count);
			camera.resize(mesh.points.size());
			double left = DBL_MAX, right = -DBL_MAX, bottom = DBL_MAX, top = -DBL_MAX;
			bool crosses = false, before = false;
			for (size_t i = 0; i < camera.size(); ++i)
			{
				DPVS::Vector3 const v = camera[i] = toCamera(mesh.points[i]);
				if (!(std::fabs(v.v[0]) < 1e6f && std::fabs(v.v[1]) < 1e6f && std::fabs(v.v[2]) < 1e6f)) return;
				if (v.v[2] < f.zNear) { crosses = true; continue; }
				before = true;
				Point const p = project(v.v[0],v.v[1],v.v[2]);
				left = (std::min)(left,p.x); right = (std::max)(right,p.x); bottom = (std::min)(bottom,p.y); top = (std::max)(top,p.y);
			}
			if (!before) return;
			if (crosses) { left = bottom = 0; right = Width; top = Height; }
			if (!(right >= 0 && left < Width && top >= 0 && bottom < Height) || right-left < 1 || top-bottom < 1) return;   // too small to cover a cell
			x0 = int((std::max)(0.0,left)); x1 = int((std::min)(Width-1.0,right)); y0 = int((std::max)(0.0,bottom)); y1 = int((std::min)(Height-1.0,top));
			facing.resize(count);
			bool any[2] = {false,false};
			for (size_t i = 0; i < count; ++i)
			{
				DPVS::Vector3 const &a = camera[mesh.polygons[i].v[0]], &b = camera[mesh.polygons[i].v[1]], &c = camera[mesh.polygons[i].v[2]];
				double const p[3] = {double(b.v[0])-a.v[0],double(b.v[1])-a.v[1],double(b.v[2])-a.v[2]}, q[3] = {double(c.v[0])-a.v[0],double(c.v[1])-a.v[1],double(c.v[2])-a.v[2]};
				double const n[3] = {p[1]*q[2]-p[2]*q[1],p[2]*q[0]-p[0]*q[2],p[0]*q[1]-p[1]*q[0]}, size = std::sqrt(n[0]*n[0]+n[1]*n[1]+n[2]*n[2]);
				double const d = n[0]*a.v[0]+n[1]*a.v[1]+n[2]*a.v[2];
				// seen edge-on, or wholly before the near plane: left out, which turns its shared edges into outline
				bool const seen = std::fabs(d) > 1e-4*size && size > 0 && (a.v[2] >= f.zNear || b.v[2] >= f.zNear || c.v[2] >= f.zNear || (mesh.polygons[i].n == 4 && camera[mesh.polygons[i].v[3]].v[2] >= f.zNear));
				facing[i] = !seen ? 0 : d < 0 ? 1 : -1;
				if (seen) any[d < 0 ? 0 : 1] = true;
			}
			int const side = mesh.clockwise != mirrored ? 0 : 1;
			if (any[side])
			{
				int const want = side ? -1 : 1;
				for (int y = y0; y <= y1; ++y) { rowL[y] = Width; rowR[y] = -1; }
				for (size_t i = 0; i < count; ++i)
				{
					if (facing[i] != want) continue;
					unsigned open = 0;
					for (int e = 0; e < mesh.polygons[i].n; ++e) { int const other = mesh.polygons[i].next[e]; if (other < 0 || facing[other] != want) open |= 1u << e; }
					Corner c[8];
					int const n = outline(mesh.polygons[i],c);
					if (n >= 3) fill(c,n,open);
				}
				for (int y = y0; y <= y1; ++y)
				{
					float *const g = grid[y], *const h = second[y]; float const *const r = reach[y], *const k = cover[y]; unsigned char const *const s = state[y];
					int *const a = owner[y], *const b = secondOwner[y];
					#pragma clang loop vectorize(enable)
					for (int x = rowL[y], end = rowR[y]; x <= end; ++x)
					{
						float const whole = s[x] == SWG_VIS_CLOSED(s[x]) ? r[x] : 0.f, v = whole > k[x] ? whole : k[x], g0 = g[x], h0 = h[x];
						int const a0 = a[x], b0 = b[x];
						bool const first = v > g0, next = v > h0;
						g[x] = first ? v : g0; a[x] = first ? self : a0;
						h[x] = first ? g0 : next ? v : h0; b[x] = first ? a0 : next ? self : b0;
					}
				}
				populated = true;
			}
		}
		void finish()
		{
			if (!populated) return;
			for (int by = 0; by < Down; ++by) for (int bx = 0; bx < Across; ++bx)
			{
				float m = FLT_MAX;
				for (int y = by*Block, ey = (std::min)(int(Height),y+Block); y < ey; ++y) for (int x = bx*Block; x < (bx+1)*Block; ++x) m = m < grid[y][x] ? m : grid[y][x];
				blocks[by][bx] = m;
			}
		}
		// A quick "certainly not hidden" for a box, from the one cell its middle falls into. hidden() would look at that cell as well.
		bool open(double x, double y, double z, double reach) const
		{
			if (!populated || !(z-reach > f.zNear*1.0001)) return true;
			double const px = scaleX*x/z-fromX, py = scaleY*y/z-fromY;
			if (!(px >= 0 && px < Width && py >= 0 && py < Height)) return false;
			double const limit = (z-reach)*.9991-.009;             // a little farther than in hidden(), so that rounding never decides
			return limit > 0 && !(grid[int(py)][int(px)]*limit > 1-1e-5);
		}
		// For a run of boxes: 1 = the middle is certainly in plain sight, so hidden() says no to every bound around it, however it is
		// rounded. hidden() would look at the cell of the middle as well, with an occluder nearer than the nearest corner; here the
		// farthest place the middle can have is used, and every cell it can fall into.
		// 2 = the whole box is certainly hidden: a wider box on the screen, taken at its nearest place, lies behind occluders. 0 = ask hidden(), or not wanted.
		void sight(DPVS::Matrix4x4 const &toCamera, float const *x, float const *y, float const *z, float const *hx, float const *hy, float const *hz, int n, unsigned char const *wanted, unsigned char *out) const
		{
			enum { Most = 64 };
			float left[Most], right[Most], bottom[Most], top[Most], far[Most], safe[Most], wide[4][Most], nearest[Most];
			if (wanted)       // few of them: only those, one after the other
			{
				int slot[Most], few = 0;
				for (int i = 0; i < n; ++i) { slot[few] = i; few += wanted[i] != 0; }
				if (few <= n/2)
				{
					float g[6][Most]; unsigned char answer[Most];
					for (int i = 0; i < few; ++i) { int const s = slot[i]; g[0][i] = x[s]; g[1][i] = y[s]; g[2][i] = z[s]; g[3][i] = hx[s]; g[4][i] = hy[s]; g[5][i] = hz[s]; }
					std::memset(out,0,size_t(n));
					if (few) sight(toCamera,g[0],g[1],g[2],g[3],g[4],g[5],few,0,answer);
					for (int i = 0; i < few; ++i) out[slot[i]] = answer[i];
					return;
				}
			}
			float const *a = toCamera.m[0], *b = toCamera.m[1], *c = toCamera.m[2];
			float const sx = float(scaleX), sy = float(scaleY), fx = float(fromX), fy = float(fromY), near = float(f.zNear*1.0001), part = 2e-6f;
			float const roomX = float(2.0*Width/pixelsX)+.01f, roomY = float(2.0*Height/pixelsY)+.01f;
			#pragma clang loop vectorize(enable)
			for (int i = 0; i < n; ++i)
			{
				float const px = a[0]*x[i]+a[1]*y[i]+a[2]*z[i]+a[3], ex = part*(std::fabs(a[0]*x[i])+std::fabs(a[1]*y[i])+std::fabs(a[2]*z[i])+std::fabs(a[3]));
				float const py = b[0]*x[i]+b[1]*y[i]+b[2]*z[i]+b[3], ey = part*(std::fabs(b[0]*x[i])+std::fabs(b[1]*y[i])+std::fabs(b[2]*z[i])+std::fabs(b[3]));
				float const pz = c[0]*x[i]+c[1]*y[i]+c[2]*z[i]+c[3], ez = part*(std::fabs(c[0]*x[i])+std::fabs(c[1]*y[i])+std::fabs(c[2]*z[i])+std::fabs(c[3]));
				float const low = pz-ez, w = 1/low, u = px*w, v = py*w, du = (ex+std::fabs(u)*2*ez)*w, dv = (ey+std::fabs(v)*2*ez)*w;
				float const gx = sx*u-fx, gy = sy*v-fy, rx = sx*du+1e-3f, ry = sy*dv+1e-3f;
				left[i] = gx-rx; right[i] = gx+rx; bottom[i] = gy-ry; top[i] = gy+ry; far[i] = (pz+ez)*1.0001f; safe[i] = low;
				// The box, grown like the one hidden() is asked with and by the rounding of these lines.
				float const qx = hx[i]+4e-6f*(std::fabs(x[i])+hx[i])+4e-5f, qy = hy[i]+4e-6f*(std::fabs(y[i])+hy[i])+4e-5f, qz = hz[i]+4e-6f*(std::fabs(z[i])+hz[i])+4e-5f;
				float const wx = (std::fabs(a[0])*qx+std::fabs(a[1])*qy+std::fabs(a[2])*qz)*1.00001f+ex, wy = (std::fabs(b[0])*qx+std::fabs(b[1])*qy+std::fabs(b[2])*qz)*1.00001f+ey, wz = (std::fabs(c[0])*qx+std::fabs(c[1])*qy+std::fabs(c[2])*qz)*1.00001f+ez;
				float const z0 = pz-wz, i0 = 1/z0, i1 = 1/(pz+wz), x0 = px-wx, x1 = px+wx, y0 = py-wy, y1 = py+wy;
				wide[0][i] = sx*x0*(x0 < 0 ? i0 : i1)-fx-roomX; wide[1][i] = sx*x1*(x1 < 0 ? i1 : i0)-fx+roomX;
				wide[2][i] = sy*y0*(y0 < 0 ? i0 : i1)-fy-roomY; wide[3][i] = sy*y1*(y1 < 0 ? i1 : i0)-fy+roomY;
				nearest[i] = z0;
			}
			for (int i = 0; i < n; ++i)
			{
				out[i] = 0;
				if (wanted && !wanted[i]) continue;
				if (!(safe[i] > near && left[i] >= 0 && right[i] < Width && bottom[i] >= 0 && top[i] < Height && right[i]-left[i] < 2 && top[i]-bottom[i] < 2)) continue;
				bool open = true;
				for (int gy = int(bottom[i]), ey = int(top[i]); gy <= ey && open; ++gy) for (int gx = int(left[i]), ex = int(right[i]); gx <= ex; ++gx) if (!(grid[gy][gx]*far[i] <= 1)) { open = false; break; }
				out[i] = open;
				float const limit = nearest[i]*.9989f-.0101f;
				if (!open && nearest[i] > near && limit > 0 && wide[1][i] < 1e6f && wide[3][i] < 1e6f && wide[0][i] > -1e6f && wide[2][i] > -1e6f && covered((std::max)(0,int(wide[0][i])),(std::min)(Width-1,int(wide[1][i])),(std::max)(0,int(wide[2][i])),(std::min)(Height-1,int(wide[3][i])),1.00001f/limit)) out[i] = 2;
#ifdef SWG_VIS_SIGHT_ALWAYS   // planted fault: everything whose middle is in the picture counts as in plain sight
				if (!open) out[i] = 1;
#endif
#ifdef SWG_VIS_CORNERS_FORGOTTEN   // planted fault: a covered middle counts as a covered box
				if (!open) out[i] = 2;
#endif
			}
		}
		bool covered(int x0, int x1, int y0, int y1, float need) const
		{
			for (int by = y0/Block; by <= y1/Block; ++by)
				for (int bx = x0/Block; bx <= x1/Block; ++bx)
				{
					if (blocks[by][bx] > need) continue;
					int const ex = (std::min)(x1,bx*Block+Block-1), ey = (std::min)(y1,by*Block+Block-1);
					for (int y = (std::max)(y0,by*Block); y <= ey; ++y) for (int x = (std::max)(x0,bx*Block); x <= ex; ++x) if (!(grid[y][x] > need)) return false;
				}
			return true;
		}
		// True only if every cell the bound can touch, padded by two pixels, lies behind an occluder.
		// offScreen: the answer for a bound that lies wholly beside the picture.
		bool hidden(DPVS::Vector3 const *corners, int n, bool offScreen = false) const
		{
			return hiddenBy(corners,n,offScreen,[](int) { return true; });
		}
		// The same, but only meshes for which counts(number) is true hide anything. A cell remembers its two nearest meshes; when
		// neither counts it is taken as open.
		template <class Counts> bool hiddenBy(DPVS::Vector3 const *corners, int n, bool offScreen, Counts counts, bool ask = false) const
		{
			if (!populated) return false;
			double left = DBL_MAX, right = -DBL_MAX, bottom = DBL_MAX, top = -DBL_MAX, nearest = DBL_MAX;
			for (int i = 0; i < n; ++i)
			{
				if (!(corners[i].v[2] > f.zNear)) return false;
				Point const p = project(corners[i].v[0],corners[i].v[1],corners[i].v[2]);
				left = (std::min)(left,p.x); right = (std::max)(right,p.x);
				bottom = (std::min)(bottom,p.y); top = (std::max)(top,p.y);
				nearest = (std::min)(nearest,double(corners[i].v[2]));
			}
			double const dx = 2.0*Width/pixelsX, dy = 2.0*Height/pixelsY;
			if (!(right+dx >= 0 && left-dx < Width && top+dy >= 0 && bottom-dy < Height)) return offScreen;
			double const limit = nearest*.999-.01;             // an occluder must be nearer than this
			if (!(limit > 0)) return false;
			float const need = float(1/limit*(1+1e-6));
			int const cx0 = int((std::max)(0.0,left-dx)), cx1 = int((std::min)(Width-1.0,right+dx));
			int const cy0 = int((std::max)(0.0,bottom-dy)), cy1 = int((std::min)(Height-1.0,top+dy));
			for (int by = cy0/Block; by <= cy1/Block; ++by)
				for (int bx = cx0/Block; bx <= cx1/Block; ++bx)
				{
					if (!ask && blocks[by][bx] > need) continue;
					int const ex = (std::min)(cx1,bx*Block+Block-1), ey = (std::min)(cy1,by*Block+Block-1);
					for (int y = (std::max)(cy0,by*Block); y <= ey; ++y)
						for (int x = (std::max)(cx0,bx*Block); x <= ex; ++x)
						{
							if (!(grid[y][x] > need)) return false;
							if (ask && !counts(owner[y][x]) && !(second[y][x] > need && counts(secondOwner[y][x]))) return false;
						}
				}
			return true;
		}
	};
}
