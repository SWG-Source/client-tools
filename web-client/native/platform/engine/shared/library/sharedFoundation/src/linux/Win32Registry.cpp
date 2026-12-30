#define SWG_CRT_C99_SNPRINTF 1  // platform emulation written for C99 snprintf results (win32api/WasmCrtSnprintf.h)
// ======================================================================
//
// Win32Registry.cpp  (Win32 emulation layer for the WASM port; owner: win32 worker)
//
// advapi32 registry: an in-memory hive with Win32 semantics (case-
// insensitive key and value names, ERROR_FILE_NOT_FOUND / ERROR_MORE_DATA
// contracts, writable HKLM as under Wine where the prefix belongs to the
// user). Persisted to /profile/registry.dat when the page mounted /profile
// (IDBFS, one directory per account profile); flushed on RegCloseKey /
// RegFlushKey after a change, then FS.syncfs on the page. Every key and
// value the client reads is logged once ("[registry] ...").
//
// ======================================================================

#include "PlatformGlue.h"
#include "../../../../../../wasm/win32/include/win32api/WasmWin32Internal.h"

#include <emscripten.h>

#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

using namespace WasmWin32;

namespace
{
	struct Value
	{
		char          *name;      // "" = default value
		DWORD          type;
		unsigned char *data;
		DWORD          size;
		Value         *next;
	};

	struct Key
	{
		char  *name;
		Key   *parent;
		Key   *children;
		Key   *sibling;
		Value *values;
		bool   deleted;
	};

	pthread_mutex_t s_mutex = PTHREAD_MUTEX_INITIALIZER;
	Key  *s_roots[4];            // HKCR, HKCU, HKLM, HKU
	bool  s_loaded;
	bool  s_dirty;

	char const *const cs_rootNames[4] = { "HKEY_CLASSES_ROOT", "HKEY_CURRENT_USER", "HKEY_LOCAL_MACHINE", "HKEY_USERS" };
	char const *const cs_profileFile = "/profile/registry.dat";

	struct Logged { char *text; Logged *next; };
	Logged *s_logged;

	void logOnce(char const *text)
	{
		for (Logged *l = s_logged; l; l = l->next)
			if (strcmp(l->text, text) == 0)
				return;
		Logged *const l = static_cast<Logged *>(malloc(sizeof(Logged)));
		l->text = strdup(text);
		l->next = s_logged;
		s_logged = l;
		fprintf(stderr, "[registry] %s\n", text);
	}

	Key *newKey(char const *name, Key *parent)
	{
		Key *const k = static_cast<Key *>(calloc(1, sizeof(Key)));
		k->name = strdup(name);
		k->parent = parent;
		if (parent)
		{
			k->sibling = parent->children;
			parent->children = k;
		}
		return k;
	}

	Key *child(Key *k, char const *name, size_t length)
	{
		for (Key *c = k->children; c; c = c->sibling)
			if (!c->deleted && strlen(c->name) == length && strncasecmp(c->name, name, length) == 0)
				return c;
		return 0;
	}

	Value *findValue(Key *k, char const *name)
	{
		if (!name)
			name = "";
		for (Value *v = k->values; v; v = v->next)
			if (strcasecmp(v->name, name) == 0)
				return v;
		return 0;
	}

	void setValue(Key *k, char const *name, DWORD type, unsigned char const *data, DWORD size)
	{
		Value *v = findValue(k, name);
		if (!v)
		{
			v = static_cast<Value *>(calloc(1, sizeof(Value)));
			v->name = strdup(name ? name : "");
			v->next = k->values;
			k->values = v;
		}
		free(v->data);
		v->type = type;
		v->size = size;
		v->data = static_cast<unsigned char *>(malloc(size ? size : 1));
		if (size)
			memcpy(v->data, data, size);
	}

