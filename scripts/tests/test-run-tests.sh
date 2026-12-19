#!/usr/bin/env bash

scripts_directory() {
  cd "$(dirname "$0")" && cd "$(pwd -P)/.." && pwd
}

RUNNER="$(scripts_directory)/run-tests"

# The runs below take their own lock, never the machine's
RUN_TESTS_STATE="$(mktemp -d)"
export RUN_TESTS_STATE

pass=0
fail=0

assert_ok() {
  printf "  OK  %s\n" "$1"
  pass=$((pass + 1))
}

assert_ko() {
  printf "  KO  %s — %s\n" "$1" "$2"
  fail=$((fail + 1))
}

assert_reports() {
  local label="$1" expected="$2" output="$3"
  case "$output" in
  *"$expected"*) assert_ok "$label" ;;
  *) assert_ko "$label" "no '$expected' in: $(printf '%s' "$output" | tr '\n' ' ')" ;;
  esac
}

assert_exits() {
  local label="$1" expected="$2" actual="$3"
  if [ "$actual" -eq "$expected" ]; then
    assert_ok "$label"
  else
    assert_ko "$label" "exited $actual, not $expected"
  fi
}

write_test() {
  local target="$1" verdict="$2"
  mkdir -p "$(dirname "$target")"
  printf '#!/usr/bin/env bash\nprintf "  a case\\n"\n' >"$target"
  [ "$verdict" = "ko" ] && printf 'exit 1\n' >>"$target"
  return 0
}

build_sandbox() {
  local sandbox
  sandbox="$(mktemp -d)"
  mkdir -p "$sandbox/scripts/tests" "$sandbox/tools/lint/tests"
  cp "$RUNNER" "$sandbox/scripts/run-tests"
  git -C "$sandbox" init --quiet
  printf '%s\n' "$sandbox"
}

track_everything() {
  git -C "$1" add --all
}

run_runner() {
  (cd "$1" && bash scripts/run-tests 2>&1)
}

printf "Test group: what it reports\n"

sandbox="$(build_sandbox)"
write_test "$sandbox/scripts/tests/test-one.sh" ok
write_test "$sandbox/tools/lint/tests/test-two.sh" ok
track_everything "$sandbox"
output="$(run_runner "$sandbox")"
assert_reports "every test passing is counted" "2 passed, 0 failed" "$output"
assert_reports "and both tests directories are reached" "tools/lint/tests/test-two.sh" "$output"

sandbox="$(build_sandbox)"
write_test "$sandbox/scripts/tests/test-one.sh" ok
write_test "$sandbox/scripts/tests/test-two.sh" ko
track_everything "$sandbox"
output="$(run_runner "$sandbox")"
assert_reports "a failing test is counted apart" "1 passed, 1 failed" "$output"
assert_reports "and the failing path is named" "KO  scripts/tests/test-two.sh" "$output"
assert_reports "and the failing test's own output is repeated" "a case" "$output"

sandbox="$(build_sandbox)"
write_test "$sandbox/scripts/tests/test-a name with spaces.sh" ok
track_everything "$sandbox"
output="$(run_runner "$sandbox")"
assert_reports "a path carrying spaces is one test, not several" "1 passed, 0 failed" "$output"

printf "\nTest group: what it exits\n"

sandbox="$(build_sandbox)"
write_test "$sandbox/scripts/tests/test-one.sh" ok
track_everything "$sandbox"
run_runner "$sandbox" >/dev/null
assert_exits "a run with no failure" 0 "$?"

sandbox="$(build_sandbox)"
write_test "$sandbox/scripts/tests/test-one.sh" ko
track_everything "$sandbox"
run_runner "$sandbox" >/dev/null
assert_exits "a run with a failure" 1 "$?"

printf "\nTest group: what the glob reaches\n"

sandbox="$(build_sandbox)"
write_test "$sandbox/scripts/tests/test-one.sh" ok
output="$(run_runner "$sandbox")"
assert_reports "a test nobody has staged yet still runs" "1 passed, 0 failed" "$output"

sandbox="$(build_sandbox)"
write_test "$sandbox/scripts/tests/test-one.sh" ok
printf 'scripts/tests/test-one.sh\n' >"$sandbox/.gitignore"
output="$(run_runner "$sandbox")"
assert_reports "an ignored test is left out" "no test found" "$output"

