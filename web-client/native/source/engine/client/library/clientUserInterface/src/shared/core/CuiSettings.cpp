
//======================================================================
//
// CuiSettings.cpp
// copyright (c) 2003 Sony Online Entertainment
//
//======================================================================

#include "clientUserInterface/FirstClientUserInterface.h"
#ifndef SWG_W64_FMT
// wasm64 (LP64): printf-family arguments are passed at the size the format reads on native x64 (LLP64), with the
// value native prints (32-bit long; low 32 bits of an 8-byte argument). wasm32: unchanged. See NOTES.md "wasm64".
#if defined(__wasm64__)
#define SWG_W64_FMT(T, x)     static_cast<T>(x)
#define SWG_W64_FMTL(T, N, x) static_cast<T>(static_cast<N>(x))
#define SWG_W64_FMTP(T, x)    static_cast<T>(reinterpret_cast<unsigned long long>(x))
#else
#define SWG_W64_FMT(T, x)     (x)
#define SWG_W64_FMTL(T, N, x) (x)
#define SWG_W64_FMTP(T, x)    (x)
#endif
#endif
#line 10
#include "clientUserInterface/CuiSettings.h"

#include "Unicode.h"
#include "clientGame/Game.h"
#include "clientGraphics/Graphics.h"
#include "clientUserInterface/ConfigClientUserInterface.h"
#include "clientUserInterface/CuiPreferences.h"
#include "fileInterface/AbstractFile.h"
#include "fileInterface/StdioFile.h"
#include "sharedDebug/DebugFlags.h"
#include "sharedFile/Iff.h"
#include "sharedFile/SettingsWriter.h"
#include "sharedFoundation/NetworkId.h"
#include "sharedFoundation/Os.h"
#include <map>

//======================================================================

namespace CuiSettingsNamespace
{
	struct Data
	{
		UISize  size;
		UIPoint location;
		bool    sizeOk;
		bool    locationOk;

		Data () : size (), location (), sizeOk (false), locationOk (false)
		{
		}

		typedef stdmap<std::string, Unicode::String>::fwd StringMap;
		typedef stdmap<std::string, std::string>::fwd     DataMap;
		typedef stdmap<std::string, int>::fwd             IntMap;

		StringMap strings;
		DataMap   data;
		IntMap    integers;

		bool findString  (const std::string & key, Unicode::String & value) const;
		void setString   (const std::string & key, const Unicode::String & value);

		bool findInteger (const std::string & key, int & value) const;
		void setInteger  (const std::string & key, const int value);

		bool findData    (const std::string & key, std::string & value) const;
		void setData     (const std::string & key, const std::string & value);
		
		template <typename T> bool findGeneric (const std::string & key, T & value, const std::map<std::string, T> & source) const
		{
			const typename std::map<std::string, T>::const_iterator it = source.find (key);
			if (it != source.end ())
			{
				value = (*it).second;
				return true;
			}
			return false;
		}

		template <typename T> void setGeneric (const std::string & key, const T & value, std::map<std::string, T> & source)
		{
			if (value.empty ())
				source.erase (key);
			else
				source [key] = value;
		}

		void setGeneric (const std::string & key, const int & value, std::map<std::string, int> & source)
		{
			source [key] = value;
		}

	};

	bool Data::findString (const std::string & key, Unicode::String & value) const
	{
		return findGeneric (key, value, strings);
	}
	
	void Data::setString  (const std::string & key, const Unicode::String & value)
	{
		setGeneric (key, value, strings);
	}

	bool Data::findData   (const std::string & key, std::string & value) const
	{
		return findGeneric (key, value, data);
	}

	void Data::setData    (const std::string & key, const std::string & value)
	{
		setGeneric (key, value, data);
	}

	bool Data::findInteger  (const std::string & key, int & value) const
	{
		return findGeneric (key, value, integers);
	}

	void Data::setInteger   (const std::string & key, const int value)
	{
		setGeneric (key, value, integers);
	}

	typedef stdmap<std::string, Data>::fwd DataMap;

	DataMap s_dataAvatar;
	DataMap s_dataCluster;
	DataMap s_dataAccount;
	DataMap s_dataGlobal;

	UISize  s_screenResolution;
	UISize  s_fileResolution;   // the picture size stored in the file, 0 x 0 = not known
	std::string s_prefixString;

