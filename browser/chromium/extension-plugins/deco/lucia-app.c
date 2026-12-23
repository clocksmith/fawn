// Lucia.app: gives Lucia her own name when macOS asks about the microphone. A program started by
// Chrome's helper has no name to ask under, so macOS refuses it without asking.
//   Lucia <node> <server.mjs> [flags]
#include <signal.h>
#include <spawn.h>
#include <stdlib.h>
#include <sys/wait.h>
extern char **environ;
static pid_t child;
static void stop(int sign) { if (child > 0) kill(child, sign); }
int main(int count, char **args) {
  if (count < 3) return 64;
  signal(SIGTERM, stop), signal(SIGINT, stop), signal(SIGHUP, stop);
  if (posix_spawn(&child, args[1], 0, 0, args + 1, environ)) return 71;
  int status = 0;
  while (waitpid(child, &status, 0) < 0) {}
  return WIFEXITED(status) ? WEXITSTATUS(status) : 70;
}
