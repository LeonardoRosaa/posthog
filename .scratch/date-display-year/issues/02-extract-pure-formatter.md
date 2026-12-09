# 02: Move date-label formatting into a pure function, with no visible change

**What to build:** Every date label that `DateDisplay` renders looks exactly as it does today.
That covers the persons modal title, the insights table column headers, the box plot and the funnel trends table.
The string logic (highlight pill, primary date, secondary date, week range end) moves out of the React component into a pure function next to it.
The component only calls the function and renders the parts.
This is the "make the change easy" step, and the safety net for tickets 03 and 04.

Tests pin today's output for every interval (`second`, `minute`, `hour`, `day`, `week`, `month`, `quarter`, `year`), with and without a secondary date, and for a week range built from a resolved date range.
Use one `describe` with `test.each`.
Freeze the clock at 15 Jan 2026, so tickets 03 and 04 can reuse the same table.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A pure function returns the highlight, primary and secondary strings (plus the week end) for a date, interval and timezone
- [ ] `DateDisplay` renders from that function, and its props and markup are unchanged
- [ ] Parameterized Jest tests with a frozen clock pin today's output for every interval
- [ ] No caller changes, and the frontend typecheck passes
