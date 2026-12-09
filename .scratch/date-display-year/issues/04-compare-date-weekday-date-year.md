# 04: Compare-to-previous date shows the right weekday, date and year

**What to build:** With "compare to previous year" on a daily insight, a column header reads `Wed 14 Jan (Tue 14 Jan 2025)`, so the user can see which day and year the compared value comes from.
Today it reads `We 14 Jan (14 Jan)`.
Every interval gets a secondary date that identifies its own day and year:

- The secondary date is parsed in the project timezone, as the primary date already is.
- `day` and `week`: a plain-text three-letter weekday (not a pill), then the date, with the same year rule as the primary date: `(Tue 14 Jan 2025)`.
- `hour`, `minute` and `second`: the secondary date shows its own month-first date and time, not just the time, with the same year rule: `(Dec 29, 2024 · 14:00)`.
- `month` and `quarter`: the secondary date always shows its year: `(Jan 2025)`, `(Q1 2025)`.
- `year`: unchanged, `(2025)`.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] The secondary date is parsed in the project timezone, and a test covers a browser timezone that is different from the project timezone
- [ ] `day` and `week` secondary dates show a plain-text weekday and follow the year rule
- [ ] Sub-day secondary dates show their own date and follow the year rule
- [ ] `month` and `quarter` secondary dates always show the year
- [ ] The existing parameterized test table covers each case above
- [ ] Checked in local Storybook in compare mode. If no existing story covers compare mode or a sub-day interval, use a scratch story and do not commit it
