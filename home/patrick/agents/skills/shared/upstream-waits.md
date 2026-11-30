# Upstream waits

A wait on another project's delivery of a capability:

1. The delivering upstream record carries `export:<capability>`. With user
   approval, the waiting session files a missing task or labels/comments an
   existing one:
   `cd <upstream path> && agents board task <title> --body-file <file> --label export:<capability>`;
   the task's description, or the comment on an existing record, names the
   waiting item and asks upstream to run
   `agents board bd --raw --yes ship <capability>` when it closes the record.
   Another person's step there is a human gate on their board.
   Output: the upstream record id.
2. Create the local wait:
   `agents board gate create --blocks <item> --reason "waits for <project>:<capability>"`.
   Make further waiting items wait on the same gate
   (`agents board wait <item> --on <gate>`).
   Output: the gate id.
3. Once
   `agents board bd -C <upstream path> list --label provides:<capability> --status closed`
   shows the capability, a lead or solo session or the user resolves the gate
   (`agents board gate resolve <gate>`); another waiting session asks one.
   Output: gate resolved, or still waiting.
