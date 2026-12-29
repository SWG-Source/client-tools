//===================================================================
//
// ShadowVolume.cpp
// asommers
//
// copyright 2001, sony online entertainment
//
//===================================================================

#include "clientObject/FirstClientObject.h"
#include "clientObject/ShadowVolume.h"

#include "clientGraphics/Camera.h"
#include "clientGraphics/DebugPrimitive.h"
#include "clientGraphics/DynamicIndexBuffer.h"
#include "clientGraphics/DynamicVertexBuffer.h"
#include "clientGraphics/Graphics.h"
#include "clientGraphics/Shader.h"
#include "clientGraphics/ShaderPrimitive.h"
#include "clientGraphics/ShaderPrimitiveSorter.h"
#include "clientGraphics/ShaderTemplateList.h"
#include "clientGraphics/SystemIndexBuffer.h"
#include "clientGraphics/SystemVertexBuffer.h"
#include "clientObject/ConfigClientObject.h"
#include "clientObject/ShadowManager.h"
#include "sharedDebug/DebugFlags.h"
#include "sharedDebug/Profiler.h"
#include "sharedFoundation/CrashReportInformation.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedFoundation/MemoryBlockManager.h"
#include "sharedFoundation/Os.h"
#include "sharedFoundation/PointerDeleter.h"
#include "sharedObject/CellProperty.h"
#include "sharedObject/ContainedByProperty.h"
#include "sharedObject/Appearance.h"
#include "sharedMath/Sphere.h"

#include "SwgVisibility.h"

#include <vector>
#include <algorithm>
#include <cfloat>
#include <map>

#include "sharedFoundation/Clock.h"
#include "sharedFoundation/ConfigFile.h"

//===================================================================

#define SHADOW_EXTRUDE_TO_POINT 1

//===================================================================
// anonymous
//===================================================================

//-- the renderer's BodyMark.inc and BodyShade.inc
extern "C" void swg_body_mark (int what, int number) __attribute__((weak));
extern "C" void swg_body_side (float x, float y, float z) __attribute__((weak));
extern "C" void swg_body_shade (float dark) __attribute__((weak));

namespace ShadowVolumeNamespace
{
	//- - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

	struct ShadowEdgePrimitive
	{
	public:

		SystemVertexBuffer* shadowEdgeVertexBuffer;
		int                 shadowEdgeVertexCount;

		SystemIndexBuffer*  shadowEdgeIndexBuffer;
		int                 shadowEdgeIndexCount;

	public:

		ShadowEdgePrimitive () :
			shadowEdgeVertexBuffer (0),
			shadowEdgeVertexCount (0),
			shadowEdgeIndexBuffer (0),
			shadowEdgeIndexCount (0)
		{
		}

		int getMemorySize () const
		{
			int memorySize = 0;

			memorySize += isizeof (ShadowEdgePrimitive);
			memorySize += isizeof (SystemVertexBuffer);
			memorySize += shadowEdgeVertexBuffer ? (shadowEdgeVertexBuffer->getNumberOfVertices () * shadowEdgeVertexBuffer->getVertexSize ()) : 0;
			memorySize += isizeof (SystemIndexBuffer);
			memorySize += shadowEdgeIndexBuffer ? (isizeof (Index) * shadowEdgeIndexBuffer->getNumberOfIndices ()) : 0;

			return memorySize;
		}
	};

	//- - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

	bool        ms_allowShadowSubmissions;
	bool        ms_permanentlyDisableShadowVolumes;
	bool        ms_viewer;
	const float ms_shadowVolumeExtrudeDistance = 256.f;
	VectorArgb  ms_interiorShadowColor (0.1f, 0.f, 0.f, 0.f);
	int         ms_maximumVertexBufferSize = 0;

	char        ms_crashReportInfo[MAX_PATH * 2];

	typedef std::vector<ShadowVolume*> ShadowVolumeList;
	ShadowVolumeList ms_shadowVolumeList;

#ifdef _DEBUG
	ShadowVolumeList ms_renderedShadowVolumeList;
#endif

	typedef std::vector<ShadowEdgePrimitive> ShadowEdgePrimitiveList;
	ShadowEdgePrimitiveList ms_shadowEdgePrimitiveList;

	uint ms_numberOfShadowEdgePrimitives;

	//- - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

	// Off by default: a body is not darkened by the volume of its own outline, where the edge follows whole triangles (the
	// original does it). Its side turned away from the sun gets the same darkness with a soft passage instead. Shadows on
	// the ground and from everything else stay. Needs a renderer that can tell bodies apart.
	struct MarkedBody
	{
		Appearance const * body;
		int                mark;    // 1..7, 0: as in the original
		unsigned int       drawn;   // the last frame it was drawn in
		unsigned int       since;   // the frame it came into the picture
		float              pixels;  // across its sphere on the screen
		bool               away;    // seen from its dark side, where both kinds of shadow look alike
		bool               outside; // lit by the sun; else from above, as its volume
		bool               relit;   // has gone into a house or come out in this frame
		float              share;   // of its parts that have the number: less than 1 while it changes in steps
		int                fading;  // 1: gets it in steps, -1: loses it
		int                parts;   // that threw a shadow in the last frame
		int                counted; // in this frame
	};

	typedef std::vector<MarkedBody> MarkedBodies;
	MarkedBodies ms_markedBodies;
	bool         ms_marking;     // a body has been numbered in this frame
	unsigned int ms_markFrame;
	Appearance const * ms_ownBody;    // only compared, never followed
	Appearance const * ms_targetBody;
	bool         ms_allMayChange;
	Vector       ms_lastLook;
	float        ms_lastDark;
	int const cms_marks       = 7;         // three bits of the stencil buffer. Number 1 is kept for the player's own body
	unsigned int const cms_markHold = 120; // frames a body is remembered without being drawn
	float const cms_markSmaller = 40.f;    // pixels across its sphere: below it a body is drawn as in the original ...
	float const cms_markLarger  = 56.f;    // ... until it is larger than this
	float const cms_markFixed   = 150.f;   // from here on a body in the picture keeps the kind of shadow it has
	float const cms_markTurn    = 1.05f;   // radians a second: while the view turns faster than this all may change
	float const cms_markFaint   = 0.15f;   // shadows of a frame fainter than this (rooms) hide a change
	float const cms_markJump    = 0.05f;   // and so does a frame in which their darkness changes by this
	float const cms_markFade    = 0.25f;   // seconds for a change in steps
	int const   cms_markParts   = 4;       // a body of fewer parts has no steps
	float const cms_markAway    = 0.87f;   // within 30 degrees of looking towards a sun that is not high: 2 or 3 of 100 points differ then
	float const cms_markAwaySun = 0.6f;
	float const cms_markClearly = 1.25f;   // so much larger than the holder of a number a body must be to take it over

	bool isUnseen (MarkedBody const & marked)
	{
		return ms_markFrame - marked.drawn > 1;
	}

	//-- its kind of shadow may change at once: small, only just come into the picture, seen from its dark side, its light
	//   changed anyway, or the whole picture changes
	bool mayChange (MarkedBody const & marked)
	{
		return ms_allMayChange || marked.pixels < cms_markFixed || isUnseen (marked) || marked.away || marked.relit || marked.drawn == marked.since;
	}

	float rankOf (MarkedBody const & marked)
	{
		return isUnseen (marked) ? 0.f : marked.body == ms_targetBody ? FLT_MAX : marked.pixels;
	}

	void setNumber (MarkedBody & marked, int const mark, float const share)
	{
		marked.mark   = mark;
		marked.share  = share;
		marked.fading = mark && share < 1.f ? 1 : 0;
	}

	//-- gives the body a number that is free, or that of the lowest body that may lose it
	bool takeNumber (MarkedBody & marked, bool const onlyUnseen)
	{
		bool const own = marked.body == ms_ownBody;
		MarkedBody * holders [cms_marks + 1] = { 0 };
		for (MarkedBodies::iterator i = ms_markedBodies.begin (); i != ms_markedBodies.end (); ++i)
			holders [i->mark] = &*i;

		int best = 0;
		for (int mark = own ? 1 : 2; mark <= (own ? 1 : cms_marks); ++mark)
		{
			MarkedBody const * const holder = holders [mark];
			if (!holder)
			{
				setNumber (marked, mark, 1.f);
				return true;
			}
			if ((onlyUnseen ? isUnseen (*holder) : mayChange (*holder)) && (!best || rankOf (*holder) < rankOf (*holders [best])))
				best = mark;
		}

		if (!best || (!own && rankOf (marked) <= cms_markClearly * rankOf (*holders [best])))
			return false;

		setNumber (*holders [best], 0, 1.f);
		setNumber (marked, best, 1.f);
		return true;
	}

	//-- Off by default: not only the target but every body that is clearly larger may change in steps in the middle of the picture.
	bool stepsForAll ()
	{
		static bool const on = ConfigFile::getKeyBool ("ClientObject", "bodiesFreeInSteps", false);
		return on;
	}

	//-- A large target in the middle of the picture: the lowest body hands its number over part by part, then the target
	//   takes it part by part. No part is drawn more often for it.
	void changeInSteps (bool const start)
	{
		MarkedBody * wanted = 0;
		MarkedBody * lowest = 0;
		bool leaving = false;
		bool used [cms_marks + 1] = { false };
		for (MarkedBodies::iterator i = ms_markedBodies.begin (); i != ms_markedBodies.end (); ++i)
		{
			used [i->mark] = true;
			leaving = leaving || i->fading < 0;
			bool const target = i->body == ms_targetBody;
			if (target && i->fading < 0)
				i->fading = 1;

			if (i->body == ms_ownBody || i->parts < cms_markParts)
				continue;

			if (i->mark > 1)
			{
				if (!target && (!lowest || rankOf (*i) < rankOf (*lowest)))
					lowest = &*i;
			}
			else if ((target || stepsForAll ()) && !isUnseen (*i) && i->pixels >= cms_markLarger && (!wanted || rankOf (*i) > rankOf (*wanted)))
				wanted = &*i;
		}

		if (!wanted)
			return;

		for (int mark = 2; mark <= cms_marks; ++mark)
			if (!used [mark])
			{
				setNumber (*wanted, mark, mayChange (*wanted) ? 1.f : 0.f);
				return;
			}

		if (start && lowest && !leaving && rankOf (*wanted) > cms_markClearly * rankOf (*lowest))
			lowest->fading = -1;
	}

	//-- after a frame: the largest bodies get the numbers
	void chooseBodies (Vector const & look, float const dark, float const seconds)
	{
		//-- the view turns fast, or the shadows of the frame are hardly seen or change by themselves
		ms_allMayChange = look.dot (ms_lastLook) < cos (cms_markTurn * std::min (seconds, 0.1f)) || dark < cms_markFaint || fabs (dark - ms_lastDark) > cms_markJump;
		ms_lastLook     = look;
		ms_lastDark     = dark;

		for (MarkedBodies::iterator i = ms_markedBodies.begin (); i != ms_markedBodies.end (); ++i)
		{
			i->parts = i->counted;
			i->share += static_cast<float> (i->fading) * seconds / cms_markFade;
			if (i->pixels < cms_markSmaller || (i->fading < 0 && i->share <= 0.f))
				setNumber (*i, 0, 1.f);
			else if (i->share >= 1.f)
			{
				i->share  = 1.f;
				i->fading = 0;
			}
		}

		changeInSteps (false);

		for (int changes = 0; changes < cms_marks; ++changes)
		{
			MarkedBody * next = 0;
			for (MarkedBodies::iterator i = ms_markedBodies.begin (); i != ms_markedBodies.end (); ++i)
				if (!i->mark && i->drawn == ms_markFrame && i->body != ms_ownBody && i->pixels >= cms_markLarger && mayChange (*i) && (!next || rankOf (*i) > rankOf (*next)))
					next = &*i;

			if (!next || !takeNumber (*next, false))
				break;
		}

		changeInSteps (true);
		ms_allMayChange = false;
	}

	//-- the volumes of numbered bodies, drawn together: at most seven changes of the number in a frame
	struct BodyVolume
	{
		ShadowVolume const * volume;
		Object const *       object;
		Appearance const *   appearance;
		bool                 isInWorldCell;
	};

	std::vector<BodyVolume> ms_bodyVolumes [cms_marks + 1];

	Vector const ms_skewedUnitY (0.05f, 0.95f, 0.05f); // the light of rooms

	bool isForgotten (MarkedBody const & marked)
	{
		return ms_markFrame - marked.drawn > cms_markHold;
	}

