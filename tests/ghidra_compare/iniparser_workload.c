#include "harness.h"
#include "src/iniparser.h"

static void require(int ok) {
    if (!ok) _exit(20);
}

static void dump(const dictionary *d, const char *section) {
    char *buffer = NULL;
    size_t size = 0;
    FILE *stream = open_memstream(&buffer, &size);
    require(stream != NULL);
    if (section) iniparser_dumpsection_ini(d, section, stream);
    else iniparser_dump_ini(d, stream);
    require(fclose(stream) == 0 && size > 0 && size < 65536);
    BYTES("dump", buffer, size);
    free(buffer);
}

static void config(int i) {
    char text[512];
    int len = snprintf(text, sizeof(text),
        "; trial %d\n[Server]\nPort = %d\nname = \"site #%d\"\nEnabled = %s\n"
        "[Storage]\nSize = 0x%x\nOwner = 'a ; b'\nEmpty =\n"
        "[Server]\nPort = %d\n", i, i, i, i % 2 ? "yes" : "false", (unsigned)i * 97, 8080 + i);
    require(len > 0 && (size_t)len < sizeof(text));
    FILE *input = fmemopen(text, (size_t)len, "r");
    require(input != NULL);
    dictionary *d = iniparser_load_file(input, "config.ini");
    require(fclose(input) == 0 && d && iniparser_getnsec(d) == 2);
    for (int j = 0; j < 2; ++j) {
        const char *section = iniparser_getsecname(d, j);
        require(section != NULL);
        TEXT("section", section);
        const char *keys[8];
        int count = iniparser_getsecnkeys(d, section);
        require(count == 3 && iniparser_getseckeys(d, section, keys));
        for (int k = 0; k < count; ++k) {
            TEXT("key", keys[k]);
            const char *value = iniparser_getstring(d, keys[k], "missing");
            TEXT("value", value);
        }
        dump(d, section);
    }
    int port = iniparser_getint(d, "SERVER:port", -1);
    long size = iniparser_getlongint(d, "storage:size", -1);
    int enabled = iniparser_getboolean(d, "server:enabled", -1);
    require(port == 8080 + i && size == i * 97 && enabled == i % 2);
    SHOW("port", port);
    SHOW("size", size);
    SHOW("enabled", enabled);
    SHOW("nonboolean", iniparser_getboolean(d, "Storage:owner", -1));
    SHOW("fallback", iniparser_getint(d, "storage:missing", -100 - i));
    require(iniparser_set(d, "Server:PORT", "42") == 0);
    require(iniparser_getint(d, "server:port", -1) == 42);
    iniparser_unset(d, "Storage:empty");
    require(!iniparser_find_entry(d, "storage:empty"));
    dump(d, NULL);
    iniparser_freedict(d);
}

static void workload(void) {
    for (int i = 0; i < 15; ++i) config(i);
    dictionary *d = dictionary_new(1);
    require(d != NULL);
    char key[32], value[32];
    for (int i = 0; i < 200; ++i) {
        snprintf(key, sizeof(key), "entry-%03d", i);
        snprintf(value, sizeof(value), "%08x", (unsigned)rnd());
        SHOW("key hash", dictionary_hash(key));
        require(dictionary_set(d, key, value) == 0);
    }
    for (int i = 199; i >= 0; --i) {
        snprintf(key, sizeof(key), "entry-%03d", i);
        if (i % 3 == 0) dictionary_unset(d, key);
        else if (i % 5 == 0) require(dictionary_set(d, key, "updated") == 0);
        const char *result = dictionary_get(d, key, "removed");
        require(result && (strcmp(result, "removed") == 0) == (i % 3 == 0));
        TEXT("lookup", result);
    }
    dictionary_del(d);
}