	void keyPath(Key const *k, char *out, size_t outSize)
	{
		char const *parts[64];
		int n = 0;
		for (Key const *p = k; p && n < 64; p = p->parent)
			parts[n++] = p->name;
		out[0] = '\0';
		for (int i = n - 1; i >= 0; --i)
		{
			strncat(out, parts[i], outSize - strlen(out) - 1);
			if (i)
				strncat(out, "\\", outSize - strlen(out) - 1);
		}
	}

	// ------------------------------------------------------------------
	// Persistence: "K <path>" lines followed by "V <hex name> <type> <hex data>"

	void hex(FILE *f, unsigned char const *p, size_t n)
	{
		if (!n)
		{
			fputc('-', f);
			return;
		}
		for (size_t i = 0; i < n; ++i)
			fprintf(f, "%02x", p[i]);
	}

	size_t unhex(char const *s, unsigned char *out)
	{
		if (*s == '-')
			return 0;
		size_t n = 0;
		while (s[0] && s[1] && s[0] != ' ' && s[0] != '\n')
		{
			unsigned v = 0;
			sscanf(s, "%2x", &v);
			out[n++] = static_cast<unsigned char>(v);
			s += 2;
		}
		return n;
	}

	void saveKey(FILE *f, Key const *k)
	{
		if (k->deleted)
			return;
		char path[2048];
		keyPath(k, path, sizeof(path));
		fprintf(f, "K %s\n", path);
		for (Value const *v = k->values; v; v = v->next)
		{
			fputs("V ", f);
			hex(f, reinterpret_cast<unsigned char const *>(v->name), strlen(v->name));
			fprintf(f, " %lu ", static_cast<unsigned long>(v->type));
			hex(f, v->data, v->size);
			fputc('\n', f);
		}
		for (Key const *c = k->children; c; c = c->sibling)
			saveKey(f, c);
	}

	bool profileMounted()
	{
		struct stat st;
		return stat("/profile", &st) == 0 && S_ISDIR(st.st_mode);
	}

	void save()
	{
		if (!s_dirty || !profileMounted())
			return;
		FILE *const f = fopen("/profile/registry.dat.tmp", "wb");
		if (!f)
			return;
		fputs("SWGWASMREG 1\n", f);
		for (int i = 0; i < 4; ++i)
			saveKey(f, s_roots[i]);
		bool const ok = fclose(f) == 0;
		if (ok && rename("/profile/registry.dat.tmp", cs_profileFile) == 0)
		{
			s_dirty = false;
			MAIN_THREAD_ASYNC_EM_ASM({
				if (typeof FS !== 'undefined' && FS.syncfs) FS.syncfs(false, function(err) { if (err) console.warn('[registry] syncfs', err); });
			});
		}
	}

	Key *walk(Key *root, char const *path, bool create, bool *created);

	// Values every Windows installation has and the client reads (P13 audit):
	// HKLM\SOFTWARE\Microsoft\Cryptography [MachineGuid], REG_SZ, a random
	// (version 4) GUID in lower case, written at setup (Wine: wineboot). The
	// login screen reads it (SwgCuiLoginScreen.cpp:251-258) and, when present,
	// LoginConnection.cpp:68-71 sends it as the fourth LoginClientId field.
	// W32-21: natively it is one value per machine, whichever account logs in. The page's machine is the
	// browser profile at this origin: the GUID lives in the origin's localStorage ("swg.machineGuid"), shared by
	// every /profile and every run, and the hive copy follows it. Only a page without localStorage (storage
	// blocked) keeps a GUID per hive (created once, kept with /profile).
	bool validGuid(char const *g)
	{
		for (int i = 0; i < 36; ++i)
		{
			char const c = g[i];
			if (i == 8 || i == 13 || i == 18 || i == 23 ? c != '-' : !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')))
				return false;
		}
		return g[36] == '\0';
	}

	void randomGuid(unsigned char const b0[16], char guid[37])
	{
		unsigned char b[16];
		memcpy(b, b0, sizeof(b));
		b[6] = static_cast<unsigned char>((b[6] & 0x0F) | 0x40);   // version 4
		b[8] = static_cast<unsigned char>((b[8] & 0x3F) | 0x80);   // RFC 4122 variant
		snprintf(guid, 37, "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
			b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]);
	}

