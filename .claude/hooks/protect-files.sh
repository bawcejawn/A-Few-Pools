#!/bin/bash
# Blocks Claude Code from editing secret files. Based on the Claude Code hooks guide.
#
# Windows note: Claude Code runs this with Git Bash (it comes with Git for Windows).
# This script needs jq. If every edit is blocked and the message says it cannot read
# the hook input, install jq, then close and reopen Claude Code:
#   winget install jqlang.jq
# Git Bash is not PowerShell. Do not run this file by double-clicking it.
#
# package-lock.json is NOT blocked. This repo commits lockfiles on purpose
# (the alerts worker pins one wrangler version). Blocking them would stop
# normal, reviewed dependency updates.
INPUT=$(cat)
FILE_PATH=$(echo "$INPUT" | jq -er '.tool_input.file_path // ""') || { echo "Blocked: can't read hook input" >&2; exit 2; }
FILE_PATH="${FILE_PATH//\\//}"
LOW=$(printf '%s' "$FILE_PATH" | tr '[:upper:]' '[:lower:]')
BASE="${LOW##*/}"
# The example file holds names only. It must stay editable.
if [[ "$BASE" == ".env.example" ]]; then
  exit 0
fi
PROTECTED_PATTERNS=(".env" ".key" "bot/config.json" "bot/data/" "bot/backups/" ".dev.vars" ".git/")
for pattern in "${PROTECTED_PATTERNS[@]}"; do
  if [[ "$LOW" == *"$pattern"* ]]; then
    echo "Blocked: $FILE_PATH matches protected pattern '$pattern'" >&2
    exit 2
  fi
done
exit 0