	bool freeOfOwnShadow ()
	{
		static bool const on = swg_body_mark && swg_body_side && swg_body_shade && ConfigFile::getKeyBool ("ClientObject", "bodiesFreeOfOwnShadow", false);
		return on;
	}

	//- - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

	// Off by default: parts above 3,640 triangles get an outline too. The original left them without a shadow.
	bool largeParts ()
	{
		static bool const on = ConfigFile::getKeyBool ("ClientObject", "outlineLargeParts", false);
		return on;
	}

	// On by default: an edge joins two faces only when they run along it in opposite directions. The original joined
	// any two, so where three or more faces meet (or one is turned over) both could face the light and the edge stayed
	// open: a needle of wrong shadow, up to 256 m long.
	bool closedOutlines ()
	{
		static bool const on = ConfigFile::getKeyBool ("ClientObject", "closedOutlines", true);
		return on;
	}

	// The quads of one batch are counted with 16 bit indices, three vertices each.
	int batchLimit ()
	{
		int const limit = std::min (ms_maximumVertexBufferSize, 65532);
		return limit - limit % 3;
	}

	// Finds the same first match as findOrAdd and addEdge, without looking through the whole list for every corner.
	struct VectorLess
	{
		bool operator() (Vector const & a, Vector const & b) const
		{
			return a.x != b.x ? a.x < b.x : a.y != b.y ? a.y < b.y : a.z < b.z;
		}
	};
	typedef std::map<Vector, Index, VectorLess> VectorMap;
	typedef std::multimap<std::pair<int, int>, int> EdgeMap;

	Index findOrAdd (Vector* vList, int& numberOfVertices, const Vector& vector)
	{
		int i;
		for (i = 0; i < numberOfVertices; ++i)
			if (vList [i] == vector)
				return static_cast<Index> (i);

		vList [i] = vector;

		++numberOfVertices;

		return static_cast<Index> (i);
	}

	Index findOrAdd (VectorMap & known, Vector* vList, int& numberOfVertices, const Vector& vector)
	{
		VectorMap::iterator const i = known.find (vector);
		if (i != known.end ())
			return i->second;

		Index const n = static_cast<Index> (numberOfVertices);
		vList [numberOfVertices++] = vector;
		known.insert (std::make_pair (vector, n));
		return n;
	}

	// Position in the edge list where addEdge has to start: at the open edge with these ends, or at the end of the list.
	int findOpenEdge (EdgeMap & open, int const v0, int const v1, int const numberOfEdges)
	{
		bool const closed = closedOutlines ();
		std::pair<int, int> const key (std::min (v0, v1), std::max (v0, v1));
		EdgeMap::iterator const i = open.lower_bound (closed ? std::make_pair (v1, v0) : key);
		if (i == open.end () || i->first != (closed ? std::make_pair (v1, v0) : key))
		{
			open.insert (std::make_pair (closed ? std::make_pair (v0, v1) : key, numberOfEdges));
			return numberOfEdges;
		}
		int const edge = i->second;
		open.erase (i); // this face is its second one
		return edge;
	}

	//- - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

	void setVertexBuffer (const SystemVertexBuffer* const systemVertexBuffer, const int numberOfVertices)
	{
		DynamicVertexBuffer vertexBuffer (systemVertexBuffer->getFormat ());
		vertexBuffer.lock (numberOfVertices);
		VertexBufferWriteIterator v = vertexBuffer.begin ();
		v.copy (systemVertexBuffer->beginReadOnly (), numberOfVertices);
		vertexBuffer.unlock ();
		Graphics::setVertexBuffer (vertexBuffer);
	}

	//- - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

	void setIndexBuffer (const SystemIndexBuffer* const systemIndexBuffer, const int numberOfIndices)
	{
		DynamicIndexBuffer indexBuffer;
		indexBuffer.lock (numberOfIndices);
		indexBuffer.copyIndices (0, systemIndexBuffer->beginReadOnly (), 0, numberOfIndices);
		indexBuffer.unlock ();
		Graphics::setIndexBuffer (indexBuffer);
	}

	//- - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -
}

using namespace ShadowVolumeNamespace;

//===================================================================
// ShadowVolume::ShadowPrimitive
//===================================================================

struct ShadowVolume::ShadowPrimitive
{
public:

	//-- extremely compact vertex, index, face, and edge data
	Vector*             compactVertexArray;
	int                 compactVertexCount;
	Index*              compactIndexArray;
	Index*              compactIndexArrayToIndexArrayMap;
	int                 compactIndexCount;
	Vector*             compactFaceNormalArray;
	bool*               compactFaceDotTestArray;
	int                 compactFaceCount;
	Edge*               compactEdgeArray;
	int                 compactEdgeCount;
	bool                computedEdgeConnectivity;

	SystemVertexBuffer* shadowVertexBuffer;
	SystemIndexBuffer*  shadowFrontIndexBuffer;
	int                 shadowFrontIndexCount;
	SystemIndexBuffer*  shadowBackIndexBuffer;
	int                 shadowBackIndexCount;

public:

	ShadowPrimitive () :
		compactVertexArray (0),
		compactVertexCount (0),
		compactIndexArray (0),
		compactIndexArrayToIndexArrayMap (0),
		compactIndexCount (0),
		compactFaceNormalArray (0),
		compactFaceDotTestArray (0),
		compactFaceCount (0),
		compactEdgeArray (0),
		compactEdgeCount (0),
		computedEdgeConnectivity (false),
		shadowVertexBuffer (0),
		shadowFrontIndexBuffer (0),
		shadowFrontIndexCount (0),
		shadowBackIndexBuffer (0),
		shadowBackIndexCount (0)
	{
	}

	bool isEmpty () const
	{
		return compactIndexCount == 0;
	}

	int getMemorySize () const
	{
		if (isEmpty ())
			return 0;

		int memorySize = 0;

		memorySize += isizeof (ShadowPrimitive);
		memorySize += isizeof (Vector) * compactVertexCount;
		memorySize += 2 * isizeof (Index) * compactIndexCount;
		memorySize += isizeof (Vector) * compactFaceCount;
		memorySize += isizeof (bool) * compactFaceCount;
		memorySize += isizeof (Edge) * compactEdgeCount;
		memorySize += isizeof (SystemVertexBuffer);
		memorySize += shadowVertexBuffer ? (shadowVertexBuffer->getNumberOfVertices () * shadowVertexBuffer->getVertexSize ()) : 0;
		memorySize += 2 * isizeof (SystemIndexBuffer);
		memorySize += shadowFrontIndexBuffer ? (isizeof (Index) * shadowFrontIndexBuffer->getNumberOfIndices ()) : 0;
		memorySize += shadowBackIndexBuffer ? (isizeof (Index) * shadowBackIndexBuffer->getNumberOfIndices ()) : 0;

		return memorySize;
	}
};

//===================================================================
// ProxyLocalShaderPrimitive
//===================================================================

class ProxyLocalShaderPrimitive : public ShaderPrimitive
{
public:

	enum Mode
	{
		M_extrude,
		M_prepareFarCap
	};

public:

	static void  install (void);
	static void  remove (void);

	static void* operator new (size_t size);
	static void  operator delete (void* pointer);

public:

	ProxyLocalShaderPrimitive(
		const Shader& shader, 
		const ShadowVolume& shadowVolume, 
		const Object& object, 
		const Appearance &appearance,
		bool isInWorldCell, Mode mode
		);
	virtual ~ProxyLocalShaderPrimitive ();

	virtual const Vector        getPosition_w () const;
	virtual float               getDepthSquaredSortKey() const;
	virtual int                 getVertexBufferSortKey() const;
	virtual const StaticShader& prepareToView () const;
	virtual void                prepareToDraw () const;
	virtual void                draw () const;

private:

	ProxyLocalShaderPrimitive ();
	ProxyLocalShaderPrimitive (const ProxyLocalShaderPrimitive& rhs);             //lint -esym(754, ProxyLocalShaderPrimitive::ProxyLocalShaderPrimitive)
	ProxyLocalShaderPrimitive& operator= (const ProxyLocalShaderPrimitive& rhs);  //lint -esym(754, ProxyLocalShaderPrimitive::operator=)

private:

	static MemoryBlockManager* ms_memoryBlockManager;

private:

	const Shader&                        m_shader;
	const ShadowVolume&                  m_shadowVolume;
	const Object&                        m_object;
	const Appearance&                    m_appearance;
	const bool                           m_isInWorldCell;
	const Mode                           m_mode;
};

//-------------------------------------------------------------------

MemoryBlockManager* ProxyLocalShaderPrimitive::ms_memoryBlockManager;

//-------------------------------------------------------------------

void ProxyLocalShaderPrimitive::install (void)
{
	DEBUG_FATAL (ms_memoryBlockManager, ("ProxyLocalShaderPrimitive already installed"));

	ms_memoryBlockManager = new MemoryBlockManager ("ProxyLocalShaderPrimitive::ms_memoryBlockManager", false, sizeof(ProxyLocalShaderPrimitive), 256, 1, 0);
}

//-------------------------------------------------------------------

void ProxyLocalShaderPrimitive::remove (void)
{
	DEBUG_FATAL (!ms_memoryBlockManager, ("ProxyLocalShaderPrimitive is not installed"));

	delete ms_memoryBlockManager;
	ms_memoryBlockManager = 0;
}

//-------------------------------------------------------------------

void* ProxyLocalShaderPrimitive::operator new (size_t size)
{
	UNREF (size);
	NOT_NULL (ms_memoryBlockManager);
	DEBUG_FATAL (size != sizeof (ProxyLocalShaderPrimitive), ("bad size"));
	DEBUG_FATAL (size != static_cast<size_t> (ms_memoryBlockManager->getElementSize()), ("installed with bad size"));

	return ms_memoryBlockManager->allocate ();
}

//-------------------------------------------------------------------

void ProxyLocalShaderPrimitive::operator delete (void* pointer)
{
	NOT_NULL (ms_memoryBlockManager);

	if (pointer)
		ms_memoryBlockManager->free (pointer);
}

//-------------------------------------------------------------------

ProxyLocalShaderPrimitive::ProxyLocalShaderPrimitive (const Shader& shader, 
																		const ShadowVolume& shadowVolume, 
																		const Object& object, 
																		const Appearance& appearance, 
																		const bool isInWorldCell, 
																		const Mode mode
																		) :
	ShaderPrimitive (),
	m_shader (shader),
	m_shadowVolume (shadowVolume),
	m_object (object),
	m_appearance(appearance),
	m_isInWorldCell (isInWorldCell),
	m_mode (mode)
{
}

//-------------------------------------------------------------------

ProxyLocalShaderPrimitive::~ProxyLocalShaderPrimitive ()
{
}

//-------------------------------------------------------------------

const Vector ProxyLocalShaderPrimitive::getPosition_w() const
{
	return Vector::zero;
}

//-------------------------------------------------------------------

float ProxyLocalShaderPrimitive::getDepthSquaredSortKey () const
{
	return 0.f;
}

//-------------------------------------------------------------------

int ProxyLocalShaderPrimitive::getVertexBufferSortKey () const
{
	return 0;
}

//-------------------------------------------------------------------

const StaticShader& ProxyLocalShaderPrimitive::prepareToView () const
{
	return m_shader.prepareToView ();
}

//-------------------------------------------------------------------

void ProxyLocalShaderPrimitive::prepareToDraw () const
{
	switch (m_mode)
	{
	case M_extrude:
		{
			Graphics::setObjectToWorldTransformAndScale (m_appearance.getTransform_w (), m_shadowVolume.m_primitiveType == ShadowVolume::PT_static ? m_appearance.getScale () : Vector::xyz111);

			//-- is the object in an interior?
			static Vector skewedUnitY (0.05f, 0.95f, 0.05f);

			const Vector directionToLight = (ms_viewer || m_isInWorldCell) ? ShadowVolume::getDirectionToLight () : skewedUnitY;
			m_shadowVolume.extrudeShadowVolume(m_object.getTransform_o2c().rotate_p2l(directionToLight));			
		}
		break;

	case M_prepareFarCap:
		{
			Transform t = m_appearance.getTransform_w ();
			t.move_p (-ShadowVolume::getDirectionToLight () * ms_shadowVolumeExtrudeDistance);

			Graphics::setObjectToWorldTransformAndScale (t, m_shadowVolume.m_primitiveType == ShadowVolume::PT_static ? m_appearance.getScale () : Vector::xyz111);
		}
		break;
	}
}

