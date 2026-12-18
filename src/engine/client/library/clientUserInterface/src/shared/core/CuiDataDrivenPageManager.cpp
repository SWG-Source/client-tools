// ======================================================================
//
// CuiDataDrivenPageManager.cpp
// copyright (c) 2001 Sony Online Entertainment
//
// ======================================================================

#include "clientUserInterface/FirstClientUserInterface.h"
#include "clientUserInterface/CuiDataDrivenPageManager.h"

#include "sharedMessageDispatch/Emitter.h"
#include "sharedMessageDispatch/Message.h"
#include "sharedMessageDispatch/Receiver.h"
#include "sharedNetworkMessages/ServerUserInterfaceMessages.h"
#include "sharedNetworkMessages/SuiCreatePageMessage.h"
#include "sharedNetworkMessages/SuiUpdatePageMessage.h"

#include "clientGame/Game.h"
#include "clientGame/GameNetwork.h"
#include "clientUserInterface/CuiDataDrivenPage.h"
#include "clientUserInterface/CuiDataDrivenPageCountdownTimer.h"
#include "clientUserInterface/CuiMediator.h"
#include "clientUserInterface/CuiWorkspace.h"

#include "UIBaseObject.h"
#include "UIData.h"
#include "UIDataSource.h"
#include "UIManager.h"
#include "UiPage.h"
#include "Unicode.h"
#include "UnicodeUtils.h"

#include <map>
#include <vector>

//-----------------------------------------------------------------

namespace CuiDataDrivenPageManagerNamespace
{
	bool s_installed = false;

	//NOTE: We need a seperate class to handle the Receiver, since it's non-static and 
	//      our manager has to be static to fit with the other CuiManagers (i.e. be installed from within a static function)
	class Listener : public MessageDispatch::Receiver
	{
	public:

		Listener()
		:  MessageDispatch::Receiver()
		{
			connectToMessage (SuiCreatePageMessage::MessageType);
			connectToMessage ("SuiForceClosePage");
			connectToMessage (SuiUpdatePageMessage::MessageType);
			connectToMessage(Game::Messages::SCENE_CHANGED);
		}

		//----------------------------------------------------------------------

		void receiveMessage(const MessageDispatch::Emitter & source, const MessageDispatch::MessageBase & message)
		{
			UNREF(source);
			if (message.isType (SuiCreatePageMessage::MessageType))
			{
				Archive::ReadIterator ri = dynamic_cast<const GameNetworkMessage *>(&message)->getByteStream().begin();
				SuiCreatePageMessage scp(ri);
				CuiDataDrivenPageManager::receiveCreatePageMessage(scp);
			}
			else if (message.isType ("SuiForceClosePage"))
			{
				Archive::ReadIterator ri = dynamic_cast<const GameNetworkMessage &>(message).getByteStream().begin();
				SuiForceClosePage sfcp(ri);
				CuiDataDrivenPageManager::receiveForceCloseMessage(sfcp);
			}
			else if (message.isType (SuiUpdatePageMessage::MessageType))
			{
				Archive::ReadIterator ri = dynamic_cast<const GameNetworkMessage &>(message).getByteStream().begin();
				SuiUpdatePageMessage sup(ri);				
				CuiDataDrivenPageManager::receiveUpdatePageMessage(sup);
			}
			else if(message.isType(Game::Messages::SCENE_CHANGED))
			{
				CuiDataDrivenPageManager::handleSceneChange();
			}
		}
	};

	Listener * s_listener = 0;

	const std::string sc_titleLocation = "bg.caption.lblTitle";
	bool s_preservingChatInput = false;

	// A fishing tick closes the old list and opens its replacement. Either
	// operation can toggle the pointer and synchronously cancel chat input.
	class FishingChatFocus
	{
	public:
		explicit FishingChatFocus(CuiDataDrivenPage & page)
		: m_previous(s_preservingChatInput), m_chat(0), m_input(0)
		{
			s_preservingChatInput = false;
			if (!page.getPage().IsName("listBox") || page.getMediatorDebugName() != "@fishing:sui_title")
				return;

			CuiWorkspace * const workspace = page.getContainingWorkspace();
			UIWidget * const input = UIManager::gUIManager().GetFocusedLeafWidget();
			if (!workspace || !input || !input->IsA(TUITextbox) || !input->IsName("input"))
				return;

			// Both chat layouts mark their input with this CuiIoWin property.
			static const UILowerString noArrow("CuiIoWinNoArrow");
			bool chatInput = false;
			if (!input->GetPropertyBoolean(noArrow, chatInput) || !chatInput)
				return;

			for (UIWidget * parent = input->GetParentWidget(); parent; parent = parent->GetParentWidget())
			{
				UIPage * const container = dynamic_cast<UIPage *>(parent);
				if (container)
					m_chat = workspace->findMediatorByPage(*container);
				if (m_chat)
				{
					m_chat->fetch();
					m_input = input;
					s_preservingChatInput = true;
					break;
				}
			}
		}

		~FishingChatFocus()
		{
			if (m_chat)
			{
				// The workspace disables sticky windows when the last
				// pointer request ends, including during a server refresh.
				if (m_chat->isActive())
				{
					if (!m_chat->isEnabled())
						m_chat->setEnabled(true);
					m_input->SetFocus();
				}
				m_chat->release();
			}
			s_preservingChatInput = m_previous;
		}

	private:
		FishingChatFocus(FishingChatFocus const &);
		FishingChatFocus & operator=(FishingChatFocus const &);

