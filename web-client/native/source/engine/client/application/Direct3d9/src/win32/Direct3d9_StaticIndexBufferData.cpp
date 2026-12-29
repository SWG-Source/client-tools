// ======================================================================
//
// Direct3d9_StaticIndexBufferData.cpp
//
// copyright (c) 2001 Sony Online Entertainment
//
// ======================================================================

#include "FirstDirect3d9.h"
#include "Direct3d9_StaticIndexBufferData.h"

#include "Direct3d9.h"
#include "Direct3d9_Metrics.h"
#include "sharedFoundation/MemoryBlockManager.h"

// ======================================================================

MemoryBlockManager *  Direct3d9_StaticIndexBufferData::ms_memoryBlockManager;

// ======================================================================

void Direct3d9_StaticIndexBufferData::install()
{
	ms_memoryBlockManager = new MemoryBlockManager("Direct3d9_StaticIndexBufferData", true, sizeof(Direct3d9_StaticIndexBufferData), 0, 0, 0);
}

// ----------------------------------------------------------------------

void Direct3d9_StaticIndexBufferData::remove()
{
	delete ms_memoryBlockManager;
	ms_memoryBlockManager = NULL;
}

// ----------------------------------------------------------------------

void *Direct3d9_StaticIndexBufferData::operator new(size_t size)
{
	UNREF(size);
	NOT_NULL(ms_memoryBlockManager);
	DEBUG_FATAL(size != sizeof (Direct3d9_StaticIndexBufferData), ("bad size"));
	DEBUG_FATAL(size != static_cast<size_t> (ms_memoryBlockManager->getElementSize()), ("installed with bad size"));
	return ms_memoryBlockManager->allocate();
}

// ----------------------------------------------------------------------

void Direct3d9_StaticIndexBufferData::operator delete(void *memory)
{
	NOT_NULL(ms_memoryBlockManager);
	ms_memoryBlockManager->free(memory);
}

// ======================================================================

Direct3d9_StaticIndexBufferData::Direct3d9_StaticIndexBufferData(const StaticIndexBuffer &indexBuffer)
:
	m_indexBuffer(indexBuffer),
	m_d3dIndexBuffer(NULL),
	m_stagingIndexBuffer(NULL),
	m_stagingLockedData(NULL),
	m_byteSize(static_cast<UINT>(indexBuffer.getNumberOfIndices() * sizeof(Index))),
	m_lockedReadOnly(false)
#ifdef _DEBUG
	,
	m_lastUsedFrameNumber(0),
	m_memorySize(indexBuffer.getNumberOfIndices() * sizeof(Index))
#endif
{
	IDirect3DDevice9 *device = Direct3d9::getDevice();
	if (Direct3d9::isEx())
	{
		HRESULT hresult = device->CreateIndexBuffer(m_byteSize, D3DUSAGE_WRITEONLY, D3DFMT_INDEX16, D3DPOOL_DEFAULT, &m_d3dIndexBuffer, NULL);
		FATAL_DX_HR("Could not create IB %s", hresult);
		hresult = device->CreateIndexBuffer(m_byteSize, 0, D3DFMT_INDEX16, D3DPOOL_SYSTEMMEM, &m_stagingIndexBuffer, NULL);
		FATAL_DX_HR("Could not create staging IB %s", hresult);
	}
	else
	{
		const HRESULT hresult = device->CreateIndexBuffer(m_byteSize, 0, D3DFMT_INDEX16, D3DPOOL_MANAGED, &m_d3dIndexBuffer, NULL);
		FATAL_DX_HR("Could not create IB %s", hresult);
	}

#ifdef _DEBUG
	Direct3d9_Metrics::indexBufferMemoryTotal += m_memorySize;
	Direct3d9_Metrics::indexBufferMemoryCreated += m_memorySize;
#endif
}

// ----------------------------------------------------------------------

Direct3d9_StaticIndexBufferData::~Direct3d9_StaticIndexBufferData()
{
#ifdef _DEBUG
	Direct3d9_Metrics::indexBufferMemoryTotal -= m_memorySize;
	Direct3d9_Metrics::indexBufferMemoryDestroyed += m_memorySize;
#endif

	if (m_stagingIndexBuffer)
	{
		IGNORE_RETURN(m_stagingIndexBuffer->Release());
		m_stagingIndexBuffer = NULL;
	}
	IGNORE_RETURN(m_d3dIndexBuffer->Release());
}

// ----------------------------------------------------------------------

Index *Direct3d9_StaticIndexBufferData::lock(bool readOnly)
{
#ifdef _DEBUG
	if (!readOnly)
		Direct3d9_Metrics::indexBufferMemoryModified += m_memorySize;
#endif

	void *data = NULL;
	if (m_stagingIndexBuffer)
	{
		m_lockedReadOnly = readOnly;
		const HRESULT hresult = m_stagingIndexBuffer->Lock(0, m_byteSize, &data, readOnly ? D3DLOCK_READONLY : 0);
		FATAL_DX_HR("Could not lock static staging IB %s", hresult);
		NOT_NULL(data);
		m_stagingLockedData = data;
		return reinterpret_cast<Index *>(data);
	}

	const HRESULT hresult = m_d3dIndexBuffer->Lock(0, m_byteSize, &data, readOnly ? D3DLOCK_READONLY : 0);
	FATAL_DX_HR("Could not lock static IB %s", hresult);
	NOT_NULL(data);
	return reinterpret_cast<Index *>(data);
}

// ----------------------------------------------------------------------

void Direct3d9_StaticIndexBufferData::unlock()
{
	if (m_stagingIndexBuffer)
	{
		if (!m_lockedReadOnly && m_stagingLockedData && m_byteSize > 0)
		{
			void *gpuData = NULL;
			const HRESULT lockHr = m_d3dIndexBuffer->Lock(0, m_byteSize, &gpuData, 0);
			FATAL_DX_HR("Could not lock static default IB %s", lockHr);
			NOT_NULL(gpuData);
			memcpy(gpuData, m_stagingLockedData, m_byteSize);
			const HRESULT unlockHr = m_d3dIndexBuffer->Unlock();
			FATAL_DX_HR("Could not unlock static default IB %s", unlockHr);
		}

		m_stagingLockedData = NULL;
		const HRESULT hresult = m_stagingIndexBuffer->Unlock();
		FATAL_DX_HR("Could not unlock static staging IB %s", hresult);
		return;
	}

	const HRESULT hresult = m_d3dIndexBuffer->Unlock();
	FATAL_DX_HR("Could not unlock IB %s", hresult);
}

// ----------------------------------------------------------------------

#ifdef _DEBUG

bool Direct3d9_StaticIndexBufferData::firstTimeUsedThisFrame() const
{
	if (m_lastUsedFrameNumber == Direct3d9::getFrameNumber())
		return false;

	m_lastUsedFrameNumber = Direct3d9::getFrameNumber();
	return true;
}

#endif

// ----------------------------------------------------------------------

#ifdef _DEBUG

int Direct3d9_StaticIndexBufferData::getMemorySize() const
{
	return m_memorySize;
}

#endif
// ======================================================================
