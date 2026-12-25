#define _DARWIN_C_SOURCE 1
#include <stdio.h>
#include <errno.h>
#include <sys/stat.h>

/* macOS native exclusive rename. No copy, no removal on failure, no shell. */
static int fail(int value) { printf("%d\n", value); return 1; }
int main(int argc, char **argv) {
    struct stat source, target;
    if (argc != 3 || argv[1][0] != '/' || argv[2][0] != '/') return fail(EINVAL);
    if (lstat(argv[1], &source) != 0) return fail(errno);
    if (!S_ISREG(source.st_mode) && !S_ISDIR(source.st_mode)) return fail(EINVAL);
    if (lstat(argv[2], &target) == 0) return fail(EEXIST);
    if (errno != ENOENT) return fail(errno);
    if (renamex_np(argv[1], argv[2], RENAME_EXCL) != 0) return fail(errno);
    return 0;
}
