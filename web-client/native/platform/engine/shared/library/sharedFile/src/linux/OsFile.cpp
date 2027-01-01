#define SWG_CRT_C99_SNPRINTF 1  // platform emulation written for C99 snprintf results (win32api/WasmCrtSnprintf.h)
// Single-binary client: replace src/linux/OsFile.cpp only. Native TreeFile,
// SearchTOC, SearchTree, FileStreamer, compression and member cursors remain.
// Native win32/OsFile.cpp includes FirstSharedFile.h: FATAL/WARNING (sharedFoundation Fatal.h) and the engine allocator.
#include "sharedFile/FirstSharedFile.h"
#include "sharedFile/OsFile.h"
#include "ArchiveVfs.h"
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <sys/stat.h>
#include <unistd.h>
#if defined(__EMSCRIPTEN__)
#include <emscripten/console.h>
#include <emscripten/em_js.h>
#include <emscripten/emscripten.h>
#include <emscripten/threading.h>
#include <math.h>
#else
#define EMSCRIPTEN_KEEPALIVE
#endif
namespace {
constexpr int kLimit=4096, kName=260, kToken=32;
struct File {char name[kName];char id[kToken+1];int size;};
File files[kLimit];
int count;
int sealed;
bool ready(){return __atomic_load_n(&sealed,__ATOMIC_ACQUIRE)!=0;}

const char* relative(const char* path) {
    if(!path)return nullptr;
    while(path[0]=='.'&&(path[1]=='/'||path[1]=='\\'))path+=2;
    return path;
}
// Native OsFile (win32) opens any relative path through CreateFile: archives (.tre/.toc)
// and the loose files TreeFile's SearchAbsolute finds (ui/, datatables/, object/, string/...).
// Names are relative, case-insensitive (lowercased) and use '/' ('\\' accepted); empty,
// '.' and '..' segments and absolute paths are refused.
bool canonical(const char* name,char *out) {
    if(!name||name[0]=='/'||name[0]=='\\')return false;
    int seg=0;
    for(int i=0;i<kName;++i){
        char c=name[i];
        if(c=='\\')c='/';
        if(!c||c=='/'){
            if(seg==0)return false;
            if(seg==1&&out[i-1]=='.')return false;
            if(seg==2&&out[i-1]=='.'&&out[i-2]=='.')return false;
            out[i]=c;
            if(!c)return true;
            seg=0;
            continue;
        }
        if(c>='A'&&c<='Z')c+='a'-'A';
        if(!(c=='.'||c=='_'||c=='-'||(c>='a'&&c<='z')||(c>='0'&&c<='9')))return false;
        out[i]=c;
        ++seg;
    }
    return false;
}
int locate(const char* path) {
    char local[kName];
    if(!ready()||!canonical(relative(path),local))return -1;
    for(int i=0;i<count;++i)if(!strcmp(files[i].name,local))return i;
    return -1;
}
}
// ----------------------------------------------------------------------
// Writable game folder (P12). Native OsFile opens every name through CreateFile relative to the current
// directory (the game folder), so a file the client wrote there itself (Os::writeFile/Iff::write, fopen:
// local_machine_options.iff, profiles/<login>/<galaxy>/..., keymaps, macros) is what TreeFile's
// SearchAbsolute finds next, ahead of an archive member of the same name. In the port the client writes
// through POSIX into the file system under the current directory (/swg, library_swg_userfs.js), so OsFile
// looks there first and only then in the sealed archive catalog above.
// The folder's names are indexed here and rescanned only when library_swg_userfs.js has bumped
// swg_userfs_generation (a name was created, removed or renamed), so a lookup costs no proxied syscall.
// Without that library (generation stays 0) the folder is scanned once, at the first lookup.
namespace userfs {
int generation;                       // Atomics.add from the page's main thread; read with acquire here
pthread_mutex_t mutex=PTHREAD_MUTEX_INITIALIZER;
int scanned=-1;                       // generation of the index; -1 = never scanned
struct Entry {char *key;char *path;};
Entry *entries;
int used,capacity;
int scans;                            // full rescans (swg_userfs_scans, tests)
// FILES-17: change journal. Native CreateFile looks up one path; a full recursive rescan (lstat per entry) under this
// mutex on every name change blocked every loader thread. library_swg_userfs.js (main thread, the only writer) now
// records each change of generation g in journal[g%kJournal] before it publishes g: op kAdd/kDel with the file's
// folder-relative, case-preserved path, kNone (a directory came or went: the index holds files only) or kFull
// (anything else: a directory rename, attach). refresh() applies the entries since the last index incrementally and
// rescans only on kFull, a lapped ring (more than kJournal changes behind) or a torn entry (seq checked before and
// after the copy, seqlock style). Without the library's journal (seq never matches) it rescans as before.
constexpr int kJournal=256, kJournalPath=512;
enum {kNone=0,kAdd=1,kDel=2,kFull=3};
struct Change {int seq;int op;char path[kJournalPath];};
Change journal[kJournal];

// Windows path rules for a relative name: '\\' or '/', empty and "." segments ignored, ".." refused
// (it leaves the game folder), absolute and drive paths refused, characters Windows forbids refused.
// The key is ASCII-lowercased: NTFS compares names case-insensitively.
bool key(const char *name,char *out,int size){
    if(!name||!*name||name[0]=='/'||name[0]=='\\'||(name[0]&&name[1]==':'))return false;
    int o=0;
    for(const char *p=name;;){
        while(*p=='/'||*p=='\\')++p;
        if(!*p)break;
        const char *e=p;
        while(*e&&*e!='/'&&*e!='\\')++e;
        const int n=static_cast<int>(e-p);
        if(n==1&&p[0]=='.'){p=e;continue;}
        if(n==2&&p[0]=='.'&&p[1]=='.')return false;
        if(o&&o<size)out[o++]='/';
        for(;p<e;++p){
            unsigned char c=static_cast<unsigned char>(*p);
            if(c<0x20||strchr("<>:\"|?*",c))return false;
            if(o>=size-1)return false;
            out[o++]=static_cast<char>(c>='A'&&c<='Z'?c+('a'-'A'):c);
        }
    }
    if(!o)return false;
    out[o]=0;
    return true;
}
// The index is engine-allocated (operator new -> MemoryManager), so running out of memory takes the allocator's own
// FATAL path, as every native allocation does; there is no separate abort here (files lane, 2026-12-21).
char *copy(char const *text){
    const size_t n=strlen(text)+1;
    char *const out=new char[n];
    memcpy(out,text,n);
    return out;
}
void add(char const *path){
    char k[kName];
    if(!key(path,k,kName))return;
    if(used==capacity){
        const int grown=capacity?capacity*2:64;
        Entry *const bigger=new Entry[grown];
        if(used)memcpy(bigger,entries,sizeof(Entry)*used);
        delete [] entries;
        entries=bigger;capacity=grown;
    }
    entries[used].key=copy(k);
    entries[used].path=copy(path);
    ++used;
}
void scan(char const *dir,int depth){
    DIR *const d=opendir(*dir?dir:".");
    if(!d)return;
    while(dirent const *e=readdir(d)){
        if(!strcmp(e->d_name,".")||!strcmp(e->d_name,".."))continue;
        char path[1024];
        if(snprintf(path,sizeof path,"%s%s%s",dir,*dir?"/":"",e->d_name)>=static_cast<int>(sizeof path))continue;
        struct stat st;
        if(lstat(path,&st)!=0)continue;
        if(S_ISDIR(st.st_mode)){if(depth<32)scan(path,depth+1);}
        else if(S_ISREG(st.st_mode))add(path);
    }
    closedir(d);
}
int byKey(void const *a,void const *b){return strcmp(static_cast<Entry const*>(a)->key,static_cast<Entry const*>(b)->key);}
void rescan(){
    for(int i=0;i<used;++i){delete [] entries[i].key;delete [] entries[i].path;}
    used=0;
    scan("",0);
    qsort(entries,used,sizeof(Entry),byKey);
    ++scans;
}
// Index position of key k, or where it would go (sorted by key).
int lowerBound(char const *k){
    int lo=0,hi=used;
    while(lo<hi){const int mid=(lo+hi)/2;if(strcmp(entries[mid].key,k)<0)lo=mid+1;else hi=mid;}
    return lo;
}
void insertSorted(char const *path){
    char k[kName];
    if(!key(path,k,kName))return;
    const int at=lowerBound(k);
    if(at<used&&!strcmp(entries[at].key,k)){delete [] entries[at].path;entries[at].path=copy(path);return;}
    add(path);                                   // appends (grows the array) ...
    const Entry e=entries[used-1];               // ... then moves it into place
    memmove(entries+at+1,entries+at,sizeof(Entry)*(used-1-at));
    entries[at]=e;
}
void removeKey(char const *path){
    char k[kName];
    if(!key(path,k,kName))return;
    const int at=lowerBound(k);
    if(at>=used||strcmp(entries[at].key,k))return;
    delete [] entries[at].key;delete [] entries[at].path;
    memmove(entries+at,entries+at+1,sizeof(Entry)*(used-1-at));
    --used;
}
// Applies journal entries scanned+1..g; false = a full rescan is needed.
bool replay(int g){
    if(scanned<0||g<scanned||g-scanned>kJournal)return false;
    for(int s=scanned+1;s<=g;++s){
        Change &c=journal[s%kJournal];
        if(__atomic_load_n(&c.seq,__ATOMIC_ACQUIRE)!=s)return false;
        const int op=c.op;
        char path[kJournalPath];
        memcpy(path,c.path,kJournalPath);path[kJournalPath-1]=0;
        if(__atomic_load_n(&c.seq,__ATOMIC_ACQUIRE)!=s)return false;   // overwritten while copied
        if(op==kAdd)insertSorted(path);
        else if(op==kDel)removeKey(path);
        else if(op!=kNone)return false;
    }
    return true;
}
// Caller holds mutex.
void refresh(){
    const int g=__atomic_load_n(&generation,__ATOMIC_ACQUIRE);
    if(scanned!=-1&&(g==scanned||g==0))return;
    if(!replay(g))rescan();
    scanned=g;
}
// The folder's real (case-preserved) path for a name, if the client's folder has that file.
bool find(char const *name,char *path,int size){
    char k[kName];
    if(!key(name,k,kName))return false;
    pthread_mutex_lock(&mutex);
    refresh();
    Entry probe={k,nullptr};
    Entry const *const e=static_cast<Entry const*>(bsearch(&probe,entries,used,sizeof(Entry),byKey));
    const bool found=e&&static_cast<int>(strlen(e->path))<size;
    if(found)strcpy(path,e->path);
    pthread_mutex_unlock(&mutex);
    return found;
}
// A regular file of the folder: its path and current size.
bool stat(char const *name,char *path,int size,struct stat *st){
    return find(name,path,size)&&::stat(path,st)==0&&S_ISREG(st->st_mode);
}
// Folder files are OsFile handles -2-fd (catalog rows are >= 0).
inline bool isUser(int handle){return handle<0;}
inline int fdOf(int handle){return -2-handle;}
int length(int handle){
    struct stat st;
    return fstat(fdOf(handle),&st)==0?static_cast<int>(st.st_size):0;
}
}
extern "C" EMSCRIPTEN_KEEPALIVE int *swg_userfs_generation(){return &userfs::generation;}
// The change journal library_swg_userfs.js fills: kJournal entries of {int seq; int op; char path[512]}.
extern "C" EMSCRIPTEN_KEEPALIVE void *swg_userfs_journal(){return userfs::journal;}
extern "C" EMSCRIPTEN_KEEPALIVE int swg_userfs_scans(){
    pthread_mutex_lock(&userfs::mutex);const int n=userfs::scans;pthread_mutex_unlock(&userfs::mutex);return n;
}