	DataMap * s_dataMaps [] =
	{
		&s_dataAvatar,
		&s_dataCluster,
		&s_dataAccount,
		&s_dataGlobal
	};

	const int numDataMaps = static_cast<int>(sizeof (s_dataMaps) / sizeof (s_dataMaps [0]));

	Data * findData (const std::string & _owner)
	{
		std::string const & modifiedOwnerString = s_prefixString + _owner;

		for (int i = 0; i < numDataMaps; ++i)
		{
			DataMap & dataMap = *s_dataMaps [i];
			const DataMap::iterator it = dataMap.find (modifiedOwnerString);

			if (it != dataMap.end ())
				return &(*it).second;
		}

		return 0;
	}

	bool clearData(std::string const & owner)
	{
		std::string const & modifiedOwnerString = s_prefixString + owner;

		for (int i = 0; i < numDataMaps; ++i)
		{
			DataMap & dataMap = *s_dataMaps[i];
			const DataMap::iterator it = dataMap.find(modifiedOwnerString);

			if (it != dataMap.end())
			{
				dataMap.erase(it);
				return true;
			}
		}
		return false;
	}

	Data & findOrInsertData (const std::string & _owner, bool * const added = 0)
	{
		std::string const & modifiedOwnerString = s_prefixString + _owner;

		DataMap & dataMap = *s_dataMaps [0];
		const DataMap::iterator it = dataMap.find (modifiedOwnerString);
		if (it != dataMap.end ())
			return (*it).second;

		if (added)
			*added = true;
		return dataMap [modifiedOwnerString];
	}
	
	bool createFilename (std::string & filename)
	{
		std::string     loginId;
		std::string     clusterName;
		Unicode::String playerName;
		NetworkId       id;
		
		Game::getPlayerPath (loginId, clusterName, playerName, id);

		if (loginId.empty () || clusterName.empty () || id == NetworkId::cms_invalid)
			return false;
		
		static const std::string prefix = "profiles/";
		static const std::string slash = "/";
		static const std::string suffix = ".uis";
		
		filename = prefix + loginId + slash + clusterName + slash + id.getValueString () + suffix;
		return true;
	}

	std::string s_currentFilename;
	bool        s_resettingForPlayer = false;

	namespace Tags
	{
		const Tag UIST = TAG (U,I,S,T);  // ui settings file
		const Tag SIZE = TAG (S,I,Z,E);
		const Tag LOCA = TAG (L,O,C,A);  // location
		const Tag OWNE = TAG (O,W,N,E);  // owner entry
		const Tag STRS = TAG (S,T,R,S);  // string map
		const Tag DATS = TAG (D,A,T,S);  // data map
		const Tag INTS = TAG (I,N,T,S);  // integer map
		const Tag RESO = TAG (R,E,S,O);  // screen resolution
	}

	//----------------------------------------------------------------------

	bool load_owner_0006 (Iff & iff, std::string & owner, Data & data)
	{
		if (iff.enterForm (Tags::OWNE, true))
		{
			iff.enterChunk (TAG_NAME);
			{
				owner = iff.read_stdstring ();
			}
			iff.exitChunk (TAG_NAME);
			
			if (iff.enterChunk (Tags::SIZE, true))
			{
				data.size.x = iff.read_int32 ();
				data.size.y = iff.read_int32 ();
				data.sizeOk = true;
				iff.exitChunk (Tags::SIZE);
			}
			
			if (iff.enterChunk (Tags::LOCA, true))
			{
				data.location.x = iff.read_int32 ();
				data.location.y = iff.read_int32 ();
				data.locationOk = true;
				iff.exitChunk (Tags::LOCA);
			}

			//----------------------------------------------------------------------

			if (iff.enterForm (Tags::STRS, true))
			{
				while (iff.enterChunk (TAG_DATA, true))
				{
					const std::string & key       = iff.read_stdstring ();
					const Unicode::String & value = iff.read_unicodeString ();
					if (!data.strings.insert (std::make_pair (key, value)).second)
						WARNING (true, ("CuiSettings attempt to load duplicate string into [%s] map [%s]:[%s]", owner.c_str (), key.c_str (), Unicode::wideToNarrow (value).c_str ()));

					iff.exitChunk (TAG_DATA);
				}

				iff.exitForm (Tags::STRS);
			}

			//----------------------------------------------------------------------

			if (iff.enterForm (Tags::DATS, true))
			{
				while (iff.enterChunk (TAG_DATA, true))
				{
					const std::string & key   = iff.read_stdstring ();

					const int size = iff.read_int32 ();
					unsigned char * buf     = new unsigned char [size];
					iff.read_uint8 (size, buf);
					const std::string value (reinterpret_cast<char *>(buf), size);
					delete [] buf;

					if (!data.data.insert (std::make_pair (key, value)).second)
						WARNING (true, ("CuiSettings attempt to load duplicate data into [%s] map [%s]:[%s]", owner.c_str (), key.c_str (), value.c_str ()));

					iff.exitChunk (TAG_DATA);
				}

				iff.exitForm (Tags::DATS);
			}

			//----------------------------------------------------------------------

			if (iff.enterForm (Tags::INTS, true))
			{
				while (iff.enterChunk (TAG_DATA, true))
				{
					const std::string & key  = iff.read_stdstring ();
					const int32 value        = iff.read_int32 ();
					if (!data.integers.insert (std::make_pair (key, value)).second)
						WARNING (true, ("CuiSettings attempt to load duplicate integer into [%s] map [%s]:[%d]", owner.c_str (), key.c_str (), value));

					iff.exitChunk (TAG_DATA);
				}
			
				iff.exitForm (Tags::INTS);
			}
	
			//----------------------------------------------------------------------

			iff.exitForm (Tags::OWNE);
			
			return true;
		}
		return false;
	}
	
