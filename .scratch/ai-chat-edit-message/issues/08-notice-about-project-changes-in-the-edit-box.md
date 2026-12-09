# 08: Notice about project changes in the edit box

**What to build:** If the turns being removed changed the user's PostHog project (created or changed insights, dashboards and so on), the edit box says so and makes clear that those changes stay as they are.

The preview endpoint (ticket 07) also returns whether the removed turns made project changes.
It reads every successful PostHog tool call in the removed turns.
In the log these are calls to the single `exec` tool, and the inner tool name is the only clue.
A call counts as a change when the MCP tool definitions don't mark that tool as read-only.
Tools it can't find also count, so when unsure it shows the notice.
Failed calls don't count.

**Blocked by:** 07: "N messages will be removed" in the edit box

**Status:** ready-for-agent

- [ ] The preview includes whether the removed turns made project changes
- [ ] A successful call to a write tool (such as creating a dashboard) counts as a change
- [ ] A read-only tool (such as running SQL) doesn't
- [ ] A failed call doesn't count
- [ ] A tool missing from the definitions counts as a change
- [ ] Catalog commands (listing, searching or describing tools) don't count
- [ ] The edit box shows a notice, in the house copy style, saying the changes stay
- [ ] The save endpoint computes the same value, so analytics (ticket 09) can use it
- [ ] Backend tests cover each case above
