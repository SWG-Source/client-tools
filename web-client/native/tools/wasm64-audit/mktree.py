# Audit-only copy of the overlay tree: adds printf format attributes to SOE's variadic logging/format
# declarations so clang -Wformat checks their callers. Never used for a build.
import os, re, shutil, subprocess, sys
src, dst = sys.argv[1], sys.argv[2]
if os.path.exists(dst): shutil.rmtree(dst)
subprocess.check_call(['cp', '-a', src, dst])
E = {
 'engine/shared/library/sharedDebug/src/shared/PixCounter.h': [('set', 2), ('append', 2)],
 'engine/shared/library/sharedDebug/src/shared/Report.h': [('printf', 1)],
 'engine/shared/library/sharedDebug/src/shared/RemoteDebug.h': [('translateVarArgs', 1)],
 'engine/shared/library/sharedFile/src/shared/IndentedFileWriter.h': [('writeLineFormat', 2)],
 'engine/shared/library/sharedFoundation/src/shared/CrashReportInformation.h': [('addStaticText', 1)],
 'engine/shared/library/sharedFoundation/src/shared/Fatal.h': [('Fatal', 1), ('DebugFatal', 1), ('Warning', 1), ('WarningStackDepth', 2), ('ConsoleWarning', 1), ('WarningStrictFatal', 1)],
 'engine/shared/library/sharedFoundation/src/shared/FormattedString.h': [('sprintf', 2)],
 'engine/shared/library/sharedLog/src/shared/LogManager.h': [('log', 1)],
 'engine/shared/library/sharedNetwork/src/shared/Connection.h': [('setDisconnectReason', 2)],
 'engine/client/library/clientGame/src/shared/HTTPpost/TCPConnection.h': [('printf', 2)],
 'external/3rd/library/ui/src/shared/core/UiReport.h': [('printf', 1)],
}
for rel, fns in E.items():
    p = os.path.join(dst, rel); s = open(p, newline='').read()
    for name, i in fns:
        pat = re.compile(r'(\b' + name + r'\s*\([^;{)]*\.\.\.\s*\)\s*(?:const)?)\s*;')
        s, n = pat.subn(lambda m: m.group(1) + ' __attribute__((format(printf, %d, %d)));' % (i, i + 1), s, count=1)
        assert n == 1, (rel, name)
    os.unlink(p); open(p, 'w', newline='').write(s)
print('audit tree', dst)