	//----------------------------------------------------------------------
	
	void load_form_0006 (Iff & iff)
	{			
		bool localSizeLocationOk = true;
		
		const UISize currentResolution (Graphics::getCurrentRenderTargetWidth (), Graphics::getCurrentRenderTargetHeight ());
		
		if (iff.enterChunk (Tags::RESO, true))
		{
			s_screenResolution.x = iff.read_int32 ();
			s_screenResolution.y = iff.read_int32 ();
			s_fileResolution = s_screenResolution;
			
			localSizeLocationOk = (currentResolution.x == s_screenResolution.x && currentResolution.y == s_screenResolution.y);

			if (!localSizeLocationOk)
			{
				REPORT_LOG(true, ("Resetting UI due to screen resolution change from (%dx%d) to (%dx%d)\n", SWG_W64_FMT(int, s_screenResolution.x), SWG_W64_FMT(int, s_screenResolution.y), SWG_W64_FMT(int, currentResolution.x), SWG_W64_FMT(int, currentResolution.y)));
			}
			
			iff.exitChunk (Tags::RESO);
		}
		else
		{
			s_screenResolution = currentResolution;
		}
		
		for (;;)
		{
			std::string owner;
			Data data;
				
			if (!load_owner_0006 (iff, owner, data))
				break;

			data.sizeOk     = data.sizeOk     && localSizeLocationOk;
			data.locationOk = data.locationOk && localSizeLocationOk;
			
			(*s_dataMaps [0])[owner] = data;
		}
	}

	//----------------------------------------------------------------------
	
	void load_0003 (Iff & iff)
	{
		iff.enterForm (TAG_0003);
		load_form_0006(iff);
		iff.exitForm (TAG_0003);

		for (DataMap::iterator i = s_dataAvatar.begin(); i != s_dataAvatar.end();)
		{
			DataMap::iterator current = i++;

			if (current->first.find("SwgCuiInventory_") == 0)
			{
				s_dataAvatar.erase(current);
			}
		}

		// The chat tab settings were messed up due to someone changing
		// the channel ID enumeration (which invalidates the saved preferences)
		CuiSettings::clearDataForOwner("SwgCuiChatWindowMediator");
	}

	//----------------------------------------------------------------------
	
	void load_0004 (Iff & iff)
	{
		iff.enterForm (TAG_0004);
		load_form_0006(iff);
		iff.exitForm (TAG_0004);

		// The chat tab settings were messed up due to someone changing
		// the channel ID enumeration (which invalidates the saved preferences)
		CuiSettings::clearDataForOwner("SwgCuiChatWindowMediator");
	}

	//----------------------------------------------------------------------
	
	void load_0005 (Iff & iff)
	{
		iff.enterForm (TAG_0005);
		load_form_0006(iff);
		iff.exitForm (TAG_0005);

		// The chat tab settings were messed up due to someone changing
		// the channel ID enumeration (which invalidates the saved preferences)
		CuiSettings::clearDataForOwner("SwgCuiChatWindowMediator");
	}

	//----------------------------------------------------------------------