//-------------------------------------------------------------------

void ProxyLocalShaderPrimitive::draw () const
{
}

//===================================================================
// ShadowVolume::BodyVolumesTogether
//===================================================================

class ShadowVolume::BodyVolumesTogether : public ShaderPrimitive
{
public:

	virtual const Vector        getPosition_w () const          { return Vector::zero; }
	virtual float               getDepthSquaredSortKey () const { return 0.f; }
	virtual int                 getVertexBufferSortKey () const { return 0; }
	virtual const StaticShader& prepareToView () const          { return ms_shadowVolumeTwoSidedShader->prepareToView (); }
	virtual void                prepareToDraw () const          {}
	virtual void                draw () const;
};

//-------------------------------------------------------------------

void ShadowVolume::BodyVolumesTogether::draw () const
{
	GlCullMode const cullMode = Graphics::getCullMode ();
	Graphics::setCullMode (GCM_none);

	for (int mark = 1; mark <= cms_marks; ++mark)
	{
		std::vector<BodyVolume> & volumes = ms_bodyVolumes [mark];
		if (!volumes.empty ())
			swg_body_mark (3, mark);

		for (size_t i = 0; i < volumes.size (); ++i)
		{
			BodyVolume const & v = volumes [i];
			Graphics::setObjectToWorldTransformAndScale (v.appearance->getTransform_w (), Vector::xyz111);
			v.volume->extrudeShadowVolume (v.object->getTransform_o2c ().rotate_p2l (v.isInWorldCell ? ms_directionToLight : ms_skewedUnitY));
			v.volume->renderShadowVolumeEdges ();
			v.volume->renderShadowVolumeCaps (CM_front);
		}
		volumes.clear ();
	}

	swg_body_mark (3, 0);
	Graphics::setCullMode (cullMode);
}

//===================================================================
// ShadowVolume::LocalShaderPrimitiveRenderEdgesOneSided
//===================================================================

class ShadowVolume::LocalShaderPrimitiveRenderEdgesOneSided : public ShaderPrimitive
{
public:

	LocalShaderPrimitiveRenderEdgesOneSided (const Shader& shader, const ShadowVolume& shadowVolume, GlCullMode cullMode);
	virtual ~LocalShaderPrimitiveRenderEdgesOneSided ();

	virtual const Vector        getPosition_w () const;
	virtual float               getDepthSquaredSortKey() const;
	virtual int                 getVertexBufferSortKey() const;
	virtual const StaticShader& prepareToView () const;
	virtual void                prepareToDraw () const;
	virtual void                draw () const;

private:

	LocalShaderPrimitiveRenderEdgesOneSided ();
	LocalShaderPrimitiveRenderEdgesOneSided (const LocalShaderPrimitiveRenderEdgesOneSided& rhs);             //lint -esym(754, LocalShaderPrimitiveRenderEdgesOneSided::LocalShaderPrimitiveRenderEdgesOneSided)
	LocalShaderPrimitiveRenderEdgesOneSided& operator= (const LocalShaderPrimitiveRenderEdgesOneSided& rhs);  //lint -esym(754, LocalShaderPrimitiveRenderEdgesOneSided::operator=)

private:

	const Shader&               m_shader;
	const ShadowVolume&         m_shadowVolume;
	const GlCullMode            m_cullMode;
};

//-------------------------------------------------------------------
// PUBLIC ShadowVolume::LocalShaderPrimitiveRenderEdgesOneSided
//-------------------------------------------------------------------

ShadowVolume::LocalShaderPrimitiveRenderEdgesOneSided::LocalShaderPrimitiveRenderEdgesOneSided (const Shader& shader, const ShadowVolume& shadowVolume, GlCullMode cullMode) :
	ShaderPrimitive (),
	m_shader (shader),
	m_shadowVolume (shadowVolume),
	m_cullMode (cullMode)
{
}

//-------------------------------------------------------------------

ShadowVolume::LocalShaderPrimitiveRenderEdgesOneSided::~LocalShaderPrimitiveRenderEdgesOneSided ()
{
}

//-------------------------------------------------------------------

const Vector ShadowVolume::LocalShaderPrimitiveRenderEdgesOneSided::getPosition_w() const
{
	return Vector::zero;
}

//-------------------------------------------------------------------

float ShadowVolume::LocalShaderPrimitiveRenderEdgesOneSided::getDepthSquaredSortKey () const
{
	return 0.f;
}

// ----------------------------------------------------------------------

int ShadowVolume::LocalShaderPrimitiveRenderEdgesOneSided::getVertexBufferSortKey () const
{
	return 0;
}

//-------------------------------------------------------------------

const StaticShader& ShadowVolume::LocalShaderPrimitiveRenderEdgesOneSided::prepareToView () const
{
	return m_shader.prepareToView ();
}

//-------------------------------------------------------------------

void ShadowVolume::LocalShaderPrimitiveRenderEdgesOneSided::prepareToDraw () const
{
}

//-------------------------------------------------------------------

void ShadowVolume::LocalShaderPrimitiveRenderEdgesOneSided::draw () const
{
	Graphics::setCullMode (m_cullMode);
	m_shadowVolume.renderShadowVolumeEdges ();
}

//===================================================================
// ShadowVolume::LocalShaderPrimitiveRenderCapsOneSided
//===================================================================

class ShadowVolume::LocalShaderPrimitiveRenderCapsOneSided : public ShaderPrimitive
{
public:

	LocalShaderPrimitiveRenderCapsOneSided (const Shader& shader, ShadowVolume& shadowVolume, const GlCullMode cullMode, const ShadowVolume::CapMode capMode);
	virtual ~LocalShaderPrimitiveRenderCapsOneSided ();

	virtual const Vector        getPosition_w () const;
	virtual float               getDepthSquaredSortKey() const;
	virtual int                 getVertexBufferSortKey() const;
	virtual const StaticShader& prepareToView () const;
	virtual void                prepareToDraw () const;
	virtual void                draw () const;

private:

	LocalShaderPrimitiveRenderCapsOneSided ();
	LocalShaderPrimitiveRenderCapsOneSided (const LocalShaderPrimitiveRenderCapsOneSided& rhs);             //lint -esym(754, LocalShaderPrimitiveRenderCapsOneSided::LocalShaderPrimitiveRenderCapsOneSided)
	LocalShaderPrimitiveRenderCapsOneSided& operator= (const LocalShaderPrimitiveRenderCapsOneSided& rhs);  //lint -esym(754, LocalShaderPrimitiveRenderCapsOneSided::operator=)

private:

	const Shader&               m_shader;
	ShadowVolume&               m_shadowVolume;
	const GlCullMode            m_cullMode;
	const ShadowVolume::CapMode m_capMode;
};

//-------------------------------------------------------------------
// PUBLIC ShadowVolume::LocalShaderPrimitiveRenderCapsOneSided
//-------------------------------------------------------------------

ShadowVolume::LocalShaderPrimitiveRenderCapsOneSided::LocalShaderPrimitiveRenderCapsOneSided (const Shader& shader, ShadowVolume& shadowVolume, const GlCullMode cullMode, const ShadowVolume::CapMode capMode) :
	ShaderPrimitive (),
	m_shader (shader),
	m_shadowVolume (shadowVolume),
	m_cullMode (cullMode),
	m_capMode (capMode)
{
}

//-------------------------------------------------------------------

ShadowVolume::LocalShaderPrimitiveRenderCapsOneSided::~LocalShaderPrimitiveRenderCapsOneSided ()
{
}

//-------------------------------------------------------------------

const Vector ShadowVolume::LocalShaderPrimitiveRenderCapsOneSided::getPosition_w() const
{
	return Vector::zero;
}

//-------------------------------------------------------------------

float ShadowVolume::LocalShaderPrimitiveRenderCapsOneSided::getDepthSquaredSortKey() const
{
	return 0.f;
}

//-------------------------------------------------------------------

int ShadowVolume::LocalShaderPrimitiveRenderCapsOneSided::getVertexBufferSortKey() const
{
	return 0;
}

//-------------------------------------------------------------------

const StaticShader& ShadowVolume::LocalShaderPrimitiveRenderCapsOneSided::prepareToView () const
{
	return m_shader.prepareToView ();
}

//-------------------------------------------------------------------

void ShadowVolume::LocalShaderPrimitiveRenderCapsOneSided::prepareToDraw () const
{
}

//-------------------------------------------------------------------

void ShadowVolume::LocalShaderPrimitiveRenderCapsOneSided::draw () const
{
	Graphics::setCullMode (m_cullMode);
	m_shadowVolume.renderShadowVolumeCaps (m_capMode);
}

//===================================================================
// ShadowVolume::LocalShaderPrimitiveRenderEdgesTwoSided
//===================================================================

class ShadowVolume::LocalShaderPrimitiveRenderEdgesTwoSided : public ShaderPrimitive
{
public:

	LocalShaderPrimitiveRenderEdgesTwoSided (const Shader& shader, const ShadowVolume& shadowVolume);
	virtual ~LocalShaderPrimitiveRenderEdgesTwoSided ();

	virtual const Vector        getPosition_w () const;
	virtual float               getDepthSquaredSortKey() const;
	virtual int                 getVertexBufferSortKey() const;
	virtual const StaticShader& prepareToView () const;
	virtual void                prepareToDraw () const;
	virtual void                draw () const;

private:

	LocalShaderPrimitiveRenderEdgesTwoSided ();
	LocalShaderPrimitiveRenderEdgesTwoSided (const LocalShaderPrimitiveRenderEdgesTwoSided& rhs);             //lint -esym(754, LocalShaderPrimitiveRenderEdgesTwoSided::LocalShaderPrimitiveRenderEdgesTwoSided)
	LocalShaderPrimitiveRenderEdgesTwoSided& operator= (const LocalShaderPrimitiveRenderEdgesTwoSided& rhs);  //lint -esym(754, LocalShaderPrimitiveRenderEdgesTwoSided::operator=)

private:

	const Shader&               m_shader;
	const ShadowVolume&         m_shadowVolume;
};

//-------------------------------------------------------------------
// PUBLIC ShadowVolume::LocalShaderPrimitiveRenderEdgesTwoSided
//-------------------------------------------------------------------

ShadowVolume::LocalShaderPrimitiveRenderEdgesTwoSided::LocalShaderPrimitiveRenderEdgesTwoSided (const Shader& shader, const ShadowVolume& shadowVolume) :
	ShaderPrimitive (),
	m_shader (shader),
	m_shadowVolume (shadowVolume)
{
}

//-------------------------------------------------------------------

ShadowVolume::LocalShaderPrimitiveRenderEdgesTwoSided::~LocalShaderPrimitiveRenderEdgesTwoSided ()
{
}

//-------------------------------------------------------------------

const Vector ShadowVolume::LocalShaderPrimitiveRenderEdgesTwoSided::getPosition_w() const
{
	return Vector::zero;
}

//-------------------------------------------------------------------

float ShadowVolume::LocalShaderPrimitiveRenderEdgesTwoSided::getDepthSquaredSortKey () const
{
	return 0.f;
}

// ----------------------------------------------------------------------

int ShadowVolume::LocalShaderPrimitiveRenderEdgesTwoSided::getVertexBufferSortKey () const
{
	return 0;
}

//-------------------------------------------------------------------

const StaticShader& ShadowVolume::LocalShaderPrimitiveRenderEdgesTwoSided::prepareToView () const
{
	return m_shader.prepareToView ();
}

//-------------------------------------------------------------------

void ShadowVolume::LocalShaderPrimitiveRenderEdgesTwoSided::prepareToDraw () const
{
}

//-------------------------------------------------------------------

void ShadowVolume::LocalShaderPrimitiveRenderEdgesTwoSided::draw () const
{
	GlCullMode const cullMode = Graphics::getCullMode ();
	Graphics::setCullMode (GCM_none);
	m_shadowVolume.renderShadowVolumeEdges ();
	Graphics::setCullMode (cullMode);
}

//===================================================================
// ShadowVolume::LocalShaderPrimitiveRenderCapsTwoSided
//===================================================================

class ShadowVolume::LocalShaderPrimitiveRenderCapsTwoSided : public ShaderPrimitive
{
public:

	LocalShaderPrimitiveRenderCapsTwoSided (const Shader& shader, ShadowVolume& shadowVolume, const ShadowVolume::CapMode capMode);
	virtual ~LocalShaderPrimitiveRenderCapsTwoSided ();

