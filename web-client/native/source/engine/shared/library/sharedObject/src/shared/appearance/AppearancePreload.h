// ======================================================================
// AppearancePreload.h
//
// Retain a template and its resources while its owner needs them.
// ======================================================================

#ifndef INCLUDED_AppearancePreload_H
#define INCLUDED_AppearancePreload_H

class AppearanceTemplate;

// ======================================================================

class TerrainPreload
{
public:

	TerrainPreload () {}
	virtual ~TerrainPreload () {}
private:

	TerrainPreload (TerrainPreload const &);
	TerrainPreload & operator= (TerrainPreload const &);
};

// ======================================================================

class AppearancePreload : public TerrainPreload
{
public:

	explicit AppearancePreload (char const * fileName);
	virtual ~AppearancePreload ();

	bool isFound () const { return m_found; }

private:

	bool                       m_found;
	AppearanceTemplate const * m_template;
};

// ======================================================================

#endif
