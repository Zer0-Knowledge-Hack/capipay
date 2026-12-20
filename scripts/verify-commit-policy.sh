#!/usr/bin/env bash
# Commit policy (CONTRIBUTING.md, "Commits"): every subject is a Conventional Commit, and no
# commit carries an AI Co-Authored-By trailer or an AI attribution line.
# Usage: verify-commit-policy.sh [BASE_SHA] [HEAD_SHA]. Tests: scripts/tests/verify-commit-policy.test.sh
set -euo pipefail

BASE_SHA="${1:-}"
HEAD_SHA="${2:-HEAD}"

# No base, or the all-zero SHA GitHub sends when a branch is created: check the last commit only.
if [ -z "$BASE_SHA" ] || [[ "$BASE_SHA" =~ ^0+$ ]]; then
  RANGE="$HEAD_SHA~1..$HEAD_SHA"
else
  RANGE="$BASE_SHA..$HEAD_SHA"
fi

# Fail loudly if the range does not resolve, instead of checking nothing.
if ! COMMITS=$(git rev-list --no-merges "$RANGE"); then
  echo "ERROR: cannot resolve commit range $RANGE"
  exit 1
fi

echo "Verifying commit messages in range: $RANGE"

TYPES="feat|fix|docs|chore|ci|test|spike|build|refactor|perf|revert"
SUBJECT_RE="^(($TYPES)(\([a-z0-9._/-]+\))?!?: .+|Revert \".+\")$"
# Human co-authors are allowed: GitHub adds them when it squashes a PR with commits by several people.
AI_RE="(claude|anthropic|cursor|antigravity|chatgpt|openai|copilot|gemini|codex|aider|windsurf|devin)"
TRAILER_RE="^co-authored-by:.*$AI_RE|generated (with|by) .*$AI_RE"

failed=0
for sha in $COMMITS; do
  subject=$(git log -1 --format=%s "$sha")
  if ! [[ "$subject" =~ $SUBJECT_RE ]]; then
    echo "ERROR: $sha is not a Conventional Commit: $subject"
    failed=1
  fi
  if git log -1 --format=%B "$sha" | grep -Eiq "$TRAILER_RE"; then
    echo "ERROR: $sha has an AI Co-Authored-By trailer or AI attribution:"
    git log -1 --format=%B "$sha" | grep -Ei "$TRAILER_RE"
    failed=1
  fi
done

if [ "$failed" -ne 0 ]; then
  echo ""
  echo "Policy: Conventional Commits only (types: ${TYPES//|/, }). No AI Co-Authored-By trailers or AI attribution."
  exit 1
fi

echo "Commit messages policy check passed."