	// the origin's machine GUID: read, or created from `fresh` and stored. false: no usable localStorage.
	bool originMachineGuid(char const fresh[37], char out[37])
	{
		out[0] = '\0';
		int const ok = MAIN_THREAD_EM_ASM_INT({
			try {
				var ls = (typeof localStorage !== 'undefined') ? localStorage : null;
				if (!ls) return 0;
				var g = ls.getItem('swg.machineGuid');
				if (typeof g !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(g)) {
					g = UTF8ToString($0);
					ls.setItem('swg.machineGuid', g);
					if (ls.getItem('swg.machineGuid') !== g) return 0;
				}
				stringToUTF8(g, $1, 37);
				return 1;
			} catch (e) { return 0; }
		}, fresh, out);
		out[36] = '\0';
		return ok == 1 && validGuid(out);
	}

	void seedMachineValues()
	{
		Key *const k = walk(s_roots[2], "SOFTWARE\\Microsoft\\Cryptography", true, 0);
		Value const *const existing = findValue(k, "MachineGuid");
		unsigned char b[16];
		bool const entropy = getentropy(b, sizeof(b)) == 0;
		char fresh[37];
		if (entropy)
			randomGuid(b, fresh);
		else if (existing && existing->size == 37 && validGuid(reinterpret_cast<char const *>(existing->data)))
			memcpy(fresh, existing->data, 37);
		else
			fresh[0] = '\0';
		char guid[37];
		if (fresh[0] && originMachineGuid(fresh, guid))
		{
			if (!existing || existing->size != 37 || memcmp(existing->data, guid, 37) != 0)
			{
				setValue(k, "MachineGuid", REG_SZ, reinterpret_cast<unsigned char const *>(guid), static_cast<DWORD>(sizeof(guid)));
				s_dirty = true;
			}
			return;
		}
		if (existing || !entropy)
			return;   // no origin storage: the hive's own value (or none without a random source: the login sends no GUID)
		setValue(k, "MachineGuid", REG_SZ, reinterpret_cast<unsigned char const *>(fresh), static_cast<DWORD>(sizeof(fresh)));
		s_dirty = true;
	}

	void loadHive();

	void load()
	{
		loadHive();
		seedMachineValues();
	}

	void loadHive()
	{
		s_loaded = true;
		for (int i = 0; i < 4; ++i)
			s_roots[i] = newKey(cs_rootNames[i], 0);
		FILE *const f = profileMounted() ? fopen(cs_profileFile, "rb") : 0;
		if (!f)
		{
			fprintf(stderr, "[registry] no saved hive (%s); starting empty\n", profileMounted() ? "first run" : "/profile not mounted");
			return;
		}
		char *line = static_cast<char *>(malloc(1 << 20));
		unsigned char *buffer = static_cast<unsigned char *>(malloc(1 << 19));
		Key *current = 0;
		int keys = 0;
		while (fgets(line, 1 << 20, f))
		{
			size_t const length = strlen(line);
			if (length && line[length - 1] == '\n')
				line[length - 1] = '\0';
			if (line[0] == 'K' && line[1] == ' ')
			{
				char *const slash = strchr(line + 2, '\\');
				char const *const rootName = line + 2;
				size_t const rootLength = slash ? static_cast<size_t>(slash - rootName) : strlen(rootName);
				current = 0;
				for (int i = 0; i < 4; ++i)
					if (strlen(cs_rootNames[i]) == rootLength && strncmp(cs_rootNames[i], rootName, rootLength) == 0)
						current = slash ? walk(s_roots[i], slash + 1, true, 0) : s_roots[i];
				++keys;
			}
			else if (line[0] == 'V' && line[1] == ' ' && current)
			{
				char *const nameHex = line + 2;
				char *const typeText = strchr(nameHex, ' ');
				if (!typeText)
					continue;
				*typeText = '\0';
				char *const dataHex = strchr(typeText + 1, ' ');
				if (!dataHex)
					continue;
				*dataHex = '\0';
				unsigned char name[1024];
				size_t const nameLength = unhex(nameHex, name);
				name[nameLength < sizeof(name) ? nameLength : sizeof(name) - 1] = '\0';
				size_t const dataLength = unhex(dataHex + 1, buffer);
				setValue(current, reinterpret_cast<char *>(name), static_cast<DWORD>(strtoul(typeText + 1, 0, 10)), buffer, static_cast<DWORD>(dataLength));
			}
		}
		free(line);
		free(buffer);
		fclose(f);
		fprintf(stderr, "[registry] loaded %d keys from %s\n", keys, cs_profileFile);
	}

