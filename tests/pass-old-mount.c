/* mount as it was before util-linux 2.39: a changed bind mount gets the options that are named, and loses the others. Everything
   else is the system's own mount, whose copy is named in OLD_MOUNT when this is built (pass-road.test.ts). */
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/mount.h>
#include <unistd.h>

int main(int n, char **a) {
  unsigned long flags = 0;
  if (n != 4 || strcmp(a[1], "-o") || strncmp(a[2], "remount,bind", 12)) { execv(OLD_MOUNT, a); return 126; }
  for (char *o = strtok(a[2], ","); o; o = strtok(NULL, ","))
    flags |= !strcmp(o, "remount") ? MS_REMOUNT : !strcmp(o, "bind") ? MS_BIND : !strcmp(o, "ro") ? MS_RDONLY : !strcmp(o, "nosuid") ? MS_NOSUID
      : !strcmp(o, "nodev") ? MS_NODEV : !strcmp(o, "noexec") ? MS_NOEXEC : !strcmp(o, "noatime") ? MS_NOATIME : !strcmp(o, "relatime") ? MS_RELATIME : 0;
  if (!mount(NULL, a[3], NULL, flags, NULL)) return 0;
  fprintf(stderr, "mount: %s: %s\n", a[3], strerror(errno));
  return 32;
}
