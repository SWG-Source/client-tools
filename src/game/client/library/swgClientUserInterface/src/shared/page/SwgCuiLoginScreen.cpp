// ======================================================================
//
// SwgCuiLoginScreen.cpp
// copyright (c) 2001 Sony Online Entertainment
//
// ======================================================================

#include "swgClientUserInterface/FirstSwgClientUserInterface.h"
#include "swgClientUserInterface/SwgCuiLoginScreen.h"

#include "UIButton.h"
#include "UIData.h"
#include "UIManager.h"
#include "UIMessage.h"
#include "UIPage.h"
#include "UITextbox.h"
#include "UnicodeUtils.h"
#include "clientGame/ConfigClientGame.h"
#include "clientGame/ConnectionManager.h"
#include "clientGame/Game.h"
#include "clientGame/GameNetwork.h"
#include "clientGame/LoginConnection.h"
#include "clientUserInterface/CuiLoginManager.h"
#include "clientUserInterface/CuiManager.h"
#include "clientUserInterface/CuiMediatorFactory.h"
#include "clientUserInterface/CuiMessageBox.h"
#include "clientUserInterface/CuiStringIdsServer.h"
#include "clientUserInterface/CuiTransition.h"
#include "sharedFoundation/ApplicationVersion.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/Production.h"
#include "sharedMessageDispatch/Emitter.h"
#include "sharedMessageDispatch/Transceiver.h"
#include "sharedNetworkMessages/GameNetworkMessage.h"
#include "sharedNetworkMessages/ClientLoginMessages.h"
#include "sharedRandom/Random.h"
#include "swgClientUserInterface/SwgCuiAvatarCreationHelper.h"
#include "swgClientUserInterface/SwgCuiMediatorTypes.h"

// ======================================================================

namespace
{
	namespace UnnamedMessages
	{
		const char * const LoginClientToken      = "LoginClientToken";
	}
}

//----------------------------------------------------------------------

#ifdef _WIN64
namespace KuatPreview { bool quic(); void connectQuic(); bool world(); extern bool waiting; bool enabled(); bool start(); int poll(); void stop(); }
#endif
SwgCuiLoginScreen::SwgCuiLoginScreen (UIPage & page) :
CuiMediator       ("SwgCuiLoginScreen", page),
UIEventCallback   (),
MessageDispatch::Receiver(),
m_cancelButton    (0),
m_okButton        (0),
m_devButton       (0),
m_usernameTextbox (0),
m_passwordTextbox (0),
m_messageBox      (0),
m_autoConnected   (false),
m_callback        (new MessageDispatch::Callback),
m_proceed         (false),
m_pageSession     (0),
m_pageNormal      (0),
m_connecting      (false)
{
	getCodeDataObject (TUIButton,  m_devButton,    "LocalButton");
	getCodeDataObject (TUIButton,  m_okButton,     "FinishButton");
	getCodeDataObject (TUIButton,  m_cancelButton, "CancelButton");

	getCodeDataObject (TUITextbox, m_usernameTextbox, "UsernameTextbox");
	getCodeDataObject (TUITextbox, m_passwordTextbox, "PasswordTextbox");

	getCodeDataObject (TUIPage,    m_pageSession,     "pageSession");
	getCodeDataObject (TUIPage,    m_pageNormal,      "pageNormal");

#ifdef _WIN64
	if (!KuatPreview::enabled() && !KuatPreview::world())
#endif
	{
		const char* const sessionId = CuiLoginManager::getSessionIdKey ();

		if (sessionId)
		{
			m_usernameTextbox->SetLocalText (Unicode::emptyString);
			m_passwordTextbox->SetLocalText (Unicode::narrowToWide (sessionId));
		}
		else
		{
			if (ConfigClientGame::getLoginClientID()) {
				m_usernameTextbox->SetLocalText(Unicode::narrowToWide(ConfigClientGame::getLoginClientID()));
			}
			else {
				m_usernameTextbox->SetLocalText(Unicode::emptyString);
			}

			if (ConfigClientGame::getLoginClientPassword()) {
				m_passwordTextbox->SetLocalText(Unicode::narrowToWide(ConfigClientGame::getLoginClientPassword()));
			}
			else {
				m_passwordTextbox->SetLocalText(Unicode::emptyString);
			}
		}
	}

	registerMediatorObject (getPage (),       true);
	registerMediatorObject (*m_devButton,     true);
	registerMediatorObject (*m_okButton,      true);
	registerMediatorObject (*m_cancelButton,  true);
}

//-----------------------------------------------------------------