sandbox="$(build_sandbox)"
run_runner "$sandbox" >/dev/null
assert_exits "a run that found no test at all" 1 "$?"

sandbox="$(build_sandbox)"
write_test "$sandbox/tools/tests/test-one.sh" ok
track_everything "$sandbox"
output="$(run_runner "$sandbox")"
assert_reports "a tests directory nothing names is reached" "1 passed, 0 failed" "$output"

sandbox="$(build_sandbox)"
write_test "$sandbox/tests/test-one.sh" ok
track_everything "$sandbox"
output="$(run_runner "$sandbox")"
assert_reports "a tests directory at the repo root is reached" "1 passed, 0 failed" "$output"

printf "\nTest group: running side by side\n"

sandbox="$(build_sandbox)"
mkdir -p "$sandbox/scripts/tests"
printf '#!/usr/bin/env bash\nsleep 1\nprintf "slow\\n"\n' >"$sandbox/scripts/tests/test-a-slow.sh"
write_test "$sandbox/scripts/tests/test-b-fast.sh" ok
track_everything "$sandbox"
output="$(run_runner "$sandbox")"
first_line="$(printf '%s\n' "$output" | grep -m 1 '  OK  ')"
assert_reports "a test that finishes later still prints in path order" "scripts/tests/test-a-slow.sh" "$first_line"

sandbox="$(build_sandbox)"
arrivals="$sandbox/arrivals"
mkdir -p "$arrivals"
for name in one two three four; do
  cat >"$sandbox/scripts/tests/test-$name.sh" <<EOF
#!/usr/bin/env bash
touch "$arrivals/$name"
for _ in \$(seq 300); do
  [ "\$(ls "$arrivals" | wc -l)" -ge 4 ] && exit 0
  sleep 0.1
done
exit 1
EOF
done
track_everything "$sandbox"
output="$(run_runner "$sandbox")"
assert_reports "four tests run at once, each one still running when the other three start" "4 passed, 0 failed" "$output"

sandbox="$(build_sandbox)"
write_test "$sandbox/scripts/tests/test-one.sh" ok
write_test "$sandbox/scripts/tests/test-two.sh" ko
track_everything "$sandbox"
output="$(cd "$sandbox" && bash scripts/run-tests --jobs 1 2>&1)"
assert_reports "--jobs 1 still runs every test" "1 passed, 1 failed" "$output"

sandbox="$(build_sandbox)"
write_test "$sandbox/scripts/tests/test-one.sh" ok
track_everything "$sandbox"
(cd "$sandbox" && bash scripts/run-tests --jobs nought >/dev/null 2>&1)
assert_exits "a --jobs that isn't a count is refused" 2 "$?"

printf "\nTest group: what a path keeps\n"

sandbox="$(build_sandbox)"
write_test "$sandbox/scripts/tests/test-one.sh" ok
write_test "$sandbox/tools/lint/tests/test-two.sh" ko
track_everything "$sandbox"
output="$(cd "$sandbox" && bash scripts/run-tests tools 2>&1)"
assert_reports "a folder keeps only the tests under it" "0 passed, 1 failed" "$output"
output="$(cd "$sandbox" && bash scripts/run-tests tools/ scripts 2>&1)"
assert_reports "several folders are added together" "1 passed, 1 failed" "$output"
output="$(cd "$sandbox/tools" && bash ../scripts/run-tests lint 2>&1)"
assert_reports "a folder is read from where the runner is called" "0 passed, 1 failed" "$output"
output="$(cd "$sandbox" && bash scripts/run-tests scripts/tests/test-one.sh 2>&1)"
assert_reports "a test file keeps only itself" "1 passed, 0 failed" "$output"
output="$(cd "$sandbox" && bash scripts/run-tests scr 2>&1)"
assert_reports "a path that doesn't exist is named" "no such path: scr" "$output"
(cd "$sandbox" && bash scripts/run-tests scripts/tests/test-o >/dev/null 2>&1)
assert_exits "and refused" 2 "$?"

printf "\nTest group: what a test can reach\n"

