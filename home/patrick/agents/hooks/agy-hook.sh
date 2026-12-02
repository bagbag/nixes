#!/usr/bin/env bash
# agy-hook <command...>: runs one of the hooks Claude Code and Codex run (git-stash-guard.sh, bd-guard.sh,
# session-activity.sh, ...) or `session alive` for agy, which passes camelCase JSON on stdin and wants a JSON answer back.
# The payload goes to the command in Claude's shape, the command runs in the payload's folder (agy does not run hooks there;
# bd finds its database from $PWD), and its answer goes back in agy's:
# - PreToolUse: permissionDecision deny -> {"decision":"deny"}, ask -> "force_ask" (agy's plain ask defers to its permission
#   rules, so a covering permissions.allow rule would run the command unprompted; force_ask always prompts, headless refuses),
#   no answer -> "allow" (agy requires a decision). agy merges several hooks' decisions itself (a deny wins).
# - SessionStart: additionalContext -> {"injectSteps":[{"systemMessage":{"systemMessage":...}}]}, else {}.
# - PreInvocation: runs for root conversations only (skips subagents; used for `session alive` on resume) and returns {}.
# - Stop: runs for subagents only (translates to SubagentStop so session-activity.sh removes the worker marker) and returns {}.
# agy 1.5.22 sets rootConversationId on every hook payload; when it differs from conversationId, session_id is the root
# conversation and agent_id is the subagent's conversationId (agent_type "subagent").
set -uo pipefail

input=$(cat)
fields=$(jq -r '[
  (.hookEventName // ""),
  (if (.rootConversationId // "") != "" and (.conversationId // "") != "" and .rootConversationId != .conversationId then "1" else "" end),
  ([.cwd, .workspacePaths[0]] | map(select(. != null and . != "")) | first // "")
] | join("\u001f")' <<<"$input" 2>/dev/null) || { echo '{}'; exit 0; }
IFS=$'\x1f' read -r event is_sub dir <<<"$fields"
case $event in
  PreToolUse) fallback='{"decision":"allow"}' ;;
  SessionStart|PreInvocation|Stop) fallback='{}' ;;
  *) echo '{}'; exit 0 ;;
esac
if [[ $event == PreInvocation && -n "$is_sub" ]] || [[ $event == Stop && -z "$is_sub" ]]; then
  echo "$fallback"
  exit 0
fi
# A guard still runs from where it is when the folder is unusable; SessionStart's bd and PreInvocation's alive would read the wrong database.
if [[ -z "$dir" ]] || ! cd "$dir" 2>/dev/null; then
  [[ $event == PreToolUse || $event == Stop ]] || { echo "$fallback"; exit 0; }
fi
if [[ $event == PreInvocation ]]; then
  "$@" </dev/null >/dev/null 2>&1 || true
  echo "$fallback"
  exit 0
fi
payload=$(jq -c '{
  hook_event_name: (if .hookEventName == "Stop" then "SubagentStop" else .hookEventName end),
  session_id: (if (.rootConversationId // "") != "" then .rootConversationId else (.conversationId // "") end),
  cwd: (.cwd // ""),
  tool_name: (if .toolCall.name == "run_command" then "Bash" else (.toolCall.name // "") end),
  tool_input: {command: (.toolCall.args.CommandLine // "")}
} + (if (.rootConversationId // "") != "" and (.conversationId // "") != "" and .rootConversationId != .conversationId
     then {agent_id: .conversationId, agent_type: "subagent"} else {} end)' <<<"$input" 2>/dev/null) || { echo "$fallback"; exit 0; }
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
  Stop)
    echo "$fallback" ;;
esac