	void load_0006 (Iff & iff)
	{
		iff.enterForm (TAG_0006);
		load_form_0006(iff);
		iff.exitForm (TAG_0006);
	}

	//----------------------------------------------------------------------
	
	void save_owner_0006 (Iff & iff, const std::string & owner, const Data & data)
	{
		iff.insertForm (Tags::OWNE);
		{			
			iff.insertChunk (TAG_NAME);
			{
				iff.insertChunkString (owner.c_str ());
			}
			iff.exitChunk (TAG_NAME);
			
			if (data.sizeOk)
			{
				iff.insertChunk (Tags::SIZE);
				{
					iff.insertChunkData (static_cast<int32>(data.size.x));
					iff.insertChunkData (static_cast<int32>(data.size.y));
				}
				iff.exitChunk (Tags::SIZE);
			}
			
			if (data.locationOk)
			{
				iff.insertChunk (Tags::LOCA);
				{
					iff.insertChunkData (static_cast<int32>(data.location.x));
					iff.insertChunkData (static_cast<int32>(data.location.y));
				}
				iff.exitChunk (Tags::LOCA);
			}
		
			//----------------------------------------------------------------------

			iff.insertForm (Tags::STRS);
			{
				for (Data::StringMap::const_iterator it = data.strings.begin (); it != data.strings.end (); ++it)
				{
					iff.insertChunk (TAG_DATA);
					{
						const std::string & key       = (*it).first;
						const Unicode::String & value = (*it).second;

						iff.insertChunkString (key.c_str ());
						iff.insertChunkString (value);
					}
					iff.exitChunk (TAG_DATA);
				}
			}
			iff.exitForm (Tags::STRS);

			//----------------------------------------------------------------------

			iff.insertForm (Tags::DATS);
			{
				for (Data::DataMap::const_iterator it = data.data.begin (); it != data.data.end (); ++it)
				{
					iff.insertChunk (TAG_DATA);
					{
						const std::string & key   = (*it).first;
						const std::string & value = (*it).second;

						iff.insertChunkString (key.c_str ());
						const int32 size = static_cast<int32>(value.size ());
						iff.insertChunkData  (size);
						iff.insertChunkArray (reinterpret_cast<const uint8 *>(value.data ()), size);
					}
					iff.exitChunk (TAG_DATA);
				}
			}
			iff.exitForm (Tags::DATS);

			//----------------------------------------------------------------------
			
			iff.insertForm (Tags::INTS);
			{
				for (Data::IntMap::const_iterator it = data.integers.begin (); it != data.integers.end (); ++it)
				{
					iff.insertChunk (TAG_DATA);
					{
						const std::string & key     = (*it).first;
						const int32 value           = static_cast<int32>((*it).second);
						
						iff.insertChunkString (key.c_str ());
						iff.insertChunkData   (value);
					}
					iff.exitChunk (TAG_DATA);
				}
			}
			iff.exitForm (Tags::INTS);
		}
		iff.exitForm (Tags::OWNE);
	}

	//----------------------------------------------------------------------

	void save_0006 (Iff & iff)
	{
		iff.insertForm (Tags::UIST);
		iff.insertForm (TAG_0006);

		const UISize currentResolution (Graphics::getCurrentRenderTargetWidth (), Graphics::getCurrentRenderTargetHeight ());

		iff.insertChunk (Tags::RESO);
		{
			iff.insertChunkData (static_cast<int32>(currentResolution.x));
			iff.insertChunkData (static_cast<int32>(currentResolution.y));	
			iff.exitChunk (Tags::RESO);
		}

		DataMap & dataMap = *s_dataMaps [0];
		for (DataMap::const_iterator it = dataMap.begin (); it != dataMap.end (); ++it)
		{
			const std::string & owner = (*it).first;
			const Data & data         = (*it).second;

			save_owner_0006 (iff, owner, data);
		}

		iff.exitForm (TAG_0006);
		iff.exitForm (Tags::UIST);
	}

	int                    s_debugCounter         = 0;
	bool                   s_debugSettings        = false;
	bool                   ms_dirty               = false;
	bool                   ms_quietChange         = false;   // changed since the last save by a call that never asked for a save

	bool                   ms_asked               = false;   // some call asked for a save, equal value or not

	// A value that was stored already is no reason to write the file again. What saveSize and saveData changed
	// still goes out with the next call of the others, as before.
	void noteChange (bool const changed)
	{
		if (changed || ms_quietChange)
			ms_dirty = true;
		ms_asked = true;
	}

