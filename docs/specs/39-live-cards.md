# Spec 39 · Live cards in chat and exact approvals (round 5, §5.5)

Part of spec 33 (phase 5), approved with it on 30 Nov 2026. What was built, and what is
left.

## Live cards

A tool call that made or changed something shows the thing under its line in the
transcript (`agents/components/LiveCard.tsx`), built from the call's `result_data`, which
the model never sees. The model's text and the request are the same as before, so no
tokens change.

- **A task** (create_task, update_task) shows its title and due day as they are now, read
  from the task list the app already has, so a later rename or tick shows. It has a tick to
  finish it or open it again, a link to it, and **Undo**: the run's latest change to it,
  through the activity log (`useUndoRunChange`, which looks the entry up only when asked).
  A deleted task says so.
- **An event** has a link and Undo.
- **An automation** and **a document** written or edited by the agent each have a link.
- **A bulk change** (update_tasks, update_events) lists each item, with what failed.

## Exact approvals

The approval card shows what would happen, from the call's own arguments
(`ApprovalPreview.tsx`):

- `edit_document` and `edit_file`: the path, then a line diff of the old and new text
  (removed lines struck through, added ones marked; screen readers hear "removed" and
  "added").
- `write_document` and `write_file`: the whole text.
- `run_shell`: the command, and the folder when it isn't the workspace root.
- Any other tool: its long texts in full. These are arguments longer than 60 characters or
  with a line break, such as a message to someone through an MCP tool.
- Bulk changes keep their item list (BatchItems), and device actions keep theirs.

## Not in this part

- **Edit-then-approve.** Approving with changed arguments needs the server to check the
  edited call again against the permissions. Today it only takes plan steps and answers.
- **Cards for files, device actions, Code jobs and notifications.** Code jobs keep their
  link, and file changes keep the run's file list with its own undo.
- **"Reschedule"** on a task card. Open leads to the task.

## Tests

- `LiveCard.test.tsx`: what has a card; a task as it is now, with done and undo; a bulk
  list.
- `ApprovalPreview.test.tsx`: an edit's diff, a command, a whole text, another tool's long
  texts.
- `lineDiff.test.ts`.