	Key *walk(Key *root, char const *path, bool create, bool *created)
	{
		if (created)
			*created = false;
		Key *k = root;
		if (!path)
			return k;
		while (*path)
		{
			while (*path == '\\')
				++path;
			if (!*path)
				break;
			char const *end = strchr(path, '\\');
			size_t const n = end ? static_cast<size_t>(end - path) : strlen(path);
			Key *c = child(k, path, n);
			if (!c)
			{
				if (!create)
					return 0;
				char name[256];
				size_t const m = n < sizeof(name) - 1 ? n : sizeof(name) - 1;
				memcpy(name, path, m);
				name[m] = '\0';
				c = newKey(name, k);
				s_dirty = true;
				if (created)
					*created = true;
			}
			k = c;
			path += n;
		}
		return k;
	}

	// open key handles: index + 1 in a table, tagged to stay apart from predefined keys
	enum { cs_maxOpen = 512 };
	Key *s_open[cs_maxOpen];

	Key *keyOf(HKEY h)
	{
		uintptr_t const v = reinterpret_cast<uintptr_t>(h);
		if (v >= 0x80000000UL && v <= 0x80000003UL)
			return s_roots[v - 0x80000000UL];
		if (v >= 0x100 && v < 0x100 + cs_maxOpen * 4 && (v & 3) == 0)
		{
			Key *const k = s_open[(v - 0x100) / 4];
			return (k && !k->deleted) ? k : 0;
		}
		return 0;
	}

	HKEY openHandle(Key *k)
	{
		for (int i = 0; i < cs_maxOpen; ++i)
			if (!s_open[i])
			{
				s_open[i] = k;
				return reinterpret_cast<HKEY>(static_cast<uintptr_t>(0x100 + i * 4));
			}
		return 0;
	}

	struct Lock
	{
		Lock()
		{
			pthread_mutex_lock(&s_mutex);
			if (!s_loaded)
				load();
		}
		~Lock() { pthread_mutex_unlock(&s_mutex); }
	};
}

extern "C" LONG RegOpenKeyExA(HKEY key, LPCSTR subKey, DWORD, REGSAM, PHKEY result)
{
	if (!result)
		return ERROR_INVALID_PARAMETER;
	Lock l;
	Key *const base = keyOf(key);
	if (!base)
		return ERROR_INVALID_HANDLE;
	Key *const k = walk(base, subKey, false, 0);
	char path[2048];
	keyPath(base, path, sizeof(path));
	char text[2300];
	snprintf(text, sizeof(text), "open %s\\%s -> %s", path, subKey ? subKey : "", k ? "found" : "missing");
	logOnce(text);
	if (!k)
	{
		*result = 0;
		return ERROR_FILE_NOT_FOUND;
	}
	*result = openHandle(k);
	return *result ? ERROR_SUCCESS : ERROR_NOT_ENOUGH_MEMORY;
}

extern "C" LONG RegOpenKey(HKEY key, LPCSTR subKey, PHKEY result)
{
	return RegOpenKeyExA(key, subKey, 0, KEY_ALL_ACCESS, result);
}

