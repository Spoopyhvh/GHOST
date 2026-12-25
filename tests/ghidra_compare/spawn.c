/* Runs a program at its recorded addresses with a library loaded into it.
   spawn LIBRARY SLOT REPLACEMENT PROGRAM */
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>
#define NO_ADDRESS_RANDOMIZATION 0x0100
static pid_t child;
static void expired(int n) {
  static const char message[] = "compare: watchdog expired\n";
  kill(child, SIGKILL);
  write(STDERR_FILENO, message, sizeof message - 1);
  _exit(97);
}
int main(int count, char **args) {
  if (count != 5) return 98;
  static char library[4096], slot[64], use[4096];
  snprintf(library, sizeof library, "DYLD_INSERT_LIBRARIES=%s", args[1]);
  snprintf(slot, sizeof slot, "COMPARE_SLOT=%s", args[2]);
  snprintf(use, sizeof use, "COMPARE_USE=%s", args[3]);
  char *environment[] = {library, *args[2] ? slot : 0, use, 0};
  posix_spawnattr_t how;
  posix_spawnattr_init(&how);
  posix_spawnattr_setflags(&how, NO_ADDRESS_RANDOMIZATION);
  int status;
  if (posix_spawn(&child, args[4], 0, &how, args + 4, environment)) return 99;
  /* A test that hangs must not outlive this process. */
  signal(SIGALRM, expired);
  alarm(8);
  waitpid(child, &status, 0);
  return WIFEXITED(status) ? WEXITSTATUS(status) : 100 + WTERMSIG(status);
}
