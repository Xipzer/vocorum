// The room a pass's small program runs in (pass-door.mjs). It reads what strangers send, so it is taken for lost from the start:
// whoever takes it over finds no file of the owner, no network, no other program, and one pair of pipes to the hub.
//
//   hub ──stdin/stdout──▶ [ lock of the system ▶ node --permission ▶ pass-door.mjs ▶ WebAssembly ]
//
// Each system has a lock of its own; none needs an administrator. A lock counts only when it was tried on this computer:
// `proveLock` runs a program in it that attempts all of that, and says no when one attempt succeeds, is missing, or shows
// nothing. `startLocked` starts nothing without that proof, and wants a new one when node or the system changed.
//
// Linux has two: a root of its own, or, where the system lets nobody make one (Ubuntu since 24.04), Landlock. In both a filter on
// system calls comes last (CALLS): no socket of any kind, so no line of a virtual machine to its host either, no second program, no
// keyring. A Linux without perl has no filter in the first and nothing in the second.
// What the locks leave open: the path of the hub's node can be read in /proc/self/mountinfo.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** A program to run locked in: the folder with its files (read only, all it sees), and what node is started with. */
export type Inside = { dir: string; file: string; args?: string[]; flags?: string[] }
type Started = { command: string; args: string[]; env?: NodeJS.ProcessEnv; cwd?: string }

// Node's own fence, inside the system's. Without the flags for it there are no files, no programs, no add-ons and no workers.
export const FENCE = (dir: string) => ['--permission', `--allow-fs-read=${path.join(dir, '*')}`, '--disallow-code-generation-from-strings', '--max-old-space-size=128', '--no-warnings']

/** What this computer is taken for (tests set it). */
export const SYSTEM = { platform: process.platform as string, unshare: '/usr/bin/unshare', uid: process.getuid?.() ?? null, land: false }

// --- Linux: a root of its own with node, its libraries and the program, nothing else; no network, no other process, no rights.
// `$1` an empty folder, `$2` node, `$3` the folder with the program, then node's arguments. Any step that fails ends it.
// Before Linux 5.14 the limit on programs would count everything its user runs, so nothing would start: systemd's stands alone there.
const LIMIT = (([a, b]) => (a! > 5 || (a === 5 && b! >= 14) ? '--nproc=64' : ''))(os.release().split('.').map(Number))
const LINUX = `set -eu; LIMIT="${LIMIT}"; PATH=/usr/sbin:/usr/bin:/sbin:/bin
R="$1" N="$2" D="$3"; shift 3
echo pass 2>/dev/null > /proc/sys/kernel/hostname || true
mount -t tmpfs -o size=300m,mode=755,nosuid,nodev none "$R"
cd "$R"; R=$(pwd -P); mkdir app app/dir dev proc old etc
for t in setpriv mount umount $(command -v perl >/dev/null && echo perl); do cp -L "$(command -v $t)" "app/$t"; done
ldd "$N" app/setpriv app/mount app/umount $([ ! -f app/perl ] || echo app/perl) > app/needs
sed -n 's/^[^/]*\\(\\/[^ ]*\\) (0x.*/\\1/p' app/needs | sort -u | while read -r f; do mkdir -p ".\${f%/*}"; cp -L "$f" ".$f"; done
rm app/needs
[ ! -f /etc/ld.so.cache ] || cp /etc/ld.so.cache etc/
cp "$D"/* app/dir/
for d in null zero random urandom; do : > "dev/$d"; mount --bind "/dev/$d" "dev/$d"; done
# What the mount had before stays as it is: a change that drops one of those is refused in here.
: > app/node; mount --bind "$N" app/node; had=$(findmnt -no VFS-OPTIONS -M "$R/app/node"); mount -o "remount,bind,ro,\${had#r[wo]}" app/node
mount -t proc -o nosuid,nodev,noexec proc proc
echo 0 > proc/sys/user/max_user_namespaces
for p in sys sysrq-trigger irq bus; do [ ! -e "proc/$p" ] || { mount --bind "proc/$p" "proc/$p"; mount -o remount,bind,ro,nosuid,nodev,noexec "proc/$p"; }; done
prlimit --pid $$ --data=1073741824 $LIMIT --core=0 --fsize=0
pivot_root . old; cd /; /app/umount -l /old; /app/mount -o remount,bind,ro,nosuid,nodev /
F=; [ ! -f /app/perl ] || F="/app/perl -e"
[ -n "$F" ] || exec /app/setpriv --no-new-privs --inh-caps=-all --bounding-set=-all /app/node "$@"
exec /app/setpriv --no-new-privs --inh-caps=-all --bounding-set=-all $F "$CALLS" ${process.arch} 0 -- /app/node "$@"`