extern "C" int swg_archive_add(const char* name,const char* id,int length){
    if(ready()||count>=kLimit||length<1||!id)return 0;
    File temp={};
    if(!canonical(name,temp.name))return 0;
    // Archives need at least a TRE/TOC header; loose files (e.g. a 24-byte IFF) only need bytes.
    const int n=static_cast<int>(strlen(temp.name));
    const bool archive=n>4&&(!strcmp(temp.name+n-4,".tre")||!strcmp(temp.name+n-4,".toc"));
    if(archive&&length<36)return 0;
    for(int i=0;i<kToken;++i){
        const char c=id[i];
        if(!((c>='a'&&c<='f')||(c>='0'&&c<='9')))return 0;
        temp.id[i]=c;
    }
    if(id[kToken])return 0;
    for(int i=0;i<count;++i)
        if(!strcmp(files[i].name,temp.name)||!strcmp(files[i].id,temp.id))return 0;
    temp.size=length;
    files[count++]=temp;
    return 1;
}
extern "C" int swg_archive_seal(){
    if(ready()||!count)return 0;
    __atomic_store_n(&sealed,1,__ATOMIC_RELEASE);
    return count;
}
extern "C" int swg_archive_count(){return ready()?count:0;}

#if defined(__EMSCRIPTEN__)
// Runs in a dedicated worker or pthread, never a synchronously proxied DOM call. Reads exactly
// [offset, offset+length) of the immutable per-install row ID into dest. Caching lives in the shared archive
// block cache below (wasm memory, every thread), not in this worker's JS heap.
// wasm64 (Memory64): EM_JS pointer arguments arrive as BigInt, so token/dest are converted to Numbers, and the
// destination offset is used as is (dest>>>0 would wrap addresses at 4 GiB). wasm32 text unchanged.
EM_JS(int, swg_archive_pull,(char const* token,int offset,int length,int total,void *dest),{
#if defined(__wasm64__)
    token=Number(token);dest=Number(dest);
#endif
    const id=UTF8ToString(token);
    try {
        if(typeof document!=='undefined')return 0;
#ifdef SWG_ARCHIVE_OFFLINE
        const request=globalThis.__swgQaWorkerRead;
        if(typeof request!=='function')return 0;
#else
        if(typeof XMLHttpRequest==='undefined'||typeof WorkerGlobalScope==='undefined'||
           !(self instanceof WorkerGlobalScope))return 0;
        const origin=self.location.origin;
        if(!origin.startsWith('http://127.0.0.1:'))return 0;
#endif
        const last=offset+length-1;
        // FILES-03: native ReadFile FATALs only on a real disk error; a dropped connection, a 5xx/502 while the local
        // gateway restarts, or a short body is transient here. Retry the same exact range with backoff (~9 s in all)
        // before the caller takes the FATAL ReadFile path. The worker blocks meanwhile, as a slow disk read would.
        // globalThis.__swgArchiveRetryWaits (ms list) overrides the schedule for tests.
        const waits=globalThis.__swgArchiveRetryWaits||[50,100,200,400,800,1600,2000,2000,2000];
        // A synchronous request can only be limited as a whole: 10 s, and what the bytes take at 16 KiB/s. One that runs
        // out isn't repeated, because the reader has asked twice before.
        const limit=(globalThis.__swgArchiveQuietMs||10000)+length/16;
        let value=null,late=false;
        for(let attempt=0;;++attempt){
            try{
#ifdef SWG_ARCHIVE_OFFLINE
                value=request(id,offset,last,total);
#else
                const url=origin+'/native/archive/'+id;
                const xhr=new XMLHttpRequest();
                xhr.open('GET',url,false);
                xhr.responseType='arraybuffer';
                xhr.setRequestHeader('X-SWG-Archive','range-v1');
                xhr.setRequestHeader('Range','bytes='+offset+'-'+last);
                xhr.timeout=limit;
                const begin=performance.now();
                try{xhr.send(null);}catch(e){late=performance.now()-begin>=limit*0.9;throw e;}
                value=(xhr.status===206&&xhr.responseURL===url&&
                  xhr.getResponseHeader('Content-Range')==='bytes '+offset+'-'+last+'/'+total&&
                  !xhr.getResponseHeader('Content-Encoding'))?new Uint8Array(xhr.response):null;
#endif
            }catch(_){value=null;}
            if(value instanceof Uint8Array&&value.byteLength===length)break;
            if(late||attempt>=waits.length)return 0;
            Module['nativeArchiveRetries']=(Module['nativeArchiveRetries']|0)+1;
            // Synchronous sleep: this is a worker (pthread), where Atomics.wait may block.
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,waits[attempt]);
        }
#if defined(__wasm64__)
        new Uint8Array(wasmMemory.buffer,dest,length).set(value);
#else
        new Uint8Array(wasmMemory.buffer,dest>>>0,length).set(value);
#endif
        return length;
    }catch(_){return 0;}
});
#else
extern "C" int swg_archive_pull(char const*,int,int,int,void*);
#endif