extern "C" LONG RegCreateKeyExA(HKEY key, LPCSTR subKey, DWORD, LPSTR, DWORD, REGSAM, LPSECURITY_ATTRIBUTES, PHKEY result, LPDWORD disposition)
{
	if (!result)
		return ERROR_INVALID_PARAMETER;
	Lock l;
	Key *const base = keyOf(key);
	if (!base)
		return ERROR_INVALID_HANDLE;
	bool created = false;
	Key *const k = walk(base, subKey, true, &created);
	char path[2048];
	keyPath(base, path, sizeof(path));
	char text[2300];
	snprintf(text, sizeof(text), "create %s\\%s -> %s", path, subKey ? subKey : "", created ? "created" : "opened");
	logOnce(text);
	if (disposition)
		*disposition = created ? REG_CREATED_NEW_KEY : REG_OPENED_EXISTING_KEY;
	*result = openHandle(k);
	return *result ? ERROR_SUCCESS : ERROR_NOT_ENOUGH_MEMORY;
}

extern "C" LONG RegCreateKey(HKEY key, LPCSTR subKey, PHKEY result)
{
	return RegCreateKeyExA(key, subKey, 0, 0, 0, KEY_ALL_ACCESS, 0, result, 0);
}

extern "C" LONG RegCloseKey(HKEY key)
{
	Lock l;
	uintptr_t const v = reinterpret_cast<uintptr_t>(key);
	if (v >= 0x80000000UL && v <= 0x80000003UL)
		return ERROR_SUCCESS;
	if (v < 0x100 || v >= 0x100 + cs_maxOpen * 4 || (v & 3) || !s_open[(v - 0x100) / 4])
		return ERROR_INVALID_HANDLE;
	s_open[(v - 0x100) / 4] = 0;
	save();
	return ERROR_SUCCESS;
}

extern "C" LONG RegFlushKey(HKEY key)
{
	Lock l;
	if (!keyOf(key))
		return ERROR_INVALID_HANDLE;
	save();
	return ERROR_SUCCESS;
}

extern "C" LONG RegDeleteKeyA(HKEY key, LPCSTR subKey)
{
	Lock l;
	Key *const base = keyOf(key);
	if (!base)
		return ERROR_INVALID_HANDLE;
	if (!subKey || !*subKey)
		return ERROR_BADKEY;
	Key *const k = walk(base, subKey, false, 0);
	if (!k)
		return ERROR_FILE_NOT_FOUND;
	for (Key *c = k->children; c; c = c->sibling)
		if (!c->deleted)
			return ERROR_ACCESS_DENIED;   // RegDeleteKey does not delete keys with subkeys
	k->deleted = true;                    // open handles now fail with ERROR_KEY_DELETED-like behaviour
	s_dirty = true;
	return ERROR_SUCCESS;
}

extern "C" LONG RegDeleteValueA(HKEY key, LPCSTR valueName)
{
	Lock l;
	Key *const k = keyOf(key);
	if (!k)
		return ERROR_INVALID_HANDLE;
	char const *const name = valueName ? valueName : "";
	for (Value **p = &k->values; *p; p = &(*p)->next)
		if (strcasecmp((*p)->name, name) == 0)
		{
			Value *const v = *p;
			*p = v->next;
			free(v->name);
			free(v->data);
			free(v);
			s_dirty = true;
			return ERROR_SUCCESS;
		}
	return ERROR_FILE_NOT_FOUND;
}