	virtual const Vector        getPosition_w () const;
	virtual float               getDepthSquaredSortKey() const;
	virtual int                 getVertexBufferSortKey() const;
	virtual const StaticShader& prepareToView () const;
	virtual void                prepareToDraw () const;
	virtual void                draw () const;

private:

	LocalShaderPrimitiveRenderCapsTwoSided ();
	LocalShaderPrimitiveRenderCapsTwoSided (const LocalShaderPrimitiveRenderCapsTwoSided& rhs);             //lint -esym(754, LocalShaderPrimitiveRenderCapsTwoSided::LocalShaderPrimitiveRenderCapsTwoSided)
	LocalShaderPrimitiveRenderCapsTwoSided& operator= (const LocalShaderPrimitiveRenderCapsTwoSided& rhs);  //lint -esym(754, LocalShaderPrimitiveRenderCapsTwoSided::operator=)

private:

	const Shader&               m_shader;
	ShadowVolume&               m_shadowVolume;
	const ShadowVolume::CapMode m_capMode;
};

//-------------------------------------------------------------------
// PUBLIC ShadowVolume::LocalShaderPrimitiveRenderCapsTwoSided
//-------------------------------------------------------------------

ShadowVolume::LocalShaderPrimitiveRenderCapsTwoSided::LocalShaderPrimitiveRenderCapsTwoSided (const Shader& shader, ShadowVolume& shadowVolume, const ShadowVolume::CapMode capMode) :
	ShaderPrimitive (),
	m_shader (shader),
	m_shadowVolume (shadowVolume),
	m_capMode (capMode)
{
}

//-------------------------------------------------------------------

ShadowVolume::LocalShaderPrimitiveRenderCapsTwoSided::~LocalShaderPrimitiveRenderCapsTwoSided ()
{
}

//-------------------------------------------------------------------

const Vector ShadowVolume::LocalShaderPrimitiveRenderCapsTwoSided::getPosition_w() const
{
	return Vector::zero;
}

//-------------------------------------------------------------------

float ShadowVolume::LocalShaderPrimitiveRenderCapsTwoSided::getDepthSquaredSortKey() const
{
	return 0.f;
}

//-------------------------------------------------------------------

int ShadowVolume::LocalShaderPrimitiveRenderCapsTwoSided::getVertexBufferSortKey() const
{
	return 0;
}

//-------------------------------------------------------------------

const StaticShader& ShadowVolume::LocalShaderPrimitiveRenderCapsTwoSided::prepareToView () const
{
	return m_shader.prepareToView ();
}

//-------------------------------------------------------------------

void ShadowVolume::LocalShaderPrimitiveRenderCapsTwoSided::prepareToDraw () const
{
}

//-------------------------------------------------------------------

void ShadowVolume::LocalShaderPrimitiveRenderCapsTwoSided::draw () const
{
	GlCullMode const cullMode = Graphics::getCullMode ();
	Graphics::setCullMode (GCM_none);
	m_shadowVolume.renderShadowVolumeCaps (m_capMode);
	Graphics::setCullMode (cullMode);
}

//===================================================================
// STATIC PUBLIC ShadowVolume
//===================================================================

bool          ShadowVolume::ms_debugReport;
bool          ShadowVolume::ms_enabled;
bool          ShadowVolume::ms_showExtrudedEdges;
bool          ShadowVolume::ms_showNonManifoldEdges;
Vector        ShadowVolume::ms_directionToLight;
VectorArgb    ShadowVolume::ms_shadowColor;
bool          ShadowVolume::ms_supportsTwoSidedStencil;
const Shader* ShadowVolume::ms_shadowVolumeOneSidedIncrementShader;
const Shader* ShadowVolume::ms_shadowVolumeOneSidedDecrementShader;
const Shader* ShadowVolume::ms_shadowVolumeTwoSidedShader;
const Shader* ShadowVolume::ms_shadowVolumeScreenAlphaShader;
bool          ShadowVolume::ms_renderShadowsThisFrame  = false;
ShadowVolume::ProxyLocalShaderPrimitiveList* ShadowVolume::ms_proxyLocalShaderPrimitiveList;

//-------------------------------------------------------------------

void ShadowVolume::install ()
{
	ProxyLocalShaderPrimitive::install ();

	ms_permanentlyDisableShadowVolumes = MemoryManager::getLimit () < 375;

	DebugFlags::registerFlag (ms_permanentlyDisableShadowVolumes, "ClientObject", "permanentlyDisableShadowVolumes");
	REPORT_LOG (ms_permanentlyDisableShadowVolumes, ("ShadowVolume: permanently disabled\n"));

	//-- we're going to give shadow blobs a chance
	DebugFlags::registerFlag (ms_debugReport, "ClientObject", "reportShadowVolume", debugDump);

	ms_supportsTwoSidedStencil = Graphics::supportsTwoSidedStencil ();
	//DEBUG_REPORT_LOG (true, ("ShadowVolume: using %i-sided stencil\n", ms_supportsTwoSidedStencil ? 2 : 1));
	if (ms_supportsTwoSidedStencil)
	{
		ms_shadowVolumeTwoSidedShader = ShaderTemplateList::fetchShader ("shader/shadowvolume_twosided.sht");
	}
	else
	{
		ms_shadowVolumeOneSidedIncrementShader = ShaderTemplateList::fetchShader ("shader/shadowvolume_onesided_increment.sht");
		ms_shadowVolumeOneSidedDecrementShader = ShaderTemplateList::fetchShader ("shader/shadowvolume_onesided_decrement.sht");
	}

	ms_shadowVolumeScreenAlphaShader = ShaderTemplateList::fetchShader ("shader/shadowvolume_screenalpha.sht");

	ms_proxyLocalShaderPrimitiveList = new ProxyLocalShaderPrimitiveList;

	ms_interiorShadowColor.set (ConfigClientObject::getInteriorShadowAlpha (), 0.f, 0.f, 0.f);

	VertexBufferFormat format;
	format.setPosition ();

	{
		DynamicVertexBuffer vertexBuffer (format);

		const int numberOfLockableDynamicVertices = vertexBuffer.getNumberOfLockableDynamicVertices (true);
		ms_maximumVertexBufferSize = numberOfLockableDynamicVertices - (numberOfLockableDynamicVertices % 4);

		//DEBUG_REPORT_LOG (true, ("ShadowVolume: numberOfLockableDynamicVertices = %i\n", numberOfLockableDynamicVertices));
		//DEBUG_REPORT_LOG (true, ("ShadowVolume: maximumShadowVertexBufferSize = %i\n", ms_maximumVertexBufferSize));
	}

	{
		ShadowEdgePrimitive shadowEdgePrimitive;
		shadowEdgePrimitive.shadowEdgeVertexBuffer = new SystemVertexBuffer (format, ms_maximumVertexBufferSize);
		shadowEdgePrimitive.shadowEdgeIndexBuffer = new SystemIndexBuffer ((ms_maximumVertexBufferSize / 4) * 6);
		ms_shadowEdgePrimitiveList.push_back (shadowEdgePrimitive);
	}

	ms_crashReportInfo[0] = '\0';
	CrashReportInformation::addDynamicText (ms_crashReportInfo);

	ExitChain::add (remove, "ShadowVolume");
}

//-------------------------------------------------------------------

void ShadowVolume::remove ()
{
	CrashReportInformation::removeDynamicText (ms_crashReportInfo);

	for (uint i = 0; i < ms_shadowEdgePrimitiveList.size (); ++i)
	{
		ShadowEdgePrimitive& shadowEdgePrimitive = ms_shadowEdgePrimitiveList [i];

		delete shadowEdgePrimitive.shadowEdgeVertexBuffer;
		shadowEdgePrimitive.shadowEdgeVertexBuffer = 0;

		delete shadowEdgePrimitive.shadowEdgeIndexBuffer;
		shadowEdgePrimitive.shadowEdgeIndexBuffer = 0;
	}

	ms_shadowEdgePrimitiveList.clear ();

	if (ms_shadowVolumeOneSidedIncrementShader)
	{
		ms_shadowVolumeOneSidedIncrementShader->release();
		ms_shadowVolumeOneSidedIncrementShader = 0;
	}

	if (ms_shadowVolumeOneSidedDecrementShader)
	{
		ms_shadowVolumeOneSidedDecrementShader->release();
		ms_shadowVolumeOneSidedDecrementShader = 0;
	}

	if (ms_shadowVolumeTwoSidedShader)
	{
		ms_shadowVolumeTwoSidedShader->release();
		ms_shadowVolumeTwoSidedShader = 0;
	}

	if (ms_shadowVolumeScreenAlphaShader)
	{
		ms_shadowVolumeScreenAlphaShader->release();
		ms_shadowVolumeScreenAlphaShader = 0;
	}

	clearProxyLocalShaderPrimitiveList ();

	delete ms_proxyLocalShaderPrimitiveList;
	ms_proxyLocalShaderPrimitiveList = 0;

	ProxyLocalShaderPrimitive::remove ();

	DebugFlags::unregisterFlag (ms_debugReport);
}

//-------------------------------------------------------------------

// An object behind a wall is drawn while its shadow can still be seen. Told again with every light update, so changed
// distance settings arrive as well. 10/800: the size below which ShadowManager casts none.
static void informVisibility ()
{
	if (ms_viewer)
		return;

	Vector const reach = ShadowVolume::getEnabled () ? -ShadowVolume::getDirectionToLight () * ms_shadowVolumeExtrudeDistance : Vector::zero;
	SwgVisibility::setShadowReach (reach.x, reach.y, reach.z, ShadowManager::getVolumetricShadowDistance (), 10.f / 800.f);
}

//-------------------------------------------------------------------

bool ShadowVolume::getEnabled ()
{
	return ms_enabled && (ms_viewer || !ms_permanentlyDisableShadowVolumes);
}

//-------------------------------------------------------------------

void ShadowVolume::setEnabled (bool const enabled)
{
	ms_enabled = enabled;
	informVisibility ();
}

//-------------------------------------------------------------------

void ShadowVolume::setShowExtrudedEdges (bool showExtrudedEdges)
{
	ms_showExtrudedEdges = showExtrudedEdges;
}

//-------------------------------------------------------------------

bool ShadowVolume::getShowExtrudedEdges ()
{
	return ms_showExtrudedEdges;
}

//-------------------------------------------------------------------

void ShadowVolume::setShowNonManifoldEdges (bool showNonManifoldEdges)
{
	ms_showNonManifoldEdges = showNonManifoldEdges;
}

//-------------------------------------------------------------------

bool ShadowVolume::getShowNonManifoldEdges ()
{
	return ms_showNonManifoldEdges;
}

//-------------------------------------------------------------------

void ShadowVolume::setDirectionToLight (const Vector& directionToLight, bool viewer)
{
	ms_viewer = viewer;
	ms_directionToLight = directionToLight;
	informVisibility ();
}

//-------------------------------------------------------------------

const Vector& ShadowVolume::getDirectionToLight ()
{
	return ms_directionToLight;
}

//-------------------------------------------------------------------

void ShadowVolume::setShadowColor (const VectorArgb& shadowColor)
{
	ms_shadowColor = shadowColor;
	ms_renderShadowsThisFrame = shadowColor.a > 0.f;
}

//-------------------------------------------------------------------

