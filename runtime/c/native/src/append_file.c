/* SPDX-License-Identifier: MIT */
#include "append_file.h"
#include <errno.h>
#include <fcntl.h>
#if defined(_WIN32)
#include <io.h>
#include <sys/stat.h>
#else
#include <sys/types.h>
#include <unistd.h>
#endif

int native_append_file(const char *path, bool create, const char *bytes, size_t size, const char **step)
{
#if defined(_WIN32)
    const int descriptor = _open(path, _O_WRONLY | _O_APPEND | (create ? _O_CREAT : 0) | _O_BINARY | _O_NOINHERIT,
        _S_IREAD | _S_IWRITE);
#else
    const int descriptor = open(path, O_WRONLY | O_APPEND | (create ? O_CREAT : 0) | O_CLOEXEC, 0600);
#endif
    if (descriptor < 0) {
        *step = "open";
        return errno;
    }
#if defined(_WIN32)
    const int written = _write(descriptor, bytes, (unsigned)size);
#else
    ssize_t written;
    do written = write(descriptor, bytes, size);
    while (written < 0 && errno == EINTR);
#endif
    const bool complete = written >= 0 && (size_t)written == size;
    const int write_error = written < 0 ? errno : EIO;
#if defined(_WIN32)
    const int closed = _close(descriptor);
#else
    const int closed = close(descriptor);
#endif
    if (!complete) {
        *step = "write";
        return write_error;
    }
    if (closed != 0) {
        *step = "close";
        return errno;
    }
    return 0;
}
