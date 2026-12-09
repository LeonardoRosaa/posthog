# 03: Edit a message in a finished run

**What to build:** The tracer bullet.
With the new editing flag on (for example `phai-edit-messages`, checked together with the existing PostHog AI access), the creator of a sandbox run can edit one of their messages after the run has finished.
Saving removes everything after that message, and the assistant answers the new text.

- An edit button sits next to the copy button (ticket 01).
  Clicking it turns the message into an editor in place, with Save and Cancel.
  Enter saves and Escape cancels.
- Saving sends the message's address (ticket 02) and the new text.
  The server checks:
  - the editing flag is on
  - the user created the task
  - the address points at a user message with the text the client expects
  
  A mismatched address returns 409.
  A missing flag or a non-owner returns 403.
- The server creates a successor run.
  The cut point (the edited message's address) is stored on that run's state.
  The new text becomes its pending message, with the original message's attached context and mode.
  Creating that run row is the only write, so a failed save leaves nothing behind.
- When the logs endpoint joins the history of a run that has a cut point, it stops at the cut point.
  Every reader then sees the shortened conversation without changes of its own: the thread in the UI, the agent's rebuilt history on a Claude resume, and the Codex summary fallback.
- The successor always resumes cold, in a fresh sandbox with no snapshot.
  No session file from before the edit can bring back the removed turns.
- Removed entries stay in S3 but drop out of view.
  The user can't get them back.
- LangGraph conversations never show the edit button.

**Blocked by:** 02: Each message knows its place in the run log

**Status:** done

- [x] With the flag on, the run's creator sees an edit button on their messages in a finished sandbox run, in both the Max chat in sandbox mode and the TaskTracker runner
- [x] Saving shows the thread ending at the edited text, followed by a new reply
- [x] Reloading the page shows the same shortened thread
- [ ] Asking the agent about something from a removed turn shows it has no memory of it, on both the Claude and Codex adapters
- [x] The successor run starts without a snapshot and resumes cold
- [x] The edited message keeps its original attached context and mode
- [x] The save endpoint returns 403 when the flag is off or the user isn't the task's creator, and 409 for an address that doesn't match
- [x] A failed save creates no run and leaves the thread unchanged
- [x] LangGraph conversations show no edit button
- [x] Backend tests cover the save endpoint's checks and the logs endpoint applying a cut across several runs