		bool const m_previous;
		CuiMediator * m_chat;
		UIWidget * m_input;
	};
}

using namespace CuiDataDrivenPageManagerNamespace;

//-----------------------------------------------------------------

bool CuiDataDrivenPageManager::ms_installed;
std::map<int, CuiDataDrivenPage*>CuiDataDrivenPageManager::ms_pages;

//-----------------------------------------------------------------

bool CuiDataDrivenPageManager::isPreservingChatInput()
{
	return s_preservingChatInput;
}

//-----------------------------------------------------------------

void CuiDataDrivenPageManager::install()
{
	DEBUG_FATAL (ms_installed, ("already installed\n"));
	s_listener = new Listener;
	ms_installed = true;
}

//-----------------------------------------------------------------

void CuiDataDrivenPageManager::remove()
{
	DEBUG_FATAL (!ms_installed, ("not installed\n"));
	delete s_listener;
	s_listener   = 0;
	ms_installed = false;
	for (PageMap::iterator it = ms_pages.begin(); it != ms_pages.end(); ++it)
		(*it).second->release ();
}

//-----------------------------------------------------------------

/**
 *  Given a UI page and a number of commands to run, build a new UI page and display it
 */
void CuiDataDrivenPageManager::createPage (SuiPageData const &pageData)										   
{
	std::string const & pageName = pageData.getPageName();
	int const clientPageId = pageData.getPageId();

	//get the template
	UIPage const * const prototype = NON_NULL (safe_cast<UIPage const *>(UIManager::gUIManager().GetObjectFromPath(pageName.c_str(), TUIPage)));

	if(!prototype)
	{
		WARNING (true, ("Bad DataDriven page name <%s> given", pageName.c_str()));
		return;
	}

	//copy the "template" into the page that we'll use
	UIPage* const newPage = dynamic_cast<UIPage*>(NON_NULL(prototype->DuplicateObject()));
	DEBUG_FATAL(!newPage, ("Couldn't find base page in CuiDataDrivenPageManager::createPage"));
	NOT_NULL(newPage);

	//create the mediator for the page
	CuiDataDrivenPage * mediator = NULL;

	if (_stricmp(pageName.c_str(), "Script.CountdownTimerBar") == 0)
		mediator = new CuiDataDrivenPageCountdownTimer(std::string(), *newPage, clientPageId);
	else
		mediator = new CuiDataDrivenPage(std::string(), *newPage, clientPageId);
	
	mediator->processPageData(pageData);

	ms_pages[clientPageId] = mediator;
	mediator->fetch ();

	//add the page to the game  workspace (like a HUD)

	CuiWorkspace * const workspace = CuiWorkspace::getGameWorkspace();
	if (workspace)
	{
		workspace->addMediator(*mediator);
		FishingChatFocus const focus(*mediator);
		// Keep activation's page and WidgetToFocus requests local to the
		// list. Restore mouse interaction without queuing a workspace raise.
		bool const getsInput = newPage->GetsInput();
		if (isPreservingChatInput())
			newPage->SetGetsInput(false);
		mediator->activate();
		mediator->setEnabled (true);
		if (isPreservingChatInput())
			newPage->SetGetsInput(getsInput);
		else
			workspace->focusMediator (*mediator, true);
	}

	newPage->Link();
}

//-----------------------------------------------------------------

void CuiDataDrivenPageManager::closePage(int pageId)
{
	PageMap::iterator const i = ms_pages.find(pageId);
	if(i != ms_pages.end())
		removePage(i->second, false);
	else
		DEBUG_WARNING(true, ("Couldn't call closePage on pageId:%d", pageId));
}

//-----------------------------------------------------------------

void CuiDataDrivenPageManager::removePage(CuiDataDrivenPage* page, bool alreadyClosing)
{
	if (ms_pages.find(page->getClientPageId()) == ms_pages.end())
	{
		DEBUG_WARNING(true, ("Bad page* sent to CuiDataDrivenPageManager::removePage"));
		return;
	}

	IGNORE_RETURN(ms_pages.erase(page->getClientPageId()));

	if(!alreadyClosing)
	{
		FishingChatFocus const focus(*page);
		page->closeThroughWorkspace();
	}
	page->release();
}

//-----------------------------------------------------------------

void CuiDataDrivenPageManager::handleSceneChange()
{
	PageMap::iterator i;
	while(!ms_pages.empty())
	{
		i = ms_pages.begin();
		closePage(i->first);
	}
}

//-----------------------------------------------------------------

void CuiDataDrivenPageManager::receiveCreatePageMessage      (SuiCreatePageMessage const &createPageMessage)
{
	createPage(createPageMessage.getPageData());
}

//-----------------------------------------------------------------

void CuiDataDrivenPageManager::receiveForceCloseMessage      (SuiForceClosePage const &forceClosePageMessage)
{	
	int const clientPageId = forceClosePageMessage.getClientPageId();
	CuiDataDrivenPageManager::closePage(clientPageId);
}

//-----------------------------------------------------------------

void CuiDataDrivenPageManager::receiveUpdatePageMessage      (SuiUpdatePageMessage const &updatePageMessage)
{
	PageMap::iterator const i = ms_pages.find(updatePageMessage.getPageData().getPageId());
	if(i == ms_pages.end())
	{
		DEBUG_WARNING(true, ("Couldn't find page to update"));
		return;
	}
	CuiDataDrivenPage* const page = i->second;
	page->processPageData(updatePageMessage.getPageData());
}

//-----------------------------------------------------------------
