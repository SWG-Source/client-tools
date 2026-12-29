// Test helper: walk musl's thread list (struct pthread prev/next ring) from pthread_self(). Built with the musl
// internal headers of the active emsdk. Returns the ring length, or -1 if a node's self pointer is wrong (freed or
// overwritten memory), -2 if the ring does not close within 4096 steps.
#include "pthread_impl.h"
int swg_threadlist_walk(void)
{
    pthread_t self = pthread_self(), t = self;
    int n = 0;
    __tl_lock();
    do
    {
        if (t->self != t || t->next->prev != t) { n = -1; break; }
        t = t->next;
        if (++n > 4096) { n = -2; break; }
    } while (t != self);
    __tl_unlock();
    return n;
}
