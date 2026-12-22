"""Runs the plugin's tests one test file at a time.

    python tools/test.py [name ...]     (a feature folder or part of a file name; default: all)

`claude plugin test plugin` starts every test file at once, each in its own process, and each test
loads the whole plugin. Slow tests then run past the kit's 5-second limit for no reason of their own,
and the machine is pushed hard. This makes
one temporary copy of the plugin and puts one test file in it at a time, so a single test process
runs at once. Nothing in the real folder is touched.

Each result is printed and flushed as it comes, and appended to tools/test.log under a header
naming the run, so a run that is cut short still shows how far it got and a targeted run never
erases the last full run's per-file times (the log keeps its last LOG_KEEP lines). Names
that match no test file are an error: the run exits 2 instead of saying "0 pass 0 fail".
A file is bad when its process did not exit 0 or no test in it passed.
The Claude Code binary is taken from the CLAUDE environment variable, else `claude` on the PATH.
"""
import os, re, shutil, subprocess, sys, tempfile, time

sys.stdout.reconfigure(encoding='utf-8')
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', 'plugin'))
HOOKS = os.path.join(ROOT, 'hooks')
LOG = os.path.join(HERE, 'test.log')
CLAUDE = os.environ.get('CLAUDE') or shutil.which('claude') or 'claude'
IS_TEST = re.compile(r'\.test\.tsx?$')
LIMIT = 600  # seconds for one file
LOG_KEEP = 4000  # lines of the log kept from earlier runs


def say(line):
    print(line, flush=True)
    with open(LOG, 'a', encoding='utf-8') as log:
        log.write(line + '\n')


def test_files():
    out = []
    for base, _, files in os.walk(HOOKS):
        for f in sorted(files):
            if IS_TEST.search(f):
                out.append(os.path.relpath(os.path.join(base, f), ROOT).replace('\\', '/'))
    return sorted(out)


def trim_log():
    """The log from earlier runs, cut to its last LOG_KEEP lines (it is appended to, never emptied)."""
    try:
        with open(LOG, encoding='utf-8') as log:
            lines = log.readlines()
    except OSError:
        return
    if len(lines) > LOG_KEEP:
        with open(LOG, 'w', encoding='utf-8') as log:
            log.writelines(lines[-LOG_KEEP:])


wanted = sys.argv[1:]
files = [f for f in test_files() if not wanted or any(w in f for w in wanted)]
trim_log()
say(f'\n==== {time.strftime("%Y-%m-%d %H:%M:%S")} run: {" ".join(wanted) if wanted else "all"}')
unmatched = [w for w in wanted if not any(w in f for f in test_files())]
if unmatched:
    say(f'{time.strftime("%H:%M:%S")} no test file matches: {", ".join(unmatched)}')
    sys.exit(2)
say(f'{time.strftime("%H:%M:%S")} {len(files)} test files, one at a time')
total_pass = total_fail = 0
bad = []
with tempfile.TemporaryDirectory() as tmp:
    copy = os.path.join(tmp, 'plugin')
    shutil.copytree(ROOT, copy, ignore=lambda d, names: [n for n in names if IS_TEST.search(n)])
    for rel in files:
        target = os.path.join(copy, rel)
        shutil.copyfile(os.path.join(ROOT, rel), target)
        started = time.time()
        try:
            done = subprocess.run([CLAUDE, 'plugin', 'test', copy], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=LIMIT)
            text, code = done.stdout + done.stderr, done.returncode
        except subprocess.TimeoutExpired as late:
            text, code = (late.stdout or '') + (late.stderr or '') if isinstance(late.stdout, str) else '', 124
        finally:
            os.remove(target)
        # HOUSEFLOW_TEST_RAW=<file>: keep everything the run printed, for a test that prints a drawing to look at.
        if os.environ.get('HOUSEFLOW_TEST_RAW'):
            with open(os.environ['HOUSEFLOW_TEST_RAW'], 'a', encoding='utf-8') as raw:
                raw.write(text)
        passed = sum(int(n) for n in re.findall(r'^\s*(\d+) pass\s*$', text, flags=re.M)[-1:])
        failed = sum(int(n) for n in re.findall(r'^\s*(\d+) fail\s*$', text, flags=re.M)[-1:])
        total_pass += passed
        total_fail += failed
        say(f'{time.strftime("%H:%M:%S")} {rel[len("hooks/"):]:38} {passed:4} pass {failed:3} fail  {time.time() - started:5.1f}s' + ('  TIMED OUT' if code == 124 else ''))
        # Good only when it ended well and something ran: no result at all is not green.
        if failed or code != 0 or passed == 0:
            bad.append(rel)
            lines = text.split('\n')
            shown = [i for i, line in enumerate(lines) if line.startswith('(fail)')]
            for i in shown[:12]:
                say('   ' + '\n   '.join(l[:300] for l in lines[i:i + 6] if l.strip()))
            if not shown:
                say('   ' + '\n   '.join(l[:300] for l in lines[-10:] if l.strip()))
say(f'{time.strftime("%H:%M:%S")} TOTAL {total_pass} pass {total_fail} fail' + (f'  (problems in: {", ".join(bad)})' if bad else ''))
sys.exit(1 if bad else 0)
