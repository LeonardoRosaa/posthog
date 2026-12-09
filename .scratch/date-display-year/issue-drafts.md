# Drafts for PostHog/posthog#131439

Posting files: `issue-body.md` (for `gh issue edit --body-file`) and `issue-comment.md` (for `gh issue comment --body-file`).

## 1. New issue body

````markdown
### Feature request

## Is your feature request related to a problem?

When you click a data point on a daily trends insight, the persons modal title reads "Persons on We 28 Oct".

- The year is missing. On a date range that crosses New Year, or with "Compare to previous year", you can't tell which year a date belongs to. The compare date makes it worse: it shows as "28 Oct (28 Oct)".
- "We" is a two-letter weekday. The rest of the app uses three letters ("Wed"), including the chart tooltip you see just before clicking ("Wed, Oct 28, 2026").

The same `DateDisplay` component renders the insights table column headers, the box plot, and the funnel trends table, so they have the same problem.

## Describe the solution you'd like

Change `frontend/src/lib/components/DateDisplay/index.tsx`, so every place that uses it changes together:

1. Use `ddd` ("Wed") instead of `dd` ("We") in the weekday pill for the `day` and `week` intervals.
2. Show the year only when the date's year differs from today's year in the project timezone. Each date decides for itself.
3. Apply the year rule to `day`, `week`, `hour`, `minute` and `second`. `month`, `quarter` and `year` already show the year, so they stay as they are.
4. Put the year after the day and month: "Wed 28 Oct 2025". Each end of a week range decides on its own: "Mon 29 Dec 2025 – Sun 4 Jan".
5. Apply the same rule to the compare-to-previous secondary date, and parse it in the project timezone (today it uses `dayjs(secondaryDate)` instead of `dayjs.tz`).
6. For `day` and `week`, the secondary date gets a three-letter weekday as plain text, not a pill: "(Tue 14 Jan 2025)".
7. For `hour`, `minute` and `second`, the secondary date shows its own date, not just the time. The same year rule applies: "(Dec 29, 2024 · 14:00)".
8. Month-first labels put a comma before the year: "Dec 29, 2025". Day-first labels have no comma: "Wed 28 Oct 2025".
9. For `month` and `quarter`, the secondary date always shows its year: "(Jan 2025)", "(Q1 2025)".

Examples, with today being 15 Jan 2026:

| Interval | Today | Proposed |
| --- | --- | --- |
| day, current year | We 14 Jan | Wed 14 Jan |
| day, prior year | We 29 Dec | Wed 29 Dec 2025 |
| hour, prior year | Dec 29 · 14:00 | Dec 29, 2025 · 14:00 |
| day, compare to previous year | We 14 Jan (14 Jan) | Wed 14 Jan (Tue 14 Jan 2025) |
| hour, compare to previous year | Dec 29 · 14:00 (14:00) | Dec 29, 2025 · 14:00 (Dec 29, 2024 · 14:00) |
| month, compare to previous year | 2026 Jan (Jan) | 2026 Jan (Jan 2025) |

## Describe alternatives you've considered

- **Always show the year**, as the chart tooltip does. That's consistent with the tooltip, but it makes every insights table column header wider, even for current-year data.
- **Show the year on all labels when the insight's date range spans more than one year.** That needs `resolvedDateRange`, which only some callers pass to `DateDisplay` today.
- **Switch to the tooltip's "Oct 28" order.** That's out of scope here, because it would change every `DateDisplay` surface on its own.

## Additional context

`DateDisplay` has no tests today. A parameterized Jest test with a frozen clock would cover the cases above.

### Debug info

Found by reading the frontend code on `master`.
````

## 2. Comment

````markdown
I plan to open a PR for this issue. I updated the issue body with a few more rules: how the compare-to-previous date shows its weekday, date and year, and where the comma goes in month-first dates.

If someone is already working on this, or if any of these rules should change, let me know before I open the PR.
````