// ----------------------------------------------------------------------
// Shared archive block cache (P12 parity, 2026-12-21). Native reads TRE/TOC files from the local disk through the
// OS page cache: a re-read or a read near a recent one costs microseconds. Here each miss is a synchronous HTTP
// Range request (~1.5-2.3 ms), so this cache plays the page cache's part: one bounded LRU of fixed blocks keyed by
// (catalog row, block), shared by every thread (it lives in wasm memory; a per-worker JS slot missed almost every
// interleaved read). A miss fetches the missing blocks it needs in ONE Range request (adjacent misses coalesced, at
// most kMaxPull, the server's range limit), plus read-ahead when the cursor reads sequentially, as the kernel's
// read-ahead does (none for random-access opens: FILE_FLAG_RANDOM_ACCESS disables it natively).
// The cap defaults to SWG_ARCHIVE_CACHE_MIB (96 MiB) and can be changed with swg_archive_cache_limit(bytes);
// the browser's memory budget (~11 GiB) is the constraint. Bytes are copied out under the lock; pulls run
// unlocked, so a block two threads miss at once is fetched twice and inserted once (both copies are the same
// immutable bytes).
#ifndef SWG_ARCHIVE_CACHE_MIB
#define SWG_ARCHIVE_CACHE_MIB 96
#endif
namespace archivecache {
constexpr int kBlock=64*1024, kMaxPull=512*1024, kBuckets=8192;
constexpr int kStreamChunk=128*1024;     // FileStreamerThread.cpp cms_maxReadSize
// Keep small, frequently read archives resident so streaming large textures cannot evict them.
// Archives up to kSmallArchive are fetched in full spans and share the kKeep budget beside the cap.
constexpr int kSmallArchive=4*1024*1024;
constexpr uint64_t kKeep=16*1024*1024;
struct Node {uint64_t key;int size;bool stays;unsigned char *bytes;Node *prev,*next,*chain;};
pthread_mutex_t mutex=PTHREAD_MUTEX_INITIALIZER;
Node *buckets[kBuckets];
Node *head,*tail;                       // head = most recently used
uint64_t limit=static_cast<uint64_t>(SWG_ARCHIVE_CACHE_MIB)*1024*1024;
uint64_t resident,peak,pulls,pulledBytes,hits,misses,evictions,kept;

bool smallArchive(int row){
    const int n=static_cast<int>(strlen(files[row].name));
    return files[row].size<=kSmallArchive&&n>4&&(!strcmp(files[row].name+n-4,".tre")||!strcmp(files[row].name+n-4,".toc"));
}
inline uint64_t keyOf(int row,int block){return (static_cast<uint64_t>(static_cast<uint32_t>(row))<<32)|static_cast<uint32_t>(block);}
inline unsigned bucketOf(uint64_t k){k*=0x9E3779B97F4A7C15ull;return static_cast<unsigned>(k>>51)&(kBuckets-1);}
// Caller holds mutex.
Node *find(uint64_t k){
    for(Node *n=buckets[bucketOf(k)];n;n=n->chain)if(n->key==k)return n;
    return nullptr;
}
void unlink(Node *n){
    if(n->prev)n->prev->next=n->next;else head=n->next;
    if(n->next)n->next->prev=n->prev;else tail=n->prev;
    n->prev=n->next=nullptr;
}
void pushFront(Node *n){
    n->prev=nullptr;n->next=head;
    if(head)head->prev=n;else tail=n;
    head=n;
}
void drop(Node *n){
    unlink(n);
    for(Node **p=&buckets[bucketOf(n->key)];*p;p=&(*p)->chain)if(*p==n){*p=n->chain;break;}
    resident-=static_cast<uint64_t>(n->size);
    free(n->bytes);free(n);
    ++evictions;
}
void trim(uint64_t room){while(tail&&resident+room>limit)drop(tail);}
// Copy [at, at+n) of a cached block; false on a miss.
bool copy(int row,int block,int at,int n,unsigned char *out){
    pthread_mutex_lock(&mutex);
    Node *const b=find(keyOf(row,block));
    const bool hit=b&&at+n<=b->size;
    if(hit){if(!b->stays){unlink(b);pushFront(b);}memcpy(out,b->bytes+at,n);++hits;}
    else ++misses;
    pthread_mutex_unlock(&mutex);
    return hit;
}
bool has(int row,int block){
    pthread_mutex_lock(&mutex);
    const bool r=find(keyOf(row,block))!=nullptr;
    pthread_mutex_unlock(&mutex);
    return r;
}
void insert(int row,int block,unsigned char const *src,int size){
    if(static_cast<uint64_t>(size)>limit)return;
    unsigned char *const bytes=static_cast<unsigned char*>(malloc(size));
    Node *const node=static_cast<Node*>(malloc(sizeof(Node)));
    if(!bytes||!node){free(bytes);free(node);return;}   // no room: the read still succeeds, uncached
    memcpy(bytes,src,size);
    pthread_mutex_lock(&mutex);
    const uint64_t k=keyOf(row,block);
    if(find(k)||static_cast<uint64_t>(size)>limit){pthread_mutex_unlock(&mutex);free(bytes);free(node);return;}
    const bool stays=smallArchive(row)&&kept+static_cast<uint64_t>(size)<=kKeep;
    if(!stays)trim(static_cast<uint64_t>(size));
    node->stays=stays;node->key=k;node->size=size;node->bytes=bytes;node->prev=node->next=nullptr;
    unsigned const h=bucketOf(k);node->chain=buckets[h];buckets[h]=node;
    if(stays)kept+=static_cast<uint64_t>(size);
    else{
        pushFront(node);
        resident+=static_cast<uint64_t>(size);
        if(resident>peak)peak=resident;
    }
    pthread_mutex_unlock(&mutex);
}
void counted(int bytes){
    pthread_mutex_lock(&mutex);
    ++pulls;pulledBytes+=static_cast<uint64_t>(bytes);
    pthread_mutex_unlock(&mutex);
}
}
// Cache cap in bytes (evicts down to it now); 0 keeps the current cap. Returns the cap in effect.
extern "C" EMSCRIPTEN_KEEPALIVE double swg_archive_cache_limit(double bytes){
    using namespace archivecache;
    pthread_mutex_lock(&mutex);
    if(bytes>0){limit=static_cast<uint64_t>(bytes);trim(0);}
    const double r=static_cast<double>(limit);
    pthread_mutex_unlock(&mutex);
    return r;
}
// Counters for probes and tests: pulls, pulled bytes, hits, misses, resident, peak resident, cap, evictions.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_archive_cache_stats(double *out){
    using namespace archivecache;
    pthread_mutex_lock(&mutex);
    const uint64_t v[8]={pulls,pulledBytes,hits,misses,resident,peak,limit,evictions};
    pthread_mutex_unlock(&mutex);
    for(int i=0;i<8;++i)out[i]=static_cast<double>(v[i]);
}