void ShadowVolume::renderShadowAlpha (const Camera* camera)
{
	float dark = 0.f;

	clearProxyLocalShaderPrimitiveList ();

	if (ms_enabled && ms_renderShadowsThisFrame && ms_shadowVolumeScreenAlphaShader)
	{
		//-- draw screen poly
		VertexBufferFormat format;
		format.setPosition();
		format.setTransformed();
		format.setColor0();
		DynamicVertexBuffer vertexBuffer (format);



		vertexBuffer.lock (4);

			VertexBufferWriteIterator v = vertexBuffer.begin();

			VectorArgb color = ms_shadowColor;

			if(ms_viewer || camera->getParentCell () == CellProperty::getWorldCellProperty ())
			{
				float timeOfDay = ShadowManager::getTimeOfDay();

				timeOfDay += 0.5f;

				if(timeOfDay > 1.0f)
					timeOfDay = 1.0f;

				float shadowValue = 0.70f;
				color = VectorArgb(shadowValue * timeOfDay, 0.0f, 0.0f, 0.0f);
			}
			else
			{
				color = ms_interiorShadowColor;
			}

			v.setPosition  (Vector (static_cast<float> (camera->getViewportX0 ()), static_cast<float> (camera->getViewportY0 ()), 1.f));
			v.setOoz  (1.f);
			v.setColor0 (color);
			++v;

			v.setPosition  (Vector (static_cast<real> (camera->getViewportX0 () + camera->getViewportWidth ()), static_cast<real> (camera->getViewportY0 ()), 1.f));
			v.setOoz  (1.f);
			v.setColor0 (color);
			++v;

			v.setPosition  (Vector (static_cast<real> (camera->getViewportX0 () + camera->getViewportWidth ()), static_cast<real> (camera->getViewportY0 () + camera->getViewportHeight ()), 1.f));
			v.setOoz  (1.f);
			v.setColor0 (color);
			++v;

			v.setPosition  (Vector (static_cast<real> (camera->getViewportX0 ()), static_cast<real> (camera->getViewportY0 () + camera->getViewportHeight ()), 1.f));
			v.setOoz  (1.f);
			v.setColor0 (color);

		vertexBuffer.unlock ();

		//-- the dark side of the numbered bodies, as dark as the shadows
		if (ms_marking)
			swg_body_shade (color.a);
		dark = color.a;

		Graphics::setStaticShader (ms_shadowVolumeScreenAlphaShader->prepareToView());
		Graphics::setVertexBuffer (vertexBuffer);
		Graphics::drawTriangleFan ();
	}

	if (ms_marking)
	{
		swg_body_mark (0, 0);
		ms_marking = false;
		chooseBodies (camera->getObjectFrameK_w (), dark, Clock::frameTime ());
		++ms_markFrame;
		ms_markedBodies.erase (std::remove_if (ms_markedBodies.begin (), ms_markedBodies.end (), isForgotten), ms_markedBodies.end ());
	}
}

//-------------------------------------------------------------------
// Every numbered body has a number of its own. Who has one is decided after each frame, for the largest bodies on the
// screen; a body that comes into the picture takes one at once if one is to be had, so that it need not change later.

int ShadowVolume::numberBody (const Appearance& body, float const pixels, bool const away, bool const outside)
{
	if (!ms_marking)
	{
		ms_marking = true;
		swg_body_mark (1, 0);
	}

	MarkedBody * marked = 0;
	for (MarkedBodies::iterator i = ms_markedBodies.begin (); i != ms_markedBodies.end () && !marked; ++i)
		if (i->body == &body)
			marked = &*i;

	bool appeared = !marked;
	if (appeared)
	{
		MarkedBody const fresh = { &body, 0, ms_markFrame, ms_markFrame, 0.f, false, outside, false, 1.f, 0, 0, 0 };
		ms_markedBodies.push_back (fresh);
		marked = &ms_markedBodies.back ();
	}
	else if (isUnseen (*marked))
		appeared = true;

	if (appeared || marked->drawn != ms_markFrame)
	{
		marked->counted = 0;
		marked->relit   = marked->outside != outside;
	}
	++marked->counted;
	marked->pixels  = pixels;
	marked->away    = away;
	marked->drawn   = ms_markFrame;
	marked->outside = outside;
	if (appeared)
	{
		marked->since = ms_markFrame;
		if (!marked->mark && pixels >= cms_markLarger)
			IGNORE_RETURN (takeNumber (*marked, true));
	}
	else if (!marked->mark && &body == ms_ownBody && pixels >= cms_markLarger && mayChange (*marked))
		IGNORE_RETURN (takeNumber (*marked, true));

	return marked->mark;
}

//-------------------------------------------------------------------
// The player's own body always has a number; the target comes before all others when one is given out.

void ShadowVolume::setFirstBodies (const Appearance* own, const Appearance* target)
{
	ms_ownBody    = own;
	ms_targetBody = target;
}

//-------------------------------------------------------------------
// For the ordinary draw of a body's part. A part that throws no shadow itself may come before the first one that does:
// then what was found in the last frame counts.

int ShadowVolume::fetchBodyMark (const Appearance& body, void const * const part)
{
	if (!ms_enabled || !ms_renderShadowsThisFrame || ms_markedBodies.empty () || ms_viewer || !ms_allowShadowSubmissions)
		return 0;

	for (MarkedBodies::const_iterator i = ms_markedBodies.begin (); i != ms_markedBodies.end (); ++i)
		if (i->body == &body)
		{
			if (!i->mark || ms_markFrame - i->drawn > 1)
				return 0;

			//-- while the body changes in steps: every part at its own time
			if (i->share < 1.f && static_cast<float> ((static_cast<unsigned int> (reinterpret_cast<size_t> (part) >> 4) * 2654435761u) >> 16) >= i->share * 65536.f)
				return 0;

			if (!ms_marking)
			{
				ms_marking = true;
				swg_body_mark (1, 0);
			}

			Vector const & sun = i->outside ? ms_directionToLight : ms_skewedUnitY;
			swg_body_side (sun.x, sun.y, sun.z);
			return i->mark;
		}

	return 0;
}

//-------------------------------------------------------------------

void ShadowVolume::setAllowShadowSubmissions (bool const allowShadowSubmissions)
{
	ms_allowShadowSubmissions = allowShadowSubmissions;
}

//===================================================================
// STATIC PRIVATE ShadowVolume
//===================================================================

void ShadowVolume::clearProxyLocalShaderPrimitiveList ()
{
	for (int mark = 0; mark <= cms_marks; ++mark)
		ms_bodyVolumes [mark].clear ();

	NOT_NULL (ms_proxyLocalShaderPrimitiveList);
	std::for_each (ms_proxyLocalShaderPrimitiveList->begin (), ms_proxyLocalShaderPrimitiveList->end (), PointerDeleter ());
	ms_proxyLocalShaderPrimitiveList->clear ();

#ifdef _DEBUG
	ms_renderedShadowVolumeList.clear ();
#endif
}

//-------------------------------------------------------------------

void ShadowVolume::addEdge (ShadowVolume::Edge* const edgeList, int& numberOfEdges, const int v0, const int v1, const int face)
{
	NOT_NULL (edgeList);

	int i;
	for (i = 0; i < numberOfEdges; ++i)
	{
		if (edgeList [i].numberOfFaces >= 2)
			continue;

		if (edgeList [i].v0 == v0 && edgeList [i].v1 == v1 && !closedOutlines ())
			break;

		if (edgeList [i].v0 == v1 && edgeList [i].v1 == v0)
			break;
	}

	if (i == numberOfEdges)
	{
		edgeList [i].v0 = v0;
		edgeList [i].v1 = v1;
		edgeList [i].numberOfFaces = 0;
#ifdef _DEBUG
		edgeList [i].isNonManifold = false;
#endif

		++numberOfEdges;
	}

	if (edgeList [i].numberOfFaces < 2)
		edgeList [i].face [edgeList [i].numberOfFaces++] = face;
	else
	{
#ifdef _DEBUG
		//DEBUG_REPORT_LOG_PRINT (true, ("ShadowVolume::addEdge - more than 2 faces share this edge!\n"));
		edgeList [i].isNonManifold = true;
#endif
	}
}

//-------------------------------------------------------------------

int ShadowVolume::getMemorySize () const
{
	int memorySize = 0;

	memorySize += isizeof (ShadowVolume);
	memorySize += 2 * isizeof (LocalShaderPrimitiveRenderEdgesOneSided);
	memorySize += 4 * isizeof (LocalShaderPrimitiveRenderCapsOneSided);
	memorySize += 1 * isizeof (LocalShaderPrimitiveRenderEdgesTwoSided);
	memorySize += 2 * isizeof (LocalShaderPrimitiveRenderCapsTwoSided);

	uint i;
	for (i = 0; i < m_shadowPrimitiveList->size (); ++i)
		memorySize += (*m_shadowPrimitiveList) [i]->getMemorySize ();

	memorySize += isizeof (Metrics);

	return memorySize;
}

//-------------------------------------------------------------------

void ShadowVolume::debugDump ()
{
#ifdef _DEBUG
	int memorySize = 0;

	uint i;
	for (i = 0; i < ms_shadowVolumeList.size (); ++i)
		memorySize += ms_shadowVolumeList [i]->getMemorySize ();

	for (i = 0; i < ms_shadowEdgePrimitiveList.size (); ++i)
		memorySize += ms_shadowEdgePrimitiveList [i].getMemorySize ();

	DEBUG_REPORT_PRINT (true, ("-- ShadowVolume\n"));
	DEBUG_REPORT_PRINT (true, ("    permanently disabled = %s\n", ms_permanentlyDisableShadowVolumes ? "yes" : "no"));
	DEBUG_REPORT_PRINT (true, ("                 enabled = %s\n", getEnabled () ? "yes" : "no"));
	DEBUG_REPORT_PRINT (true, ("                   count = %i\n", ms_shadowVolumeList.size ()));
	DEBUG_REPORT_PRINT (true, ("              total size = %iM (%iK)\n", memorySize / (1024 * 1024), memorySize / 1024));
	DEBUG_REPORT_PRINT (true, ("edge primitive list size = %i\n", ms_shadowEdgePrimitiveList.size ()));
#endif
}

//===================================================================
// PUBLIC ShadowVolume
//===================================================================

ShadowVolume::ShadowVolume (const ShaderType shaderType, const PrimitiveType primitiveType, const char* debugName) :
	m_shaderType (shaderType),
	m_primitiveType (primitiveType),
	m_debugName (debugName),
	m_localShaderPrimitiveRenderEdgesOneSidedCullClockwise (0),
	m_localShaderPrimitiveRenderEdgesOneSidedCullCounterClockwise (0),
	m_localShaderPrimitiveRenderFrontCapsOneSidedCullClockwise (0),
	m_localShaderPrimitiveRenderFrontCapsOneSidedCullCounterClockwise (0),
	m_localShaderPrimitiveRenderBackCapsOneSidedCullClockwise (0),
	m_localShaderPrimitiveRenderBackCapsOneSidedCullCounterClockwise (0),
	m_localShaderPrimitiveRenderEdgesTwoSided (0),
	m_localShaderPrimitiveRenderFrontCapsTwoSided (0),
	m_localShaderPrimitiveRenderBackCapsTwoSided (0),
	m_shadowPrimitiveList (0),
	m_metrics ()
{
#ifdef _DEBUG
	{
		ms_shadowVolumeList.push_back (this);
	}
#endif

	m_shadowPrimitiveList = new ShadowPrimitiveList;

	if (ms_supportsTwoSidedStencil)
	{
		m_localShaderPrimitiveRenderEdgesTwoSided = new LocalShaderPrimitiveRenderEdgesTwoSided (*ms_shadowVolumeTwoSidedShader, *this);
		m_localShaderPrimitiveRenderFrontCapsTwoSided = new LocalShaderPrimitiveRenderCapsTwoSided (*ms_shadowVolumeTwoSidedShader, *this, ShadowVolume::CM_front);
#if SHADOW_EXTRUDE_TO_POINT == 0
		m_localShaderPrimitiveRenderBackCapsTwoSided = new LocalShaderPrimitiveRenderCapsTwoSided (*ms_shadowVolumeTwoSidedShader, *this, ShadowVolume::CM_back);
#endif
	}
	else
	{
		m_localShaderPrimitiveRenderEdgesOneSidedCullClockwise = new LocalShaderPrimitiveRenderEdgesOneSided (*ms_shadowVolumeOneSidedIncrementShader, *this, GCM_clockwise);
		m_localShaderPrimitiveRenderEdgesOneSidedCullCounterClockwise = new LocalShaderPrimitiveRenderEdgesOneSided (*ms_shadowVolumeOneSidedDecrementShader, *this, GCM_counterClockwise);
		m_localShaderPrimitiveRenderFrontCapsOneSidedCullClockwise = new LocalShaderPrimitiveRenderCapsOneSided (*ms_shadowVolumeOneSidedIncrementShader, *this, GCM_clockwise, ShadowVolume::CM_front);
		m_localShaderPrimitiveRenderFrontCapsOneSidedCullCounterClockwise = new LocalShaderPrimitiveRenderCapsOneSided (*ms_shadowVolumeOneSidedDecrementShader, *this, GCM_counterClockwise, ShadowVolume::CM_front);
#if SHADOW_EXTRUDE_TO_POINT == 0
		m_localShaderPrimitiveRenderBackCapsOneSidedCullClockwise = new LocalShaderPrimitiveRenderCapsOneSided (*ms_shadowVolumeOneSidedIncrementShader, *this, GCM_clockwise, ShadowVolume::CM_back);
		m_localShaderPrimitiveRenderBackCapsOneSidedCullCounterClockwise = new LocalShaderPrimitiveRenderCapsOneSided (*ms_shadowVolumeOneSidedDecrementShader, *this, GCM_counterClockwise, ShadowVolume::CM_back);
#endif
	}
}

