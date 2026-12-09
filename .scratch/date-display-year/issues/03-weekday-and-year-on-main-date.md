# 03: Three-letter weekday and the year rule on the main date

**What to build:** The user clicks a data point on a daily trends insight that covers New Year.
The persons modal title reads "Persons on Wed 28 Oct 2025" for a prior-year date, and "Persons on Wed 14 Jan" for a current-year one.
The insights table column headers, the box plot and the funnel trends table change in the same way, because they all use `DateDisplay`.

Rules:

- The weekday pill for `day` and `week` uses three letters ("Wed"), not two ("We").
- For `day`, `week`, `hour`, `minute` and `second`, the label shows the year only when the date's year differs from today's year in the project timezone. Each date decides for itself.
- In day-first labels, the year goes after the day and month: `Wed 28 Oct 2025`.
- Month-first labels (the sub-day pill) put a comma before the year: `Dec 29, 2025 · 14:00`.
- Each end of a week range decides on its own: `Mon 29 Dec 2025 – Sun 4 Jan`.
- `month`, `quarter` and `year` keep their current format.

The secondary (compare) date is out of scope here.
Ticket 04 covers it.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] The `day` and `week` pill shows a three-letter weekday
- [ ] A current-year date shows no year, and a prior-year or future-year date shows its year
- [ ] "Today's year" uses the project timezone. A test covers a date that the timezone moves across New Year (for example `2025-12-31T20:00Z` in `Asia/Tokyo` is in 2026)
- [ ] Month-first labels with a year use a comma, and day-first labels do not
- [ ] Each end of a week range follows the year rule on its own
- [ ] `month`, `quarter` and `year` output does not change (the pinned tests still pass)
- [ ] Checked in local Storybook (InsightsTable and PersonsModal stories) before and after, at about 520px scene width
- [ ] The PR description says that insight story snapshots gain years on purpose, because fixture dates are older than the real clock