	void noteQuietChange ()
	{
		ms_quietChange = true;
		if (ms_asked)
			ms_dirty = true;
	}
	float s_elapsedSecondsSinceLastSave = 0.0f;
	bool s_isNewPlayer = true;
	bool s_enableAutomaticSave = false;
}

using namespace CuiSettingsNamespace;

//----------------------------------------------------------------------

void CuiSettings::install ()
{
	DebugFlags::registerFlag (s_debugSettings,       "ClientUserInterface", "settings");
	setDirty (false);
}

//----------------------------------------------------------------------

void CuiSettings::remove  ()
{
	CuiSettings::clear ();
}

//----------------------------------------------------------------------

void CuiSettings::clear ()
{
	for (int i = 0; i < numDataMaps; ++i)
	{
		DataMap & dataMap = *s_dataMaps [i];
		dataMap.clear ();
	}
	s_currentFilename.clear ();
	s_fileResolution = UISize (0, 0);
	setDirty (false);
}

//----------------------------------------------------------------------

void CuiSettings::load()
{
	s_isNewPlayer = true;

	clear();
	
	std::string filename;
	if (!createFilename (filename))
		return;
	
	s_resettingForPlayer = false;

	if (!ConfigClientUserInterface::getSettingsEnabled ())
		return;

	SettingsWriter::flush ();   // the file may still wait to be written

	AbstractFile * const file = new StdioFile (filename.c_str(), "rb");
	
	s_currentFilename = filename;

	if (!file)
		return;

	if (file->isOpen ())
	{
		if (!Iff::isValid(filename.c_str()))
			WARNING (true, ("Data file %s is not valid.", filename.c_str ()));
		else
		{		
			Iff iff;
			iff.open (*file, filename.c_str());
			
			if (iff.enterForm (Tags::UIST, true))
			{
				bool mayNotBeAtEndOfForm = false;

				switch (iff.getCurrentName ())
				{
				case TAG_0000:
				case TAG_0001:
				case TAG_0002:
					WARNING (true, ("CuiSettings version < 0003 no longer supported"));
					mayNotBeAtEndOfForm = true;
					break;
				case TAG_0003:
					load_0003 (iff);
					s_isNewPlayer = false;
					break;
				case TAG_0004:
					load_0004 (iff);
					s_isNewPlayer = false;
					break;
				case TAG_0005:
					load_0005 (iff);
					s_isNewPlayer = false;
					break;
				case TAG_0006:
					load_0006 (iff);
					s_isNewPlayer = false;
					break;
				default:
					WARNING (true, ("invalid CuiSettings"));
					mayNotBeAtEndOfForm = true;
					break;
				}

				iff.exitForm (Tags::UIST, mayNotBeAtEndOfForm);

				if (!s_isNewPlayer)
				{
					setDirty (false);
				}

				REPORT_LOG_PRINT (true, ("CuiSettings loaded inventory state from %s\n", filename.c_str ()));
			}
		}
	}

	delete file;

	// Force reset of UI options to latest defaults if there is a new version.
	if (CuiPreferences::getUiSettingsVersion() != CuiPreferences::getDefaultUiSettingsVersion())
	{
		clear();
		createFilename(s_currentFilename);
		CuiPreferences::setUiSettingsVersion(CuiPreferences::getDefaultUiSettingsVersion());
	}
}

//----------------------------------------------------------------------

void CuiSettings::save()
{
	// The file also names the picture size. With another one the next start would throw the window places away.
	if (ms_asked && (s_fileResolution.x != Graphics::getCurrentRenderTargetWidth () || s_fileResolution.y != Graphics::getCurrentRenderTargetHeight ()))
		ms_dirty = true;
	ms_asked = false;

	if (isDirty() || s_resettingForPlayer) 
	{
		if (s_currentFilename.empty())
			return;
		
		if (!ConfigClientUserInterface::getSettingsEnabled())
			return;
		
		if (s_resettingForPlayer)
		{
			SettingsWriter::forget (s_currentFilename.c_str ());

			//-- open for writing, zeroing the file
			AbstractFile * const file = new StdioFile (s_currentFilename.c_str(), "wb");
			
			if (!file)
				return;
			
			delete file;
		}
		else
		{
			DEBUG_REPORT_LOG (s_debugSettings, ("CuiSettings::%-30s [%03d] [%30s]\n", "save", s_debugCounter++, s_currentFilename.c_str ()));
			
			Iff iff (8196, true);
			
			save_0006 (iff);
			s_fileResolution = UISize (0, 0);   // not known again if the write fails
			if (!SettingsWriter::write (s_currentFilename.c_str (), iff.getRawData (), iff.getRawDataSize (), true))
				WARNING (true, ("Unable to write iff: %s", s_currentFilename.c_str ()));
			else
				s_fileResolution = UISize (Graphics::getCurrentRenderTargetWidth (), Graphics::getCurrentRenderTargetHeight ());
		}

		setDirty(false);
	}
}