extern "C" LONG RegQueryValueExA(HKEY key, LPCSTR valueName, LPDWORD, LPDWORD type, LPBYTE data, LPDWORD dataSize)
{
	Lock l;
	Key *const k = keyOf(key);
	if (!k)
		return ERROR_INVALID_HANDLE;
	if (data && !dataSize)
		return ERROR_INVALID_PARAMETER;
	Value const *const v = findValue(k, valueName);
	char path[2048];
	keyPath(k, path, sizeof(path));
	char text[2400];
	snprintf(text, sizeof(text), "read %s\\[%s] -> %s", path, valueName ? valueName : "", v ? "found" : "missing");
	logOnce(text);
	if (!v)
		return ERROR_FILE_NOT_FOUND;
	if (type)
		*type = v->type;
	if (!dataSize)
		return ERROR_SUCCESS;
	DWORD const available = *dataSize;
	*dataSize = v->size;
	if (!data)
		return ERROR_SUCCESS;
	if (available < v->size)
		return ERROR_MORE_DATA;
	memcpy(data, v->data, v->size);
	return ERROR_SUCCESS;
}

extern "C" LONG RegSetValueExA(HKEY key, LPCSTR valueName, DWORD, DWORD type, const BYTE *data, DWORD dataSize)
{
	Lock l;
	Key *const k = keyOf(key);
	if (!k)
		return ERROR_INVALID_HANDLE;
	if (!data && dataSize)
		return ERROR_NOACCESS;
	// REG_SZ stored as given; Windows appends a missing terminator for string types
	if ((type == REG_SZ || type == REG_EXPAND_SZ) && dataSize && data[dataSize - 1] != '\0')
	{
		unsigned char *const copy = static_cast<unsigned char *>(malloc(dataSize + 1));
		memcpy(copy, data, dataSize);
		copy[dataSize] = '\0';
		setValue(k, valueName, type, copy, dataSize + 1);
		free(copy);
	}
	else
		setValue(k, valueName, type, data, dataSize);
	s_dirty = true;
	return ERROR_SUCCESS;
}

extern "C" LONG RegEnumKeyExA(HKEY key, DWORD index, LPSTR name, LPDWORD nameSize, LPDWORD, LPSTR keyClass, LPDWORD classSize, PFILETIME lastWriteTime)
{
	Lock l;
	Key *const k = keyOf(key);
	if (!k)
		return ERROR_INVALID_HANDLE;
	if (!name || !nameSize)
		return ERROR_INVALID_PARAMETER;
	// Windows enumerates in sorted order; collect and sort
	Key *list[1024];
	DWORD count = 0;
	for (Key *c = k->children; c && count < 1024; c = c->sibling)
		if (!c->deleted)
			list[count++] = c;
	for (DWORD i = 1; i < count; ++i)
		for (DWORD j = i; j > 0 && strcasecmp(list[j - 1]->name, list[j]->name) > 0; --j)
		{
			Key *const t = list[j];
			list[j] = list[j - 1];
			list[j - 1] = t;
		}
	if (index >= count)
		return ERROR_NO_MORE_ITEMS;
	DWORD const length = static_cast<DWORD>(strlen(list[index]->name));
	if (*nameSize <= length)
		return ERROR_MORE_DATA;
	memcpy(name, list[index]->name, length + 1);
	*nameSize = length;
	if (keyClass && classSize && *classSize)
		keyClass[0] = '\0';
	if (classSize)
		*classSize = 0;
	if (lastWriteTime)
		GetSystemTimeAsFileTime(lastWriteTime);
	return ERROR_SUCCESS;
}

extern "C" LONG RegEnumValueA(HKEY key, DWORD index, LPSTR valueName, LPDWORD valueNameSize, LPDWORD, LPDWORD type, LPBYTE data, LPDWORD dataSize)
{
	Lock l;
	Key *const k = keyOf(key);
	if (!k)
		return ERROR_INVALID_HANDLE;
	if (!valueName || !valueNameSize)
		return ERROR_INVALID_PARAMETER;
	DWORD i = 0;
	Value const *v = k->values;
	// values enumerate in creation order on Windows; the list is newest-first
	DWORD count = 0;
	for (Value const *p = k->values; p; p = p->next)
		++count;
	if (index >= count)
		return ERROR_NO_MORE_ITEMS;
	for (i = 0, v = k->values; i < count - 1 - index; ++i)
		v = v->next;
	DWORD const length = static_cast<DWORD>(strlen(v->name));
	if (*valueNameSize <= length)
		return ERROR_MORE_DATA;
	memcpy(valueName, v->name, length + 1);
	*valueNameSize = length;
	if (type)
		*type = v->type;
	if (dataSize)
	{
		DWORD const available = *dataSize;
		*dataSize = v->size;
		if (data)
		{
			if (available < v->size)
				return ERROR_MORE_DATA;
			memcpy(data, v->data, v->size);
		}
	}
	return ERROR_SUCCESS;
}

