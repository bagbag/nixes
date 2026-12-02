#!/usr/bin/env bash
# bd-guard: PreToolUse(Bash) gate for beads commands (bd and the board CLI).
# - On embedded boards, denies bd run in parallel (xargs -P, GNU parallel, a
#   trailing &): each bd call holds the embedded database and blocks every
#   other beads command. Boards whose .beads/metadata.json (searched from the
#   payload cwd upward) says "dolt_mode": "server" take concurrent calls.
# - Denies a board command piped into something that a `&&` or `||` then follows:
#   the pipeline's exit status is the last command's, so the chain runs on a
#   refused board write. An unchained pipe still shows the refusal; a command
#   line starting with `set -o pipefail` is exempt.
# - Denies bare bd: agents run it as `board bd`, which sets the actor and
#   starts the server.
# - Prefixes a Claude subagent's board commands with `export BEADS_ACTOR=<actor>; `:
#   its id reaches only this payload; board derives every other actor from the
#   environment. A bare `VAR=x` prefix would reach only the first command of
#   `cd x && board ...`. Format: board-core.md#actors-and-holds.
#   The Claude allow rule `Bash(export BEADS_ACTOR=*)` (setup/install.py CLAUDE_RULES, copied in ../claude/settings.json)
#   matches this prefix: change them together. When auto mode reviews such a command, the harness bounces the
#   rewrite ("a hook changed this call's input") and quotes the prefixed input; the agent reissues exactly that
#   once, and the prefix check below lets it run unchanged (nixes-cmd3n).
# - Denies an explicit --actor, BEADS_ACTOR or BD_ACTOR that differs from the
#   derived actor; it would hold items outside the session's `board mine`.
set -euo pipefail

input=$(cat)
command -v jq >/dev/null 2>&1 || exit 0
original=$(jq -r '.tool_input.command // "" | if type == "array" then join(" ") else tostring end' <<<"$input")
[[ "$original" == *bd* || "$original" == *board* ]] || exit 0
cmd=${original//$'\\\n'/ }

# Heredoc bodies are data too (commit messages, scripts).
heredoc='<<-?[[:space:]]*["'\'']?([A-Za-z_][A-Za-z0-9_]*)'
body='' tag=''
while IFS= read -r line; do
  if [[ -n "$tag" ]]; then
    [[ "${line#"${line%%[![:space:]]*}"}" == "$tag" ]] && tag=''
    continue
  fi
  body+="$line"$'\n'
  [[ "$line" != *'<<<'* && "$line" =~ $heredoc ]] && tag=${BASH_REMATCH[1]}
done <<<"$cmd"
cmd=$body

deny() {
  jq -cn --arg r "bd-guard: $1" \
    '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:$r}}'
  exit 0
}

# Quoted text is data, except that xargs often wraps bd in a quoted sh -c.
beads='([^[:space:];&|()'\''"]*/)?(bd|board)'
dispatcher="(([^[:space:];&|()'\"]*/)?agents|\"([^\"]*/)?agents\"|'([^']*/)?agents')"
board_call="($beads(\.py)?|$dispatcher[[:space:]]+[\"']?board[\"']?)"
# Newlines separate commands; joining lines first keeps multi-line quotes paired.
# A quoted command word naming the board CLI or a variable stays a word: "$B" bd, "$HOME/.agents/bin/board" bd.
stripped=$(tr '\n' ';' <<<"$cmd" | sed -E 's/"([^" ]*\/board|([^"]*\/)?agents|board|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?)"/\1/g' |
  sed -E "s/'[^']*'|\"[^\"]*\"//g")

server_board() {
  local dir
  dir=$(jq -r '.cwd // ""' <<<"$input")
  dir=${dir:-$PWD}
  while [[ -n "$dir" ]]; do
    if [[ -f "$dir/.beads/metadata.json" ]]; then
      board_root=$dir
      [[ $(jq -r '.dolt_mode // ""' "$dir/.beads/metadata.json" 2>/dev/null) == server ]]
      return
    fi
    [[ "$dir" == / ]] && return 1
    dir=$(dirname "$dir")
  done
  return 1
}

parallel_beads() {
  { grep -Eq '(^|[;&|(])[[:space:]]*(xargs([[:space:]][^;&|]*)?[[:space:]](-P|--max-procs)|parallel[[:space:]])' <<<"$stripped" &&
    grep -Eq "(^|[[:space:];&|('\"])$board_call[[:space:]]" <<<"$cmd"; } ||
    sed -E 's/[0-9]*>&[0-9-]*|&>//g' <<<"$stripped" | grep -Eq "(^|[[:space:];|(])$board_call[[:space:]][^;]*[^&]&([^&]|\$)"
}

if parallel_beads && ! server_board; then
  deny 'parallel board calls block each other on an embedded board. Run them serially in the foreground; read inventories with one `agents board bd export`.'
fi

