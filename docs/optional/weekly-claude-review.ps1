# weekly-claude-review.ps1 - OPTIONAL, OFF BY DEFAULT. A read-only Claude Code review that Windows Task Scheduler can run weekly.
# It writes a short report to .kit\reports\ (a local folder that git ignores). It cannot edit files, push, or run anything
# except the few read-only commands listed below.
#
# COST / RISK (read this):
#  * It uses your Claude Pro usage (the same 5-hour and weekly limits as chat and Claude Code). One run is small, but not free.
#  * If the environment variable ANTHROPIC_API_KEY is set on this PC, Claude Code bills that key (real money) instead of Pro.
#    This script refuses to run in that case.
#  * It only runs while the PC is on and you are logged in. Missed runs are caught up when the PC wakes (-StartWhenAvailable).
# To pause it without uninstalling: create an empty file named PAUSE in the .kit folder.
param([string]$Repo = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)))  # this file lives in docs\optional, two levels below the repo
$ErrorActionPreference = 'Stop'
Set-Location $Repo
$kitDir = Join-Path $Repo '.kit'; $out = Join-Path $kitDir 'reports'
New-Item -ItemType Directory -Force -Path $out | Out-Null
$stamp = Get-Date -Format 'yyyy-MM-dd'
$report = Join-Path $out "review-$stamp.md"
function Stop-Run($msg) { "SKIPPED $stamp - $msg" | Out-File -FilePath $report -Encoding utf8; Write-Host $msg; exit 0 }

if (Test-Path (Join-Path $kitDir 'PAUSE')) { Stop-Run 'paused (.kit\PAUSE exists)' }
foreach ($scope in 'Process', 'User', 'Machine') {
  if ([Environment]::GetEnvironmentVariable('ANTHROPIC_API_KEY', $scope)) { Stop-Run "ANTHROPIC_API_KEY is set ($scope scope). Refusing to run: it would bill real money. Remove it or leave this task off." }
}
if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { Stop-Run 'the claude command was not found' }
if (git status --porcelain) { Write-Host 'Note: working tree has uncommitted changes; the review is read-only so this is fine.' }

$prompt = Get-Content -Raw -Path (Join-Path $Repo 'docs\optional\weekly-review-prompt.md')
$allowed = 'Read,Grep,Glob,Bash(git status:*),Bash(git log:*),Bash(git diff:*),Bash(git branch:*),Bash(gh issue list:*),Bash(gh issue view:*),Bash(gh pr list:*),Bash(gh run list:*)'
$denied  = 'Edit,Write,NotebookEdit,Bash(git push:*),Bash(git commit:*),Bash(gh pr create:*),Bash(gh pr merge:*)'
$result = $prompt | & claude -p 'Follow the instructions in the text I piped to you.' --permission-mode dontAsk --allowedTools $allowed --disallowedTools $denied --max-turns 12 2>&1
$result | Out-File -FilePath $report -Encoding utf8
Write-Host "Report saved: $report"
