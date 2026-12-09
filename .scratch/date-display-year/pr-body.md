## Problem

- Persons modal titles on insights show a date with no year, so a date range across New Year reads ambiguously ("Persons on We 29 Dec").
- The weekday uses two letters ("We"), while the chart tooltip shown just before the click uses three ("Wed").

Closes #131439

## Changes

- Persons modal titles now show a three-letter weekday: "Persons on Wed 14 Jan".
- They also show the year when the date is not in the current year: "Wed 29 Oct 2025", "Dec 29, 2025 · 14:00".
- The current year comes from the project timezone, not the browser, so dates near New Year stay correct.
- Each end of a week range decides on its own: "Mon 29 Dec 2025 – Sun 4 Jan".
- The change covers modal titles from trends charts, funnel line charts, the box plot and the funnel trends table.
- `month`, `quarter` and `year` intervals already show the year and do not change.

| Interval | Before | After |
| --- | --- | --- |
| day, current year | We 14 Jan | Wed 14 Jan |
| day, prior year | We 29 Oct | Wed 29 Oct 2025 |
| hour, prior year | Dec 29 · 14:00 | Dec 29, 2025 · 14:00 |
| week across New Year | Mo 29 Dec – Su 4 Jan | Mon 29 Dec 2025 – Sun 4 Jan |

> [!NOTE]
> The issue proposes this format for every `DateDisplay` surface. This PR applies it to modal titles only, through a new opt-in `showFullDate` prop. Insights table column headers keep the short format, so they do not get wider. The compare-to-previous secondary date appears only in those headers, so it is unchanged.

Mechanical part: the formatting logic of `DateDisplay` moves into a pure `formatDateDisplay` function. Output without `showFullDate` is the same as before.

| Case | Before | After |
| --- | --- | --- |
| Day, current year | <img width="1196" height="340" alt="modal-day-current-year-before" src="https://github.com/user-attachments/assets/0bd8382f-3b0b-4f69-97e1-7097519d7cde" /> | <img width="1196" height="340" alt="modal-day-current-year-after" src="https://github.com/user-attachments/assets/d13f319c-c637-48f8-81d1-4ea9fc69a7b3" /> |
| Day, prior year | <img width="1196" height="340" alt="modal-day-prior-year-before" src="https://github.com/user-attachments/assets/c5c04f01-e3eb-4082-b40a-1ae5bc959077" /> | <img width="1196" height="340" alt="modal-day-prior-year-after" src="https://github.com/user-attachments/assets/a52d12c9-f4df-4599-994d-9d18c393b54f" /> |
| Hour, prior year | <img width="1196" height="340" alt="modal-hour-prior-year-before" src="https://github.com/user-attachments/assets/453f868e-fc94-4c99-9eb2-76b8ec108fe9" /> | <img width="1196" height="340" alt="modal-hour-prior-year-after" src="https://github.com/user-attachments/assets/b6f69088-f7d6-47f6-a167-0ad6ffef7946" /> |
| Week across New Year | <img width="1196" height="340" alt="modal-week-across-new-year-before" src="https://github.com/user-attachments/assets/540dfcb2-b7bf-47d9-9539-a73b1d5a34ff" /> | <img width="1196" height="340" alt="modal-week-across-new-year-after" src="https://github.com/user-attachments/assets/d5195e95-ecbb-41b0-947e-5b73efe77e38" /> |

## How did you test this code?

- `formatDateDisplay.test.ts` is new. `DateDisplay` had no tests before.
  - The cases without `showFullDate` pin the current output for every interval, so the extraction cannot change table headers.
  - The `showFullDate` cases catch a wrong year at the New Year boundary, including a project timezone ahead of the browser.
  - The clock is frozen, so the cases do not age.
- `TrendsBarChart.test.tsx` and `FunnelLineChart.test.tsx` already open the persons modal. Their title assertion now checks the weekday and year.
- These three suites pass locally.

**Test rationale:** a pure-function test is the cheapest level that covers the year and timezone rules. The two existing modal tests check that the chart click handlers pass `showFullDate`.

## Release status

- No feature flag controls this change <!-- release-status: no-feature-flag -->

## Docs update

None.

## 🤖 Agent context

**Autonomy:** Human-driven (agent-assisted)

**Agent:** Claude Code, Opus 5.5

- Skills invoked: `/writing-pr-descriptions`.
- The scope moved from every `DateDisplay` surface to modal titles only, to keep table headers narrow.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
