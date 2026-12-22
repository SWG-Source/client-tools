#pragma once

#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <psapi.h>
#include <cstdio>
#pragma comment(lib, "psapi.lib")

namespace SceneVisibility
{
	// Aggregated per camera. No object names, locations or account data.
	struct NativeStats
	{
		struct Counts
		{
			unsigned views, candidates, depthSkipped, smallSkipped, submitted;
			unsigned sizeTested, coverage[5];
			long long build, select;
		};
		Counts counts = {};
		long long frequency = 0, start = 0;

		static long long now()
		{
			LARGE_INTEGER value = {};
			QueryPerformanceCounter(&value);
			return value.QuadPart;
		}

		explicit NativeStats(bool enabled)
		{
			LARGE_INTEGER f = {};
			if (enabled && QueryPerformanceFrequency(&f)) frequency = f.QuadPart;
		}

		void finish(bool depth, bool coverage)
		{
			if (!frequency) return;
			++counts.views;
			long long const end = now();
			if (!start) start = end;
			if (end-start < frequency) return;
			PROCESS_MEMORY_COUNTERS memory = {};
			GetProcessMemoryInfo(GetCurrentProcess(), &memory, sizeof(memory));
			FILE *file = nullptr;
			if (fopen_s(&file,"native-visibility-v2.csv","a") == 0)
			{
				if (fseek(file,0,SEEK_END) == 0 && ftell(file) == 0)
					fprintf(file,"pid,tick_ms,depth,coverage,views,candidates,depth_skipped,small_skipped,submitted,build_ms_per_view,select_ms_per_view,working_set_kib,size_tested,non_static,protected_static,unstable_mesh,direct_small,detail_small\n");
				double const scale = 1000.0 / double(frequency) / counts.views;
				fprintf(file,"%lu,%lu,%d,%d,%u,%u,%u,%u,%u,%.5f,%.5f,%lu,%u,%u,%u,%u,%u,%u\n",
					GetCurrentProcessId(),GetTickCount(),int(depth),int(coverage),counts.views,
					counts.candidates,counts.depthSkipped,counts.smallSkipped,counts.submitted,
					double(counts.build)*scale,double(counts.select)*scale,
					static_cast<unsigned long>(memory.WorkingSetSize/1024),counts.sizeTested,
					counts.coverage[0],counts.coverage[1],counts.coverage[2],counts.coverage[3],counts.coverage[4]);
				fclose(file);
			}
			counts = {};
			start = end;
		}
	};
}
