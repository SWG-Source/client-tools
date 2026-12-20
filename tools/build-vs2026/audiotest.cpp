#include "../../src/engine/client/library/clientAudio/src/win32/GameAudio.h"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <vector>
#include <fcntl.h>
#include <io.h>
#include <windows.h>

#define CHECK(expr) do { if (!(expr)) { fprintf(stderr,"Failure line %d: %s\n", __LINE__, #expr); exit(1); } } while (0)
static int callbacks;
static void __stdcall finished(HSAMPLE voice)
{
    ++callbacks;
    AIL_release_sample_handle(voice);
}

static std::vector<unsigned char> testMixer(HDIGDRIVER driver)
{
    // 100ms of constant mono PCM at 24 kHz.
    unsigned char wave[] = {
        'R','I','F','F', 0xe4,18,0,0, 'W','A','V','E','f','m','t',' ',
        16,0,0,0,1,0,1,0,192,93,0,0,128,187,0,0,2,0,16,0,
        'd','a','t','a',192,18,0,0
    };
    std::vector<unsigned char> data(wave, wave+sizeof(wave));
    for (int i=0; i<2400; ++i) { data.push_back(0); data.push_back(64); }
    HSAMPLE v = AIL_allocate_sample_handle(driver);
    CHECK(v && !AIL_set_named_sample_file(v, nullptr, nullptr, 0, 0));
    CHECK(AIL_set_named_sample_file(v, ".wav", data.data(), unsigned(data.size()), 0));
    CHECK(AIL_sample_playback_rate(v)==24000);
    int total, current;
    AIL_sample_ms_position(v,&total,&current);
    CHECK(total==100 && current==0);
    float pcm[9600];
    AIL_set_sample_volume_levels(v,0.5f,1);
    AIL_set_sample_3D_position(v,10,0,0);
    AIL_start_sample(v);
    GameAudio::mix(pcm,480);
    CHECK(pcm[0]==0 && fabs(pcm[1]-0.5f)<0.001f);
    GameAudio::listener(0,0,0,0,0,-1,0,1,0);
    GameAudio::mix(pcm,480);
    CHECK(fabs(pcm[0]-0.25f)<0.001f && pcm[1]==0);
    AIL_set_sample_obstruction(v,0.5f);
    AIL_set_sample_occlusion(v,0.5f);
    GameAudio::mix(pcm,480);
    CHECK(fabs(pcm[0]-0.0625f)<0.001f);
    AIL_set_sample_ms_position(v,50);
    AIL_set_sample_playback_rate(v,48000);
    GameAudio::mix(pcm,480);
    AIL_sample_ms_position(v,&total,&current);
    CHECK(current==70);
    AIL_set_sample_loop_count(v,0);
    AIL_set_sample_loop_block(v,0,2422);
    AIL_start_sample(v);
    GameAudio::mix(pcm,4800);
    CHECK(AIL_sample_status(v)==SMP_PLAYING);
    AIL_stop_sample(v);
    GameAudio::mix(pcm,480);
    CHECK(pcm[0]==0 && pcm[1]==0);
    AIL_set_sample_loop_block(v,0,-1);
    AIL_set_sample_loop_count(v,2);
    AIL_register_EOS_callback(v,finished);
    AIL_start_sample(v);
    GameAudio::mix(pcm,2401);
    CHECK(AIL_sample_status(v)==SMP_PLAYING);
    GameAudio::mix(pcm,2400);
    CHECK(callbacks==0 && AIL_sample_status(v)==SMP_DONE);
    GameAudio::service();
    GameAudio::service();
    CHECK(callbacks==1);
    puts("Mixer controls, spatial orientation, loops, rate, seek and callback release passed");
    return data;
}

int main()
{
    _setmode(_fileno(stdin), _O_BINARY);
    HDIGDRIVER driver = GameAudio::start(true);
    CHECK(driver);
    auto wave = testMixer(driver);
    int count=0, failed=0, audible=0;
    unsigned size;
    while (fread(&size, sizeof(size), 1, stdin)==1 && size)
    {
        CHECK(size <= 32*1024*1024);
        std::vector<unsigned char> data(size);
        CHECK(fread(data.data(),1,size,stdin)==size);
        HSAMPLE v=AIL_allocate_sample_handle(driver);
        if (!AIL_set_named_sample_file(v,nullptr,data.data(),size,0))
        {
            printf("Failed input %d\n",count);
            ++failed;
        }
        else
        {
            AIL_start_sample(v);
            float pcm[2048];
            bool signal=false;
            for (int i=0;i<6 && !signal;++i)
            {
                GameAudio::mix(pcm,1024);
                for (float sample:pcm)
                {
                    CHECK(std::isfinite(sample));
                    if (fabs(sample)>0.00001f) signal=true;
                }
            }
            if (signal) ++audible;
        }
        AIL_release_sample_handle(v);
        ++count;
    }
    printf("%d archive samples, %d decoder failures, %d with signal in first 128ms\n",count,failed,audible);
    GameAudio::shutdown();
    driver = GameAudio::start();
    CHECK(driver);
    HSAMPLE muted = AIL_allocate_sample_handle(driver);
    CHECK(AIL_set_named_sample_file(muted, ".wav", wave.data(), unsigned(wave.size()), 0));
    AIL_set_sample_volume_levels(muted, 0, 0);
    AIL_start_sample(muted);
    for (int i=0; i<100 && AIL_sample_status(muted)==SMP_PLAYING; ++i)
        Sleep(20);
    int total=0, current=0;
    AIL_sample_ms_position(muted, &total, &current);
    printf("Muted Windows playback advanced %d/%d ms, last callback interval %d ms\n",current,total,GameAudio::delay());
    CHECK(total==100 && current==100 && AIL_sample_status(muted)==SMP_DONE);
    AIL_release_sample_handle(muted);
    GameAudio::shutdown();
    puts("Default Windows playback device ran a silent callback and shut down");
    return failed || !count || !audible;
}