//-------------------------------------------------------------------

ShadowVolume::~ShadowVolume ()
{
#ifdef _DEBUG

#if 0
	if (std::find (ms_renderedShadowVolumeList.begin (), ms_renderedShadowVolumeList.end (), this) != ms_renderedShadowVolumeList.end ())
		DEBUG_WARNING (true, ("deleting submitted shadow volume before render %i", ms_renderedShadowVolumeList.size ()));
#endif

	{
		ShadowVolumeList::iterator iter = std::find (ms_shadowVolumeList.begin (), ms_shadowVolumeList.end (), this);
		if (iter != ms_shadowVolumeList.end ())
			IGNORE_RETURN (ms_shadowVolumeList.erase (iter));
	}
#endif

	uint i;
	for (i = 0; i < m_shadowPrimitiveList->size (); ++i)
	{
		ShadowPrimitive& shadowPrimitive = *(*m_shadowPrimitiveList) [i];

		delete [] shadowPrimitive.compactVertexArray;
		shadowPrimitive.compactVertexArray = 0;

		shadowPrimitive.compactVertexCount = 0;

		delete [] shadowPrimitive.compactIndexArray;
		shadowPrimitive.compactIndexArray = 0;

		delete [] shadowPrimitive.compactIndexArrayToIndexArrayMap;
		shadowPrimitive.compactIndexArrayToIndexArrayMap = 0;

		shadowPrimitive.compactIndexCount = 0;

		delete [] shadowPrimitive.compactFaceNormalArray;
		shadowPrimitive.compactFaceNormalArray = 0;

		delete [] shadowPrimitive.compactFaceDotTestArray;
		shadowPrimitive.compactFaceDotTestArray = 0;

		shadowPrimitive.compactFaceCount = 0;

		delete [] shadowPrimitive.compactEdgeArray;
		shadowPrimitive.compactEdgeArray = 0;

		shadowPrimitive.compactEdgeCount = 0;

		delete shadowPrimitive.shadowVertexBuffer;
		shadowPrimitive.shadowVertexBuffer = 0;

		delete shadowPrimitive.shadowFrontIndexBuffer;
		shadowPrimitive.shadowFrontIndexBuffer = 0;

		delete shadowPrimitive.shadowBackIndexBuffer;
		shadowPrimitive.shadowBackIndexBuffer = 0;

		delete (*m_shadowPrimitiveList) [i];
		(*m_shadowPrimitiveList) [i] = 0;
	}

	m_shadowPrimitiveList->clear ();
	delete m_shadowPrimitiveList;
	m_shadowPrimitiveList = 0;

	delete m_localShaderPrimitiveRenderEdgesOneSidedCullClockwise;
	m_localShaderPrimitiveRenderEdgesOneSidedCullClockwise = 0;

	delete m_localShaderPrimitiveRenderEdgesOneSidedCullCounterClockwise;
	m_localShaderPrimitiveRenderEdgesOneSidedCullCounterClockwise = 0;

	delete m_localShaderPrimitiveRenderFrontCapsOneSidedCullClockwise;
	m_localShaderPrimitiveRenderFrontCapsOneSidedCullClockwise = 0;

	delete m_localShaderPrimitiveRenderFrontCapsOneSidedCullCounterClockwise;
	m_localShaderPrimitiveRenderFrontCapsOneSidedCullCounterClockwise = 0;

	delete m_localShaderPrimitiveRenderBackCapsOneSidedCullClockwise;
	m_localShaderPrimitiveRenderBackCapsOneSidedCullClockwise = 0;

	delete m_localShaderPrimitiveRenderBackCapsOneSidedCullCounterClockwise;
	m_localShaderPrimitiveRenderBackCapsOneSidedCullCounterClockwise = 0;

	delete m_localShaderPrimitiveRenderEdgesTwoSided;
	m_localShaderPrimitiveRenderEdgesTwoSided = 0;

	delete m_localShaderPrimitiveRenderFrontCapsTwoSided;
	m_localShaderPrimitiveRenderFrontCapsTwoSided = 0;

	delete m_localShaderPrimitiveRenderBackCapsTwoSided;
	m_localShaderPrimitiveRenderBackCapsTwoSided = 0;
}  //lint !e1740  //-- m_debugName not zeroed or freed

//-------------------------------------------------------------------

void ShadowVolume::addPrimitive (const VertexBufferReadIterator& vi, const int numberOfVertices, const Index* const indexArray, const int numberOfIndices)
{
	//-- if the ib or vb is empty, do nothing
	if (numberOfVertices == 0 && numberOfIndices == 0)
		return;

	bool const large = largeParts () && numberOfIndices * 6 > 65536;
	VectorMap known;

	NOT_NULL (indexArray);

	//-- for static shadow volumes, we can have more than one primitive. for animating shadow volumes, we can only have one primitive
	if (m_primitiveType == PT_static || (m_primitiveType == PT_animating && m_shadowPrimitiveList->empty ()))
		m_shadowPrimitiveList->push_back (new ShadowPrimitive ());

	NOT_NULL (m_shadowPrimitiveList);
	NOT_NULL (m_shadowPrimitiveList->back ());
	ShadowPrimitive& shadowPrimitive = *m_shadowPrimitiveList->back ();

	if (!shadowPrimitive.compactVertexArray)
	{
		shadowPrimitive.compactVertexArray = new Vector [static_cast<size_t> (numberOfVertices)];
		shadowPrimitive.compactVertexCount = 0;
	}

	if (!shadowPrimitive.compactIndexArray)
	{
		shadowPrimitive.compactIndexArray = new Index [static_cast<size_t> (numberOfIndices)];
		shadowPrimitive.compactIndexCount = 0;
	}

	if (!shadowPrimitive.compactEdgeArray)
	{
		shadowPrimitive.compactEdgeArray = new Edge [static_cast<size_t> (numberOfIndices)];
		shadowPrimitive.compactEdgeCount = 0;
	}

	if (m_primitiveType == PT_static || (m_primitiveType == PT_animating && !shadowPrimitive.compactIndexArrayToIndexArrayMap))
	{
		if (m_primitiveType == PT_static)
		{
			//-- produce compact vb
			const Index *ii = indexArray;

#if 1
			//-- create a compact vb/ib using as much sharing as possible
			int i;
			for (i = 0; i < numberOfIndices; ++i, ++ii)
				shadowPrimitive.compactIndexArray [shadowPrimitive.compactIndexCount++] = large
					? findOrAdd (known, shadowPrimitive.compactVertexArray, shadowPrimitive.compactVertexCount, (vi + *ii).getPosition ())
					: findOrAdd (shadowPrimitive.compactVertexArray, shadowPrimitive.compactVertexCount, (vi + *ii).getPosition ());
#else
			int i;

			//-- just copy the vb and ib
			shadowPrimitive.compactVertexCount = numberOfVertices;
			for (i = 0; i < shadowPrimitive.compactVertexCount; ++i)
				shadowPrimitive.compactVertexArray [i] = (vi + i).getPosition ();

			shadowPrimitive.compactIndexCount = numberOfIndices;
			for (i = 0; i < shadowPrimitive.compactIndexCount; ++i, ++ii)
				shadowPrimitive.compactIndexArray [i] = *ii;
#endif
		}
		else
		{
			//-- produce compact vb and mapping array
			shadowPrimitive.compactIndexArrayToIndexArrayMap = new Index [static_cast<size_t> (numberOfIndices)];

			const Index *ii = indexArray;

			int i;
			for (i = 0; i < numberOfIndices; ++i, ++ii)
			{
				const Index destinationIndex = large
					? findOrAdd (known, shadowPrimitive.compactVertexArray, shadowPrimitive.compactVertexCount, (vi + *ii).getPosition ())
					: findOrAdd (shadowPrimitive.compactVertexArray, shadowPrimitive.compactVertexCount, (vi + *ii).getPosition ());
				shadowPrimitive.compactIndexArray [shadowPrimitive.compactIndexCount++] = destinationIndex;
				shadowPrimitive.compactIndexArrayToIndexArrayMap [destinationIndex] = *ii;
			}
		}
	}

	if (shadowPrimitive.compactIndexCount * 6 > 65536 && !largeParts ())
	{
		DEBUG_WARNING (true, ("ShadowVolume::precompute (%s) - too many indices!", m_debugName ? m_debugName : "NULL"));

		//-- hack to not allow shadow volumes > 64K indices
		delete [] shadowPrimitive.compactVertexArray;
		shadowPrimitive.compactVertexArray = 0;
		shadowPrimitive.compactVertexCount = 0;

		delete [] shadowPrimitive.compactIndexArray;
		shadowPrimitive.compactIndexArray = 0;
		shadowPrimitive.compactIndexCount = 0;

		delete [] shadowPrimitive.compactEdgeArray;
		shadowPrimitive.compactEdgeArray = 0;
		shadowPrimitive.compactEdgeCount = 0;

		delete [] shadowPrimitive.compactIndexArrayToIndexArrayMap;
		shadowPrimitive.compactIndexArrayToIndexArrayMap = 0;
	}
	else
	{
		//-- pre-compute object space face normals and construct edge list
		DEBUG_FATAL (shadowPrimitive.compactIndexCount % 3 != 0, ("compactIndexCount (%i) % 3 != 0", shadowPrimitive.compactIndexCount));

		shadowPrimitive.compactFaceCount = shadowPrimitive.compactIndexCount / 3;

		if (!shadowPrimitive.compactFaceNormalArray)
			shadowPrimitive.compactFaceNormalArray  = new Vector [static_cast<size_t> (shadowPrimitive.compactFaceCount)];

		if (!shadowPrimitive.compactFaceDotTestArray)
			shadowPrimitive.compactFaceDotTestArray = new bool [static_cast<size_t> (shadowPrimitive.compactFaceCount)];

		//-- update the vertexarray if animating
		if (m_primitiveType == PT_animating)
		{
			int i;
			for (i = 0; i < shadowPrimitive.compactVertexCount; ++i)
				shadowPrimitive.compactVertexArray [i] = (vi + shadowPrimitive.compactIndexArrayToIndexArrayMap [i]).getPosition ();
		}

		//-- update the shadow vertex buffer (once if static, always if animating)
		if ((m_primitiveType == PT_static && !shadowPrimitive.shadowVertexBuffer) || (m_primitiveType == PT_animating))
		{
			//-- copy vertex buffer into shadow vertex buffer
			if (!shadowPrimitive.shadowVertexBuffer)
			{
				VertexBufferFormat format;
				format.setPosition ();

				shadowPrimitive.shadowVertexBuffer = new SystemVertexBuffer (format, shadowPrimitive.compactVertexCount);
			}

			//-- copy compact vertex array
			VertexBufferWriteIterator sv = shadowPrimitive.shadowVertexBuffer->begin();
			int i;
			for (i = 0; i < shadowPrimitive.compactVertexCount; ++i)
			{
				sv.setPosition (shadowPrimitive.compactVertexArray [i]);
				++sv;
			}
		}

		if (!shadowPrimitive.shadowFrontIndexBuffer)
			shadowPrimitive.shadowFrontIndexBuffer = new SystemIndexBuffer (shadowPrimitive.compactIndexCount);

		if (!shadowPrimitive.shadowBackIndexBuffer)
			shadowPrimitive.shadowBackIndexBuffer = new SystemIndexBuffer (shadowPrimitive.compactIndexCount);

		//-- compute edge connectivity
		if (!shadowPrimitive.computedEdgeConnectivity)
		{
			EdgeMap open;
			int i;
			for (i = 0; i < shadowPrimitive.compactFaceCount; ++i)
			{
				//-- inverting the winding order will show streamers; may be useful to artists!
				const int i0 = shadowPrimitive.compactIndexArray [3 * i + 0];
				const int i1 = shadowPrimitive.compactIndexArray [3 * i + 1];
				const int i2 = shadowPrimitive.compactIndexArray [3 * i + 2];

#if 0
				DEBUG_WARNING (i0 == i1 || i1 == i2 || i2 == i0, ("zero-area triangle detected"));

				//-- do we have duplicate geometry?
				int j;
				for (j = 0; j < i; ++j)
				{
					const int j0 = shadowPrimitive.compactIndexArray [3 * j + 0];
					const int j1 = shadowPrimitive.compactIndexArray [3 * j + 1];
					const int j2 = shadowPrimitive.compactIndexArray [3 * j + 2];

					if ((j0 == i0 && j1 == i1 && j2 == i2) ||
						(j0 == i1 && j1 == i2 && j2 == i0) ||
						(j0 == i2 && j1 == i0 && j2 == i1))
						DEBUG_WARNING (true, ("duplicate geometry detected"));
				}
#endif

				//-- compute edge array (only needs to be done once)
				if (large)
				{
					int const corner [4] = { i0, i1, i2, i0 };
					for (int k = 0; k < 3; ++k)
					{
						int const at = findOpenEdge (open, corner [k], corner [k + 1], shadowPrimitive.compactEdgeCount);
						int rest = shadowPrimitive.compactEdgeCount - at;
						addEdge (shadowPrimitive.compactEdgeArray + at, rest, corner [k], corner [k + 1], i);
						shadowPrimitive.compactEdgeCount = at + rest;
					}
				}
				else
				{
					addEdge (shadowPrimitive.compactEdgeArray, shadowPrimitive.compactEdgeCount, i0, i1, i);
					addEdge (shadowPrimitive.compactEdgeArray, shadowPrimitive.compactEdgeCount, i1, i2, i);
					addEdge (shadowPrimitive.compactEdgeArray, shadowPrimitive.compactEdgeCount, i2, i0, i);
				}
			}

			shadowPrimitive.computedEdgeConnectivity = true;
		}

		//-- compute face normals
		{
			int i;
			for (i = 0; i < shadowPrimitive.compactFaceCount; ++i)
			{
				//-- inverting the winding order will show streamers; may be useful to artists!
				const int i0 = shadowPrimitive.compactIndexArray [3 * i + 0];
				const int i1 = shadowPrimitive.compactIndexArray [3 * i + 1];
				const int i2 = shadowPrimitive.compactIndexArray [3 * i + 2];

				const Vector& v0 = shadowPrimitive.compactVertexArray [i0];
				const Vector& v1 = shadowPrimitive.compactVertexArray [i1];
				const Vector& v2 = shadowPrimitive.compactVertexArray [i2];

				//-- compute normal (no need to normalize because we're only using it for backface culling)
				shadowPrimitive.compactFaceNormalArray [i] = (v0 - v2).cross (v1 - v0);
			}
		}
	}
}