// ----------------------------------------------------------------------
// P12: archive reads from OPFS copies of the user's own TRE files (opt-in; off by default).
// Native reads archive bytes from the local disk through the page cache. Copies are content-addressed (Codex protocol,
// board 21 Dec 18:03): the loader pins each archive row to its whole-file SHA-256 (swg_archive_opfs_pin, after
// swg_archive_seal), and one reader pthread opens a read-only FileSystemSyncAccessHandle only to
// "swg-archives/v1-<sha256>" with the catalog's exact size. Raw-named and unpinned files are never opened, so a
// replaced archive of the same size, or another install or profile, cannot be served stale bytes: its digest
// names a different copy. The reader serves each pull with a synchronous handle.read() straight into wasm memory while
// the caller blocks on a futex. Unpinned rows, rows without their copy, reads made while the reader is still opening,
// and any failed read fall back to the existing Range-request path (swg_archive_pull), so it never loses a byte.
// The loader turns it on once (swg_archive_opfs_enable); with it off no thread is created and every read takes the
// unchanged path (the same-binary off control). The VFS names, paths and priorities are unchanged.
namespace opfs {
struct Control {
    int state;          // 0 idle, 1 request posted, 2 result ready
    int file, offset, length, result;
    int status;         // 0 off, 1 opening, 2 ready (>= 1 copy open), -1 failed / no copies
    int opened;         // copies opened
    int pad;
    double dest;        // destination address (exact below 2^53)
    signed char have[kLimit];
};
static_assert(offsetof(Control,dest)==32&&offsetof(Control,have)==40,"layout read by the reader's JS");
alignas(8) Control control;
pthread_mutex_t mutex=PTHREAD_MUTEX_INITIALIZER;
char pins[kLimit][65];  // lowercase hex SHA-256 per pinned archive row; empty = unpinned
char *names;
int *sizes;
int reads,fallbacks;    // diagnostics (swg_archive_opfs_stats)
}
#if defined(__EMSCRIPTEN__)
EM_JS_DEPS(swg_opfs_reader,"$UTF8ToString,$lengthBytesUTF8");
EM_JS(void, swg_opfs_reader_start,(void *ctl,char const *names,int const *sizes,int n),{
#if defined(__wasm64__)
    ctl=Number(ctl);names=Number(names);sizes=Number(sizes);
#endif
    const base=ctl, s=Math.floor(base/4);   // not >>2: wasm64 addresses can pass 2^31
    const i32=()=>new Int32Array(wasmMemory.buffer);
    const setStatus=v=>{const h=i32();Atomics.store(h,s+5,v);Atomics.notify(h,s+5);};
    (async()=>{
        let root;
        try{
            root=typeof globalThis.__swgOpfsRoot==='function'?await globalThis.__swgOpfsRoot():
                await (await navigator.storage.getDirectory()).getDirectoryHandle('swg-archives');
        }catch(_){setStatus(-1);return;}
        const handles=[];let opened=0,p=names;
        for(let i=0;i<n;++i){
            const name=UTF8ToString(p);p+=lengthBytesUTF8(name)+1;
            if(!/^v1-[0-9a-f]{64}$/.test(name))continue;   // unpinned: Range path
            const size=i32()[Math.floor(sizes/4)+i];
            try{
                const file=await root.getFileHandle(name);
                const h=await file.createSyncAccessHandle({mode:'read-only'});
                if(h.getSize()!==size){h.close();continue;}
                handles[i]=h;new Int8Array(wasmMemory.buffer)[base+40+i]=1;++opened;
            }catch(e){if(globalThis.__swgOpfsDebug)globalThis.__swgOpfsDebug(i,name,size,e);}
        }
        i32()[s+6]=opened;
        setStatus(opened?2:-1);
        if(!opened)return;
        for(;;){
            const h=i32(),v=Atomics.load(h,s);
            if(v!==1){const w=Atomics.waitAsync(h,s,v);if(w.async)await w.value;continue;}
            const f=h[s+1],at=h[s+2],len=h[s+3],dest=new Float64Array(wasmMemory.buffer,base+32,1)[0];
            let done=0;
            try{
                const view=new Uint8Array(wasmMemory.buffer,dest,len);
                while(done<len){const r=handles[f].read(view.subarray(done),{at:at+done});if(!(r>0))break;done+=r;}
            }catch(_){done=-1;}
            const g=i32();g[s+4]=done;Atomics.store(g,s,2);Atomics.notify(g,s);
        }
    })();
});
#endif
namespace opfs {
void *readerMain(void *){
#if defined(__EMSCRIPTEN__)
    swg_opfs_reader_start(&control,names,sizes,count);
    emscripten_exit_with_live_runtime();   // the reader lives in its worker's event loop
#endif
    return nullptr;
}
// Exact bytes or -1 (caller falls back). Callers are worker threads (streamer, game loop under PROXY_TO_PTHREAD).
int read(int file,int offset,int length,void *dest){
    if(__atomic_load_n(&control.status,__ATOMIC_ACQUIRE)!=2||!control.have[file])return -1;
    pthread_mutex_lock(&mutex);
    control.file=file;control.offset=offset;control.length=length;
    control.dest=static_cast<double>(reinterpret_cast<uintptr_t>(dest));
    __atomic_store_n(&control.state,1,__ATOMIC_RELEASE);
#if defined(__EMSCRIPTEN__)
    emscripten_futex_wake(&control.state,1);
    while(__atomic_load_n(&control.state,__ATOMIC_ACQUIRE)!=2)emscripten_futex_wait(&control.state,1,INFINITY);
#endif
    const int result=control.result;
    __atomic_store_n(&control.state,0,__ATOMIC_RELEASE);
    if(result==length)++reads;
    pthread_mutex_unlock(&mutex);
    return result;
}
}
// Loader: after swg_archive_seal and before swg_archive_opfs_enable, pin archive row `index` (zero-based, catalog.files
// order; archive rows are registered before loose rows) to its whole-file SHA-256, 64 lowercase hex characters.
// Only .tre/.toc rows. 1 = pinned; 0 = refused (bad index, name or digest; not sealed; reader already started).
extern "C" EMSCRIPTEN_KEEPALIVE int swg_archive_opfs_pin(int index,char const *hex){
    if(!ready()||__atomic_load_n(&opfs::control.status,__ATOMIC_ACQUIRE)!=0||index<0||index>=count||!hex)return 0;
    const int n=static_cast<int>(strlen(files[index].name));
    if(!(n>4&&(!strcmp(files[index].name+n-4,".tre")||!strcmp(files[index].name+n-4,".toc"))))return 0;
    for(int i=0;i<64;++i)if(!((hex[i]>='0'&&hex[i]<='9')||(hex[i]>='a'&&hex[i]<='f')))return 0;
    if(hex[64])return 0;
    memcpy(opfs::pins[index],hex,64);opfs::pins[index][64]=0;
    return 1;
}
// Loader: call once after swg_archive_seal (and the pins) when the user opted in. 1 = reader starting; 0 = refused (not sealed,
// already started, no threads).
extern "C" EMSCRIPTEN_KEEPALIVE int swg_archive_opfs_enable(){
    if(!ready()||__atomic_load_n(&opfs::control.status,__ATOMIC_ACQUIRE)!=0||opfs::names)return 0;
    size_t total=0;
    // The reader receives one OPFS name per row: "v1-<sha256>" for a pinned row, "" (skipped) otherwise.
    for(int i=0;i<count;++i)total+=(opfs::pins[i][0]?67:0)+1;
    opfs::names=static_cast<char*>(malloc(total));
    opfs::sizes=static_cast<int*>(malloc(sizeof(int)*(count?count:1)));
    if(!opfs::names||!opfs::sizes)return 0;
    char *p=opfs::names;
    for(int i=0;i<count;++i){
        if(opfs::pins[i][0]){memcpy(p,"v1-",3);memcpy(p+3,opfs::pins[i],64);p+=67;}
        *p++=0;opfs::sizes[i]=files[i].size;
    }
    __atomic_store_n(&opfs::control.status,1,__ATOMIC_RELEASE);
    pthread_attr_t attr;pthread_attr_init(&attr);pthread_attr_setdetachstate(&attr,PTHREAD_CREATE_DETACHED);
    pthread_t thread;
    const int rc=pthread_create(&thread,&attr,opfs::readerMain,nullptr);
    pthread_attr_destroy(&attr);
    if(rc!=0){__atomic_store_n(&opfs::control.status,-1,__ATOMIC_RELEASE);return 0;}
    return 1;
}
// 0 off, 1 opening, 2 ready, -1 failed / no copies.
extern "C" EMSCRIPTEN_KEEPALIVE int swg_archive_opfs_status(){return __atomic_load_n(&opfs::control.status,__ATOMIC_ACQUIRE);}
// [0] status, [1] copies opened, [2] reads served from OPFS, [3] reads that fell back to the Range path.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_archive_opfs_stats(int *out){
    out[0]=swg_archive_opfs_status();out[1]=opfs::control.opened;
    out[2]=__atomic_load_n(&opfs::reads,__ATOMIC_RELAXED);out[3]=__atomic_load_n(&opfs::fallbacks,__ATOMIC_RELAXED);
}
// ----------------------------------------------------------------------
// [SharedFile] archiveReader: one thread asks for all archive bytes, up to kSlots requests side by side, and the threads
// that need them wait for it. It lives in its worker's event loop, so the browser can clean up after each request. A
// thread that waits in a synchronous request never gets there, and its answers pile up. Here an answer comes in pieces
// through one buffer per slot, straight into the caller's memory. Whatever goes wrong ends in swg_archive_pull, with
// its retries. An answer that sends nothing for kQuietMs is broken off and asked for once more. A slow one that keeps
// sending is not. When the reader itself stands still for kLostMs, its request is taken away from it.
namespace reader {
constexpr int kSlots=6;     // browsers allow 6 requests at once
constexpr int kPatienceMs=250;   // a request that the reader has not begun by then is asked the other way
constexpr int kQuietMs=10000, kLostMs=30000;
// kRunning is set by the reader: from then on dest belongs to it. It writes only in kWriting, so a request in kRunning can be
// taken away (kLost). The reader frees that slot when it finds out.
enum {kFree=0,kAsked=1,kAnswered=2,kTaken=3,kRunning=4,kWriting=5,kLost=6};
struct Slot {int state,offset,length,total,result,quiet;double id,dest;};   // result: changes with every sign of life until it is the result; quiet: how often nothing came
struct Control {int status,quietMs;Slot slots[kSlots];};   // status: 0 off, 1 starting, 2 ready, -1 not possible here
static_assert(sizeof(Slot)==40&&offsetof(Slot,id)==24&&offsetof(Control,slots)==8,"layout read by the reader's JS");
alignas(8) Control control={0,kQuietMs,{}};
int lostMs=kLostMs;
int reads,fallbacks,quiet,lost;
}
#if defined(__EMSCRIPTEN__)
EM_JS_DEPS(swg_archive_reader,"$UTF8ToString");
EM_JS(void, swg_archive_reader_start,(void *ctl,int slots),{
#if defined(__wasm64__)
    ctl=Number(ctl);
#endif
    const s0=ctl/4;
    const i32=()=>new Int32Array(wasmMemory.buffer);
    const setStatus=v=>{const h=i32();Atomics.store(h,s0,v);Atomics.notify(h,s0);};
#ifdef SWG_ARCHIVE_OFFLINE
    setStatus(-1);
#else
    if(typeof fetch!=='function'||typeof Atomics.waitAsync!=='function'||!self.location||
       !self.location.origin.startsWith('http://127.0.0.1:')){setStatus(-1);return;}
    const origin=self.location.origin;
    const quietMs=i32()[s0+1],all=[];
    const alive=slot=>{slot.at=performance.now();const h=i32();Atomics.add(h,slot.s+4,1);};
    setInterval(()=>{
        const now=performance.now();
        for(const slot of all)if(slot.stop&&now-slot.at>quietMs){slot.quiet=true;slot.stop.abort();}
    },quietMs/10);
    // One request: bytes [offset, offset+length) of archive id to address dest. Returns how many arrived; only exactly
    // length counts, and an exception or any other number means "ask the other way". slot is this slot's own object, for
    // what is used again. Never writes outside [dest, dest+length), and not at all after it has returned.
    const ask=async(id,offset,length,total,dest,slot)=>{
        const url=origin+'/native/archive/'+id,range=offset+'-'+(offset+length-1);
        const answer=await fetch(url,({headers:({'X-SWG-Archive':'range-v1','Range':'bytes='+range}),signal:slot.stop.signal}));
        alive(slot);
        if(answer.status!==206||answer.url!==url||!answer.body||answer.headers.get('Content-Encoding')||
           answer.headers.get('Content-Range')!=='bytes '+range+'/'+total){
            if(answer.body)answer.body.cancel().catch(()=>{});
            return -1;
        }
        let own=true,stream;
        try{stream=answer.body.getReader({mode:'byob'});}catch(_){own=false;stream=answer.body.getReader();}
        for(let done=0;;){
            if(own&&!(slot.buffer&&slot.buffer.byteLength))slot.buffer=new ArrayBuffer(65536);
            let piece;
            try{piece=await (own?stream.read(new Uint8Array(slot.buffer)):stream.read());}
            catch(e){if(slot.quiet&&done===length)return done;throw e;}   // every byte is here, only the end isn't
            if(own&&piece.value)slot.buffer=piece.value.buffer;
            if(piece.done)return done;
            if(done+piece.value.length>length){stream.cancel().catch(()=>{});return -1;}
            if(Atomics.compareExchange(i32(),slot.s,4,5)!==4){stream.cancel().catch(()=>{});return -1;}   // taken away
            new Uint8Array(wasmMemory.buffer,dest+done,piece.value.length).set(piece.value);
            Atomics.store(i32(),slot.s,4);
            done+=piece.value.length;
            alive(slot);
        }
    };
    const serve=async k=>{
        const s=s0+2+k*10,slot=({s:s});
        all.push(slot);
        for(;;){
            const h=i32(),v=Atomics.load(h,s);
            if(v!==1){const w=Atomics.waitAsync(h,s,v);if(w.async)await w.value;continue;}
            if(Atomics.compareExchange(h,s,1,4)!==1)continue;   // taken back
            const f=new Float64Array(wasmMemory.buffer,(s+6)*4,2);
            const id=UTF8ToString(f[0]),offset=h[s+1],length=h[s+2],total=h[s+3],dest=f[1];
            let done=-1,quiet=0;
            do{
                slot.quiet=false;slot.stop=new AbortController();alive(slot);
                done=-1;
                try{done=await ask(id,offset,length,total,dest,slot);}catch(_){}
                slot.stop=null;
            }while(slot.quiet&&done!==length&&++quiet<2&&Atomics.load(i32(),s)===4);
            const g=i32();
            if(Atomics.compareExchange(g,s,4,5)!==4){Atomics.store(g,s,0);continue;}   // taken away: nobody waits for it
            Atomics.store(g,s+4,done);g[s+5]=quiet;Atomics.store(g,s,2);Atomics.notify(g,s);
        }
    };
    for(let k=0;k<slots;++k)serve(k);
    setStatus(2);
#endif
});
#else
extern "C" void swg_archive_reader_start(void*,int);
#endif
namespace reader {
void *threadMain(void *){
    swg_archive_reader_start(&control,kSlots);
#if defined(__EMSCRIPTEN__)
    emscripten_exit_with_live_runtime();
#endif
    return nullptr;
}
void wake(int *state){
#if defined(__EMSCRIPTEN__)
    emscripten_futex_wake(state,1);
#endif
}
void waitWhile(int *state,int value,double ms){
#if defined(__EMSCRIPTEN__)
    emscripten_futex_wait(state,value,ms);
#else
    usleep(50);(void)state;(void)value;(void)ms;
#endif
}
double clock(){
    timespec t;clock_gettime(CLOCK_MONOTONIC,&t);
    return t.tv_sec*1000.0+t.tv_nsec/1000000.0;
}
// Exact bytes, or -1: ask yourself. silent: how often nothing came for kQuietMs, 3 when the reader itself stands still.
int read(char const *id,int offset,int length,int total,void *dest,int *silent=nullptr){
    if(__atomic_load_n(&control.status,__ATOMIC_ACQUIRE)!=2)return -1;
    for(Slot &s:control.slots){
        int expected=kFree;
        if(!__atomic_compare_exchange_n(&s.state,&expected,kTaken,false,__ATOMIC_ACQUIRE,__ATOMIC_RELAXED))continue;
        s.offset=offset;s.length=length;s.total=total;s.quiet=0;
        s.id=static_cast<double>(reinterpret_cast<uintptr_t>(id));
        s.dest=static_cast<double>(reinterpret_cast<uintptr_t>(dest));
        __atomic_store_n(&s.state,kAsked,__ATOMIC_RELEASE);
        wake(&s.state);
        const double begin=clock();
        double aliveAt=begin;
        int sign=__atomic_load_n(&s.result,__ATOMIC_RELAXED);
        for(int state;(state=__atomic_load_n(&s.state,__ATOMIC_ACQUIRE))!=kAnswered;){
            if(state!=kAsked){
                const int now=__atomic_load_n(&s.result,__ATOMIC_RELAXED);
                const double at=clock();
                if(now!=sign){sign=now;aliveAt=at;}
                if(state==kRunning&&at-aliveAt>lostMs&&
                   __atomic_compare_exchange_n(&s.state,&state,kLost,false,__ATOMIC_ACQ_REL,__ATOMIC_ACQUIRE)){
                    __atomic_fetch_add(&fallbacks,1,__ATOMIC_RELAXED);
                    __atomic_fetch_add(&lost,1,__ATOMIC_RELAXED);
                    if(silent)*silent=3;
                    return -1;
                }
                waitWhile(&s.state,state,1000);
                continue;
            }
            const double left=begin+kPatienceMs-clock();
            if(left>0){waitWhile(&s.state,kAsked,left);continue;}
            if(__atomic_compare_exchange_n(&s.state,&state,kFree,false,__ATOMIC_ACQ_REL,__ATOMIC_ACQUIRE)){
                __atomic_fetch_add(&fallbacks,1,__ATOMIC_RELAXED);
                return -1;
            }
        }
        const int result=s.result;
        if(s.quiet)__atomic_fetch_add(&quiet,s.quiet,__ATOMIC_RELAXED);
        if(silent)*silent=s.quiet;
        __atomic_store_n(&s.state,kFree,__ATOMIC_RELEASE);
        __atomic_fetch_add(result==length?&reads:&fallbacks,1,__ATOMIC_RELAXED);
        return result==length?length:-1;
    }
    return -1;
}
}
// For a test that looks at a client that stands still; only reads, from any thread. Six slots of 7 numbers: state (0 free, 1 asked,
// 2 answered, 3 being filled in, 4 running, 5 writing, 6 taken away), address of the archive's id (text), offset, length, size
// of the archive, signs of life so far (the result once it is answered), silences. Then: silences and lost requests so far.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_archive_reader_slots(double *out){
    for(reader::Slot &s:reader::control.slots){
        *out++=__atomic_load_n(&s.state,__ATOMIC_ACQUIRE);
        *out++=s.id;*out++=s.offset;*out++=s.length;*out++=s.total;
        *out++=__atomic_load_n(&s.result,__ATOMIC_RELAXED);*out++=s.quiet;
    }
    *out++=__atomic_load_n(&reader::quiet,__ATOMIC_RELAXED);*out=__atomic_load_n(&reader::lost,__ATOMIC_RELAXED);
}
// [0] status, [1] requests answered by the reader, [2] requests that had to be asked again the other way.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_archive_reader_stats(int *out){
    out[0]=__atomic_load_n(&reader::control.status,__ATOMIC_RELAXED);
    out[1]=__atomic_load_n(&reader::reads,__ATOMIC_RELAXED);out[2]=__atomic_load_n(&reader::fallbacks,__ATOMIC_RELAXED);
}
namespace {
void report(int file,int offset,int length,char const *what){
    char text[kName+160];
    snprintf(text,sizeof(text),"archive read: %s, bytes %d to %d: %s",files[file].name,offset,offset+length-1,what);
#if defined(__EMSCRIPTEN__)
    emscripten_console_error(text);
#else
    fprintf(stderr,"%s\n",text);
#endif
}
// Every archive read: the OPFS copy when the reader holds one, otherwise (or on any failure) the Range path.
int archivePull(int file,int offset,int length,int total,void *dest){
    if(__atomic_load_n(&opfs::control.status,__ATOMIC_RELAXED)!=0){
        if(opfs::read(file,offset,length,dest)==length)return length;
        __atomic_fetch_add(&opfs::fallbacks,1,__ATOMIC_RELAXED);
    }
    int silent=0;
    const bool read=reader::read(files[file].id,offset,length,total,dest,&silent)==length;
    if(silent)report(file,offset,length,read?"nothing came for 10 s, the second request brought it":
        silent==3?"the reader stands still, asking without it":"nothing came for 10 s, twice, asking without the reader");
    if(read)return length;
    const int got=swg_archive_pull(files[file].id,offset,length,total,dest);
    if(got!=length)report(file,offset,length,"could not be read. Does the page's server still run?");
    return got;
}
}