//----------------------------------------------------------------------

void CuiSettings::saveSize     (const std::string & owner, const UISize & size)
{
	DEBUG_REPORT_LOG (s_debugSettings, ("CuiSettings::%-30s [%03d] [%30s] [%d,%d]\n", "saveSize", s_debugCounter++, owner.c_str (), size.x, size.y));
	bool added = false;
	Data & data = findOrInsertData (owner, &added);
	if (added || !data.sizeOk || data.size.x != size.x || data.size.y != size.y)
		noteQuietChange ();
	data.size           = size;
	data.sizeOk         = true;
}

//----------------------------------------------------------------------

void CuiSettings::saveLocation (const std::string & owner, const UIPoint & location)
{
	DEBUG_REPORT_LOG (s_debugSettings, ("CuiSettings::%-30s [%03d] [%30s] [%d,%d]\n", "saveLocation", s_debugCounter++, owner.c_str (), location.x, location.y));
	bool added = false;
	Data & data = findOrInsertData (owner, &added);
	bool const same = data.locationOk && data.location.x == location.x && data.location.y == location.y;
	data.location = location;
	data.locationOk = true;
	noteChange (added || !same);
}

//----------------------------------------------------------------------

void CuiSettings::saveString   (const std::string & owner, const std::string & key, const Unicode::String & value)
{
	bool added = false;
	Data & data = findOrInsertData (owner, &added);
	Unicode::String old;
	bool const same = data.findString (key, old) ? old == value : value.empty ();
	data.setString (key, value);
	noteChange (added || !same);
}

//----------------------------------------------------------------------

void CuiSettings::saveData     (const std::string & owner, const std::string & key, const std::string & value)
{
	bool added = false;
	Data & data = findOrInsertData (owner, &added);
	std::string old;
	bool const same = data.findData (key, old) ? old == value : value.empty ();
	data.setData (key, value);
	if (added || !same)
		noteQuietChange ();
}

//----------------------------------------------------------------------

void CuiSettings::saveInteger  (const std::string & owner, const std::string & key, const int value)
{
	bool added = false;
	Data & data = findOrInsertData (owner, &added);
	int old = 0;
	bool const same = data.findInteger (key, old) && old == value;
	data.setInteger (key, value);
	noteChange (added || !same);
}

//----------------------------------------------------------------------

void CuiSettings::saveBoolean (const std::string & owner, const std::string & key, const bool value)
{
	bool added = false;
	Data & data = findOrInsertData (owner, &added);
	int old = 0;
	bool const same = data.findInteger (key, old) && old == (value ? 1 : 0);
	data.setInteger (key, value ? 1 : 0);
	noteChange (added || !same);
}

//----------------------------------------------------------------------

bool CuiSettings::loadSize     (const std::string & owner, UISize & size)
{
	const Data * const data = findData (owner);
	if (data)
	{
		if (data->sizeOk)
		{
			size = data->size;
			DEBUG_REPORT_LOG (s_debugSettings, ("CuiSettings::%-30s [%03d] [%30s] [%d,%d]\n", "loadSize", s_debugCounter++, owner.c_str (), size.x, size.y));
			return true;
		}
	}
	DEBUG_REPORT_LOG (s_debugSettings, ("CuiSettings::%-30s [%03d] [%30s] failed\n", "loadSize", s_debugCounter++, owner.c_str ()));
	return false;
}

//----------------------------------------------------------------------