//-------------------------------------------------------------------

void ShadowVolume::addPrimitive (const SystemVertexBuffer* const vertexBuffer, const StaticIndexBuffer* const indexBuffer)
{
	indexBuffer->lockReadOnly ();

		const VertexBufferReadIterator vertexBufferReadIterator = vertexBuffer->beginReadOnly ();
		const int numberOfVertices = vertexBuffer->getNumberOfVertices ();
		const Index* const indexArray = indexBuffer->beginReadOnly ();
		const int numberOfIndices = indexBuffer->getNumberOfIndices ();
		addPrimitive (vertexBufferReadIterator, numberOfVertices, indexArray, numberOfIndices);

	indexBuffer->unlock ();
}

//-------------------------------------------------------------------

void ShadowVolume::addPrimitive (const StaticVertexBuffer* const vertexBuffer, const StaticIndexBuffer* const indexBuffer)
{
	vertexBuffer->lockReadOnly ();
	indexBuffer->lockReadOnly ();

		const VertexBufferReadIterator vertexBufferReadIterator = vertexBuffer->beginReadOnly ();
		const int numberOfVertices = vertexBuffer->getNumberOfVertices ();
		const Index* const indexArray = indexBuffer->beginReadOnly ();
		const int numberOfIndices = indexBuffer->getNumberOfIndices ();
		addPrimitive (vertexBufferReadIterator, numberOfVertices, indexArray, numberOfIndices);

	indexBuffer->unlock ();
	vertexBuffer->unlock ();
}

//-------------------------------------------------------------------

void ShadowVolume::render(Object const * const object, const Appearance *const appearance) const
{
	NOT_NULL (object);
	NOT_NULL (appearance);

	//-- are shadows on?
	if (  !ms_enabled 
		|| !ms_renderShadowsThisFrame 
		||  m_shadowPrimitiveList->empty () 
		|| (  !ms_viewer 
		   && !ms_allowShadowSubmissions
			)
		)
		return;

	//-- see if anything related to us is in the world
	bool isInWorldCell = object->isInWorldCell ();
	if (object->isInWorld ())
		// object is in the world
		;
	else
	{
		//-- object is not in the world
		if (object->getRootParent ())
		{
			//-- object has a parent
			if (object->getRootParent ()->isInWorld ())
			{
				//-- object has a parent in the world
				isInWorldCell = object->getRootParent ()->isInWorldCell ();
			}
			else
			{
				//-- object does not have a parent (but may be contained)
				const ContainedByProperty* containedByProperty = object->getContainedByProperty ();

				if (containedByProperty)
				{
					const Object* const containedByObject = containedByProperty->getContainedBy ();

					if (containedByObject && containedByObject->isInWorld ())
					{
						isInWorldCell = containedByObject->isInWorldCell ();
					}
				}
				else
				{
					//-- object's parent is not in the world and is not contained by anything in the world

					//-- this changed because of component appearances
					isInWorldCell = true;
//					return;
				}
			}
		}
		else
		{
			//-- object does not have a parent
			return;
		}
	}
	
	//-- is the object too small?
	Camera const & camera = ShaderPrimitiveSorter::getCurrentCamera ();
	if (!ShadowManager::volumetricShouldRender (camera, appearance->getTransform_w().getPosition_p(), appearance->getSphere().getRadius()))
		return;

	//-- add the shadow
	NOT_NULL (ms_proxyLocalShaderPrimitiveList);

#ifdef _DEBUG
	ms_renderedShadowVolumeList.push_back (const_cast<ShadowVolume *> (this));
#endif

	//-- a numbered body of the world: its volume is drawn with those of the others
	if (!ms_viewer && m_primitiveType == PT_animating && ms_supportsTwoSidedStencil && freeOfOwnShadow ())
	{
		float const distance = std::max (0.01f, camera.getPosition_w ().magnitudeBetween (appearance->getTransform_w ().getPosition_p ()));
		float const pixels   = appearance->getSphere ().getRadius () * static_cast<float> (camera.getViewportHeight ()) / (distance * tan (camera.getVerticalFieldOfView () * 0.5f));
		Vector const look    = appearance->getTransform_w ().getPosition_p () - camera.getPosition_w ();
		Vector const & sun   = ms_directionToLight;
		bool const away      = isInWorldCell && sun.y < cms_markAwaySun && look.x * sun.x + look.z * sun.z > cms_markAway * sqrt ((look.x * look.x + look.z * look.z) * (sun.x * sun.x + sun.z * sun.z));
		int const mark       = numberBody (*appearance, pixels, away, isInWorldCell);
		if (mark)
		{
			static BodyVolumesTogether const together;
			bool first = true;
			for (int i = 1; i <= cms_marks; ++i)
				first = first && ms_bodyVolumes [i].empty ();
			if (first)
				ShaderPrimitiveSorter::add (together);

			BodyVolume const v = { this, object, appearance, isInWorldCell };
			ms_bodyVolumes [mark].push_back (v);
			return;
		}
	}

	if (ms_supportsTwoSidedStencil)
	{
		ProxyLocalShaderPrimitive* proxyLocalShaderPrimitive = NON_NULL (new ProxyLocalShaderPrimitive (*ms_shadowVolumeTwoSidedShader, *this, *object, *appearance, isInWorldCell, ProxyLocalShaderPrimitive::M_extrude));
		ms_proxyLocalShaderPrimitiveList->push_back (proxyLocalShaderPrimitive);
		ShaderPrimitiveSorter::add (*proxyLocalShaderPrimitive);

		NOT_NULL (m_localShaderPrimitiveRenderEdgesTwoSided);
		ShaderPrimitiveSorter::add (*m_localShaderPrimitiveRenderEdgesTwoSided);

		NOT_NULL (m_localShaderPrimitiveRenderFrontCapsTwoSided);
		ShaderPrimitiveSorter::add (*m_localShaderPrimitiveRenderFrontCapsTwoSided);

#if SHADOW_EXTRUDE_TO_POINT == 0
		if (m_localShaderPrimitiveRenderBackCapsTwoSided)
		{
			proxyLocalShaderPrimitive = NON_NULL (new ProxyLocalShaderPrimitive (*ms_shadowVolumeTwoSidedShader, *this, *object, *appearance, isInWorldCell, ProxyLocalShaderPrimitive::M_prepareFarCap));
			ms_proxyLocalShaderPrimitiveList->push_back (proxyLocalShaderPrimitive);
			ShaderPrimitiveSorter::add (*proxyLocalShaderPrimitive);

			NOT_NULL (m_localShaderPrimitiveRenderBackCapsTwoSided);
			ShaderPrimitiveSorter::add (*m_localShaderPrimitiveRenderBackCapsTwoSided);
		}
#endif
	}
	else
	{
		ProxyLocalShaderPrimitive* proxyLocalShaderPrimitive = NON_NULL (new ProxyLocalShaderPrimitive (*ms_shadowVolumeOneSidedIncrementShader, *this, *object, *appearance, isInWorldCell, ProxyLocalShaderPrimitive::M_extrude));
		ms_proxyLocalShaderPrimitiveList->push_back (proxyLocalShaderPrimitive);
		ShaderPrimitiveSorter::add (*proxyLocalShaderPrimitive);

		NOT_NULL (m_localShaderPrimitiveRenderEdgesOneSidedCullClockwise);
		ShaderPrimitiveSorter::add (*m_localShaderPrimitiveRenderEdgesOneSidedCullClockwise);

		NOT_NULL (m_localShaderPrimitiveRenderEdgesOneSidedCullCounterClockwise);
		ShaderPrimitiveSorter::add (*m_localShaderPrimitiveRenderEdgesOneSidedCullCounterClockwise);

		NOT_NULL (m_localShaderPrimitiveRenderFrontCapsOneSidedCullClockwise);
		ShaderPrimitiveSorter::add (*m_localShaderPrimitiveRenderFrontCapsOneSidedCullClockwise);

		NOT_NULL (m_localShaderPrimitiveRenderFrontCapsOneSidedCullCounterClockwise);
		ShaderPrimitiveSorter::add (*m_localShaderPrimitiveRenderFrontCapsOneSidedCullCounterClockwise);

#if SHADOW_EXTRUDE_TO_POINT == 0
		if (m_localShaderPrimitiveRenderBackCapsOneSidedCullClockwise)
		{
			proxyLocalShaderPrimitive = NON_NULL (new ProxyLocalShaderPrimitive (*ms_shadowVolumeOneSidedIncrementShader, *this, *object, *appearance, isInWorldCell, ProxyLocalShaderPrimitive::M_prepareFarCap));
			ms_proxyLocalShaderPrimitiveList->push_back (proxyLocalShaderPrimitive);
			ShaderPrimitiveSorter::add (*proxyLocalShaderPrimitive);

			NOT_NULL (m_localShaderPrimitiveRenderBackCapsOneSidedCullClockwise);
			ShaderPrimitiveSorter::add (*m_localShaderPrimitiveRenderBackCapsOneSidedCullClockwise);

			NOT_NULL (m_localShaderPrimitiveRenderBackCapsOneSidedCullCounterClockwise);
			ShaderPrimitiveSorter::add (*m_localShaderPrimitiveRenderBackCapsOneSidedCullCounterClockwise);
		}
#endif
	}
}

//===================================================================
// PRIVATE ShadowVolume
//===================================================================