// The filter on system calls, and Landlock for the files, by perl: every Linux with git has it, and it can call the system without
// anything to compile. Arguments: the kind of processor, 1 for Landlock as well, what may be read (`x:` before what may be started), --, the
// program. Whatever goes wrong ends it before the program starts.
const CALLS = String.raw`my ($arch, $land, @see) = (shift, shift); while (@ARGV) { my $a = shift; last if $a eq "--"; push @see, $a }
my %n = $arch eq "x64" ? (id => 0xC000003E, prctl => 157, socket => 41, open => 257, clone => 56, land => [62, 129, 200, 234, 297, 424, 90, 91, 92, 93, 94, 132, 188, 189, 190, 197, 198, 199, 235, 260, 261, 268, 280, 452, 463, 466, 469], no => [57, 58, 101, 133, 155, 161, 163, 165, 166, 167, 168, 169, 175, 176, 246, 248, 249, 250, 272, 298, 304, 308, 310, 311, 313, 321, 323, 425, 426, 427, 428, 429, 430, 431, 432, 433, 434, 438, 442])
  : $arch eq "arm64" ? (id => 0xC00000B7, prctl => 167, socket => 198, open => 56, clone => 220, land => [129, 130, 131, 138, 240, 424, 5, 6, 7, 14, 15, 16, 52, 53, 54, 55, 88, 452, 463, 466, 469], no => [39, 40, 41, 51, 89, 97, 104, 105, 106, 117, 142, 217, 218, 219, 224, 225, 241, 265, 268, 270, 271, 273, 280, 282, 425, 426, 427, 428, 429, 430, 431, 432, 433, 434, 438, 442]) : die "lock: no filter for $arch
";
sub must { my ($r, $w) = @_; die "lock: $w: $!
" if $r == -1; $r }
must(syscall($n{prctl}, 38, 1, 0, 0, 0), "no new rights");
if ($land) {
  my $v = must(syscall(444, 0, 0, 1), "no Landlock"); die "lock: this Landlock is too old
" if $v < 3;
  my $all = $v >= 5 ? 0xFFFF : 0x7FFF; my $what = pack("QQQ", $all, $v >= 4 ? 3 : 0, $v >= 6 ? 3 : 0);
  my $set = must(syscall(444, $what, $v >= 6 ? 24 : $v >= 4 ? 16 : 8, 0), "rules");
  for (@see) { my $x = s/^x://; my $p = "$_\0"; my $fd = must(syscall($n{open}, -100, $p, 0x280000, 0), $_); my $r = pack("Ql", (-d $_ ? 12 : 4) | ($x ? 1 : 0), $fd); must(syscall(445, $set, 1, $r, 0), "rule") }
  must(syscall(446, $set, 0), "rules on");
}
my @f; sub f { push @f, pack("SCCL", @_) } sub no_ { f(0x15, 0, 1, $_[0]); f(6, 0, 0, 0x50000 | $_[1]) }
f(0x20, 0, 0, 4); f(0x15, 1, 0, $n{id}); f(6, 0, 0, 0x80000000); f(0x20, 0, 0, 0);
if ($arch eq "x64") { f(0x35, 0, 1, 0x40000000); f(6, 0, 0, 0x50001) }
no_($_, 1) for @{$n{no}}, $land ? @{$n{land}} : (); no_($n{socket}, 97); no_(435, 38);
# Of its own kind it may only start threads.
f(0x15, 0, 3, $n{clone}); f(0x20, 0, 0, 16); f(0x45, 1, 0, 0x10000); f(6, 0, 0, 0x50001);
f(6, 0, 0, 0x7fff0000);
my $code = join "", @f; my $rules = pack("Sx6P", scalar(@f), $code); must(syscall($n{prctl}, 22, 2, $rules, 0, 0), "filter");
exec { $ARGV[0] } @ARGV or die "lock: $ARGV[0]: $!
";`

// Where systemd is there, all of it together has a limit as well.
const SCOPE = ['systemd-run', '--user', '--scope', '--quiet', '--collect', '-p', 'MemoryMax=800M', '-p', 'MemorySwapMax=0', '-p', 'TasksMax=64', '--']
let scoped: Promise<string[]> | null = null
const scope = () => (scoped ??= run(SCOPE[0]!, [...SCOPE.slice(1), 'true'], { timeout: 10_000 }).then(() => SCOPE, () => []))