bool CuiSettings::loadLocation (const std::string & owner, UIPoint & location)
{
	const Data * const data = findData (owner);
	if (data)
	{
		if (data->locationOk)
		{
			location = data->location;
			DEBUG_REPORT_LOG (s_debugSettings, ("CuiSettings::%-30s [%03d] [%30s] [%d,%d]\n", "loadLocation", s_debugCounter++, owner.c_str (), location.x, location.y));
			return true;
		}
	}
	DEBUG_REPORT_LOG (s_debugSettings, ("CuiSettings::%-30s [%03d] [%30s] failed\n", "loadLocation", s_debugCounter++, owner.c_str ()));
	return false;
}

//----------------------------------------------------------------------

bool CuiSettings::loadString   (const std::string & owner, const std::string & key, Unicode::String & value)
{
	const Data * const data = findData (owner);
	if (data)
		return data->findString (key, value);
	return false;
}

//----------------------------------------------------------------------

bool CuiSettings::loadData     (const std::string & owner, const std::string & key, std::string & value)
{
	const Data * const data = findData (owner);
	if (data)
		return data->findData (key, value);
	return false;
}

//----------------------------------------------------------------------

bool CuiSettings::loadInteger  (const std::string & owner, const std::string & key, int & value)
{
	const Data * const data = findData (owner);
	if (data)
		return data->findInteger (key, value);
	return false;
}

//----------------------------------------------------------------------

bool CuiSettings::loadBoolean (const std::string & owner, const std::string & key, bool & value)
{
	const Data * const data = findData (owner);
	if (data)
	{
		int ivalue = 0;
		if (data->findInteger (key, ivalue))
		{
			value = ivalue != 0;
			return true;
		}
	}
	return false;
}

//----------------------------------------------------------------------

void CuiSettings::clearDataForOwner(std::string const & owner)
{
	if (clearData(owner))
	{
		setDirty(true);
	}
}

//----------------------------------------------------------------------

void CuiSettings::resetForPlayer ()
{
	if (!s_currentFilename.empty())
	{
		s_resettingForPlayer = true;
		save();
	}
}

//----------------------------------------------------------------------

bool CuiSettings::isResettingForPlayer ()
{
	return s_resettingForPlayer;
}

//----------------------------------------------------------------------

void CuiSettings::update(float deltaTimeSecs)
{
	SettingsWriter::update (deltaTimeSecs);   // for all settings files, not only this one

	float const numberOfSecondsUntilCuiSave = ConfigClientUserInterface::getNumberOfSecondsUntilCuiSave();

	if (s_enableAutomaticSave && ms_dirty && (numberOfSecondsUntilCuiSave > 0.0f))
	{
		s_elapsedSecondsSinceLastSave += deltaTimeSecs;

		if (s_elapsedSecondsSinceLastSave > numberOfSecondsUntilCuiSave)
		{
			s_elapsedSecondsSinceLastSave = 0.0f;
			CuiSettings::save();
		}
	}
	else
	{
		s_elapsedSecondsSinceLastSave = 0.0f;
	}
}

//----------------------------------------------------------------------

void CuiSettings::setDirty(bool dirty)
{
	ms_dirty = dirty;
	if (!dirty)
		ms_quietChange = ms_asked = false;
}

//----------------------------------------------------------------------

bool CuiSettings::isDirty()
{
	return ms_dirty;
}

//----------------------------------------------------------------------

void CuiSettings::setPrefixString(std::string const & prefixString)
{
	s_prefixString = prefixString;
}

//----------------------------------------------------------------------

bool CuiSettings::isNewPlayer()
{
	return s_isNewPlayer;
}

//----------------------------------------------------------------------

void CuiSettings::enableAutomaticSave(bool enable)
{
	s_enableAutomaticSave = enable;
}

#if defined(__EMSCRIPTEN__)
// R2-FILES-01, browser only (app/src/SaveCheckpoint.cpp): the save chain that native runs once, at exit, also runs
// while the client goes on. It fills this map from the open windows and writes it; keeping those entries would leave
// windows and tabs closed later in the next file, which a native exit does not write. So the running client gets its
// map and dirty flag back: begin = keep a copy, end = restore it.
void swgBrowserCheckpointCuiSettings(bool const begin)
{
	static DataMap s_kept;
	static bool s_keptDirty = false;
	if (begin)
	{
		s_kept = *s_dataMaps[0];
		s_keptDirty = ms_dirty || ms_asked;
	}
	else
	{
		s_dataMaps[0]->swap(s_kept);
		s_kept.clear();
		ms_dirty = s_keptDirty;
		ms_quietChange = true;   // the file now holds more than this map: the next save call writes, equal value or not
	}
}
#endif

//======================================================================
