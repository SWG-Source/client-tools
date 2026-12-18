//======================================================================
//
// AuctionManager.cpp
// copyright (c) 2003 Sony Online Entertainment
//
//======================================================================

#include "sharedGame/FirstSharedGame.h"
#include "sharedGame/AuctionManager.h"

#include "sharedFoundation/NetworkId.h"
#include <cstdlib>

//======================================================================

bool AuctionManager::separateLocation          (const std::string & location, std::string & planet, std::string & region, std::string & name, NetworkId & id, int & x, int & z)
{
	std::string first;
	std::string vectorString;

	const size_t hashPos = location.rfind ('#');
	if (hashPos != std::string::npos)
	{
		first        = location.substr (0, hashPos);
		vectorString = location.substr (hashPos + 1);
	}

	// A saved terminal name can contain periods. The network ID follows the last one.
	const size_t planetEnd = first.find ('.');
	const size_t regionEnd = planetEnd == std::string::npos ? std::string::npos : first.find ('.', planetEnd + 1);
	const size_t nameEnd = first.rfind ('.');
	if (planetEnd == 0 || regionEnd == std::string::npos || regionEnd == planetEnd + 1 ||
		nameEnd <= regionEnd + 1 || nameEnd + 1 == first.size ())
	{
		WARNING (true, ("AuctionManagerClient invalid location [%s]", location.c_str ()));
		return false;
	}

	planet = first.substr (0, planetEnd);
	region = first.substr (planetEnd + 1, regionEnd - planetEnd - 1);
	name   = first.substr (regionEnd + 1, nameEnd - regionEnd - 1);
	id = NetworkId (first.substr (nameEnd + 1));

	x = 0;
	z = 0;
	
	if (!vectorString.empty ())
	{
		const size_t commaPos = vectorString.rfind (',');
		if (commaPos != std::string::npos)
		{
			x = atoi (vectorString.c_str ());
			z = atoi (vectorString.c_str () + commaPos + 1);
		}
	}

	return true;
}

//----------------------------------------------------------------------

bool AuctionManager::separateLocation          (const std::string & location, std::string & planet, std::string & region, std::string & name)
{
	NetworkId id;
	int x = 0;
	int z = 0;
	return separateLocation (location, planet, region, name, id, x, z);
}

//======================================================================
