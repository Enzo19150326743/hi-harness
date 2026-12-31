// The in-process subset of Cua Driver SDK 0.86.0's MIT-licensed C ABI.
// https://github.com/trycua/cua/blob/cua-driver-rs-v0.86.0/libs/cua-driver/rust/include/cua_driver_abi.h
#pragma once
#include <dlfcn.h>
#include <stdint.h>
#include <stdbool.h>

typedef struct CuaDriverHandle CuaDriverHandle;
typedef struct CuaDriverOperation CuaDriverOperation;
typedef struct { uint8_t *data; size_t len, capacity; } CuaDriverBuffer;
typedef void (*CuaDriverCompletion)(void *, int32_t, CuaDriverBuffer, CuaDriverBuffer);

typedef struct {
    bool (*abi_is_compatible)(uint16_t, uint16_t);
    void (*buffer_free)(CuaDriverBuffer *);
    int32_t (*create)(const uint8_t *, size_t, CuaDriverHandle **, CuaDriverBuffer *);
    int32_t (*metadata_json)(CuaDriverHandle *, CuaDriverBuffer *, CuaDriverBuffer *);
    int32_t (*invoke)(CuaDriverHandle *, const uint8_t *, size_t, const uint8_t *, size_t,
                      CuaDriverCompletion, void *, CuaDriverOperation **, CuaDriverBuffer *);
    void (*operation_cancel)(CuaDriverOperation *);
    void (*operation_release)(CuaDriverOperation **);
    int32_t (*shutdown)(CuaDriverHandle *, CuaDriverCompletion, void *, CuaDriverOperation **, CuaDriverBuffer *);
    void (*destroy)(CuaDriverHandle **);
} HHComputerUseAPI;

// Load once from the signed app bundle. SDK executor threads outlive individual handles.
static inline bool HHLoadComputerUseAPI(const char *path, HHComputerUseAPI *api) {
    void *library = dlopen(path, RTLD_LOCAL | RTLD_NOW | RTLD_FIRST);
    if (!library) return false;
#define HH_BIND(name) do { \
    api->name = (__typeof__(api->name))dlsym(library, "cua_driver_" #name "_v1"); \
    if (!api->name) { dlclose(library); return false; } \
} while (0)
    HH_BIND(abi_is_compatible);
    HH_BIND(buffer_free);
    HH_BIND(create);
    HH_BIND(metadata_json);
    HH_BIND(invoke);
    HH_BIND(operation_cancel);
    HH_BIND(operation_release);
    HH_BIND(shutdown);
    HH_BIND(destroy);
#undef HH_BIND
    if (api->abi_is_compatible(1, 1)) return true;
    dlclose(library);
    return false;
}