sandbox="$(build_sandbox)"
mkdir -p "$sandbox/scripts/tests"
printf '#!/usr/bin/env bash\ngh api user 2>&1\n' >"$sandbox/scripts/tests/test-gh.sh"
track_everything "$sandbox"
output="$(cd "$sandbox" && bash scripts/run-tests 2>&1)"
assert_reports "a test calling gh is refused instead of reaching GitHub" "gh: the tests never reach GitHub" "$output"

printf "\nTest group: one run at a time\n"

wait_for() {
  local _
  for _ in $(seq 100); do
    [ -e "$1" ] && return 0
    sleep 0.1
  done
  return 1
}

# A run outside any other run, so it takes the lock under $1
run_alone() {
  local state="$1"
  shift
  env -u RUN_TESTS_LOCK_HELD RUN_TESTS_STATE="$state" bash scripts/run-tests "$@"
}

state="$(mktemp -d)"
gate="$(mktemp -d)"
sandbox="$(build_sandbox)"
cat >"$sandbox/scripts/tests/test-held.sh" <<EOF
#!/usr/bin/env bash
touch "$gate/first-started"
for _ in \$(seq 300); do
  [ -e "$gate/release" ] && exit 0
  sleep 0.1
done
exit 1
EOF
track_everything "$sandbox"
second="$(build_sandbox)"
printf '#!/usr/bin/env bash\ntouch "%s/second-started"\n' "$gate" >"$second/scripts/tests/test-after.sh"
track_everything "$second"
(cd "$sandbox" && run_alone "$state" >"$gate/first.out" 2>&1) &
first_run=$!
wait_for "$gate/first-started"
(cd "$second" && run_alone "$state" >"$gate/second.out" 2>&1) &
second_run=$!
for _ in $(seq 50); do
  grep -q "Waiting" "$gate/second.out" 2>/dev/null && break
  sleep 0.1
done
assert_reports "a second run says it is waiting, and for which run" "Waiting for another test run to finish (pid" "$(cat "$gate/second.out")"
assert_reports "and names the checkout the first run is in" "in $(cd "$sandbox" && pwd -P)" "$(cat "$gate/second.out")"
if [ -e "$gate/second-started" ]; then
  assert_ko "and runs none of its tests while the first holds the lock" "a test of the second run started"
else
  assert_ok "and runs none of its tests while the first holds the lock"
fi
touch "$gate/release"
wait "$first_run"
wait "$second_run"
assert_reports "once the first finishes, the second runs" "1 passed, 0 failed" "$(cat "$gate/second.out")"
waits="$(grep -c "Waiting" "$gate/second.out")"
if [ "$waits" -eq 1 ]; then
  assert_ok "and said it was waiting only once"
else
  assert_ko "and said it was waiting only once" "$waits times"
fi
if [ -e "$state/lock" ]; then
  assert_ko "the lock is gone once both runs end" "$state/lock is still there"
else
  assert_ok "the lock is gone once both runs end"
fi

state="$(mktemp -d)"
mkdir -p "$state/lock"
printf '99999999\n%s\n/somewhere/else\n' "$(date +%s)" >"$state/lock/owner"
sandbox="$(build_sandbox)"
write_test "$sandbox/scripts/tests/test-one.sh" ok
track_everything "$sandbox"
output="$(cd "$sandbox" && run_alone "$state" 2>&1)"
assert_reports "a lock left by a run that is gone is taken over" "1 passed, 0 failed" "$output"

mkdir -p "$state/lock"
(cd "$sandbox" && run_alone "$state" >"$state/without-owner" 2>&1) &
waiting=$!
for _ in $(seq 1 30); do
  kill -0 "$waiting" 2>/dev/null || break
  sleep 1
done
kill "$waiting" 2>/dev/null
wait "$waiting" 2>/dev/null
assert_reports "a lock left before its owner was written is taken over" "1 passed, 0 failed" "$(cat "$state/without-owner")"
rm -rf "$state/lock"
case "$output" in
*Waiting*) assert_ko "without waiting for it" "it waited: $output" ;;
*) assert_ok "without waiting for it" ;;
esac

