# 05: Rules for which messages can be edited

**What to build:** Some messages can't be edited, and the user is told why.
The edit button stays visible but disabled, with a short reason in a tooltip.
The save endpoint rejects the same cases, so an outdated client can't get around them.

Permanent cases:
- **Messages before the last `/clear`.** A resume only keeps turns after the last clear.
- **Messages that start with an agent slash command**, such as `/compact` or `/clear`.
  App commands like `/btw` never enter the thread, so they need no rule.
- **Tasks started from Slack.** The task's origin is Slack.
  Editing is blocked everywhere, the web app included, so Slack never shows replies to messages that no longer exist.

Temporary cases, which clear by themselves:
- the agent is replying
- an approval or question is waiting for your answer
- messages are queued to send

Messages before a "Conversation compacted" marker can still be edited.

**Blocked by:** 03: Edit a message in a finished run

**Status:** ready-for-agent

- [ ] Each case above disables the edit button and shows its own reason
- [ ] The save endpoint rejects messages before the last `/clear`, agent slash commands and Slack-started tasks, with an error the UI can show
- [ ] Messages before a compaction marker can be edited
- [ ] The temporary cases re-enable the button once they clear
- [ ] The reasons follow the house copy rules
- [ ] Tests cover each permanent rule on the backend, and the disabled reasons on the frontend
