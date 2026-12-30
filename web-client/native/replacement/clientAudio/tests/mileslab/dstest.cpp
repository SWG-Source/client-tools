// DirectSound downmix probe: an N-channel WAVE_FORMAT_EXTENSIBLE secondary buffer (channel c = 0.25 sine at
// 200*(c+1) Hz) mixed by dsound into whatever the device offers. Run with a 2-channel capture to read the
// fold-down matrix that dsound applies (Wine models it on recordings of Windows' dsound downmix).
#include <windows.h>
#include <mmreg.h>
#include <dsound.h>
#include <cmath>
#include <cstdio>
#include <cstdlib>
int main(int argc, char **argv)
{
    int ch = argc > 1 ? atoi(argv[1]) : 6; DWORD mask = argc > 2 ? strtoul(argv[2], 0, 0) : 0x3F; int rate = 22050;
    IDirectSound8 *ds = nullptr;
    if (FAILED(DirectSoundCreate8(nullptr, &ds, nullptr))) { printf("create failed\n"); return 1; }
    ds->SetCooperativeLevel(GetDesktopWindow(), DSSCL_PRIORITY);
    DWORD spk = 0; ds->GetSpeakerConfig(&spk); printf("speakerconfig 0x%lx\n", spk);
    WAVEFORMATEXTENSIBLE f{}; f.Format.wFormatTag = WAVE_FORMAT_EXTENSIBLE; f.Format.nChannels = ch; f.Format.nSamplesPerSec = rate;
    f.Format.wBitsPerSample = 16; f.Format.nBlockAlign = 2*ch; f.Format.nAvgBytesPerSec = rate*2*ch; f.Format.cbSize = 22;
    f.Samples.wValidBitsPerSample = 16; f.dwChannelMask = mask;
    f.SubFormat = GUID{0x00000001,0x0000,0x0010,{0x80,0x00,0x00,0xaa,0x00,0x38,0x9b,0x71}};
    int n = rate*2;
    DSBUFFERDESC d{}; d.dwSize = sizeof d; d.dwFlags = DSBCAPS_GLOBALFOCUS | DSBCAPS_GETCURRENTPOSITION2; d.dwBufferBytes = n*ch*2; d.lpwfxFormat = &f.Format;
    IDirectSoundBuffer *b = nullptr; HRESULT hr = ds->CreateSoundBuffer(&d, &b, nullptr);
    printf("buffer hr 0x%lx\n", hr); if (FAILED(hr)) return 1;
    void *p1, *p2; DWORD l1, l2; b->Lock(0, d.dwBufferBytes, &p1, &l1, &p2, &l2, 0);
    short *pcm = (short *)p1;
    for (int i = 0; i < n; ++i) for (int c = 0; c < ch; ++c) pcm[i*ch+c] = short(lrint(0.25*32767*sin(2*M_PI*200*(c+1)*i/rate)));
    b->Unlock(p1, l1, p2, l2);
    b->Play(0, 0, 0);
    Sleep(2300);
    b->Stop(); b->Release(); ds->Release(); return 0;
}
