#!/usr/bin/env bash
# agy-hook <command...>: runs one of the hooks Claude Code and Codex run (git-stash-guard.sh, session-activity.sh, ...) for
# agy, which passes camelCase JSON on stdin and wants a JSON answer back. The payload goes to the command in Claude's shape,
# the command runs in the payload's folder (agy runs hooks from the hooks.json folder; bd finds its database from $PWD), and
# its answer goes back in agy's:
# - PreToolUse: permissionDecision deny -> {"decision":"deny"}, ask -> "force_ask" (agy's plain ask defers to its permission
#   rules, so a covering permissions.allow rule would run the command unprompted; force_ask always prompts, headless refuses),
#   no answer -> "allow" (agy requires a decision). agy merges several hooks' decisions itself (a deny wins).
# - SessionStart: additionalContext -> {"injectSteps":[{"systemMessage":{"systemMessage":...}}]}, else {}.
# agy's conversation id is the session id; run_command is Bash. agy has no compaction or resume event (SessionStart fires once
# per conversation) and its payloads carry no worker id, so compact-reorient.sh and session-register.sh have no agy entry
# (docs/peers.md).
set -uo pipefail

input=$(cat)
event=$(jq -r '.hookEventName // ""' <<<"$input" 2>/dev/null) || event=''
case $event in
  PreToolUse) fallback='{"decision":"allow"}' ;;
  SessionStart) fallback='{}' ;;
  *) echo '{}'; exit 0 ;;
esac
dir=$(jq -r '[.cwd, .workspacePaths[0]] | map(select(. != null and . != "")) | first // empty' <<<"$input" 2>/dev/null)
# A guard still runs from where it is when the folder is unusable; SessionStart's bd would read the wrong database.
if [[ -z "$dir" ]] || ! cd "$dir" 2>/dev/null; then
  [[ $event == PreToolUse ]] || { echo "$fallback"; exit 0; }
fi
payload=$(jq -c '{hook_event_name: .hookEventName, session_id: (.conversationId // ""), cwd: (.cwd // ""),
  tool_name: (if .toolCall.name == "run_command" then "Bash" else (.toolCall.name // "") end),
  tool_input: {command: (.toolCall.args.CommandLine // "")}}' <<<"$input" 2>/dev/null) || { echo "$fallback"; exit 0; }
answer=$("$@" <<<"$payload" 2>/dev/null)
[[ -n "$answer" ]] || answer='{}'
case $event in
  PreToolUse)
    jq -c '.hookSpecificOutput // {} | {decision: ({deny: "deny", ask: "force_ask"}[.permissionDecision // ""] // "allow")}
      + (if (.permissionDecisionReason // "") != "" then {reason: .permissionDecisionReason} else {} end)' <<<"$answer" 2>/dev/null ||
      echo "$fallback" ;;
  SessionStart)
    jq -c 'select((.hookSpecificOutput.additionalContext // "") != "") | {injectSteps: [{systemMessage: {systemMessage: .hookSpecificOutput.additionalContext}}]}' \
      <<<"$answer" 2>/dev/null | grep . || echo "$fallback" ;;
esac