// ----------------------------------------------------------------------
// Read-ahead inside one announced read (OsFile::willRead). FileStreamerThread cuts a member into 128 KiB pieces and asks
// for the next one when the last one is there; one request at a time carries about half of what the connection can. The
// member's size is known at its first piece, so its spans (kMaxPull) are queued here and fetched by a few threads side
// by side into the block cache. OsFile::prefetch queues whole members the same way for a caller that knows what is read
// next; an announced read goes first. Nothing outside the announced bytes' own blocks is ever fetched, and a read decides alone what it
// returns: it takes over a span nobody has started, waits for one that is on its way, and fetches the blocks itself
// when a helper failed. So a failed request ends in the same retries and the same FATAL as without helpers.
namespace ahead {
constexpr int kThreads=4, kJobs=256;     // only these and the reading thread ask for archives: at most 5 requests at once (browsers allow 6)
enum {kFree=0,kQueued=1,kRunning=2};
struct Job {int state,row,block,blocks,total,soon;unsigned order;};   // soon: -1 somebody waits for it, 0 inside an announced read, 1 prefetch
thread_local bool helping;                // this thread is one of the helpers
pthread_mutex_t mutex=PTHREAD_MUTEX_INITIALIZER;
pthread_cond_t work=PTHREAD_COND_INITIALIZER, finished=PTHREAD_COND_INITIALIZER;
Job jobs[kJobs];
unsigned order;
int threads;                             // started; 0 = none yet, -1 = could not be started
int enabled=1;
int active;                              // queued and running jobs; read without the lock to keep plain misses cheap
int pastQueue;                           // [SharedFile] readPastQueue: several threads read at once
int (*idleWork)();                       // see OsFile::setIdleWork; for one helper at a time
bool idleWorking,idleWorkWoken;
int background;                          // helpers at work that nobody waits for
int mostBackground=kThreads;             // one less while playing with readPastQueue: one helper is then free for a waiting read
double idleWorkAt;
int64_t queuedBytes;                     // of prefetch jobs not yet done
uint64_t fetched,taken,waited,failed;    // spans by helpers, taken over by the read, waited for, failed

// Caller holds mutex.
void release(Job &j){
    if(j.soon>0)queuedBytes-=static_cast<int64_t>(j.blocks)*archivecache::kBlock;
    j.state=kFree;
    __atomic_sub_fetch(&active,1,__ATOMIC_RELEASE);
}
double now(){
    timespec t;clock_gettime(CLOCK_MONOTONIC,&t);
    return t.tv_sec*1000.0+t.tv_nsec/1000000.0;
}
// Caller holds mutex, and there is no job. False: nothing to do now either, and no moment to wait for.
bool idle(){
    if(!idleWork||idleWorking||background>=mostBackground)return false;
    double const wait=idleWorkAt-now();
    if(wait>0){
        timespec t;clock_gettime(CLOCK_REALTIME,&t);
        double const at=t.tv_sec*1000.0+t.tv_nsec/1000000.0+(wait<1000?wait:1000);
        t.tv_sec=static_cast<time_t>(at/1000);t.tv_nsec=static_cast<long>((at-t.tv_sec*1000.0)*1000000.0);
        pthread_cond_timedwait(&work,&mutex,&t);
        return true;
    }
    int (*const call)()=idleWork;
    idleWorking=true;idleWorkWoken=false;++background;
    pthread_mutex_unlock(&mutex);
    int const next=(*call)();
    pthread_mutex_lock(&mutex);
    idleWorking=false;--background;
    if(next<0&&!idleWorkWoken)idleWork=nullptr;
    idleWorkAt=idleWorkWoken?0:now()+next;
    pthread_cond_broadcast(&finished);
    return true;
}
int fetch(Job const &j){
    using namespace archivecache;
    const int from=j.block*kBlock;
    int size=j.blocks*kBlock;
    if(size>j.total-from)size=j.total-from;
    unsigned char *const buffer=static_cast<unsigned char*>(malloc(size));
    const bool ok=buffer&&archivePull(j.row,from,size,j.total,buffer)==size;
    if(ok){
        counted(size);
        for(int o=0;o<size;o+=kBlock)insert(j.row,j.block+o/kBlock,buffer+o,size-o<kBlock?size-o:kBlock);
    }
    free(buffer);
    return ok;
}
void *helper(void *){
    helping=true;
    pthread_mutex_lock(&mutex);
    for(;;){
        Job *next=nullptr;
        for(Job &j:jobs)if(j.state==kQueued&&(!next||j.soon<next->soon||(j.soon==next->soon&&static_cast<int>(j.order-next->order)<0)))next=&j;
        if(next&&next->soon>=0&&background>=mostBackground){pthread_cond_wait(&work,&mutex);continue;}   // who is at work takes it afterwards
        if(!next){if(!idle())pthread_cond_wait(&work,&mutex);continue;}
        next->state=kRunning;
        const Job job=*next;
        const int unasked=job.soon>=0;
        background+=unasked;
        pthread_mutex_unlock(&mutex);
        const bool ok=fetch(job);
        pthread_mutex_lock(&mutex);
        release(*next);
        background-=unasked;
        ++(ok?fetched:failed);
        pthread_cond_broadcast(&finished);
    }
    return nullptr;
}
// Caller holds mutex.
bool start(){
    if(threads)return threads>0;
    int n=0;
    for(;n<kThreads;++n){
        pthread_attr_t attr;pthread_attr_init(&attr);pthread_attr_setdetachstate(&attr,PTHREAD_CREATE_DETACHED);
        pthread_attr_setstacksize(&attr,256*1024);
        pthread_t thread;
        const int rc=pthread_create(&thread,&attr,helper,nullptr);
        pthread_attr_destroy(&attr);
        if(rc)break;
    }
    threads=n?n:-1;
    return n>0;
}
bool announce(int row,int total,int from,int length,int soon){
    using namespace archivecache;
    const int perPull=kMaxPull/kBlock, last=(from+length-1)/kBlock;
    // Only what is small against the cache: the pieces must still be there when they are read.
    const double cap=swg_archive_cache_limit(0);
    if(cap<4.0*length)return false;
    pthread_mutex_lock(&mutex);
    // Prefetched members wait in the cache until somebody reads them: at most a third of it.
    if(!enabled||(soon&&queuedBytes+length>cap/3)||!start()){pthread_mutex_unlock(&mutex);return false;}
    int queued=0;
    bool all=true;
    // The first span of an announced read stays with the read that is about to ask for it.
    for(int b=from/kBlock+(soon?0:perPull);b<=last;b+=perPull){
        const int n=last-b+1<perPull?last-b+1:perPull;
        bool here=true;
        for(int i=0;here&&i<n;++i)here=has(row,b+i);
        if(here)continue;
        Job *slot=nullptr;
        bool known=false;
        for(Job &j:jobs){
            if(j.state==kFree){if(!slot)slot=&j;}
            else if(j.row==row&&b<j.block+j.blocks&&j.block<b+n){
                known=true;
                if(!soon&&j.state==kQueued&&j.soon>0){j.soon=0;queuedBytes-=static_cast<int64_t>(j.blocks)*kBlock;}   // now it is urgent
            }
        }
        if(known)continue;
        if(!slot){all=false;break;}
        slot->row=row;slot->block=b;slot->blocks=n;slot->total=total;slot->soon=soon;slot->order=order++;slot->state=kQueued;
        __atomic_add_fetch(&active,1,__ATOMIC_RELEASE);
        if(soon)queuedBytes+=static_cast<int64_t>(n)*kBlock;
        ++queued;
    }
    if(queued)pthread_cond_broadcast(&work);
    pthread_mutex_unlock(&mutex);
    return all;
}
// A read misses this block. True: a helper had it on its way and is done, look again. False: fetch it yourself.
bool settled(int row,int block){
    if(!__atomic_load_n(&active,__ATOMIC_ACQUIRE))return false;
    pthread_mutex_lock(&mutex);
    for(Job &j:jobs){
        if(j.state==kFree||j.row!=row||block<j.block||block>=j.block+j.blocks)continue;
        if(j.state==kQueued&&j.soon>=0){release(j);++taken;break;}
        const unsigned mine=j.order;
        ++waited;
        while(j.state==kRunning&&j.order==mine)pthread_cond_wait(&finished,&mutex);
        pthread_mutex_unlock(&mutex);
        return true;
    }
    pthread_mutex_unlock(&mutex);
    return false;
}
}
namespace ahead {
// For a thread that waits: a helper fetches the blocks. Every 50 ms the service is called. False: they could not be
// fetched, or there is no helper; then the read goes through the queue with its retries and its error.
bool waitFor(int row,int block,int blocks,int total,void (*service)()){
    pthread_mutex_lock(&mutex);
    Job *job=nullptr,*slot=nullptr;
    if(enabled&&start())for(Job &j:jobs){
        if(j.state==kFree){if(!slot)slot=&j;}
        else if(j.row==row&&block>=j.block&&block<j.block+j.blocks){job=&j;break;}
    }
    if(job){
        if(job->state==kQueued&&job->soon>=0){
            if(job->soon>0)queuedBytes-=static_cast<int64_t>(job->blocks)*archivecache::kBlock;
            job->soon=-1;
            pthread_cond_broadcast(&work);
        }
    }else if(slot){
        if(archivecache::has(row,block)){pthread_mutex_unlock(&mutex);return true;}   // it came in the meantime
        job=slot;
        job->row=row;job->block=block;job->blocks=blocks;job->total=total;job->soon=-1;job->order=order++;job->state=kQueued;
        __atomic_add_fetch(&active,1,__ATOMIC_RELEASE);
        pthread_cond_broadcast(&work);
    }else{pthread_mutex_unlock(&mutex);return false;}
    ++waited;
    const unsigned mine=job->order;
    double serviceAt=now()+50;               // finished is also signalled for others' work, often sooner than every 50 ms
    while(job->state!=kFree&&job->order==mine){
        if(!service){pthread_cond_wait(&finished,&mutex);continue;}
        double const left=serviceAt-now();
        if(left>0){
            timespec t;clock_gettime(CLOCK_REALTIME,&t);
            t.tv_nsec+=static_cast<long>(left*1000000.0);if(t.tv_nsec>=1000000000){t.tv_nsec-=1000000000;++t.tv_sec;}
            pthread_cond_timedwait(&finished,&mutex,&t);
            continue;
        }
        pthread_mutex_unlock(&mutex);
        (*service)();
        pthread_mutex_lock(&mutex);
        serviceAt=now()+50;
    }
    pthread_mutex_unlock(&mutex);
    return archivecache::has(row,block);
}
// A read is about to fetch these blocks itself. With readPastQueue other threads can want them meanwhile: they find the
// job and wait for this answer instead of asking for the same bytes again.
struct Claim {
    Job *job;
    Claim(int row,int block,int blocks,int total):job(nullptr){
        if(!__atomic_load_n(&pastQueue,__ATOMIC_RELAXED))return;
        pthread_mutex_lock(&mutex);
        for(Job &j:jobs)if(j.state==kFree){
            job=&j;
            j.row=row;j.block=block;j.blocks=blocks;j.total=total;j.soon=0;j.order=order++;j.state=kRunning;
            __atomic_add_fetch(&active,1,__ATOMIC_RELEASE);
            break;
        }
        pthread_mutex_unlock(&mutex);
    }
    ~Claim(){
        if(!job)return;
        pthread_mutex_lock(&mutex);
        release(*job);
        pthread_cond_broadcast(&finished);
        pthread_mutex_unlock(&mutex);
    }
};
}
// ----------------------------------------------------------------------
// Pieces that stay (OsFile::addKeptPieces). A list never changes once it is here; a piece's bytes appear once and stay.
namespace kept {
constexpr int kLists=256;
struct List {OsFile::Piece *pieces;int count;};
List lists[kLists];
int listCount;
uint64_t hits,bytes,fetchedBytes;
unsigned pulls;
unsigned char const *find(List const &l,int row,int offset,int n){
    OsFile::Piece const *const list=l.pieces;
    int low=0,high=l.count;                // the last piece that starts at or before the offset
    while(low<high){
        const int mid=(low+high)/2;
        if(list[mid].archive<row||(list[mid].archive==row&&list[mid].offset<=offset))low=mid+1;else high=mid;
    }
    if(!low)return nullptr;
    OsFile::Piece const &p=list[low-1];
    if(p.archive!=row||offset-p.offset>p.length-n)return nullptr;
    unsigned char const *const from=__atomic_load_n(&p.bytes,__ATOMIC_ACQUIRE);
    return from?from+(offset-p.offset):nullptr;
}
bool copy(List const &l,int row,int offset,int n,void *out){
    unsigned char const *const from=find(l,row,offset,n);
    if(!from)return false;
    memcpy(out,from,n);
    __atomic_add_fetch(&hits,1,__ATOMIC_RELAXED);
    return true;
}
bool copy(int row,int offset,int n,void *out){
    for(int i=0,end=__atomic_load_n(&listCount,__ATOMIC_ACQUIRE);i<end;++i)if(copy(lists[i],row,offset,n,out))return true;
    return false;
}
}
// Lists, reads served, bytes kept, bytes fetched for them, requests.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_archive_kept_stats(double *out){
    out[0]=__atomic_load_n(&kept::listCount,__ATOMIC_RELAXED);out[1]=static_cast<double>(__atomic_load_n(&kept::hits,__ATOMIC_RELAXED));
    out[2]=static_cast<double>(__atomic_load_n(&kept::bytes,__ATOMIC_RELAXED));
    out[3]=static_cast<double>(__atomic_load_n(&kept::fetchedBytes,__ATOMIC_RELAXED));out[4]=__atomic_load_n(&kept::pulls,__ATOMIC_RELAXED);
}
// The name of an archive in the catalog, for the read log.
extern "C" EMSCRIPTEN_KEEPALIVE char const *swg_archive_name(int row){return ready()&&row>=0&&row<count?files[row].name:"";}
// 1 = on (default), 0 = off: every read then takes the path without helpers. Returns the previous setting.
extern "C" EMSCRIPTEN_KEEPALIVE int swg_archive_ahead(int on){
    pthread_mutex_lock(&ahead::mutex);
    const int old=ahead::enabled;
    if(on==0||on==1)ahead::enabled=on;
    pthread_mutex_unlock(&ahead::mutex);
    return old;
}
// Spans fetched by helpers, taken over by the read, waited for, failed.
extern "C" EMSCRIPTEN_KEEPALIVE void swg_archive_ahead_stats(double *out){
    pthread_mutex_lock(&ahead::mutex);
    const uint64_t v[4]={ahead::fetched,ahead::taken,ahead::waited,ahead::failed};
    pthread_mutex_unlock(&ahead::mutex);
    for(int i=0;i<4;++i)out[i]=static_cast<double>(v[i]);
}

