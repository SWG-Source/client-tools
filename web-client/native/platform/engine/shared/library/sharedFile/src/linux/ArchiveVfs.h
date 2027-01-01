#pragma once
// Bootstrap, one writer. Seal before starting the engine or any reader threads.
// Keep the sealed archive catalog stable while native handles are open.
extern "C" {
int swg_archive_add(char const* basename,char const* id,int length);
int swg_archive_seal();
int swg_archive_count();
}