SwgCuiLoginScreen::~SwgCuiLoginScreen()
{
	delete m_callback;
	m_callback = 0;

	m_cancelButton    = 0;
	m_okButton        = 0;
	m_devButton       = 0;
	m_usernameTextbox = 0;
	m_passwordTextbox = 0;
	m_pageSession     = 0;
	m_pageNormal      = 0;
}

//-----------------------------------------------------------------

void SwgCuiLoginScreen::performActivate ()
{
	SwgCuiAvatarCreationHelper::setCreatingJedi (false);

	GameNetwork::disconnectLoginServer ();

	m_connecting = false;
	m_callback->connect (*this, &SwgCuiLoginScreen::onAvatarListChanged,         static_cast<CuiLoginManager::Messages::AvatarListChanged *>     (0));

	m_proceed = false;

	setPointerInputActive  (true);
	setKeyboardInputActive (true);
	setInputToggleActive   (false);

#if PRODUCTION == 1
	m_devButton->SetVisible (false);
#endif

	connectToMessage (LoginConnection::Messages::LoginConnectionOpened);
	connectToMessage (LoginConnection::Messages::LoginConnectionClosed);
	connectToMessage (LoginConnection::Messages::LoginIncorrectClientId);

#ifdef _WIN64
	if (KuatPreview::enabled() || KuatPreview::world())
	{
		m_pageNormal->SetVisible(false);
		m_pageSession->SetVisible(false);
		m_devButton->SetVisible(false);
		m_connecting = true;
		setIsUpdating(true);
		CuiTransition::signalTransitionReady(CuiMediatorTypes::LoginScreen);
		return;
	}
#endif
	m_usernameTextbox->SetSelected (true);
	m_usernameTextbox->SetFocus ();

	const char* const sessionId = CuiLoginManager::getSessionIdKey ();

	bool const showLoginPrompt = ((sessionId == 0) || ConfigClientGame::getEnableAdminLogin());

	m_pageNormal->SetVisible  (showLoginPrompt);
	m_pageSession->SetVisible (!showLoginPrompt);

	//-- always autoconnect if we are using session authentication
	//-- otherwise only autoconnect if it is the first time through this screen

	if ((!m_autoConnected && ConfigClientGame::getAutoConnectToLoginServer ()) || (sessionId != 0 && !ConfigClientGame::getEnableAdminLogin()))
	{
		m_autoConnected = true;
		ok ();
	}

	//-- todo: handle this and signal the godclient to close when the button is pressed
	if (Game::isGodClient ())
	{
		m_cancelButton->SetEnabled (false);
	}

	setIsUpdating (true);

	CuiTransition::signalTransitionReady (CuiMediatorTypes::LoginScreen);
}

//-----------------------------------------------------------------

void SwgCuiLoginScreen::performDeactivate ()
{
#ifdef _WIN64
	if (KuatPreview::enabled() || KuatPreview::world())
	{
		KuatPreview::stop();
		KuatPreview::waiting = false;
		if (KuatPreview::world()) GameNetwork::setUserPassword("");
	}
#endif
	setIsUpdating (false);

	if (m_messageBox != 0)
		m_messageBox->closeMessageBox ();

	m_callback->disconnect (*this, &SwgCuiLoginScreen::onAvatarListChanged,         static_cast<CuiLoginManager::Messages::AvatarListChanged *>     (0));

	// clear all connections
	disconnectAll();

	m_proceed = false;
}

//-----------------------------------------------------------------

void SwgCuiLoginScreen::OnButtonPressed( UIWidget *context )
{
	m_pageSession->SetVisible (false);

	if (context == m_devButton)
	{
		Game::setSinglePlayer (true);
		CuiTransition::startTransition (CuiMediatorTypes::LoginScreen, CuiMediatorTypes::SceneSelection);
	}
	else if (context == m_okButton)
	{
		ok ();
	}
	else if (context == m_cancelButton)
	{
		deactivate ();
		CuiManager::terminateIoWin ();
	}
}

//----------------------------------------------------------------------

