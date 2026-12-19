// Optional runtime check using the production binder object and an existing game DLL.
#include <cstdio>
namespace Bink {
    bool bindBink(char const *);
    void unbindBink();
    bool isBinkReady();
}

static int warnings;
void Warning(char const *, ...) { ++warnings; }

int main(int argc, char **argv)
{
    using namespace Bink;
    if (argc != 2 || isBinkReady())
        return 1;
    if (bindBink("missing-bink-for-test.dll") || isBinkReady())
        return 2;
    if (bindBink("kernel32.dll") || !warnings || isBinkReady())
        return 3;
    for (int pass = 0; pass < 2; ++pass)
    {
        if (!bindBink(argv[1]) || !bindBink(argv[1]) || !isBinkReady())
            return 4;
        unbindBink();
        if (!isBinkReady())
            return 5;
        unbindBink();
        if (isBinkReady())
            return 6;
    }
    puts("Bink missing, incompatible, nested and repeated binding checks passed");
    return 0;
}
