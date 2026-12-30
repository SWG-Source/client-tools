// Plays a known 16-bit multichannel buffer through waveOut (WAVE_FORMAT_EXTENSIBLE) to measure what
// Wine's audio path does to levels: channel c carries a 0.25-amplitude sine at 200*(c+1) Hz.
#include <windows.h>
#include <mmreg.h>


#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <vector>
int main(int argc, char **argv)
{
    int ch = argc > 1 ? atoi(argv[1]) : 6; DWORD mask = argc > 2 ? strtoul(argv[2], 0, 0) : 0x3F; int rate = 22050;
    WAVEFORMATEXTENSIBLE f{}; f.Format.wFormatTag = WAVE_FORMAT_EXTENSIBLE; f.Format.nChannels = ch; f.Format.nSamplesPerSec = rate;
    f.Format.wBitsPerSample = 16; f.Format.nBlockAlign = 2*ch; f.Format.nAvgBytesPerSec = rate*2*ch; f.Format.cbSize = 22;
    f.Samples.wValidBitsPerSample = 16; f.dwChannelMask = mask; f.SubFormat = GUID{0x00000001,0x0000,0x0010,{0x80,0x00,0x00,0xaa,0x00,0x38,0x9b,0x71}};
    HWAVEOUT h; MMRESULT r = waveOutOpen(&h, WAVE_MAPPER, &f.Format, 0, 0, CALLBACK_NULL);
    printf("open %d\n", r); if (r) return 1;
    int n = rate*2; std::vector<short> pcm(n*ch);
    for (int i = 0; i < n; ++i) for (int c = 0; c < ch; ++c) pcm[i*ch+c] = short(lrint(0.25*32767*sin(2*M_PI*200*(c+1)*i/rate)));
    WAVEHDR hdr{}; hdr.lpData = (LPSTR)pcm.data(); hdr.dwBufferLength = n*ch*2;
    waveOutPrepareHeader(h, &hdr, sizeof hdr); waveOutWrite(h, &hdr, sizeof hdr);
    while (!(hdr.dwFlags & WHDR_DONE)) Sleep(20);
    waveOutUnprepareHeader(h, &hdr, sizeof hdr); waveOutClose(h); return 0;
}
