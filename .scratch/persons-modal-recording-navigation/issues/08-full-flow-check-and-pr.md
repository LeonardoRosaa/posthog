# 08: Full-flow browser check and PR

**What to build:** One pass through the whole feature in a running app, then the PR.

The flow: click a data point on a trends insight, open a recording from the persons modal, move through several people with buttons and shortcuts, go fullscreen and keep moving, reach both ends, and close.
Take screenshots of the header position, the control bar with previous and next, and a disabled button with its tooltip.

Then open one PR from `feat/persons-modal-recording-navigation` against `master` for PostHog/posthog#131436.

**Blocked by:** 04, 05, 06, 07

**Status:** done

- [ ] The full flow works in a running app, including fullscreen and both ends of the list
- [x] The persons modal and the player hold up at about 520px of scene width
- [ ] Replay playlist, kiosk and heatmap player behave as before
- [x] Frontend lint, format and TypeScript checks pass, and the touched Jest tests pass
- [x] Any scratch story used for the check stays out of the commit
- [ ] The PR follows `.github/pull_request_template.md`, written with `/writing-pr-descriptions`
- [ ] The PR description says the usage check of adjacent features is left to the team
- [x] Screenshots contain no customer data and no personal information
- [ ] The PR is not opened without the user's go-ahead

**Notes:**

Nothing is committed.
By the user's choice, step 7 (commit message and PR body) was not done, so the two PR boxes stay open.
Also by the user's choice, tests, lint, format and the TypeScript check ran only on the changed files.

Checks run and results:

- kea typegen (`typegen:file`) on all 7 changed logics. `sessionPlayerModalLogic` and `personsModalLogic` were already up to date. The other 5 were rewritten by typegen and match the hand-written blocks (only alias inlining and union order differ). The generated blocks are now in place.
- TypeScript: the full `typescript:check` could not finish on this machine (16 GB, it swapped for 40 minutes, then was stopped). Instead, tsgo ran with a temporary tsconfig (deleted) holding the 17 changed files plus the global `.d.ts` files and Jest types. Result: 0 errors in changed files. 3 errors remain in 2 untouched files (`dataThemeLogic.tsx`, `fullStageAppContext.ts`); they come from `window` globals declared in files outside that scoped set, so they are setup noise. Run the full check once in CI or on a bigger machine.
- Jest: 13 suites, 278 tests passed: the 4 named files, `ViewRecordingButton.test.tsx`, everything in `trends/persons-modal/`, `playerSettingsLogic`, `sessionReplaySceneLogic`, and the logic tests of the 3 product logics that connect `openSessionPlayer`. After the later fixes, the modal, player and persons modal logic tests passed again (180 tests).
- The test ticket 02 flagged (`is set by openSessionPlayer and cleared by closeSessionPlayer`) passes on this branch, so this change did not break it. It passes vacuously: its first `expectLogic` chain is not awaited and waits for `loadSessionRecordingsSuccess`, which the logic never dispatches, so those assertions never run. That predates this branch; left as it is.
- Red checks (line broken, test run, line restored, file compared byte for byte): ticket 06 `afterMount` fullscreen read (red), ticket 06 early return in `setIsFullScreen` (red), ticket 07 `source` dropped from the next capture (red), ticket 01 sort turned into a no-op (red), and the new `rowLabelPlural` tooltip put back to "people" (red).
- oxlint and oxfmt on the 17 changed files: no errors, formatting clean. One `jest(expect-expect)` warning on a new test uses `expectLogic(...).toMatchValues`, the same pattern as its neighbours.

Browser check, and what blocked the running app:

- The dev stack started and a test workspace was created with `setup_test`. The demo data has no recordings, and this machine's saved dev setup runs none of the replay units. Recording metadata rows were inserted into local ClickHouse for the test team.
- Blocked: the persons modal's `ActorsQuery` and the recordings API both call personhog on `127.0.0.1:50052`. `personhog-router` cannot start because cargo fails to download crates with an SSL certificate error on this machine. So the persons modal shows "There was a problem completing this query" in the running app. Not fixed here (certificate setup is the user's).
- Fallback: Storybook with a scratch story (deleted, never staged) rendering the real `PersonsModal` with mocked actors (4 invented people on example.com, one with two recordings out of order, one with none) plus the real `SessionPlayerModal` with the mocked 11-second recording that plays. Checked by hand in the browser pane and with a headless Playwright script kept outside the repo.
- Passed: rows sorted oldest first; a person with no recordings is skipped; "View recording 2" opens at "Recording 2 of 4 · ada@example.com"; next and previous by button and by `N` and `P`, across people; `P` typed into a focused text input does nothing; first recording: previous disabled, tooltip "This is the first recording", `P` and a click do nothing and send nothing; last recording: next disabled, tooltip "This is the last recording", `N` does nothing; with more people to load: header "Recording 4 of 4 loaded" and tooltip "Load more persons in the list to see more recordings", matching the modal's "Load more persons" button; autoplay on: counts down and advances, and stops at the last recording with no countdown; autoplay Off: stops at the end, `N` and the button still work; closing clears the list and reopening from another row starts a new one.
- Fullscreen, in headless Chromium (grants native fullscreen): `F` puts the player element in native fullscreen and hides the header; `N`, `P` and auto-advance each keep the browser and the player in fullscreen; one `F` after moves leaves fullscreen and the header returns; `Escape` after a move does the same. In the app's browser pane native fullscreen is refused; there the player shows its own fullscreen layout and a move drops it, so the two states agree (the edge ticket 06 described). No "Failed to enable native full-screen mode" warning.
- Events, recorded by wrapping `posthog.capture` in the page: `recording next recording triggered` with `automatic: false, source: 'persons_modal'` (button and `N`) and `automatic: true, source: 'persons_modal'` (auto-advance); `recording previous recording triggered` with `source: 'persons_modal'` (button and `P`); nothing from disabled buttons. All five "View recording" buttons in the modal carry `data-attr="persons-modal-view-recording"`.
- 520px window: the persons modal and the player fit with no sideways scroll; the header and the control bar with previous and next fit. The player's top toolbar clips its last item, which this change does not touch.
- Replay playlist story: no previous button; next hidden on the last recording and enabled on others, as before; `P` does nothing.