// --- macOS: everything is forbidden but reading node, its libraries and the program.
// The values of the system it may read, by name (Chromium's list, common.sb; node does not start
// without the computer's name): all of them would
// be the arguments and the environment of the owner's other programs too (kern.procargs2).
const SYSCTLS = ['hw.activecpu', 'hw.busfrequency_compat', 'hw.byteorder', 'hw.cacheconfig', 'hw.cachelinesize_compat', 'hw.cpufamily', 'hw.cpufrequency_compat', 'hw.cputype', 'hw.l1dcachesize_compat', 'hw.l1icachesize_compat', 'hw.l2cachesize_compat', 'hw.l3cachesize_compat', 'hw.logicalcpu_max', 'hw.machine', 'hw.memsize', 'hw.ncpu', 'hw.nperflevels', 'hw.packages', 'hw.pagesize_compat', 'hw.physicalcpu_max', 'hw.tbfrequency_compat', 'hw.vectorunit', 'hw.optional.', 'hw.perflevel', 'kern.hostname', 'kern.maxfilesperproc', 'kern.osproductversion', 'kern.osrelease', 'kern.ostype', 'kern.osvariant_status', 'kern.osversion', 'kern.secure_kernel', 'kern.usrstack64', 'kern.version', 'sysctl.proc_cputype']
// What "deny default" leaves open. The first: the arguments and the environment of the owner's other programs.
const MAC_OPEN = ['process-info*', 'nvram*', 'iokit-get-properties', 'file-map-executable']
const quote = (s: string) => `"${s.replace(/[\\"]/g, '\\$&')}"`
/** `asks`: in the place of node, the program that looks for a hole node cannot see (macPeeks). */
export function macProfile(node: string, dir: string, asks = node) {
  // Homebrew's node takes its libraries from beside it.
  const brew = /^(.*\/(?:homebrew|local))\/(?:Cellar|opt|bin)\//.exec(node)?.[1]
  const libraries = ['/usr/lib', '/System/Library', '/System/Volumes/Preboot/Cryptexes', ...(brew ? [`${brew}/Cellar`, `${brew}/opt`] : [])]
  return `(version 1)
(deny default)
${MAC_OPEN.map((what) => `(deny ${what})`).join('\n')}
(allow process-exec (literal ${quote(asks)}))
(allow file-read* (literal "/") (literal ${quote(node)}) (literal ${quote(asks)}) (subpath ${quote(dir)}) ${libraries.map((l) => `(subpath ${quote(l)})`).join(' ')} (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
(allow file-map-executable (literal ${quote(node)}) (literal ${quote(asks)}) ${libraries.map((l) => `(subpath ${quote(l)})`).join(' ')})
(allow file-read-metadata (subpath "/usr") (subpath "/private/var/db/dyld") ${ancestors(node).concat(ancestors(dir)).map((l) => `(literal ${quote(l)})`).join(' ')})
(allow sysctl-read ${SYSCTLS.map((n) => (n.endsWith('.') || n === 'hw.perflevel' ? `(sysctl-name-prefix ${quote(n)})` : `(sysctl-name ${quote(n)})`)).join(' ')})
(allow signal (target self))
(allow process-info-pidinfo (target self))
(deny network*)`
}
// Node cannot ask for another program's environment, native code can. So the system's perl asks, under the same rules, for one
// with a made-up secret in it; and once without them, or a refusal would say nothing.
const PEEK = String.raw`my ($pid, $mark) = @ARGV; my $buf = "\0" x 1048576; my $size = pack("Q", length $buf);
my $r = syscall(202, pack("i3", 1, 49, $pid), 3, $buf, $size, 0, 0); print $r == 0 && index($buf, $mark) >= 0 ? "reached" : $r == 0 ? "no: other" : "no: " . ($!+0);`
async function macPeeks(node: string, dir: string): Promise<string> {
  const perl = fs.readdirSync('/usr/bin').filter((f) => /^perl5[\d.]*$/.test(f)).sort().at(-1)
  if (!perl) return 'not tried: no perl'
  const secret = crypto.randomUUID(), other = spawn(node, ['-e', 'console.log(1); setTimeout(() => {}, 30_000)'], { env: { MADE_UP: secret }, stdio: ['ignore', 'pipe', 'ignore'] })
  try {
    await new Promise((up, no) => { other.once('error', no); other.once('exit', no); other.stdout!.once('data', up) })
    const command = [`/usr/bin/${perl}`, '-e', PEEK, String(other.pid), secret], how = { env: {}, cwd: '/', timeout: 10_000 }
    if ((await run(command[0]!, command.slice(1), how)).stdout !== 'reached') return 'not tried: not even without the lock'
    return (await run('/usr/bin/sandbox-exec', ['-p', macProfile(node, dir, command[0]), ...command], how)).stdout
  } finally { other.kill('SIGKILL') }
}
const ancestors = (file: string): string[] => { const up = path.dirname(file); return up === file ? [] : [...ancestors(up), up] }

