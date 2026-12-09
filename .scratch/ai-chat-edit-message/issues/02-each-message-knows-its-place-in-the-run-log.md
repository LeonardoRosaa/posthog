# 02: Each message knows its place in the run log

**What to build:** A prefactor with no visible change.
When the frontend reads a sandbox run's logs into a thread, each user message records where it came from: the run whose log holds it, and its line index in that run's log.
That address is what an edit points at later.
The log is append-only, so the address never shifts.
Sent messages have no stored ID today, and the line index is the only stable handle.

The address must be right however the thread was loaded:
- a full read
- the tail plus older history loaded later
- the live stream backlog
- a conversation spread over several runs that resume each other

Line indexes only line up within one run's log.
Each address therefore carries its own run, not an index into the whole joined history.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Every user message in the thread carries `{run_id, line index}`
- [x] When one message is written to the log more than once (the client's echo and the backend's record of it), the address points at the earliest entry for that turn
- [x] The address is the same whether the thread came from a full read, a tail read plus older pages, or the live stream
- [x] Tests cover a conversation spread over several runs, and a message sent twice with the same text
- [x] No visible change in the UI