Still unchecked, and why:

- The flow in the running app (personhog build blocked, see above). Re-run once `personhog-router` builds.
- Kiosk and the heatmap player in a browser: neither is in Storybook. Both pass none of the new player props; the heatmap logic tests pass.
- Event payloads in the network tab: checked through `posthog.capture` in Storybook instead. The `source` key is absent for Replay by code and by the unit test row, not seen in a browser.
- Safari and Firefox fullscreen: only Chromium was tried.

Fixes made in this ticket:

- The "Load more…" tooltip now names the persons modal's own rows (`rowLabelPlural`, filled from `actorLabel.plural`), so group and session lists no longer say "people". Test fixture uses "organizations" to guard it.
- From code review: the expanded "View recording i" buttons now count only earlier recordings that have a session id, so a recording without one cannot shift later positions; `setIsFullScreen` returns early only when the player element exists, so a missing element no longer looks like "already fullscreen".
- Code review items left as they are: the `'persons_modal'` source is still set in `SessionPlayerModal` (ticket 07 chose this; move it onto the list if a second opener passes one), the inline callback rebinds the `N` hotkey on modal renders, and the row-to-position wiring has no unit test (browser-checked).

Decisions on the open questions:

- Previous recording (ticket 03): removed after the check, at the user's request. A previous button with `IconSkipStart` showed the same icon as "Go to start", which was confusing; chevrons were tried and also dropped. The branch now has no previous button, no `P` shortcut, no `playPreviousRecordingInList` / `hasPreviousRecordingInList` / `previousRecordingDisabledReason` in `sessionPlayerModalLogic`, no `playPreviousRecording` props on the player, and no `recording previous recording triggered` event. Next keeps its original `IconSkipEnd`, so the Replay control bar is unchanged and `PlayerController.stories.tsx` is back to master. The browser results above that mention previous or `P` describe the earlier state.
- Other button changes (tickets 04, 05, 07, and the "View recording" tracking): also removed at the user's request, so no existing button changes. The player's control bar file (`PlayerController.tsx`) and `sessionRecordingEventUsageLogic` (and its test) are back to master. Removed: the disabled next button with "This is the last recording" / "Load more … in the list" tooltips (`playNextRecordingDisabledReason`, `nextRecordingDisabledReason`, `rowLabelPlural`), the link between next and Replay's autoplay setting (`autoAdvanceOnEnd` in both logics, the `playerSettingsLogic` connect), `source: 'persons_modal'` on the next event (`recordingNavigationSource`, `RecordingNavigationSource`), and `data-attr="persons-modal-view-recording"` on the persons modal's "View recording" buttons. What remains: the list sort (01), next through the persons-modal list with the button and `N` (02), the "Recording N of M" header, and fullscreen kept across recordings (06). With the persons modal list, next now behaves as in Replay: it is hidden on the last loaded recording, and the 3-second countdown always runs at the end. The browser results, fixes and red checks above that mention these pieces describe the earlier state.
- "Load more people…" with groups (ticket 04): changed, see Fixes.

Local leftovers: recording metadata rows for the local test team in ClickHouse, the test workspace, and the dev stack's Docker services (app processes stopped).

Screenshots in `.scratch/persons-modal-recording-navigation/screenshots/`: `01-header-position.png`, `12-control-bar-next-only.png` (current control bar), `04-fullscreen-after-move.png`, `07-header-loaded.png`, `08-narrow-persons-modal.png`, `09-narrow-player.png`. All show only invented people on example.com. Screenshots 04, 07, 08 and 09 were taken before previous was removed, so their control bars still show a previous button. The disabled-next screenshots were deleted with that feature.