void OsFile::install(){}
bool OsFile::exists(char const *path){
    char real[1024];struct stat st;
    return userfs::stat(path,real,sizeof real,&st)||locate(path)>=0;
}
int OsFile::getFileSize(char const* path){
    char real[1024];struct stat st;
    if(userfs::stat(path,real,sizeof real,&st))return static_cast<int>(st.st_size);
    int i=locate(path);return i>=0?files[i].size:-1;
}
OsFile* OsFile::open(char const* path,bool randomAccess){
    char real[1024];struct stat st;
    if(userfs::stat(path,real,sizeof real,&st)){
        const int fd=::open(real,O_RDONLY|O_CLOEXEC);
        if(fd>=0)return new OsFile(-2-fd,randomAccess);
    }
    const int i=locate(path);
    return i>=0?new OsFile(i,randomAccess):nullptr;
}
// The catalog is immutable after install. Archive cursors keep only their read-ahead state; the bytes live in the
// shared block cache above.
struct OsFile::Block {
    int next;          // where the last read ended (-1: none yet)
    bool readAhead;    // false for random-access opens
    int from,to;       // the read announced by willRead
    explicit Block(bool sequential):next(-1),readAhead(sequential),from(0),to(0){}
};
OsFile::OsFile(int handle,bool randomAccess):
    m_handle(handle),m_length(userfs::isUser(handle)?userfs::length(handle):files[handle].size),m_offset(0),m_position(0),
    m_block(userfs::isUser(handle)?nullptr:new Block(!randomAccess)){}
