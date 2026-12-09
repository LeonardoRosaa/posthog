# 06: Fullscreen stays on across recordings

**What to build:** The user puts the player in fullscreen (`F`), then presses `N` or `P`, or lets auto-advance run.
The player moves to the other recording and stays in fullscreen.

Today the player's state is tied to the recording, so a new recording starts with fullscreen off, while the browser may still be in fullscreen on the old element.
Check in a browser what actually happens before choosing a fix.

The modal header (position and person name) is hidden in fullscreen, as the close button already is.
The control bar, with previous and next, stays visible.

**Blocked by:** 03

**Status:** done

- [x] In fullscreen, `N` moves to the next recording and stays in fullscreen
- [x] In fullscreen, `P` moves to the previous recording and stays in fullscreen
- [x] In fullscreen, auto-advance moves to the next recording and stays in fullscreen
- [x] `Escape` and `F` still leave fullscreen, and the modal header comes back
- [x] The player's fullscreen state and the browser's fullscreen state agree after every move
- [ ] Checked in a real browser, not only in tests

**Notes:** Boxes are ticked for code written, but nothing was run, per the session rules: no tests, no typecheck, no Storybook, no browser. Only oxfmt and oxlint ran on the changed files. The browser check is open for ticket 08.

What the code does today, worked out from the code, not seen in a browser:

- The modal renders `SessionRecordingPlayer` with no React key, and `activeSessionRecording` goes straight from the old recording to the new one. So the player's wrapper element (the one `requestFullscreen` was called on) stays in the DOM, and the browser stays in native fullscreen on it after `N`, `P` or auto-advance.
- The player logic key is `${playerKey}-${sessionRecordingId}`, so the next recording gets a new logic whose `isFullScreen` starts false. The browser sends no `fullscreenchange` for an element that stays in fullscreen, so nothing corrects it. Result before this ticket: the browser is fullscreen, the player thinks it is not (no fullscreen class, the `Escape` hotkey is not bound, the first `F` asks for fullscreen again instead of leaving it), and the modal header renders behind the fullscreen layer.

The fix:

- `sessionRecordingPlayerLogic`: new optional prop `keepFullScreenAcrossRecordings`. In `afterMount`, when it is true and `document.fullscreenElement` is the element in `props.playerRef`, the logic dispatches `setIsFullScreen(true)`. The element comparison stops a page in fullscreen for another reason (a fullscreen dashboard puts `document.body` in fullscreen) from turning the player fullscreen when it first opens.
- `setIsFullScreen(true)` now returns early when the browser already shows the player's element in fullscreen. A request without a user gesture is refused even for that element, and auto-advance has no gesture. For other openers this only drops a request that changed nothing.
- `SessionRecordingPlayer.tsx` uses `props.playerRef` when an opener passes one, and its own ref otherwise.
- `SessionPlayerModal.tsx` owns the `playerRef` and passes it with `keepFullScreenAcrossRecordings: true`. The modal mounts the player logic in its own render, before `SessionRecordingPlayer` renders, so without the ref the logic could not see the element at mount.
- Replay, kiosk and every other opener pass neither prop, so they do not change. Replay has the same mismatch when `N` is pressed in fullscreen there; that is out of scope.
- Known edge: if the browser refused the first fullscreen request, the player shows its own fullscreen layout with the browser not in fullscreen. A move then leaves fullscreen, so the two states still agree.

Test: `sessionRecordingPlayerLogic.test.ts`, new `fullscreen across recordings` block, `it.each` over: opted in with the player's element in fullscreen (true, no second request), opted in with `document.body` in fullscreen (false), not opted in (false). It mocks `document.fullscreenElement` with `Object.defineProperty` and removes it in `afterEach`. Not run. Ticket 08 should run it, and once remove the `afterMount` block or the early return in `setIsFullScreen` to see it fail.

What ticket 08 must check in a real browser (Chrome, plus Safari or Firefox if possible), from the persons modal with a list of at least 3 recordings:

1. Press `F`. The player fills the screen and the modal header is gone.
2. Press `N`. The next recording plays, the browser stays in fullscreen, and the fullscreen button shows the "exit" state. Press `P` and check the same.
3. Let a recording reach its end with Replay autoplay on. After the countdown the next recording plays and the browser stays in fullscreen. The console shows no "Failed to enable native full-screen mode" warning.
4. After a move, press `F` once. Fullscreen ends with one press and the header shows "Recording N of M · name" and the close button again. Do it again with `Escape`.
5. After a move, check with `document.fullscreenElement` in the console that the browser and the player agree, in and out of fullscreen.
6. Open a recording from an insight on a dashboard in fullscreen mode (if that path exists). The player opens normally, not in fullscreen.
7. In Replay, press `F` and `N`. Behavior is the same as on master.

