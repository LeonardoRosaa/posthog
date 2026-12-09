# 01: Sort each person's recordings by time

**What to build:** The user clicks a data point on a trends insight, and the persons modal opens.
A person with several recordings expands to "View recording 1", "View recording 2", and so on.
Today that order is random, because the backend builds each person's recording list from a set and returns no start time.

After this ticket, each person's recordings are sorted oldest first by their earliest matching event.
One selector in the persons modal logic owns this order.
The expanded row uses it now, and the player list in ticket 02 uses the same selector, so the two can never disagree.

This is a prefactor.
The backend does not change.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Each person's recordings are sorted by their earliest matching event timestamp, oldest first
- [x] A recording with no matching events sorts after the ones that have them, and keeps a stable order
- [x] The expanded row's "View recording 1…N" buttons follow the sorted order
- [x] The flattened list of session ids across loaded people (`sessionIdsFromLoadedActors`) follows people in list order, and each person's recordings in the sorted order
- [x] The existing `sessionIdsFromLoadedActors` test is extended with a person whose recordings arrive out of order
- [x] "View all recordings" still opens Replay with the same set of session ids

**Notes:** The selector is `personsModalLogic.sortedRecordingsByActorId` (actor id as a string, mapped to that actor's recordings, oldest first). `ActorRow` now takes a required `matchedRecordings` prop filled from it, and `sessionIdsFromLoadedActors` reads it. The extended test was written but not run, per the session rules; running it is part of ticket 08. The expanded row was not rendered in a browser; the row change only swaps the source array, so ticket 08's full-flow check covers it.
