# 05: Autoplay follows the Replay toggle

**What to build:** When a recording ends in the player opened from the persons modal, the player moves on to the next recording only if the user's Replay autoplay toggle is on.
With autoplay off, the player stops at the end, and next and `N` still work.

Replay's toggle has three values: Off, Newer and Older.
In the persons modal list, direction has no meaning, so Newer and Older both mean "next in the list".

The player gains an `autoAdvanceOnEnd` prop that defaults to `true`.
Kiosk and Replay do not pass it, so their behavior does not change.
The persons modal sets it from the toggle.

**Blocked by:** 02

**Status:** done

- [x] With autoplay set to Newer or Older, the player counts down and moves to the next recording in the list when one ends
- [x] With autoplay Off, the player stops at the end, and the next button and `N` still work
- [x] Changing the toggle in Replay changes the behavior in the persons modal player (it is the same setting, not a new one)
- [x] Kiosk still advances on its own, and the Replay playlist behaves as before

**Notes:** Every box is ticked for code written, but nothing was run, per the session rules: no tests, no typecheck, no Storybook, no browser. Only oxfmt and oxlint ran on the changed files. Ticket 08 must run `sessionPlayerModalLogic.test.ts` and `sessionRecordingPlayerLogic.test.ts`, the typecheck and typegen check, and check in the browser that the countdown runs with autoplay on, does not run with it off, and that next and `N` work in both cases. The kiosk and Replay criterion rests on the default: neither passes the prop, and the selector returns `true` when it is not passed.

Names for later tickets:

- `sessionRecordingPlayerLogic`: prop `autoAdvanceOnEnd?: boolean` and selector `autoAdvanceOnEnd` (`props.autoAdvanceOnEnd ?? true`). `SessionRecordingPlayer.tsx` passes it through.
- `PlayerController.tsx` `SkipToNext`: starts the 3-second countdown only when `autoAdvanceOnEnd` is true. When it is false, the effect clears the timer and the animation, so turning it off during a countdown stops the countdown. The button and `N` do not read it.
- `sessionPlayerModalLogic`: connects `playerSettingsLogic.autoplayDirection` and exposes selector `autoAdvanceOnEnd` (`autoplayDirection !== null`). `SessionPlayerModal.tsx` passes it to the player for every opener. Without a list it changes nothing, because `playNextRecording` is undefined then.
- Tests: `autoAdvanceOnEnd` cases for `newer`, `older` and `null` in the modal logic's `recording list` block, and for the prop default in the player logic's `end of recording` block.