void SwgCuiLoginScreen::ok ()
{
#ifdef _WIN64
	if (KuatPreview::enabled() || KuatPreview::world()) return;
#endif
	UIString name;
	UIString passwd;
	
	m_usernameTextbox->GetLocalText (name);
	m_passwordTextbox->GetLocalText (passwd);
	
	const char* const sessionId = CuiLoginManager::getSessionIdKey ();

	if (name.empty () && !sessionId)
	{
		CuiMessageBox::createInfoBox (CuiStringIdsServer::server_err_no_username.localize ());
	}
	else
	{
		m_messageBox = CuiMessageBox::createMessageBox (CuiStringIdsServer::server_connecting_login.localize (), CuiMessageBox::GBT_Cancel);
		m_messageBox->setRunner (true);
		m_messageBox->connectToMessages (*this);
		
		// hook up to the loginserver
		GameNetwork::setUserName        (Unicode::wideToNarrow (name));
		GameNetwork::setUserPassword    (Unicode::wideToNarrow (passwd));

		char szGUID[255];
		memset(szGUID, 0, 255);
		DWORD lSize = 255;
		HKEY hKey;
		ULONG ulResult = RegOpenKeyEx(HKEY_LOCAL_MACHINE, "SOFTWARE\\Microsoft\\Cryptography", 0,
			KEY_WOW64_64KEY + KEY_READ, &hKey);
		if (ulResult == ERROR_SUCCESS)
		{
			ulResult = RegGetValue(hKey, "", "MachineGUID", RRF_RT_ANY, nullptr, szGUID, &lSize);
			if (ulResult == ERROR_SUCCESS)
			{
				GameNetwork::setUserGuid(szGUID);
			}
		}
		RegCloseKey(hKey);

		std::vector<std::pair<std::string, uint16> > loginServerList;

		{
			char buffer [128];
			char const * address = 0;

			int i = 0;
			do
			{
				sprintf (buffer, "loginServerAddress%i", i);
				address = ConfigFile::getKeyString ("ClientGame", buffer, 0, 0);
				if (address)
				{
					sprintf (buffer, "loginServerPort%i", i);
					const uint16 port = static_cast<uint16> (ConfigFile::getKeyInt ("ClientGame", buffer, 0, 0));

					if (port != 0)
					{
						DEBUG_REPORT_LOG (true, ("Found login server: address=%s, port=%i\n", address, port));
						loginServerList.push_back (std::make_pair (std::string (address), port));
					}

					++i;
				}
			} 
			while (address);
		}

		if (loginServerList.size ())
		{
			const int choice = Random::random (loginServerList.size () - 1);
			DEBUG_REPORT_LOG (true, ("Connecting to login server: address=%s, port=%i\n", loginServerList [choice].first.c_str (), loginServerList [choice].second));

			//-- save the choices for later use
			ConfigClientGame::setLoginServerAddress (loginServerList [choice].first);
			ConfigClientGame::setLoginServerPort    (loginServerList [choice].second);

			GameNetwork::connectLoginServer (loginServerList [choice].first, loginServerList [choice].second);
		}
		else
			GameNetwork::connectLoginServer (ConfigClientGame::getLoginServerAddress (), ConfigClientGame::getLoginServerPort ());
		
		m_pageSession->SetVisible (false);

		m_connecting = true;
	}
}

//-----------------------------------------------------------------------

