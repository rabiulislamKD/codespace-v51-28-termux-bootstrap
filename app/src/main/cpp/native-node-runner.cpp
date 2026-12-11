#include <node.h>
#include <cstdio>
#include <cstring>

// Standalone Node entry point packaged beside libnode.so. Embedded Node sets
// process.execPath to this executable so child_process.fork() can start a new
// V8/Node instance rather than trying to re-execute Android's app_process.
int main(int argc, char* argv[]) {
    const char* slash = argc > 0 ? std::strrchr(argv[0], '/') : nullptr;
    const char* name = slash ? slash + 1 : (argc > 0 ? argv[0] : "");
    // App-private shell scripts cannot be exec'd directly on Android. npm/npx are
    // symlinks to this ELF so command -v works, but no npm CLI is bundled.
    if (name && (std::strcmp(name, "npm") == 0 || std::strcmp(name, "npx") == 0)) {
        std::fputs("npm/npx CLI is not bundled in the Android APK. Use install_tool ecosystem=npm.\n", stderr);
        return 64;
    }
    return node::Start(argc, argv);
}
