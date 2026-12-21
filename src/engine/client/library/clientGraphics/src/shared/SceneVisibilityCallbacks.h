#pragma once

#include "sharedFoundation/NetworkId.h"
#include <set>

class Appearance;
class CellProperty;
class Object;
class Transform;

namespace SceneVisibility
{
	// Synchronous engine operations. A provider must finish a query before
	// it releases the borrowed appearances or restores camera exclusions.
	class Callbacks
	{
	public:
		typedef void (*CellReporter)(CellProperty const *);
		explicit Callbacks(CellReporter report);

		void begin(CellProperty const &origin, int viewportX, int viewportY);
		void end();
		void cellVisible(CellProperty const &cell);
		void enterPortal(CellProperty const &destination);
		void leavePortal();
		bool usesScissor() const { return m_scissor; }
		void setScissor(int left, int top, int right, int bottom);
		void region(Object const &object, bool enabled);

		// Immediate reports include ownerless portals. Visible reports
		// require an active owner. Overrides are borrowed for this call.
		void immediate(Appearance const &appearance, Transform const *overridePose = 0);
		bool visible(Appearance const &appearance, Transform const *overridePose = 0);
		bool wasRendered(NetworkId const &id) const;

	private:
		void prepare(Appearance const &appearance, Object const &owner, Transform const *overridePose);
		CellReporter const m_report;
		bool const m_scissor;
		int m_x;
		int m_y;
		std::set<NetworkId> m_rendered;
	};
}
