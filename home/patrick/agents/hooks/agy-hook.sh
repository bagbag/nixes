#!/usr/bin/env bash
# agy-hook: adapter between agy's hooks and the hooks Claude Code and Codex run. agy passes camelCase JSON on stdin and
# wants a JSON decision (PreToolUse) or injectSteps (SessionStart) back; the sibling scripts speak Claude's payload.
# - PreToolUse, every tool: session-activity.sh touches the session's activity mark. run_command also runs
#   git-stash-guard.sh and bd-guard.sh on the translated payload; the first deny or ask wins. agy requires a decision, so
#   everything else answers allow. agy treats ask as "defer to its permission system": a covering permissions.allow rule runs
#   the command unprompted, otherwise agy asks (headless: refuses); deny always blocks (docs/peers.md, nixes-cxp2j).
# - SessionStart: the beads context the other two load. agy has no prompt-submit, compaction or resume event (SessionStart
#   fires once per conversation, not on resume), so compact-reorient.sh and session-register.sh (agy payloads carry no worker id)
#   have no agy counterpart.
# The conversation id is the session id: it is also what ANTIGRAVITY_CONVERSATION_ID names for the commands agy runs.
set -uo pipefail

allow='{"decision":"allow"}'
input=$(cat)
command -v jq >/dev/null 2>&1 || { echo "$allow"; exit 0; }
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
event=$(jq -r '.hookEventName // ""' <<<"$input" 2>/dev/null) || event=''

case $event in
  SessionStart)
    command -v bd >/dev/null 2>&1 || { echo '{}'; exit 0; }
    # agy runs hooks in the hooks.json folder, not the session's; bd finds its database from $PWD.
    dir=$(jq -r '.cwd // .workspacePaths[0] // empty' <<<"$input" 2>/dev/null || true)
    cd "$dir" 2>/dev/null && [[ -n "$dir" ]] || { echo '{}'; exit 0; }
    context=$({ bd dolt start >/dev/null 2>&1; bd prime --memories-only --hook-json 2>/dev/null; } |
      jq -r '.hookSpecificOutput.additionalContext // empty' 2>/dev/null || true)
    if [[ -n "$context" ]]; then
      jq -cn --arg c "$context" '{injectSteps:[{systemMessage:{systemMessage:$c}}]}'
    else
      echo '{}'
    fi ;;
  PreToolUse)
    payload=$(jq -c '{hook_event_name: "PreToolUse", session_id: (.conversationId // ""), cwd: (.cwd // ""),
      tool_name: (if .toolCall.name == "run_command" then "Bash" else (.toolCall.name // "") end),
      tool_input: {command: (.toolCall.args.CommandLine // "")}}' <<<"$input" 2>/dev/null) || { echo "$allow"; exit 0; }
    bash "$here/session-activity.sh" <<<"$payload" >/dev/null 2>&1
    if [[ $(jq -r '.toolCall.name // ""' <<<"$input") == run_command ]]; then
      for guard in git-stash-guard.sh bd-guard.sh; do
        answer=$(bash "$here/$guard" <<<"$payload" 2>/dev/null || true)
        verdict=$(jq -c '.hookSpecificOutput // {} | select(.permissionDecision == "deny" or .permissionDecision == "ask")
          | {decision: .permissionDecision, reason: (.permissionDecisionReason // "")}' <<<"$answer" 2>/dev/null || true)
        [[ -z "$verdict" ]] || { echo "$verdict"; exit 0; }
      done
    fi
    echo "$allow" ;;
  *) echo '{}' ;;
esac