void ShadowVolume::extrudeShadowVolume (const Vector& directionToLight_o) const
{
	PROFILER_AUTO_BLOCK_DEFINE("ShadowVolume::extrudeShadowVolume");

	//-- setup CrashReportInformation string.
	IGNORE_RETURN (snprintf (ms_crashReportInfo, sizeof (ms_crashReportInfo) - 1, "ShadowVolume: %s\n", m_debugName));
	ms_crashReportInfo[sizeof (ms_crashReportInfo) - 1] = '\0';

	ms_numberOfShadowEdgePrimitives = 0;

	uint i;
	for (i = 0; i < m_shadowPrimitiveList->size (); ++i)
	{
		ShadowPrimitive& shadowPrimitive = *(*m_shadowPrimitiveList) [i];
		if (shadowPrimitive.isEmpty ())
			continue;

		//-- update the face normal array
		{
			int j;
			for (j = 0; j < shadowPrimitive.compactFaceCount; ++j)
				shadowPrimitive.compactFaceDotTestArray [j] = shadowPrimitive.compactFaceNormalArray [j].dot (directionToLight_o) >= 0.f;
		}

		//-- update the caps
		{
			Index* sfi = shadowPrimitive.shadowFrontIndexBuffer->begin ();
			Index* sbi = shadowPrimitive.shadowBackIndexBuffer->begin ();
			shadowPrimitive.shadowFrontIndexCount = 0;
			shadowPrimitive.shadowBackIndexCount = 0;

			int j;
			for (j = 0; j < shadowPrimitive.compactFaceCount; ++j)
			{
				if (shadowPrimitive.compactFaceDotTestArray [j])
				{
					*sfi++ = shadowPrimitive.compactIndexArray [j * 3 + 0];
					*sfi++ = shadowPrimitive.compactIndexArray [j * 3 + 1];
					*sfi++ = shadowPrimitive.compactIndexArray [j * 3 + 2];

					shadowPrimitive.shadowFrontIndexCount += 3;
				}
				else
				{
					*sbi++ = shadowPrimitive.compactIndexArray [j * 3 + 0];
					*sbi++ = shadowPrimitive.compactIndexArray [j * 3 + 1];
					*sbi++ = shadowPrimitive.compactIndexArray [j * 3 + 2];

					shadowPrimitive.shadowBackIndexCount += 3;
				}
			}
		}

		{
			if (ms_numberOfShadowEdgePrimitives >= ms_shadowEdgePrimitiveList.size ())
			{
				VertexBufferFormat format;
				format.setPosition ();

				ShadowEdgePrimitive newShadowEdgePrimitive;
				newShadowEdgePrimitive.shadowEdgeVertexBuffer = new SystemVertexBuffer (format, ms_maximumVertexBufferSize);
				newShadowEdgePrimitive.shadowEdgeIndexBuffer = new SystemIndexBuffer ((ms_maximumVertexBufferSize / 4) * 6);
				ms_shadowEdgePrimitiveList.push_back (newShadowEdgePrimitive);
			}

			// A pointer, not a reference: assigning to a reference overwrote the full batch with the next one.
			ShadowEdgePrimitive * shadowEdgePrimitive = &ms_shadowEdgePrimitiveList [ms_numberOfShadowEdgePrimitives++];

			VertexBufferWriteIterator sv = shadowEdgePrimitive->shadowEdgeVertexBuffer->begin ();
			shadowEdgePrimitive->shadowEdgeVertexCount = 0;

			Index* si = shadowEdgePrimitive->shadowEdgeIndexBuffer->begin ();
			shadowEdgePrimitive->shadowEdgeIndexCount = 0;

			Vector v0;
			Vector v1;
			Vector v2;
			Vector v3;

			const Vector infinity = directionToLight_o * ms_shadowVolumeExtrudeDistance;

			int numberOfShadowVolumeQuads = 0;

			int j;
			for (j = 0; j < shadowPrimitive.compactEdgeCount; ++j)
			{
				const Edge& edge = shadowPrimitive.compactEdgeArray [j];

#ifdef _DEBUG
				if (!ms_showExtrudedEdges && ms_showNonManifoldEdges && edge.isNonManifold)
				{
					v0 = shadowPrimitive.compactVertexArray [edge.v0];
					v1 = shadowPrimitive.compactVertexArray [edge.v1];
					ShaderPrimitiveSorter::getCurrentCamera ().addDebugPrimitive (new Line3dDebugPrimitive (Line3dDebugPrimitive::S_none, Transform::identity, v0, v1, PackedArgb::solidWhite));
				}

//				if (edge.isNonManifold)
//					continue;
#endif

				if ((edge.numberOfFaces == 1 && shadowPrimitive.compactFaceDotTestArray [edge.face [0]]) ||
					(edge.numberOfFaces == 2 && shadowPrimitive.compactFaceDotTestArray [edge.face [0]] != shadowPrimitive.compactFaceDotTestArray [edge.face [1]]))
				{
					//-- check to see if the vertices are in the same order
					bool invert = false;

					if (edge.numberOfFaces == 2)
					{
						//-- which face was culled?
						const int unculledFace = shadowPrimitive.compactFaceDotTestArray [edge.face [0]] ? edge.face [0] : edge.face [1];

						if (closedOutlines ())
							invert = unculledFace == edge.face [1]; // the second face runs from v1 to v0

						int k;
						for (k = 0; k < 3 && !closedOutlines (); ++k)
						{
							int start    = k;
							int backward = (k + 2) % 3;

							//-- find v0
							if (shadowPrimitive.compactIndexArray [unculledFace * 3 + start] == edge.v0)
							{
								//-- check order to see if we need to invert the bindings
								if (shadowPrimitive.compactIndexArray [unculledFace * 3 + backward] == edge.v1)
									invert = true;

								break;
							}
						}
					}

					//-- start with the edge
					v0 = shadowPrimitive.compactVertexArray [edge.v0];
					v1 = shadowPrimitive.compactVertexArray [edge.v1];


					//-- instead of extending to infinity, should we clip against frustum?
#if SHADOW_EXTRUDE_TO_POINT
					v2 = -infinity;
					v3 = -infinity;
#else
					v2 = v0 - infinity;
					v3 = v1 - infinity;
#endif

#ifdef _DEBUG
					if ((!ms_showNonManifoldEdges && ms_showExtrudedEdges) || (ms_showExtrudedEdges && ms_showNonManifoldEdges && edge.isNonManifold))
					{
						ShaderPrimitiveSorter::getCurrentCamera ().addDebugPrimitive (new Line3dDebugPrimitive (Line3dDebugPrimitive::S_none, Transform::identity, v0, v1, PackedArgb::solidWhite));
//						ShaderPrimitiveSorter::getCurrentCamera ().addDebugPrimitive (new Line3dDebugPrimitive (Line3dDebugPrimitive::S_none, Transform::identity, v1, v2, PackedArgb::solidWhite));
//						ShaderPrimitiveSorter::getCurrentCamera ().addDebugPrimitive (new Line3dDebugPrimitive (Line3dDebugPrimitive::S_none, Transform::identity, v2, v3, PackedArgb::solidWhite));
//						ShaderPrimitiveSorter::getCurrentCamera ().addDebugPrimitive (new Line3dDebugPrimitive (Line3dDebugPrimitive::S_none, Transform::identity, v3, v0, PackedArgb::solidWhite));
					}
#endif

					//-- figure out which ShadowEdgePrimitive we're on
					if (shadowEdgePrimitive->shadowEdgeVertexCount >= batchLimit ())
					{
						if (ms_numberOfShadowEdgePrimitives >= ms_shadowEdgePrimitiveList.size ())
						{
							VertexBufferFormat format;
							format.setPosition ();

							ShadowEdgePrimitive newShadowEdgePrimitive;
							newShadowEdgePrimitive.shadowEdgeVertexBuffer = new SystemVertexBuffer (format, ms_maximumVertexBufferSize);
							newShadowEdgePrimitive.shadowEdgeIndexBuffer = new SystemIndexBuffer ((ms_maximumVertexBufferSize / 4) * 6);
							ms_shadowEdgePrimitiveList.push_back (newShadowEdgePrimitive);
						}

						shadowEdgePrimitive = &ms_shadowEdgePrimitiveList [ms_numberOfShadowEdgePrimitives++];

						sv = shadowEdgePrimitive->shadowEdgeVertexBuffer->begin ();
						shadowEdgePrimitive->shadowEdgeVertexCount = 0;

						si = shadowEdgePrimitive->shadowEdgeIndexBuffer->begin ();
						shadowEdgePrimitive->shadowEdgeIndexCount = 0;

						numberOfShadowVolumeQuads = 0; // the indices count from the start of this batch
					}

					//-- add two triangles to the shadow vertex list
					sv.setPosition (v0);
					++sv;
					sv.setPosition (v1);
					++sv;
					sv.setPosition (v2);
					++sv;

#if SHADOW_EXTRUDE_TO_POINT == 0
					sv.setPosition (v3);
					++sv;
#endif

					if (invert)
					{
#if SHADOW_EXTRUDE_TO_POINT
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 3 + 0);
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 3 + 1);
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 3 + 2);
#else
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 4 + 0);
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 4 + 1);
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 4 + 2);
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 4 + 1);
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 4 + 3);
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 4 + 2);
#endif
					}
					else
					{
#if SHADOW_EXTRUDE_TO_POINT
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 3 + 0);
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 3 + 2);
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 3 + 1);
#else
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 4 + 0);
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 4 + 2);
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 4 + 1);
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 4 + 1);
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 4 + 2);
						(*si++) = static_cast<Index> (numberOfShadowVolumeQuads * 4 + 3);
#endif
					}

					++numberOfShadowVolumeQuads;

#if SHADOW_EXTRUDE_TO_POINT
					shadowEdgePrimitive->shadowEdgeVertexCount += 3;
					shadowEdgePrimitive->shadowEdgeIndexCount += 3;
#else
					shadowEdgePrimitive->shadowEdgeVertexCount += 4;
					shadowEdgePrimitive->shadowEdgeIndexCount += 6;
#endif
				}
			}
		}
	}
}

//-------------------------------------------------------------------

void ShadowVolume::renderShadowVolumeEdges () const
{
	PROFILER_AUTO_BLOCK_DEFINE("ShadowVolume::renderShadowVolumeEdges");

	for (uint i = 0; i < ms_numberOfShadowEdgePrimitives; ++i)
	{
		const ShadowEdgePrimitive&      shadowEdgePrimitive    = ms_shadowEdgePrimitiveList [i];
		const SystemVertexBuffer* const shadowEdgeVertexBuffer = shadowEdgePrimitive.shadowEdgeVertexBuffer;
		int                             shadowEdgeVertexCount  = shadowEdgePrimitive.shadowEdgeVertexCount;
		const SystemIndexBuffer* const  shadowEdgeIndexBuffer  = shadowEdgePrimitive.shadowEdgeIndexBuffer;
		int                             shadowEdgeIndexCount   = shadowEdgePrimitive.shadowEdgeIndexCount;

		if (shadowEdgeVertexCount)
		{
			DEBUG_FATAL (shadowEdgeIndexCount == 0, ("has shadow vertices but no shadow indices"));

			setVertexBuffer (shadowEdgeVertexBuffer, shadowEdgeVertexCount);
			setIndexBuffer (shadowEdgeIndexBuffer, shadowEdgeIndexCount);
			Graphics::drawIndexedTriangleList (0, 0, shadowEdgeVertexCount, 0, shadowEdgeIndexCount / 3);
		}
	}
}

//-------------------------------------------------------------------

void ShadowVolume::renderShadowVolumeCaps (const ShadowVolume::CapMode capMode) const
{
	PROFILER_AUTO_BLOCK_DEFINE("ShadowVolume::renderShadowVolumeCaps");

	switch (capMode)
	{
	case CM_front:
		{
			uint i;
			for (i = 0; i < m_shadowPrimitiveList->size (); ++i)
			{
				const ShadowPrimitive& shadowPrimitive = *(*m_shadowPrimitiveList) [i];

				if (shadowPrimitive.shadowFrontIndexCount)
				{
					setVertexBuffer (shadowPrimitive.shadowVertexBuffer, shadowPrimitive.shadowVertexBuffer->getNumberOfVertices ());
					setIndexBuffer (shadowPrimitive.shadowFrontIndexBuffer, shadowPrimitive.shadowFrontIndexCount);
					Graphics::drawIndexedTriangleList (0, 0, shadowPrimitive.shadowVertexBuffer->getNumberOfVertices (), 0, shadowPrimitive.shadowFrontIndexCount / 3);
				}
			}
		}
		break;

	case CM_back:
		{
			uint i;
			for (i = 0; i < m_shadowPrimitiveList->size (); ++i)
			{
				const ShadowPrimitive& shadowPrimitive = *(*m_shadowPrimitiveList) [i];

				if (shadowPrimitive.shadowBackIndexCount)
				{
					setVertexBuffer (shadowPrimitive.shadowVertexBuffer, shadowPrimitive.shadowVertexBuffer->getNumberOfVertices ());
					setIndexBuffer (shadowPrimitive.shadowBackIndexBuffer, shadowPrimitive.shadowBackIndexCount);
					Graphics::drawIndexedTriangleList (0, 0, shadowPrimitive.shadowVertexBuffer->getNumberOfVertices (), 0, shadowPrimitive.shadowBackIndexCount / 3);
				}
			}
		}
		break;
	}
}

//===================================================================

