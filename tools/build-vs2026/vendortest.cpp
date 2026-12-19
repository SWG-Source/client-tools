// Exercise the same x86 static libraries as the game before building the solution.
#include <cstdio>
#include <cstring>
#include <cstdlib>
#include <zlib.h>
#include <libxml/parser.h>
#include <libxml/tree.h>

int main()
{
    if (std::strcmp(zlibVersion(), ZLIB_VERSION) || std::strcmp(xmlParserVersion, LIBXML_VERSION_STRING))
        return 1;
    // Previously compressed by an independent zlib implementation.
    const Bytef packet[] = {120,156,243,46,77,44,81,40,73,45,46,81,40,72,76,206,78,45,1,0,50,86,6,14};
    Bytef plain[128], compressed[256];
    uLongf size = sizeof plain;
    if (uncompress(plain, &size, packet, sizeof packet) != Z_OK || size != 16 ||
        std::memcmp(plain, "Kuat test packet", 16))
        return 2;
    const char document[] = "<root id=\"42\"><name>Rori &amp; Talus</name></root>";
    uLongf packed = sizeof compressed;
    if (compress(compressed, &packed, reinterpret_cast<const Bytef *>(document), sizeof document - 1) != Z_OK)
        return 3;
    size = sizeof plain;
    if (uncompress(plain, &size, compressed, packed) != Z_OK || size != sizeof document - 1 ||
        std::memcmp(plain, document, size))
        return 4;
    if (xmlMemSetup(std::free, std::malloc, std::realloc, _strdup))
        return 5;
    xmlDocPtr doc = xmlReadMemory(reinterpret_cast<char *>(plain), size, nullptr, nullptr, XML_PARSE_NONET);
    if (!doc)
        return 6;
    xmlNodePtr root = xmlDocGetRootElement(doc);
    xmlChar *id = xmlGetProp(root, BAD_CAST "id");
    xmlChar *text = xmlNodeGetContent(root);
    bool ok = xmlStrEqual(id, BAD_CAST "42") && xmlStrEqual(text, BAD_CAST "Rori & Talus");
    xmlFree(id);
    xmlFree(text);
    xmlChar *saved = nullptr;
    int length = 0;
    xmlDocDumpFormatMemory(doc, &saved, &length, 1);
    xmlFreeDoc(doc);
    xmlDocPtr again = xmlReadMemory(reinterpret_cast<char *>(saved), length, nullptr, nullptr, XML_PARSE_NONET);
    xmlFree(saved);
    if (!ok || !again)
        return 7;
    xmlFreeDoc(again);
    xmlCleanupParser();
    std::printf("Compression and XML tests passed (zlib %s, libxml2 %s)\n", ZLIB_VERSION, LIBXML_DOTTED_VERSION);
    return 0;
}