state="$(mktemp -d)"
gate="$(mktemp -d)"
sandbox="$(build_sandbox)"
printf '#!/usr/bin/env bash\ntouch "%s/started"\nsleep 30\n' "$gate" >"$sandbox/scripts/tests/test-slow.sh"
track_everything "$sandbox"
(cd "$sandbox" && exec env -u RUN_TESTS_LOCK_HELD RUN_TESTS_STATE="$state" bash scripts/run-tests >/dev/null 2>&1) &
stopped_run=$!
wait_for "$gate/started"
kill -TERM "$stopped_run"
for _ in $(seq 50); do
  [ -e "$state/lock" ] || break
  sleep 0.1
done
if [ -e "$state/lock" ]; then
  assert_ko "a run stopped partway lets go of the lock" "$state/lock is still there"
else
  assert_ok "a run stopped partway lets go of the lock"
fi
wait "$stopped_run" 2>/dev/null

printf "\nTest group: how many at once\n"

sandbox="$(build_sandbox)"
write_test "$sandbox/scripts/tests/test-one.sh" ok
track_everything "$sandbox"
output="$(cd "$sandbox" && bash scripts/run-tests --jobs 9 2>&1)"
assert_reports "a --jobs over 4 says it was lowered" "--jobs 9 lowered to 4" "$output"

sandbox="$(build_sandbox)"
arrivals="$sandbox/arrivals"
seen="$sandbox/seen"
mkdir -p "$arrivals" "$seen"
for name in one two three four five; do
  cat >"$sandbox/scripts/tests/test-$name.sh" <<EOF
#!/usr/bin/env bash
touch "$arrivals/$name"
for _ in \$(seq 20); do
  [ "\$(ls "$arrivals" | wc -l)" -ge 5 ] && break
  sleep 0.1
done
ls "$arrivals" | wc -l | tr -d " " >"$seen/$name"
EOF
done
track_everything "$sandbox"
(cd "$sandbox" && bash scripts/run-tests --jobs 9 >/dev/null 2>&1)
fewest="$(cat "$seen"/* | sort -n | head -1)"
if [ "$fewest" -le 4 ]; then
  assert_ok "and runs at most 4 tests at once"
else
  assert_ko "and runs at most 4 tests at once" "all 5 were running together"
fi

printf "\nTest group: --changed\n"

assert_leaves_out() {
  local label="$1" unexpected="$2" output="$3"
  case "$output" in
  *"$unexpected"*) assert_ko "$label" "'$unexpected' in: $(printf '%s' "$output" | tr '\n' ' ')" ;;
  *) assert_ok "$label" ;;
  esac
}

build_changed_sandbox() {
  local sandbox
  sandbox="$(build_sandbox)"
  write_test "$sandbox/alpha/tests/test-alpha.sh" ok
  write_test "$sandbox/beta/tests/test-beta.sh" ok
  printf '# reads settings.conf\n' >>"$sandbox/beta/tests/test-beta.sh"
  printf 'one\n' >"$sandbox/alpha/code.sh"
  printf 'key=value\n' >"$sandbox/settings.conf"
  printf 'unread\n' >"$sandbox/notes.txt"
  write_test "$sandbox/one/tests/test-one.sh" ok
  write_test "$sandbox/two/tests/test-two.sh" ok
  write_test "$sandbox/shared/tests/test-lists.sh" ok
  printf 'fs.readdirSync(extensions);\n' >"$sandbox/shared/tests/lists.test.js"
  write_test "$sandbox/shared/tests/test-walks.sh" ok
  printf '})(extensions);\n' >"$sandbox/shared/tests/walks.test.js"
  write_test "$sandbox/shared/tests/test-helper.sh" ok
  printf 'fs.readdirSync(downloads);\n' >"$sandbox/shared/tests/helper.test.js"
  printf 'unread\n' >"$sandbox/one/notes.txt"
  printf 'module.exports = 1;\n' >"$sandbox/shared/helper.js"
  printf 'module.exports = 2;\n' >"$sandbox/one/main.js"
  printf 'require("../one/main");\n' >"$sandbox/two/main.js"
  track_everything "$sandbox"
  git -C "$sandbox" -c user.name=t -c user.email=t@example.com commit --quiet -m start
  git -C "$sandbox" branch --quiet -M main
  git -C "$sandbox" checkout --quiet -b work
  printf '%s\n' "$sandbox"
}

