# 01: Update the issue spec and claim the work

**What to build:** The GitHub issue (PostHog/posthog#131439) states the full spec that the grilling session settled, and the PostHog team knows you are taking it.
The PostHog self-driving bot commented that someone may already be working on it, so this ticket gates opening the PR.
It does not gate writing the code.

Edit the issue body once to add these decisions:

- The compare-to-previous (secondary) date gets a plain-text three-letter weekday (not a pill) for the `day` and `week` intervals.
- For `hour`, `minute` and `second`, the secondary date shows its own date, not just the time. The same year rule applies, for example `(Dec 29, 2024 · 14:00)`.
- Month-first labels put a comma before the year (`Dec 29, 2025`). Day-first labels have no comma (`Wed 28 Oct 2025`).
- For `month` and `quarter`, the secondary date always shows its year: `(Jan 2025)`, `(Q1 2025)`.
- Correct the examples table to match (the hour row gets the comma, and add compare-mode rows for the hour and month intervals).

Then post one comment saying you plan to open a PR for this issue.

Claude drafts the body edit and the comment.
You approve both before anything is posted.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The issue body edit is drafted and approved
- [ ] The issue body is updated in one edit
- [ ] The comment that claims the work is drafted, approved and posted
- [ ] About a day has passed with no objection before the PR is opened