OsFile::~OsFile(){
    if(userfs::isUser(m_handle))close(userfs::fdOf(m_handle));
    delete m_block;
}
// Native GetFileSize(handle): a folder file's current size; catalog rows never change.
int OsFile::length()const{return userfs::isUser(m_handle)?userfs::length(m_handle):m_length;}
int OsFile::tell()const{return m_offset;}
// Native seek (win32/OsFile.cpp:134-153): only when m_offset differs, SetFilePointer(FILE_BEGIN), then m_offset takes the
// new value. The DEBUG_FATAL on a failed SetFilePointer is compiled out of the Release client, so a negative position
// leaves the file pointer (m_position here) where it was (ERROR_NEGATIVE_SEEK) while m_offset still takes the value;
// the next read continues at the old pointer. No abort (files lane, 2026-12-21).
void OsFile::seek(int position){
    if(m_offset==position)return;
    if(position>=0&&m_position!=position){
        m_position=position;
    }
    m_offset=position;
}
namespace {
// Native read (win32/OsFile.cpp:157-193) on a failed ReadFile: error 998 (ERROR_NOACCESS, a bad destination buffer)
// is a WARNING and returns 0 without moving the offset; any other error is FATAL with this message.
const int kErrorInvalidHandle=6, kErrorReadFault=30, kErrorNoAccess=998;
int readFailed(int requested,int error){
    if(error==kErrorNoAccess){
        WARNING(true,("FileStreamerThread::processRead ReadFile failed to read '%d' bytes with error '%d'", static_cast<uint>(requested), error));
        return 0;
    }
    FATAL(true, ("FileStreamerThread::processRead ReadFile failed to read '%d' bytes with error '%d'", static_cast<uint>(requested), error));
    return 0;
}
}
// The caller reads numberOfBytes from the file pointer on, in pieces. Changes only how the bytes are fetched.
void OsFile::willRead(int numberOfBytes){
    if(userfs::isUser(m_handle)||numberOfBytes<=0||m_position>=m_length)return;
    const int length=numberOfBytes<m_length-m_position?numberOfBytes:m_length-m_position;
    m_block->from=m_position;m_block->to=m_position+length;
    if(length>archivecache::kMaxPull)ahead::announce(m_handle,m_length,m_position,length,0);
}
// Any thread, and without touching this file's position. Folder files are local: nothing to do.
bool OsFile::prefetch(int offset,int numberOfBytes)const{
    if(userfs::isUser(m_handle))return true;
    if(offset<0||numberOfBytes<=0||offset>=m_length)return false;
    const int length=numberOfBytes<m_length-offset?numberOfBytes:m_length-offset;
    return isInMemory(m_handle,offset,length)||ahead::announce(m_handle,m_length,offset,length,1);
}
int OsFile::getArchive()const{return userfs::isUser(m_handle)?-1:m_handle;}
void OsFile::setReadPastQueue(bool on){__atomic_store_n(&ahead::pastQueue,on?1:0,__ATOMIC_RELAXED);}
void OsFile::startReader(){
    int off=0;
    if(!__atomic_compare_exchange_n(&reader::control.status,&off,1,false,__ATOMIC_ACQ_REL,__ATOMIC_RELAXED))return;
    pthread_attr_t attr;pthread_attr_init(&attr);pthread_attr_setdetachstate(&attr,PTHREAD_CREATE_DETACHED);
    pthread_attr_setstacksize(&attr,256*1024);
    pthread_t thread;
    if(pthread_create(&thread,&attr,reader::threadMain,nullptr))__atomic_store_n(&reader::control.status,-1,__ATOMIC_RELEASE);
    pthread_attr_destroy(&attr);
}
void OsFile::setPlaying(){
    if(!__atomic_load_n(&ahead::pastQueue,__ATOMIC_RELAXED))return;
    pthread_mutex_lock(&ahead::mutex);
    ahead::mostBackground=ahead::kThreads-1;
    pthread_mutex_unlock(&ahead::mutex);
}
int OsFile::readAt(int offset,void *destination,int requested,void (*service)())const{
    if(userfs::isUser(m_handle)||offset<0||!destination||requested<0)return -1;
    if(!requested||offset>=m_length)return 0;
    using namespace archivecache;
    const int wanted=requested<m_length-offset?requested:m_length-offset;
    auto *const out=static_cast<unsigned char*>(destination);
    if(kept::copy(m_handle,offset,wanted,out))return wanted;
    const int lastBlock=(m_length-1)/kBlock, needLast=(offset+wanted-1)/kBlock;
    int done=0,lookedAt=-1;
    while(done<wanted){
        const int position=offset+done, block=position/kBlock, at=position%kBlock;
        const int blockSize=block==lastBlock?m_length-block*kBlock:kBlock;
        int n=wanted-done;
        if(n>blockSize-at)n=blockSize-at;
        if(copy(m_handle,block,at,n,out+done)){done+=n;continue;}
        if(ahead::helping&&lookedAt!=block){lookedAt=block;if(ahead::settled(m_handle,block))continue;}
        int last=smallArchive(m_handle)?lastBlock:needLast;
        if(last>block+kMaxPull/kBlock-1)last=block+kMaxPull/kBlock-1;
        for(int b=block+1;b<=last;++b)if(has(m_handle,b)){last=b-1;break;}
        const int from=block*kBlock, size=(last==lastBlock?m_length:(last+1)*kBlock)-from;
        if(!ahead::helping){
            // One try for each block that is missing; the queue is there for the rest
            if(lookedAt==block||!ahead::waitFor(m_handle,block,last-block+1,m_length,service))return -1;
            lookedAt=block;
            continue;
        }
        unsigned char *const buffer=static_cast<unsigned char*>(malloc(size));
        bool ok=buffer!=nullptr;
        if(ok){
            ahead::Claim const claim(m_handle,block,last-block+1,m_length);
            ok=archivePull(m_handle,from,size,m_length,buffer)==size;
            if(ok){
                counted(size);
                for(int b=block;b<=last;++b){const int o=(b-block)*kBlock;insert(m_handle,b,buffer+o,size-o<kBlock?size-o:kBlock);}
            }
        }
        if(!ok){free(buffer);return -1;}
        int take=from+size-position;
        if(take>wanted-done)take=wanted-done;
        memcpy(out+done,buffer+(position-from),take);
        free(buffer);
        done+=take;
    }
    return done;
}
bool OsFile::addKeptPieces(Piece *pieces,int numberOfPieces){
    const int at=kept::listCount;
    if(at==kept::kLists)return false;
    kept::lists[at].pieces=pieces;kept::lists[at].count=numberOfPieces;
    __atomic_store_n(&kept::listCount,at+1,__ATOMIC_RELEASE);
    return true;
}
bool OsFile::isKept(int row,int offset){
    for(int i=0;i<kept::listCount;++i){
        kept::List const &l=kept::lists[i];
        int low=0,high=l.count;
        while(low<high){
            const int mid=(low+high)/2;
            if(l.pieces[mid].archive<row||(l.pieces[mid].archive==row&&l.pieces[mid].offset<offset))low=mid+1;else high=mid;
        }
        if(low<l.count&&l.pieces[low].archive==row&&l.pieces[low].offset==offset)return true;
    }
    return false;
}
bool OsFile::isInMemory(int row,int offset,int n){
    for(int i=0,end=__atomic_load_n(&kept::listCount,__ATOMIC_ACQUIRE);i<end;++i)if(kept::find(kept::lists[i],row,offset,n))return true;
    for(int block=offset/archivecache::kBlock;block<=(offset+n-1)/archivecache::kBlock;++block)if(!archivecache::has(row,block))return false;
    return true;
}
int OsFile::readArchive(int archive,int offset,void *destination,int requested){
    if(archive<0||archive>=count)return -1;
    return OsFile(archive,true).readAt(offset,destination,requested);
}
bool OsFile::keepPieces(Piece *p,int numberOfPieces){
    const int row=p[0].archive, from=p[0].offset;
    int end=from,sum=0;
    for(int i=0;i<numberOfPieces;++i){
        if(p[i].offset+p[i].length>end)end=p[i].offset+p[i].length;
        sum+=p[i].length;
    }
    const int size=end-from;
    unsigned char *const buffer=static_cast<unsigned char*>(malloc(size)), *to=static_cast<unsigned char*>(malloc(sum));
    bool ok=buffer&&to;
    for(int o=0;ok&&o<size;o+=archivecache::kMaxPull){   // a large file in several requests
        const int n=size-o<archivecache::kMaxPull?size-o:archivecache::kMaxPull;
        ok=archivePull(row,from+o,n,files[row].size,buffer+o)==n;
    }
    if(!ok){free(buffer);free(to);return false;}
    for(int i=0;i<numberOfPieces;++i){
        memcpy(to,buffer+(p[i].offset-from),p[i].length);
        __atomic_store_n(&p[i].bytes,to,__ATOMIC_RELEASE);
        to+=p[i].length;
    }
    free(buffer);
    __atomic_add_fetch(&kept::bytes,static_cast<uint64_t>(sum),__ATOMIC_RELAXED);
    __atomic_add_fetch(&kept::fetchedBytes,static_cast<uint64_t>(size),__ATOMIC_RELAXED);
    __atomic_add_fetch(&kept::pulls,1,__ATOMIC_RELAXED);
    return true;
}
bool OsFile::setIdleWork(int (*idleWork)()){
    pthread_mutex_lock(&ahead::mutex);
    const bool started=!idleWork||ahead::start();
    while(!idleWork&&ahead::idleWorking)pthread_cond_wait(&ahead::finished,&ahead::mutex);
    ahead::idleWork=started?idleWork:nullptr;
    ahead::idleWorkAt=0;ahead::idleWorkWoken=true;
    pthread_cond_broadcast(&ahead::work);
    pthread_mutex_unlock(&ahead::mutex);
    return started;
}
int OsFile::read(void* destination,int requested){
    // ReadFile(numberOfBytes) takes the count as a DWORD: 0 reads nothing and succeeds; a NULL buffer, or a negative
    // count (a ~4 GiB DWORD), fails the kernel's buffer probe with ERROR_NOACCESS before any EOF check.
    if(requested==0)return 0;
    if(!destination||requested<0)return readFailed(requested,kErrorNoAccess);
    if(userfs::isUser(m_handle)){
        // ReadFile on a folder file: up to requested bytes from the file pointer, short at EOF.
        int done=0;
        while(done<requested){
            const ssize_t n=pread(userfs::fdOf(m_handle),static_cast<unsigned char*>(destination)+done,requested-done,m_position);
            if(n<0&&errno==EINTR)continue;
            if(n<0)return readFailed(requested,errno==EBADF?kErrorInvalidHandle:kErrorReadFault);
            if(n==0)break;
            done+=static_cast<int>(n);
            m_position+=static_cast<int>(n);
        }
        m_offset+=done;
        return done;
    }
    if(m_position>=m_length)return 0;
    const int remaining=m_length-m_position;
    const int wanted=requested<remaining?requested:remaining;
    using namespace archivecache;
    const int start=m_position;
    // Sequential: this read continues the last one, or is the first read of a file no larger than one pull.
    const bool sequential=m_block->readAhead&&(m_block->next==start||(m_block->next<0&&start==0&&m_length<=archivecache::kMaxPull));
    // R2-FILES-09: FileStreamerThread cuts a larger read into 128 KiB chunks, resubmitted one after another, so on a
    // random-access open (TRE files) a full chunk that starts where the last read ended is the middle of one large
    // member. Natively each chunk is a local ReadFile; here each would be its own request. The miss
    // fetches up to kMaxPull, and the chunks after it are then cache hits. The first chunk, and every other random
    // read, still fetches only its own blocks. Which read is served when is unchanged: only the span of a miss grows.
    const bool streamed=!m_block->readAhead&&requested==kStreamChunk&&m_block->next==start;
    const int lastBlock=(m_length-1)/kBlock;
    auto *out=static_cast<unsigned char*>(destination);
    // Inside an announced read a miss may fetch up to its end, and never past it.
    const bool announced=m_block->from<=start&&start+wanted<=m_block->to;
    int done=0, lookedAt=-1;
    if(kept::copy(m_handle,start,wanted,out)){done=wanted;m_position+=wanted;}
    while(done<wanted){
        const int block=m_position/kBlock, at=m_position%kBlock;
        const int blockSize=block==lastBlock?m_length-block*kBlock:kBlock;
        int n=wanted-done;
        if(n>blockSize-at)n=blockSize-at;
        if(copy(m_handle,block,at,n,out+done)){done+=n;m_position+=n;continue;}
        if(lookedAt!=block){lookedAt=block;if(ahead::settled(m_handle,block))continue;}
        // Miss: fetch the run of missing blocks this read still needs, plus read-ahead on sequential cursors,
        // in one Range request; stop before a cached block.
        const int needLast=(m_position+(wanted-done)-1)/kBlock;
        int last=announced?(m_block->to-1)/kBlock:sequential||streamed||smallArchive(m_handle)?block+kMaxPull/kBlock-1:needLast;
        if(last>block+kMaxPull/kBlock-1)last=block+kMaxPull/kBlock-1;
        if(last>lastBlock)last=lastBlock;
        for(int b=block+1;b<=last;++b)if(has(m_handle,b)){last=b-1;break;}
        const int from=block*kBlock, size=(last==lastBlock?m_length:(last+1)*kBlock)-from;
        unsigned char *const buffer=static_cast<unsigned char*>(malloc(size));
        // A failed archive range read is a failed ReadFile: FATAL, as native (no partial result is published).
        bool ok=buffer!=nullptr;
        if(ok){
            ahead::Claim const claim(m_handle,block,last-block+1,m_length);
            ok=archivePull(m_handle,from,size,m_length,buffer)==size;
            if(ok){
                counted(size);
                for(int b=block;b<=last;++b){
                    const int o=(b-block)*kBlock;
                    insert(m_handle,b,buffer+o,size-o<kBlock?size-o:kBlock);
                }
            }
        }
        if(!ok){
            free(buffer);
            m_position=start;
            return readFailed(requested,kErrorReadFault);
        }
        // Serve the rest of this read that the fetched span covers straight from it (the cache may be smaller).
        int take=from+size-m_position;
        if(take>wanted-done)take=wanted-done;
        memcpy(out+done,buffer+(m_position-from),take);
        free(buffer);
        done+=take;
        m_position+=take;
    }
    m_block->next=m_position;
    if(announced&&m_position>=m_block->to)m_block->from=m_block->to=0;
    m_offset+=done;
    return done;
}
