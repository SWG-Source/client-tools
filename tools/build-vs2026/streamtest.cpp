#include <fstream>
#include <sstream>
#include <iostream>
#include <cstdio>
#include <new>

// The client supplies this allocation overload through sharedMemoryManager.
enum MemoryManagerNotALeak { MM_notALeak };
void *operator new(size_t n, MemoryManagerNotALeak) { return ::operator new(n); }

int main() {
    std::stringstream s;
    s << "test " << 42;
    std::string word;
    int value = 0;
    if (!(s >> word >> value) || word != "test" || value != 42) return 1;
    std::stringstream longStream;
    const std::string large(32768, 'x');
    longStream << large;
    if (longStream.str() != large) return 6;
    const char *path = "stream-test.tmp";
    {
        std::ofstream out(path, std::ios::binary);
        out << "123456789";
        out.seekp(3);
        out << "abc";
        out.close();
        if (!out) return 2;
    }
    {
        std::ifstream in(path, std::ios::binary);
        in.seekg(3);
        if (in.tellg() != std::streampos(3) || in.peek() != 'a' || in.get() != 'a') return 3;
        in.seekg(0);
        std::string result;
        if (!(in >> result) || result != "123abc789" || !in.eof()) return 4;
    }
    if (remove(path) != 0) return 5;
    if (std::cin.peek() != '9' || !(std::cin >> value) || value != 9876) return 7;
    std::cout << "Stream tests passed" << std::endl;
    if (!std::cout) return 8;
    return 0;
}