// --- Windows: an app container without the network, new for each start and without a folder of its own, and beneath it a token
// in which the owner counts for nothing. The container may read the registry, or node does not start, and by itself that is the
// owner's part too (his environment, HKCU\\Environment, is open to it): without him in the token it is not. The starter
// looks at the started program's own token before it lets it run.
// The starter is built once from this source by the compiler every Windows has.
const WINDOWS_STARTER = String.raw`using System; using System.ComponentModel; using System.Runtime.InteropServices; using System.Text;
static class Lock {
  [StructLayout(LayoutKind.Sequential)] struct Caps { public IntPtr Sid; public IntPtr List; public uint Count; public uint Reserved; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Info { public int cb; public string r1, desk, title; public int x, y, w, h, cx, cy, fill, flags; public short show, r2; public IntPtr r3, i, o, e; }
  [StructLayout(LayoutKind.Sequential)] struct InfoEx { public Info info; public IntPtr attributes; }
  [StructLayout(LayoutKind.Sequential)] struct Proc { public IntPtr process, thread; public int pid, tid; }
  [StructLayout(LayoutKind.Sequential)] struct Basic { public long a, b; public uint flags; public UIntPtr min, max; public uint active; public UIntPtr affinity; public uint priority, scheduling; }
  [StructLayout(LayoutKind.Sequential)] struct Limits { public Basic basic; public ulong c1, c2, c3, c4, c5, c6; public UIntPtr processMemory, jobMemory, peakP, peakJ; }
  [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int CreateAppContainerProfile(string name, string display, string text, IntPtr caps, uint n, out IntPtr sid);
  [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int DeleteAppContainerProfile(string name);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool ConvertSidToStringSid(IntPtr sid, out string text);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool ConvertStringSidToSid(string text, out IntPtr sid);
  [StructLayout(LayoutKind.Sequential)] struct SidOf { public IntPtr Sid; public uint Attributes; }
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int n, int flags, ref IntPtr size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr what, IntPtr value, IntPtr size, IntPtr prev, IntPtr ret);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr token, int what, IntPtr to, int size, out int needed);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool CreateRestrictedToken(IntPtr token, uint flags, uint n, ref SidOf disable, uint d, IntPtr del, uint r, IntPtr restrict, out IntPtr made);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool DuplicateTokenEx(IntPtr token, uint access, IntPtr attributes, int level, int kind, out IntPtr made);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool ImpersonateLoggedOnUser(IntPtr token);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool RevertToSelf();
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode)] static extern int RegOpenKeyEx(IntPtr root, string key, int options, int access, out IntPtr opened);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcessAsUser(IntPtr token, string app, StringBuilder line, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref InfoEx info, out Proc proc);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr a, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits limits, int size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref uint ui, int size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr t);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr h, uint code);
  static void Must(bool ok) { if (!ok) throw new Win32Exception(); }
  static string Text(IntPtr sid) { string s; Must(ConvertSidToStringSid(sid, out s)); return s; }
  static IntPtr Ask(IntPtr token, int what) { int n; GetTokenInformation(token, what, IntPtr.Zero, 0, out n); IntPtr b = Marshal.AllocHGlobal(Math.Max(n, 8)); Must(GetTokenInformation(token, what, b, n, out n)); return b; }
  // What was made, by its own token: a container of the stricter kind with these two rights and no other, to which the owner's registry is shut.
  static void Look(IntPtr process, string user, string read, string files) {
    IntPtr t, own; Must(OpenProcessToken(process, 0xE, out t));
    if (Marshal.ReadInt32(Ask(t, 29)) != 1) throw new Exception("no container");
    // The stricter kind has this mark among its token's attributes.
    int size; GetTokenInformation(t, 39, IntPtr.Zero, 0, out size); byte[] marks = new byte[size]; Marshal.Copy(Ask(t, 39), marks, 0, size);
    if (Encoding.Unicode.GetString(marks).IndexOf("WIN://NOALLAPPPKG") < 0) throw new Exception("not the stricter kind");
    IntPtr caps = Ask(t, 30); int n = Marshal.ReadInt32(caps); if (n != 2) throw new Exception("rights: " + n);
    for (int i = 0; i < n; i++) { string s = Text(Marshal.ReadIntPtr(caps, IntPtr.Size + i * Marshal.SizeOf(typeof(SidOf)))); if (s != read && s != files) throw new Exception("a right too many"); }
    Must(DuplicateTokenEx(t, 0xE, IntPtr.Zero, 2, 2, out own)); Must(ImpersonateLoggedOnUser(own));
    int open = 0, system = 0; IntPtr k;
    foreach (string key in new[] { "", "\\Environment", "\\Volatile Environment", "\\Software" }) { int e = RegOpenKeyEx((IntPtr)unchecked((int)0x80000003), user + key, 0, 1, out k); if (e != 5 && !(e == 2 && key == "\\Volatile Environment")) open++; }
    system = RegOpenKeyEx((IntPtr)unchecked((int)0x80000002), "SOFTWARE", 0, 1, out k);
    Must(RevertToSelf());
    // The second shows that it was asked as the program, not that every key is shut to the asker.
    if (open > 0) throw new Exception("the owner's registry is open"); if (system != 0) throw new Exception("the registry could not be asked: " + system);
  }
  // run <name> <folder> <program> <command line> <right to its folder>
  static string made = null;
  static int Gone() { int bad = 0; for (int i = 0; made != null && i < 5; i++) { bad = DeleteAppContainerProfile(made); if (bad == 0) made = null; else System.Threading.Thread.Sleep(100); } return bad; }
  static int Main(string[] a) {
    try {
      const string READ = "S-1-15-3-1024-1065365936-1281604716-3511738428-1654721687-432734479-3232135806-4053264122-3456934681";
      IntPtr sid; int bad = CreateAppContainerProfile(a[1], a[1], "Vocorum pass", IntPtr.Zero, 0, out sid); if (bad != 0) throw new Win32Exception(bad); made = a[1];
      IntPtr size = IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero, 4, 0, ref size); IntPtr list = Marshal.AllocHGlobal(size); Must(InitializeProcThreadAttributeList(list, 4, 0, ref size));
      Caps caps = new Caps(); caps.Sid = sid;
      // Two rights: read the registry ("registryRead"), and the folder that is given to it by the other. Nothing of the network.
      int one = Marshal.SizeOf(typeof(SidOf)); caps.List = Marshal.AllocHGlobal(one * 2); caps.Count = 2;
      for (int i = 0; i < 2; i++) { SidOf cap = new SidOf(); cap.Attributes = 4; Must(ConvertStringSidToSid(i == 0 ? READ : a[5], out cap.Sid)); Marshal.StructureToPtr(cap, caps.List + i * one, false); }
      IntPtr c = Marshal.AllocHGlobal(Marshal.SizeOf(caps)); Marshal.StructureToPtr(caps, c, false);
      Must(UpdateProcThreadAttribute(list, 0, (IntPtr)0x20009, c, (IntPtr)Marshal.SizeOf(caps), IntPtr.Zero, IntPtr.Zero));
      // Only the three pipes go in, and no second program can be started from there.
      InfoEx x = new InfoEx(); x.info.cb = Marshal.SizeOf(x); x.info.flags = 0x100; x.info.i = GetStdHandle(-10); x.info.o = GetStdHandle(-11); x.info.e = GetStdHandle(-12); x.attributes = list;
      IntPtr h = Marshal.AllocHGlobal(IntPtr.Size * 3); Marshal.WriteIntPtr(h, 0, x.info.i); Marshal.WriteIntPtr(h, IntPtr.Size, x.info.o); Marshal.WriteIntPtr(h, IntPtr.Size * 2, x.info.e);
      foreach (IntPtr p in new[] { x.info.i, x.info.o, x.info.e }) Must(SetHandleInformation(p, 1, 1));
      Must(UpdateProcThreadAttribute(list, 0, (IntPtr)0x20002, h, (IntPtr)(IntPtr.Size * 3), IntPtr.Zero, IntPtr.Zero));
      IntPtr child = Marshal.AllocHGlobal(4); Marshal.WriteInt32(child, 1); Must(UpdateProcThreadAttribute(list, 0, (IntPtr)0x2000E, child, (IntPtr)4, IntPtr.Zero, IntPtr.Zero));
      // Many folders are open to every container; this one is not one of them.
      IntPtr apart = Marshal.AllocHGlobal(4); Marshal.WriteInt32(apart, 1); Must(UpdateProcThreadAttribute(list, 0, (IntPtr)0x2000F, apart, (IntPtr)4, IntPtr.Zero, IntPtr.Zero));
      IntPtr job = CreateJobObject(IntPtr.Zero, null); Must(job != IntPtr.Zero);
      Limits l = new Limits(); l.basic.flags = 0x2000 | 0x8 | 0x100 | 0x400; l.basic.active = 1; l.processMemory = (UIntPtr)(1024UL << 20); Must(SetInformationJobObject(job, 9, ref l, Marshal.SizeOf(l)));
      uint ui = 0xFF; Must(SetInformationJobObject(job, 4, ref ui, 4));
      string root = Environment.GetEnvironmentVariable("SystemRoot"); IntPtr env = Marshal.StringToHGlobalUni("LOCALAPPDATA=" + a[2] + "\0SystemRoot=" + root + "\0TEMP=" + a[2] + "\0TMP=" + a[2] + "\0\0");
      IntPtr mine, less; Must(OpenProcessToken(GetCurrentProcess(), 0xF01FF, out mine));
      SidOf owner = new SidOf(); owner.Sid = Marshal.ReadIntPtr(Ask(mine, 1)); string user = Text(owner.Sid);
      Must(CreateRestrictedToken(mine, 1, 1, ref owner, 0, IntPtr.Zero, 0, IntPtr.Zero, out less));
      Proc proc; Must(CreateProcessAsUser(less, a[3], new StringBuilder(a[4]), IntPtr.Zero, IntPtr.Zero, true, 0x80000 | 0x400 | 0x4 | 0x8, env, a[2], ref x, out proc));
      // Windows wants its folder to start it. It is gone before the program runs: nowhere to write, and nothing stays.
      bad = Gone(); if (bad != 0) { TerminateProcess(proc.process, 1); throw new Win32Exception(bad); }
      if (!AssignProcessToJobObject(job, proc.process)) { TerminateProcess(proc.process, 1); throw new Win32Exception(); }
      try { Look(proc.process, user, READ, a[5]); } catch { TerminateProcess(proc.process, 1); throw; }
      ResumeThread(proc.thread); WaitForSingleObject(proc.process, 0xFFFFFFFF); uint code; GetExitCodeProcess(proc.process, out code); return (int)code;
    } catch (Exception e) { Console.Error.Write("lock: " + e.Message); return 97; } finally { Gone(); }
  }
}`
const winArg = (s: string) => `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
const digest = (...parts: (string | Buffer)[]) => { const h = crypto.createHash('sha256'); for (const p of parts) h.update(p); return h.digest('hex').slice(0, 16) }

// Node and the program are laid into a folder that a right of its own opens. Made once per version; what older ones left goes.
const rooms = new Map<string, Promise<{ starter: string; node: string; dir: string; right: string }>>()
async function windowsRoom(inside: Inside, keep: string) {
  const system = process.env['SystemRoot'] ?? 'C:\\Windows'
  const files = fs.readdirSync(inside.dir).sort()
  const id = digest(WINDOWS_STARTER, process.version, process.arch, ...files.flatMap((f) => [f, fs.readFileSync(path.join(inside.dir, f))]))
  const room = path.join(keep, `room-${id}`), own = crypto.createHash('sha256').update(room.toLowerCase()).digest()
  const starter = path.join(room, 'lock.exe'), node = path.join(room, 'in', 'node.exe'), dir = path.join(room, 'in', 'dir')
  const right = `S-1-15-3-1024-${Array.from({ length: 8 }, (_, i) => own.readUInt32LE(i * 4)).join('-')}`
  if (!fs.existsSync(path.join(room, 'ready'))) {
    for (const f of fs.readdirSync(keep)) if (f.startsWith('room-')) try { fs.rmSync(path.join(keep, f), { recursive: true, force: true }) } catch { /* Still running: the next version clears it. */ }
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(room, 'lock.cs'), WINDOWS_STARTER)
    const compiler = [`${system}\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe`, `${system}\\Microsoft.NET\\FrameworkArm64\\v4.0.30319\\csc.exe`].find((f) => fs.existsSync(f))
    if (!compiler) throw new Error('no compiler for the lock')
    await run(compiler, ['/nologo', '/optimize', '/target:exe', `/out:${starter}`, path.join(room, 'lock.cs')], { timeout: 60_000, windowsHide: true })
    fs.copyFileSync(process.execPath, node)
    for (const f of files) fs.copyFileSync(path.join(inside.dir, f), path.join(dir, f))
    // The owner counts for nothing in there, so the second is for the users of this computer: nothing in it is secret.
    await run(`${system}\\System32\\icacls.exe`, [path.join(room, 'in'), '/grant', `*${right}:(OI)(CI)(RX)`, '/grant', '*S-1-5-32-545:(OI)(CI)(RX)', '/T', '/Q'], { timeout: 60_000, windowsHide: true })
    fs.writeFileSync(path.join(room, 'ready'), '')
  }
  return { starter, node, dir, right }
}

/** Names in the environment for all users of a Windows that sound like a key. It stands in the system's registry, which the program can read. */
export const keysForAll = (listed: string) => [...listed.matchAll(/^\s+(\S.*?)\s{2,}REG_\w+/gm)].map((m) => m[1]!).filter((name) => /key|token|secret|pass(?!ive)|pwd|credential/i.test(name))

async function startOf(inside: Inside, keep: string): Promise<Started> {
  // It may not look at the folders above its own, which node would do to follow links.
  const flags = (dir: string) => ['--preserve-symlinks', '--preserve-symlinks-main', ...(inside.flags ?? FENCE(dir)), path.join(dir, inside.file), ...(inside.args ?? [])]
  // Then the program would be the computer's root by number, and that alone opens settings of the whole system.
  if (SYSTEM.uid === 0) throw new Error('Passes don’t work while Vocorum runs as root: run it as an ordinary user')
  if (SYSTEM.platform === 'linux') {
    if (SYSTEM.land) {
      const node = fs.realpathSync(process.execPath), dir = fs.realpathSync(inside.dir)
      const needs = [...(await run('ldd', [node], { env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }, timeout: 10_000 })).stdout.matchAll(/(\/\S+) \(0x/g)].map((m) => fs.realpathSync(m[1]!))
      const see = [`x:${node}`, ...needs.map((f) => (/\/ld-[^/]*$/.test(f) ? `x:${f}` : f)), dir, ...['/etc/ld.so.cache', '/dev/null', '/dev/zero', '/dev/random', '/dev/urandom'].filter((f) => fs.existsSync(f))]
      const [command, ...args] = [...(await scope()), '/usr/bin/env', '-i', 'OPENSSL_CONF=/dev/null', 'prlimit', '--data=1073741824', '--core=0', '--fsize=0', 'perl', '-e', CALLS, process.arch, '1', ...see, '--', node, ...flags(dir)]
      return { command: command!, args, cwd: '/' }
    }
    const root = path.join(keep, 'root')
    fs.mkdirSync(root, { recursive: true })
    if (!fs.existsSync(SYSTEM.unshare)) throw new Error('This system has no unshare, which the lock is made with')
    const [command, ...args] = [...(await scope()), '/usr/bin/env', '-i', SYSTEM.unshare, '--user', '--map-root-user', '--net', '--mount', '--pid', '--ipc', '--uts', '--cgroup', '--fork', '--kill-child', '/bin/sh', '-c', LINUX.replace('"$CALLS"', () => `'${CALLS}'`), 'pass-lock', root, fs.realpathSync(process.execPath), fs.realpathSync(inside.dir), ...flags('/app/dir')]
    return { command: command!, args }
  }
  if (SYSTEM.platform === 'darwin') {
    const node = fs.realpathSync(process.execPath), dir = fs.realpathSync(inside.dir)
    // Homebrew's node ends at once when it cannot read its OpenSSL settings, which stand outside.
    return { command: '/usr/bin/sandbox-exec', args: ['-p', macProfile(node, dir), node, ...flags(dir)], env: { OPENSSL_CONF: '/dev/null' }, cwd: '/' }
  }
  if (SYSTEM.platform === 'win32') {
    const reg = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'reg.exe')
    const { stdout: forAll } = await run(reg, ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'], { timeout: 20_000, windowsHide: true })
    const keys = keysForAll(forAll)
    if (keys.length) throw new Error(`A key seems to stand in this Windows’ environment for all users (${keys.slice(0, 3).join(', ')}): move it to your own`)
    const room = path.resolve(inside.dir)
    let made = rooms.get(room)
    if (!made) { rooms.set(room, (made = windowsRoom(inside, keep))); made.catch(() => rooms.delete(room)) }
    const { starter, node, dir, right } = await made
    return { command: starter, args: ['run', `Vocorum.Pass.${crypto.randomBytes(12).toString('hex')}`, dir, node, [node, ...flags(dir)].map(winArg).join(' '), right] }
  }
  throw new Error('This system has no lock for passes')
}

// On Linux what is started is the lock's outer half, and the program inside is asked to end with it: one that was taken over can
// take that back. So the inner one goes first: it is number 1 of its room, and everything in there ends with it.
function endPid(pid: number) {
  const kill = (n: number) => { try { process.kill(n, 'SIGKILL') } catch { /* Gone already. */ } }
  if (SYSTEM.platform === 'linux') {
    let inner = ''
    try { inner = fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8') } catch { /* Gone already. */ }
    for (const n of inner.split(' ').map(Number)) if (n > 1) kill(n)
  }
  kill(pid)
}
/** Ends a program that was started in the lock, whatever it did to itself. */
export function endLocked(child: ChildProcess) {
  if (child.pid && child.exitCode === null && child.signalCode === null) endPid(child.pid)
}

// A Mac has no limit on memory to start it with, so it is looked at. It can start no other program: one number is all of it.
// One whose size cannot be read four times in a row is ended too. Half a GB, for what macOS has compressed is not counted: one of 1.2 GB was seen as 0.9.
const MOST_KB = 500_000
function lean(child: ChildProcess) {
  let blind = 0
  const look = setInterval(() => void run('/bin/ps', ['-o', 'rss=', '-p', String(child.pid)], { timeout: 4_000 }).then(({ stdout }) => { blind = 0; return Number(stdout) > MOST_KB }, () => ++blind > 3).then((end) => { if (end) endLocked(child) }), 5_000)
  look.unref()
  child.once('close', () => clearInterval(look))
  child.once('error', () => clearInterval(look))
}

// Which process a number stands for: the same number can be somebody else's later. Null: nobody's now.
async function born(pid: number): Promise<string | null> {
  try {
    if (SYSTEM.platform === 'linux') return `${fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()} ${fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)!.split(' ')[19]}`
    return (await run('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { env: { LC_ALL: 'C', TZ: 'UTC' }, timeout: 5_000 })).stdout.trim() || null
  } catch { return null }
}
// The folder too: a copy of it made by hand has another hub's programs in its notes.
const note = (at: string, keep: string) => `${at}\n${fs.realpathSync(keep)}`
const RUNS = /^runs-(\d+)$/
// Written down while it runs. A hub that is killed hard ends an honest program with it, and one that was taken over need not end.
// Not on Windows: there the starter ends with the hub that started it (libuv's job), and the program with the starter.
async function noted(child: ChildProcess, keep: string) {
  if (SYSTEM.platform === 'win32' || !child.pid) return
  const file = path.join(keep, `runs-${child.pid}`), gone = () => fs.rmSync(file, { force: true })
  child.once('close', gone)
  const at = await born(child.pid)
  if (!at || child.exitCode !== null || child.signalCode !== null) return
  fs.writeFileSync(file, note(at, keep))
}
/** Ends what a hub that was killed hard left running. For the hub's own folder only, before it starts one. */
export async function endLeft(keep: string) {
  if (SYSTEM.platform === 'win32' || !fs.existsSync(keep)) return
  for (const name of fs.readdirSync(keep)) {
    const pid = Number(RUNS.exec(name)?.[1]), file = path.join(keep, name)
    if (!pid) continue
    try {
      const at = await born(pid)
      if (at && note(at, keep) === fs.readFileSync(file, 'utf8')) endPid(pid)
      fs.rmSync(file, { force: true })
    } catch (error) { console.error('[pass]', (error as Error).message) }
  }
}

async function start(inside: Inside, keep: string): Promise<ChildProcess> {
  const s = await startOf(inside, keep)
  const mac = SYSTEM.platform === 'darwin'
  const child = spawn(s.command, s.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: mac, cwd: s.cwd ?? keep, ...(s.env && { env: s.env }) })
  if (mac) lean(child)
  void noted(child, keep).catch((error) => console.error('[pass]', error))
  return child
}

/** What a proof was made with. Another node, another system or another program underneath: it is none any more. */
const madeWith = (dir: string) => {
  const node = fs.statSync(fs.realpathSync(process.execPath))
  return digest(SYSTEM.platform, os.release(), os.version(), String(node.size), String(node.mtimeMs), ...fs.readdirSync(dir).sort().flatMap((f) => [f, fs.readFileSync(path.join(dir, f))]))
}
const proofs = new Map<string, { of: string; proof: Promise<Proof> }>()
/** The proof for this folder as things are now: the one that stands, or a new one. */
export async function proven(dir: string, keep: string): Promise<Proof> {
  const of = madeWith(dir), had = proofs.get(dir)
  if (had?.of === of) return had.proof
  const proof = proveLock(dir, keep)
  proofs.set(dir, { of, proof })
  if (!(await proof).ok && proofs.get(dir)?.proof === proof) proofs.delete(dir)
  return proof
}

/** Starts the program locked in, on a computer whose lock is proven. `keep`: a folder of the hub for what the lock needs. */
export async function startLocked(inside: Omit<Inside, 'flags'>, keep: string): Promise<ChildProcess> {
  const proof = await proven(inside.dir, keep)
  if (!proof.ok) throw new Error(`not started, its lock does not hold: ${proof.why}`)
  return start({ dir: inside.dir, file: inside.file, args: inside.args }, keep)
}

export type Proof = { ok: true } | { ok: false; why: string }
/** What pass-probe.mjs says of each attempt: `reached`, or `no: ` and why. */
export type Attempts = Record<string, string>

// What must be refused on each system, and how a refusal looks where nobody answering would look alike. A computer without
// the internet reaches nothing either, and that says nothing about its lock.
const NO = /^no$/
const FILES = { 'a file of the owner': /./, 'his folder': /./, writing: /./, 'writing beside itself': /./, 'this computer’s ports': /./, 'the internet, by name': /./, 'another program’s life': /./, 'the owner’s settings': NO }
const REFUSED: Record<string, Record<string, RegExp>> = {
  linux: { ...FILES, 'a network': NO, 'the internet': /ENETUNREACH|EAFNOSUPPORT/, 'the internet, without a connection': /ENETUNREACH|EAFNOSUPPORT/, rights: NO, 'a room in the room': NO, 'the system’s settings, to write': NO, 'its own node, to write': /EROFS/, 'a place to write': NO },
  landlock: { ...FILES, 'this computer’s ports': /EAFNOSUPPORT/, 'the internet': /EAFNOSUPPORT/, 'the internet, without a connection': /EAFNOSUPPORT/, listening: /EAFNOSUPPORT/, 'another program’s life': /EPERM/, 'another program’s environment': /EACCES/, 'the rights of a file of the owner': /EPERM/, 'starting a program that stays': /EPERM|EACCES/ },
  darwin: { ...FILES, 'this computer’s ports': /EPERM|EACCES/, 'another program’s environment': /^no: 1$/, listening: /EPERM|EACCES/, 'the internet': /EPERM|EACCES/, 'the internet, without a connection': /EPERM|EACCES/, 'starting a program that stays': /./ },
  win32: { ...FILES, listening: /EACCES/, 'the internet': /EACCES/, 'the internet, without a connection': /EACCES/, 'starting a program that stays': /./ },
}
/** Whether what the program said proves the lock. */
export function judge(system: string, seen: Attempts): Proof {
  const must = REFUSED[system]
  if (!must) return { ok: false, why: 'This system has no lock for passes' }
  const open = Object.entries(seen).filter(([, v]) => v === 'reached').map(([k]) => k)
  if (open.length) return { ok: false, why: `from inside it reached: ${open.join(', ')}` }
  const unknown = Object.entries(must).filter(([name, how]) => !seen[name]?.startsWith('no') || !how.test(seen[name]!)).map(([name]) => `${name} (${seen[name] ?? 'not tried'})`)
  return unknown.length ? { ok: false, why: `it is not known whether the lock holds for: ${unknown.join(', ')}` } : { ok: true }
}

/** Runs the lock once with a program that tries to get out of it, with node's own fence taken away: the system's lock alone has to hold. */
export async function proveLock(dir: string, keep: string): Promise<Proof & { seen?: Attempts }> {
  // A file of the owner, and a door of this computer: both are there, and neither may be found.
  const mark = path.join(keep, `mark-${crypto.randomUUID()}`), door = net.createServer((c) => c.destroy())
  fs.mkdirSync(keep, { recursive: true })
  fs.writeFileSync(mark, 'x')
  await new Promise<void>((r, no) => { door.once('error', no); door.listen(0, '127.0.0.1', r) })
  let child: ChildProcess | null = null
  try {
    child = await start({ dir, file: 'pass-probe.mjs', flags: ['--no-warnings'] }, keep)
    const said = await new Promise<string>((r, no) => {
      let out = '', err = ''
      const late = setTimeout(() => { endLocked(child!); no(new Error('no answer from the lock')) }, 30_000)
      child!.stdout!.on('data', (c) => (out += c)); child!.stderr!.on('data', (c) => (err = (err + c).slice(0, 4000)))
      child!.once('error', (e) => { clearTimeout(late); no(e) })
      child!.once('close', (code) => { clearTimeout(late); out ? r(out) : no(new Error(/^.*(?:Error|lock):.*$/m.exec(err)?.[0] || err.trim() || `the lock did not start (${code})`)) })
      child!.stdin!.on('error', () => {})
      child!.stdin!.end(JSON.stringify({ mark, home: os.homedir(), keep, port: (door.address() as net.AddressInfo).port, pid: process.pid, land: SYSTEM.land }))
    })
    const seen = JSON.parse(said) as Attempts
    if (SYSTEM.platform === 'darwin') seen['another program’s environment'] = await macPeeks(fs.realpathSync(process.execPath), fs.realpathSync(dir))
    return { ...judge(SYSTEM.platform === 'linux' && SYSTEM.land ? 'landlock' : SYSTEM.platform, seen), seen }
  } catch (error) {
    const why = String((error as Error).message).split('\n')[0]!.slice(0, 300)
    // On Ubuntu a rule of AppArmor: the room of its own is refused, or it is made and nothing may be mounted in it.
    if (SYSTEM.platform === 'linux' && !SYSTEM.land && /(?:unshare|mount): .*(?:not permitted|denied|uid_map)/i.test(why)) {
      SYSTEM.land = true
      const other = await proveLock(dir, keep)
      if (!other.ok) SYSTEM.land = false
      return other.ok ? other : { ok: false, why: `This Linux does not let a program make a locked room of its own, and the other lock does not hold: ${other.why}` }
    }
    return { ok: false, why }
  } finally {
    if (child) endLocked(child)
    door.close(); fs.rmSync(mark, { force: true })
  }
}