void SwgCuiLoginScreen::receiveMessage(const MessageDispatch::Emitter & source, const MessageDispatch::MessageBase & message)
{

	//----------------------------------------------------------------------

#ifdef _WIN64
	if (KuatPreview::enabled() || KuatPreview::world())
	{
		if (KuatPreview::waiting && !m_proceed &&
			(message.isType(LoginConnection::Messages::LoginConnectionClosed) ||
			 message.isType(LoginConnection::Messages::LoginIncorrectClientId)))
		{
			KuatPreview::waiting = false;
			GameNetwork::setUserPassword("");
		}
		const CuiMessageBox::BoxMessage * const box = dynamic_cast<const CuiMessageBox::BoxMessage *>(&message);
		if (box && box->getMessageBox() == m_messageBox)
		{
			const CuiMessageBox::CompletedMessage * const completed = dynamic_cast<const CuiMessageBox::CompletedMessage *>(&message);
			if (completed)
			{
				KuatPreview::stop();
				if (KuatPreview::waiting)
				{
					KuatPreview::waiting = false;
					GameNetwork::disconnectLoginServer();
					GameNetwork::setUserPassword("");
				}
				// Only an explicit Yes on the retry dialog starts another sign-in.
				m_connecting = completed->getButtonType() == CuiMessageBox::GBT_Yes;
			}
			if (message.isType(CuiMessageBox::Messages::CLOSED))
				m_messageBox = 0;
		}
		return;
	}
#endif

	if(message.isType (LoginConnection::Messages::LoginConnectionOpened))
	{
		if (m_connecting)
		{
			if (m_messageBox != 0)
			{
				// login server established connection
				m_messageBox->setText (CuiStringIdsServer::server_login_cxn_opened.localize ());
				
				// listen for the token from the server, will disable message box when it's received
				connectToEmitter(source, UnnamedMessages::LoginClientToken);
			}
		}
	}

	//----------------------------------------------------------------------

	else if(message.isType (LoginConnection::Messages::LoginConnectionClosed))
	{
		if (m_connecting)
		{
			if (m_pageNormal->IsVisible ())
			{
				if (m_messageBox != 0)
				{
					m_messageBox->setText (CuiStringIdsServer::server_login_cxn_failed.localize ());
					m_messageBox->setRunner (false);
				}
			}
			else
			{
				if (m_messageBox)
					m_messageBox->closeMessageBox ();

				m_pageSession->SetVisible (true);
			}

			m_connecting = false;
		}
	}
	//----------------------------------------------------------------------

	else if (message.isType (LoginConnection::Messages::LoginIncorrectClientId))
	{
#if PRODUCTION != 1
		if (m_connecting)
		{
			if (m_messageBox != 0)
			{
				Archive::ReadIterator ri (NON_NULL (safe_cast<const GameNetworkMessage *> (&message))->getByteStream ().begin ());
				LoginIncorrectClientId errorMsg (ri);
				
				m_messageBox->setText (Unicode::narrowToWide ("Your network version does not match the server's network version.\n\nClient network version: " + GameNetworkMessage::NetworkVersionId + "\nClient application version: " + ApplicationVersion::getInternalVersion() + "\n\nServer network version: " + errorMsg.getServerId() + "\nServer application version: " + errorMsg.getServerApplicationVersion()));
				m_messageBox->setRunner (false);
			}

			m_connecting = false;
		}
#endif
	}

	//----------------------------------------------------------------------

	else if(message.isType(UnnamedMessages::LoginClientToken))
	{
		if (m_connecting)
		{
		}
	}
	
	//----------------------------------------------------------------------

	else
	{
		const CuiMessageBox::BoxMessage * const abm = dynamic_cast<const CuiMessageBox::BoxMessage *>(&message);
		
		if (abm && abm->getMessageBox () == m_messageBox)
		{
			const CuiMessageBox::CompletedMessage * const cm = dynamic_cast<const CuiMessageBox::CompletedMessage *>(abm);
			
			if (cm)
			{
				if (m_connecting)
					m_connecting = false;
			}
			else
			{
				if (message.isType (CuiMessageBox::Messages::CLOSED))
					m_messageBox = 0;
			}

			if (!m_pageNormal->IsVisible ())
				m_pageSession->SetVisible (true);
		}
	}
}

//----------------------------------------------------------------------

void SwgCuiLoginScreen::onAvatarListChanged (bool)
{
#ifdef _WIN64
	if (KuatPreview::enabled() || (KuatPreview::world() && !KuatPreview::waiting)) return;
#endif
	if (m_connecting)
	{
		m_proceed = true;
	}
}

//----------------------------------------------------------------------

void SwgCuiLoginScreen::update (float deltaTimeSecs)
{
	CuiMediator::update (deltaTimeSecs);

#ifdef _WIN64
	if ((KuatPreview::enabled() || KuatPreview::world()) && !m_proceed)
	{
		if (!m_connecting)
		{
			if (!m_messageBox)
			{
				deactivate();
				CuiManager::terminateIoWin();
			}
			return;
		}
		if (!m_messageBox)
		{
			m_messageBox = CuiMessageBox::createWaitingBox(Unicode::narrowToWide(
				"Logging in...\n\nComplete sign-in in your browser. Your characters will appear here when ready."));
			m_messageBox->connectToMessages(*this);
			KuatPreview::start();
			return;
		}
		if (KuatPreview::waiting) return;
		int const result = KuatPreview::poll();
		if (result > 0 && KuatPreview::world())
		{
			KuatPreview::waiting = true;
			m_messageBox->setText(Unicode::narrowToWide("Logging in to the test galaxy..."));
			ConfigClientGame::setLoginServerAddress("127.0.0.1");
			ConfigClientGame::setLoginServerPort(44453);
#if defined(SWG_DATAGRAM_DRIVER) && defined(SWG_MSQUIC_RUNTIME)
			if (KuatPreview::quic())
				KuatPreview::connectQuic();
			else
#endif
				GameNetwork::connectLoginServer("127.0.0.1", 44453);
			return;
		}
		if (!result) return;
		m_connecting = false;
		m_messageBox->closeMessageBox();
		if (result < 0)
		{
			m_messageBox = CuiMessageBox::createYesNoBox(Unicode::narrowToWide(
				"Could not complete sign-in or load your characters.\n\nTry again?"));
			m_messageBox->connectToMessages(*this);
			return;
		}
		m_proceed = true;
	}
#endif
	if (m_proceed)
	{
		m_proceed = false;
		Game::setSinglePlayer (false);
		CuiTransition::startTransition (CuiMediatorTypes::LoginScreen, CuiMediatorTypes::AvatarSelection);
	}
}

//-----------------------------------------------------------------

#ifdef _WIN64
#include "KuatPreview.inl"
#endif
