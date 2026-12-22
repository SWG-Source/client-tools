//======================================================================
//
// SwgCuiAuctionList.cpp
// copyright (c) 2002 Sony Online Entertainment
//
//======================================================================

#include "swgClientUserInterface/FirstSwgclientUserInterface.h"
#include "swgClientUserInterface/SwgCuiAuctionList.h"

#include "swgClientUserInterface/SwgCuiAuctionPaneTypes.h"
#include "clientUserInterface/CuiStringIdsAuction.h"
#include "clientUserInterface/CuiAuctionManager.h"
#include "clientGame/AuctionManagerClient.h"
#include "clientGame/Game.h"
#include "sharedObject/CachedNetworkId.h"

//======================================================================

SwgCuiAuctionList::SwgCuiAuctionList (UIPage & page) :
SwgCuiAuctionListBase ("SwgCuiAuctionList", page),
m_marketObjectId      (),
m_carriedBazaar       (false)
{
	setState (MS_closeable);
	setState (MS_closeDeactivates);
}

//----------------------------------------------------------------------

void SwgCuiAuctionList::performActivate ()
{
	AuctionManagerClient::setIsAtCommodityMarket (true);

	//----------------------------------------------------------------------
	//-- setup the tabs

	static const int s_numTabs = 5;
	static const TabInfo s_tabInfo [s_numTabs] =
	{
		TabInfo ("SwgCuiAuctionListPaneAll",       SwgCuiAuctionPaneTypes::T_all,       "pageAll",          CuiStringIdsAuction::list_tab_all),
		TabInfo ("SwgCuiAuctionListPaneMyBids",    SwgCuiAuctionPaneTypes::T_myBids,    "pageMyBids",       CuiStringIdsAuction::list_tab_bids),
		TabInfo ("SwgCuiAuctionListPaneMySales",   SwgCuiAuctionPaneTypes::T_mySales,   "pageMySales",      CuiStringIdsAuction::list_tab_sales),
		TabInfo ("SwgCuiAuctionListPaneAvailable", SwgCuiAuctionPaneTypes::T_available, "pageAvailable",    CuiStringIdsAuction::list_tab_available),
		TabInfo ("SwgCuiAuctionListPaneLocation",  SwgCuiAuctionPaneTypes::T_location,  "pageVendorSLocation",     CuiStringIdsAuction::list_tab_location, true)
	};

	const CachedNetworkId & marketObjectId = AuctionManagerClient::getMarketObjectId ();

	bool const carried = CuiAuctionManager::isBrowsingCarriedBazaar ();
	if (marketObjectId != m_marketObjectId || carried != m_carriedBazaar || Game::getSinglePlayer())
	{
		// Only All Auctions is available on a carried terminal.
		setTabs (s_tabInfo, carried ? 1 : s_numTabs);
		m_carriedBazaar = carried;
	}

	m_marketObjectId = marketObjectId;

	SwgCuiAuctionListBase::performActivate ();
}

//----------------------------------------------------------------------

void SwgCuiAuctionList::performDeactivate ()
{
	SwgCuiAuctionListBase::performDeactivate ();
}

//======================================================================