// ======================================================================
// RegGetValueA (advapi32, Vista+): open subKey, read value, check the type
// against the RRF_RT_* mask, and guarantee termination of string data.

extern "C" LONG RegGetValueA(HKEY key, LPCSTR subKey, LPCSTR valueName, DWORD flags, LPDWORD type, PVOID data, LPDWORD dataSize)
{
	if ((data && !dataSize) || !(flags & RRF_RT_ANY))
		return ERROR_INVALID_PARAMETER;
	HKEY opened = key;
	if (subKey && *subKey)
	{
		LONG const r = RegOpenKeyExA(key, subKey, 0, KEY_QUERY_VALUE, &opened);
		if (r != ERROR_SUCCESS)
			return r;
	}
	DWORD const capacity = dataSize ? *dataSize : 0;
	DWORD valueType = 0;
	LONG r = RegQueryValueExA(opened, valueName, 0, &valueType, static_cast<LPBYTE>(data), dataSize);
	if (opened != key)
		RegCloseKey(opened);
	if (r == ERROR_SUCCESS || r == ERROR_MORE_DATA)
	{
		DWORD mask = 0;
		switch (valueType)
		{
			case REG_NONE:      mask = RRF_RT_REG_NONE; break;
			case REG_SZ:        mask = RRF_RT_REG_SZ; break;
			case REG_EXPAND_SZ: mask = RRF_RT_REG_EXPAND_SZ; break;
			case REG_BINARY:    mask = RRF_RT_REG_BINARY; break;
			case REG_DWORD:     mask = RRF_RT_REG_DWORD; break;
			case REG_MULTI_SZ:  mask = RRF_RT_REG_MULTI_SZ; break;
			case 11 /* REG_QWORD */: mask = RRF_RT_REG_QWORD; break;
			default: mask = 0; break;
		}
		// RRF_RT_DWORD / RRF_RT_QWORD accept REG_BINARY only of 4 / 8 bytes
		if (valueType == REG_BINARY && (flags & RRF_RT_ANY) != RRF_RT_ANY && (flags & (RRF_RT_REG_DWORD | RRF_RT_REG_QWORD)) && dataSize)
		{
			bool const fits = ((flags & RRF_RT_REG_DWORD) && *dataSize == 4) || ((flags & RRF_RT_REG_QWORD) && *dataSize == 8);
			if (!fits) mask = 0;
		}
		if (!(mask & flags))
			r = ERROR_UNSUPPORTED_TYPE;
		else if (r == ERROR_SUCCESS && data && (valueType == REG_SZ || valueType == REG_EXPAND_SZ || valueType == REG_MULTI_SZ))
		{
			// terminate a string stored without its terminator, if room
			char *const p = static_cast<char *>(data);
			DWORD const n = *dataSize;
			if (n == 0 || p[n - 1] != '\0')
			{
				if (n < capacity) { p[n] = '\0'; *dataSize = n + 1; }
				else { *dataSize = n + 1; r = ERROR_MORE_DATA; }
			}
		}
	}
	if (type)
		*type = (r == ERROR_SUCCESS || r == ERROR_MORE_DATA) ? valueType : REG_NONE;
	if (r != ERROR_SUCCESS && (flags & RRF_ZEROONFAILURE) && data && capacity)
		memset(data, 0, capacity);
	return r;
}