run_changed() {
  (cd "$1" && bash scripts/run-tests --changed main 2>&1)
}

sandbox="$(build_changed_sandbox)"
output="$(run_changed "$sandbox")"
assert_reports "nothing changed says so" "Nothing changed since main" "$output"
run_changed "$sandbox" >/dev/null
assert_exits "and exits 0" 0 "$?"

sandbox="$(build_changed_sandbox)"
printf 'two\n' >>"$sandbox/alpha/code.sh"
output="$(run_changed "$sandbox")"
assert_reports "a changed file runs its folder's tests" "OK  alpha/tests/test-alpha.sh" "$output"
assert_reports "and says why" "Testing alpha: holds alpha/code.sh" "$output"
assert_leaves_out "and leaves out other folders' tests" "beta/tests/test-beta.sh" "$output"

sandbox="$(build_changed_sandbox)"
printf 'one\n' >"$sandbox/alpha/new.sh"
output="$(run_changed "$sandbox")"
assert_reports "an untracked file counts as changed" "OK  alpha/tests/test-alpha.sh" "$output"

sandbox="$(build_changed_sandbox)"
printf 'two\n' >>"$sandbox/alpha/code.sh"
git -C "$sandbox" -c user.name=t -c user.email=t@example.com commit --quiet -am more
output="$(run_changed "$sandbox")"
assert_reports "a committed change counts as changed" "OK  alpha/tests/test-alpha.sh" "$output"

sandbox="$(build_changed_sandbox)"
printf 'key=other\n' >"$sandbox/settings.conf"
output="$(run_changed "$sandbox")"
assert_reports "a top-level file runs the tests that name it" "OK  beta/tests/test-beta.sh" "$output"
assert_reports "and says why" "Testing beta: its tests name settings.conf" "$output"
assert_leaves_out "and leaves out the rest" "alpha/tests/test-alpha.sh" "$output"

sandbox="$(build_changed_sandbox)"
printf 'read\n' >"$sandbox/notes.txt"
output="$(run_changed "$sandbox")"
assert_reports "a file no test names is reported" "No tests cover notes.txt" "$output"
run_changed "$sandbox" >/dev/null
assert_exits "and nothing else to run exits 0" 0 "$?"

sandbox="$(build_changed_sandbox)"
printf 'module.exports = 3;\n' >"$sandbox/shared/helper.js"
output="$(run_changed "$sandbox")"
assert_reports "a shared extension file runs every extension's tests" "OK  two/tests/test-two.sh" "$output"
assert_reports "and those outside the extensions" "OK  alpha/tests/test-alpha.sh" "$output"
assert_reports "and says why" "Testing everything: every extension uses shared/" "$output"

sandbox="$(build_changed_sandbox)"
printf 'module.exports = 3;\n' >"$sandbox/one/main.js"
output="$(run_changed "$sandbox")"
assert_reports "an extension's change runs its own tests" "OK  one/tests/test-one.sh" "$output"
assert_reports "and those of an extension that reaches into it" "Testing two: its code reaches into one/" "$output"
assert_leaves_out "and leaves out other folders' tests" "alpha/tests/test-alpha.sh" "$output"
assert_reports "and the shared test that lists every extension" "OK  shared/tests/test-lists.sh" "$output"
assert_reports "and the one that walks every extension" "OK  shared/tests/test-walks.sh" "$output"
assert_reports "and says why" "Testing shared/tests/test-lists.sh: it reads every extension's source, as one/main.js is" "$output"
assert_leaves_out "and leaves out a shared test that doesn't" "shared/tests/test-helper.sh" "$output"

sandbox="$(build_changed_sandbox)"
printf 'read\n' >"$sandbox/one/notes.txt"
printf 'module.exports = 4;\n' >"$sandbox/two/tests/two.test.js"
output="$(run_changed "$sandbox")"
assert_leaves_out "a file that isn't source, or is a test, runs none of them" "shared/tests/test-lists.sh" "$output"

sandbox="$(build_changed_sandbox)"
(cd "$sandbox" && bash scripts/run-tests --changed main alpha >/dev/null 2>&1)
assert_exits "--changed with a path is a usage error" 2 "$?"

printf "\n%d passed, %d failed\n" "$pass" "$fail"
[ "$fail" -eq 0 ]
