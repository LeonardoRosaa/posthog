# 04: Edit while the run is still live

**What to build:** A user can edit a message while the run is still live but the turn is complete.
The live agent keeps its session in memory, removed turns included, so it can't be rewound in place.
Saving ends the live run first, then continues the same way as for a finished run (ticket 03): a successor run with the cut point, resumed cold in a fresh sandbox.
Any pre-warmed run is released too, the same way `/clear` does, so a warm session can't come back.

**Blocked by:** 03: Edit a message in a finished run

**Status:** ready-for-agent

- [ ] With a live run whose turn is complete, saving an edit ends that run and starts a successor that resumes cold
- [ ] Any pre-warmed run for the task is released when the edit is saved
- [ ] The new reply doesn't refer to the removed turns
- [ ] If ending the live run fails, no successor is created and the edit box keeps your text
- [ ] Tests cover saving against a live run
