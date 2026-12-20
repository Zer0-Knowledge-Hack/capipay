#!/usr/bin/env bash
# Tests for scripts/verify-commit-policy.sh. Run: bash scripts/tests/verify-commit-policy.test.sh
set -uo pipefail

SCRIPT="$(cd "$(dirname "$0")/.." && pwd)/verify-commit-policy.sh"
failures=0

# Runs the policy on a throwaway repo whose last commit has the given message.
# Usage: check <expected exit: pass|fail> <description> <message> [base override]
check() {
  local expected="$1" description="$2" message="$3" base="${4:-}"
  local repo
  repo="$(mktemp -d)"
  git -C "$repo" init -q
  git -C "$repo" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m "chore: base"
  git -C "$repo" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m "$message"
  [ -z "$base" ] && base="$(git -C "$repo" rev-parse HEAD~1)"
  if (cd "$repo" && bash "$SCRIPT" "$base" HEAD >/dev/null 2>&1); then actual=pass; else actual=fail; fi
  rm -rf "$repo"
  if [ "$actual" = "$expected" ]; then
    echo "ok   - $description"
  else
    echo "FAIL - $description (expected $expected, got $actual)"
    failures=$((failures + 1))
  fi
}

check pass "a Conventional Commit" "feat(api): add stores"
check pass "a breaking change marker" "feat(domain)!: rename statuses"
check pass "a revert" 'Revert "feat(api): add stores"'
check fail "a subject that is not a Conventional Commit" "add stores"
check fail "an unknown type" "feature: add stores"
check fail "an AI Co-Authored-By trailer" $'feat: x\n\nCo-Authored-By: Claude <noreply@anthropic.com>'
check pass "a human Co-Authored-By trailer, as GitHub adds on squash" $'feat: x\n\nCo-authored-by: Someone <someone@example.com>'
check fail "a Copilot Co-Authored-By trailer" $'feat: x\n\nCo-authored-by: Copilot <175728472+Copilot@users.noreply.github.com>'
check fail "an AI Co-Authored-By trailer in any case" $'feat: x\n\nco-authored-by: Cursor Agent <cursoragent@cursor.com>'
check fail "a Generated with line" $'feat: x\n\nGenerated with Codex'
check fail "an unknown base commit" "feat: x" "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"
check pass "an all-zero base falls back to the last commit" "feat: x" "0000000000000000000000000000000000000000"

[ "$failures" -eq 0 ] || { echo "$failures failing"; exit 1; }
echo "all passed"