# A command word, possibly quoted: after a separator, keyword, interpreter,
# assignment or `-c '` (sh -c '...').
position='(^|[;&|(`]|\$\(|-c[[:space:]]+['\''"]|(xargs|then|do|else|if|while|until|time|env|command|exec|nohup|bash|sh|zsh|python3?|!)[[:space:]]|[[:alnum:]_]+=([^[:space:];&|()]|\$\([^)]*\))*[[:space:]])'
word='([[:space:];&|)'\''"]|$)'
# A piped board command hides its exit status from a following && or ||. Lines were joined with `;`, fd redirections (2>&1) are not pipes.
piped_chain="$position[[:space:]]*$board_call([[:space:]][^;&|]*)?\\|[^|][^;]*(&&|\\|\\|)"
# A newline after | or && is a continuation, not a separator. The exemption may follow this hook's own actor prefix.
pipefail='^[[:space:]]*(export[[:space:]]+BEADS_ACTOR=[^[:space:];&|]+;[[:space:]]*)?set[[:space:]]+-o[[:space:]]+pipefail([[:space:];&|]|$)'
if ! grep -Eq "$pipefail" <<<"$stripped" &&
  sed -E 's/[0-9]*>&[0-9-]*|&>//g; s/(\|&?|&&)[[:space:];]*;/\1 /g' <<<"$stripped" | grep -Eq "$piped_chain"; then
  deny 'a pipe hides the board command'\''s exit status from the && or || after it. Run the follow-up as its own call, or start with `set -o pipefail;`.'
fi

# Bare bd: quoted text is data, except `sh -c '...'` bodies, which run.
bare="$position[[:space:]]*([^[:space:];&|()'\"]*/)?bd$word"
bodies=$(grep -Eo -- "-c[[:space:]]+('[^']*'|\"[^\"]*\")" <<<"$cmd" | sed -E 's/^-c[[:space:]]+.(.*).$/\1/' || true)
if grep -Eq "$bare" <<<"$stripped" || { [[ -n "$bodies" ]] && grep -Eq "$bare" <<<"$bodies"; }; then
  # board bd refuses raw item reads (show, view, comment listings); it runs bd read-only, so a write has a board verb: name the replacement directly.
  reads="$position[[:space:]]*([^[:space:];&|()'\"]*/)?bd[[:space:]]+(show|view|comments[[:space:]]+([^a[:space:];&|-]|a[^d[:space:]]|ad[^d[:space:]]|add[^[:space:];&|]))"
  if grep -Eq "$reads" <<<"$stripped" || { [[ -n "$bodies" ]] && grep -Eq "$reads" <<<"$bodies"; }; then
    deny 'read items with `agents board show <ids> [--section …] [--field …] [--comments] [--full]`; other bd commands run as `agents board bd <same args>`.'
  fi
  verbs="$position[[:space:]]*([^[:space:];&|()'\"]*/)?bd[[:space:]]+(create|new|q|close|done|comments?[[:space:]]+add|comment|update|dep[[:space:]]+(add|remove|rm|relate)|link|reopen|defer|undefer|gate[[:space:]]+(create|resolve)|label[[:space:]]+(add|remove|rm))$word"
  if grep -Eq "$verbs" <<<"$stripped" || { [[ -n "$bodies" ]] && grep -Eq "$verbs" <<<"$bodies"; }; then
    deny 'every write has an `agents board` verb (file, add, task, ask, create, field, update, comment, close, reopen, claim, wait, link, unlink, defer, gate); `agents board bd <args>` runs bd read-only.'
  fi
  deny 'run bd as `agents board bd <same args>`.'
fi
# Board call: the CLI by name, or any command word running bd ("$B" bd).
# Over-matching only adds the actor checks below.
runs_bd="$position[[:space:]]*[^[:space:];&|()]+[[:space:]]+bd$word"
grep -Eq "$position[[:space:]]*[\"']?$board_call$word" <<<"$cmd" || grep -Eq "$runs_bd" <<<"$stripped" ||
  { [[ -n "$bodies" ]] && grep -Eq "$runs_bd" <<<"$bodies"; } || exit 0

session_id=$(jq -r '.session_id // ""' <<<"$input")
[[ -n "$session_id" ]] || exit 0

actor=${session_id: -8}
agent_id=$(jq -r '.agent_id // ""' <<<"$input")
[[ -z "$agent_id" ]] || actor+="/${agent_id: -8}"

# Quoted text is data (comments may mention --actor); a quoted value is
# stripped to empty and so counts as differing.
while read -r explicit; do
  [[ -n "$explicit" ]] || continue
  value=${explicit#*[= ]}
  value=${value#"${value%%[![:space:]]*}"}
  [[ "$value" == "$actor" ]] ||
    deny "explicit actor \`${explicit}\` differs from your actor \`$actor\`. Drop it; board derives your actor."
done < <(grep -Eo "(--actor[=[:space:]]+|(BEADS_ACTOR|BD_ACTOR)=)[^[:space:];&|)]*" <<<"$stripped" || true)

# Claude subagents only (Codex payloads carry turn_id). Without a decision,
# Claude evaluates its permission rules against updatedInput.
[[ -n "$agent_id" ]] && jq -e '.turn_id == null' >/dev/null <<<"$input" || exit 0
prefix="export BEADS_ACTOR=$(printf '%q' "$actor"); "
[[ "$original" != "$prefix"* ]] || exit 0
jq -c --arg p "$prefix" --arg a "$actor" '
  {hookSpecificOutput:{hookEventName:"PreToolUse",
    updatedInput:(.tool_input | .command |= (if type == "array" then ["env", "BEADS_ACTOR=" + $a] + . else $p + . end))}}' <<<"$input"
