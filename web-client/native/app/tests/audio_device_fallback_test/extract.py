# AV-23/AV-12: pull the code under test out of the tree's real sources (not copies) so the
# harness executes exactly what the client compiles:
#   install.inc : Audio::install's SWG_MINIAUDIO device-open block (from its s_maxDigitalMixerChannels line
#                 up to the "#else" that starts the Miles path), wrapped as bool installBlock()
#   enabled.inc : Audio::isEnabled and Audio::setEnabled bodies
#   driver.inc  : Audio::getMilesDigitalDriver body
#   bink.inc    : BinkVideoNamespace::install body (built with SWG_FFMPEG, as wasm builds it)
#   native.txt  : native's fallback WARNING text (first line of the retry), for the parity check
import sys, re
audio, bink, out = sys.argv[1:4]
a = open(audio).read(); b = open(bink).read()
i = a.index('\ts_maxDigitalMixerChannels = 64;')
j = a.index('\n#else', i)
open(out + '/install.inc', 'w').write('bool installBlock()\n{\n' + a[i:j] + '\n\treturn true;\n}\n')
with open(out + '/enabled.inc', 'w') as f:
    for old, new in (('bool Audio::isEnabled()', 'bool isEnabled()'), ('void Audio::setEnabled(bool const enabled)', 'void setEnabled(bool const enabled)')):
        k = a.index(old + '\n{')
        f.write('static ' + new + a[k + len(old):a.index('\n}\n', k)] + '\n}\n')
k = a.index('void *Audio::getMilesDigitalDriver()')
e = a.index('\n}\n', k)
open(out + '/driver.inc', 'w').write('void *getMilesDigitalDriver_()' + a[k + len('void *Audio::getMilesDigitalDriver()'):e] + '\n}\n')
k = b.index('bool BinkVideoNamespace::install(void *hMilesDigitalDriver)')
e = b.index('\n}\n', k)
open(out + '/bink.inc', 'w').write('bool binkInstall(void *hMilesDigitalDriver)' + b[k + len('bool BinkVideoNamespace::install(void *hMilesDigitalDriver)'):e] + '\n}\n')
m = re.search(r'WARNING\(true, \("(Audio:  Digital Audio - Attempting to use a generic stereo seting[^"%]*)', a[j:])
open(out + '/native.txt', 'w').write(m.group(1) if m else '')
