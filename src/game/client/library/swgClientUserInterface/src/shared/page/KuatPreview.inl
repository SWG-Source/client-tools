// Development-only browser helper. World mode uses the isolated loopback relay.
#include <windows.h>
namespace KuatPreview
{
	struct Row { __int64 id; int length; wchar_t name[65]; };
	static Row rows[32];
	static int count;
	static HANDLE process, reader;

	bool world() { return getenv("SWG_PRIVATE_WORLD_TEST") != 0; }
	bool waiting = false;
	bool enabled()
	{
		static bool const active = getenv("SWG_KUAT_ROSTER_PREVIEW") != 0;
		return active && !world();
	}

	void stop()
	{
		if (process)
		{
			if (WaitForSingleObject(process, 0) == WAIT_TIMEOUT)
				TerminateProcess(process, 1);
			CloseHandle(process);
			process = 0;
		}
		if (reader)
		{
			CloseHandle(reader);
			reader = 0;
		}
	}

	bool start()
	{
		stop();
		count = 0;
		wchar_t path[MAX_PATH];
		DWORD size = GetModuleFileNameW(0, path, MAX_PATH);
		if (!size || size >= MAX_PATH || !wcsrchr(path, L'\\')) return false;
		wcsrchr(path, L'\\')[1] = 0;
		if (wcscat_s(path, L"account-login\\Swg.LoginProbe.exe")) return false;
		SECURITY_ATTRIBUTES sa = { sizeof(sa), 0, TRUE };
		HANDLE handles[2] = {};
		if (!CreatePipe(&reader, &handles[0], &sa, 16384)) return false;
		handles[1] = CreateFileW(L"NUL", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
			&sa, OPEN_EXISTING, 0, 0);
		STARTUPINFOEXW si = {};
		si.StartupInfo.cb = sizeof(si);
		si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
		si.StartupInfo.hStdOutput = handles[0];
		si.StartupInfo.hStdInput = si.StartupInfo.hStdError = handles[1];
		SIZE_T bytes = 0;
		InitializeProcThreadAttributeList(0, 1, 0, &bytes);
		si.lpAttributeList = static_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(HeapAlloc(GetProcessHeap(), 0, bytes));
		PROCESS_INFORMATION pi = {};
		wchar_t preview[] = L"Swg.LoginProbe.exe --kuat-preview";
		wchar_t game[] = L"Swg.LoginProbe.exe --world-test";
		wchar_t *command = world() ? game : preview;
		if (si.lpAttributeList && InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, &bytes))
		{
			if (handles[1] != INVALID_HANDLE_VALUE &&
				UpdateProcThreadAttribute(si.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
					handles, sizeof(handles), 0, 0) &&
				CreateProcessW(path, command, 0, 0, TRUE, CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT,
					0, 0, &si.StartupInfo, &pi))
			{
				CloseHandle(pi.hThread);
				process = pi.hProcess;
			}
			DeleteProcThreadAttributeList(si.lpAttributeList);
		}
		if (si.lpAttributeList) HeapFree(GetProcessHeap(), 0, si.lpAttributeList);
		CloseHandle(handles[0]);
		if (handles[1] != INVALID_HANDLE_VALUE) CloseHandle(handles[1]);
		if (!process) stop();
		return process != 0;
	}

	static bool readField(void *dst, DWORD length)
	{
		DWORD actual = 0;
		return ReadFile(reader, dst, length, &actual, 0) && actual == length;
	}

	int poll()
	{
		if (process && WaitForSingleObject(process, 0) == WAIT_TIMEOUT) return 0;
		DWORD status = 1;
		int n = 0;
		if (world())
		{
			char login[33] = {};
			char ticket[65] = {};
			bool const valid = process && GetExitCodeProcess(process, &status) && !status &&
				readField(&n, sizeof(n)) && n >= 3 && n <= 32 && readField(login, n) &&
				readField(ticket, 64) && strspn(login, "abcdefghijklmnopqrstuvwxyz0123456789") == size_t(n) &&
				strspn(ticket, "0123456789ABCDEF") == 64;
			stop();
			if (valid)
			{
				GameNetwork::setUserGuid("");
				GameNetwork::setUserName(login);
				GameNetwork::setUserPassword(ticket);
			}
			SecureZeroMemory(ticket, sizeof(ticket));
			return valid ? 1 : -1;
		}
		bool ok = process && GetExitCodeProcess(process, &status) && !status &&
			readField(&n, sizeof(n)) && n > 0 && n <= 32;
		for (int i = 0; ok && i < n; ++i)
		{
			Row &r = rows[i];
			ok = readField(&r.id, sizeof(r.id)) && r.id > 0 &&
				readField(&r.length, sizeof(r.length)) && r.length > 0 && r.length <= 64 &&
				readField(r.name, DWORD(r.length * sizeof(wchar_t)));
			if (ok) r.name[r.length] = 0;
		}
		stop();
		count = ok ? n : 0;
		return ok ? 1 : -1;
	}

	int size() { return count; }
	const wchar_t *name(int index) { return rows[index].name; }
}
