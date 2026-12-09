# Design: notify users when PostHog AI needs their attention

Source issue: https://github.com/PostHog/posthog/issues/126795

## Problem Statement

PostHog AI can take a while to finish a task.
The result only shows up in the chat, so people have to stay in the conversation or keep checking back.
If they switch to another tab or app, they don't know when PostHog AI has finished, hit an error, or stopped to wait for their approval.
They either waste time watching the chat or come back long after it needed them.

## Solution

When PostHog AI finishes a turn, waits for input, or fails, and the person who started the chat isn't watching it, PostHog tells them in two ways:

- **In the notifications bell**, as an in-app notification, so it's there whenever they come back.
- **As a browser notification**, if they enabled it on this browser and at least one PostHog tab is open, even in the background.

Clicking the browser notification brings PostHog to the front and opens the chat.
The text is generic and never includes the chat title or anything the user typed, because notifications can show on a lock screen.

Users control this with two settings:

- **The PostHog AI type in in-app notification preferences**: on by default. Turning it off stops both the bell notification and the browser notification, for all projects or per project.
- **Show PostHog AI notifications in this browser**: off by default, per browser and per user. Turning it on asks the browser for permission.

Notifications don't arrive when every PostHog tab is closed.
That's a deliberate limit: it follows the pattern the desktop app already uses, and it avoids server-side Web Push and its cryptography.

## User Stories

1. As a PostHog AI user, I want to be told when PostHog AI finishes answering, so that I can do other work while it runs.
2. As a PostHog AI user, I want to be told when PostHog AI is waiting for my approval or input, so that the task doesn't sit blocked until I happen to check.
3. As a PostHog AI user, I want to be told when PostHog AI fails, so that I can retry or change my request.
4. As a PostHog AI user, I want nothing when I stopped PostHog AI myself, so that I'm not told about something I just did.
5. As a PostHog AI user, I want nothing while I'm looking at the chat, so that I'm not interrupted about something already on my screen.
6. As a PostHog AI user, I want to be told when the chat is only open in a background tab, so that a forgotten tab doesn't hide the result from me.
7. As a PostHog AI user, I want a browser notification while I'm in another tab or app, as long as PostHog is open somewhere in my browser, so that I notice without switching back.
8. As a PostHog AI user, I want the notification in my bell too, so that I can still find it if I missed the browser notification or had no tab open.
9. As a PostHog AI user, I want clicking the browser notification to open that chat, so that I get straight back to the result.
10. As a PostHog AI user with several PostHog tabs open, I want only one browser notification, so that I don't get duplicate popups or sounds.
11. As a PostHog AI user, I want a newer notification for a chat to replace the older one, so that my notification tray doesn't fill up with one conversation.
12. As a PostHog AI user, I want the notification text to leave out what I typed, so that private details don't show on my lock screen or shared screen.
13. As a PostHog AI user, I want to enable browser notifications from my personal settings, so that I decide which browsers show them.
14. As a PostHog AI user, I want the browser to ask my permission first, so that nothing shows without my consent.
15. As a PostHog AI user, I want to turn PostHog AI notifications off, so that I can stop them entirely.
16. As a PostHog AI user, I want nothing sent after I turn them off, so that the setting is respected right away.
17. As a PostHog AI user, I want to turn off browser notifications on one browser without affecting my others, so that I control each device separately.
18. As a PostHog AI user who blocked notifications in the browser, I want the setting to show as off, so that it reflects reality.
19. As a PostHog AI user on a shared computer, I want my browser opt-in not to carry over to the next person who logs in, so that they start with it off.
20. As a PostHog AI user watching the chat in one browser, I want my other browsers and my bell to stay quiet, so that I'm not notified about what I'm already looking at.
21. As a PostHog AI user with the chat open in two tabs, I want hiding one tab to not count as "not watching" while the other is visible, so that I'm not notified about the chat in front of me.
22. As a PostHog AI user whose browser crashed while the chat was visible, I want notifications to resume shortly after, so that a stale "watching" state doesn't silence them forever.
23. As a PostHog AI user, I want repeated approval requests in one turn to each notify me, within the existing cooldowns, so that I don't miss a later request.
24. As a PostHog team member, I want to see how many notifications are sent, shown and clicked, by kind, so that I can tell whether the feature is useful.
25. As a PostHog team member, I want to see how many people turn PostHog AI notifications off, so that I can tell whether they're noisy.
26. As a PostHog team member, I want the feature behind a flag, so that I can roll it out gradually and switch it off if something goes wrong.
27. As a PostHog engineer, I want recipients resolved in one place and the watching check done per recipient, so that shared chats can be added later without one person's presence silencing everyone.

## Implementation Decisions

### Trigger and watching check (backend)

- **Trigger location**: a PostHog AI channel inside the existing tasks push dispatcher, next to the mobile channel.
  It only applies to tasks with `origin_product = posthog_ai` and an interactive run, which means only chats on the sandbox engine.
  Chats on the LangGraph engine never notify.
- **Kinds**: turn completed, awaiting input, failed.
  Cancelled never notifies, whoever cancelled.
  There is no separate notification for run completed, since turn completed already covers it.
  The existing per-request dedupe and per-kind cooldowns apply unchanged, with no duration threshold.
- **Recipients**: one function resolves who gets notified.
  Today it returns only the task creator.
  Shared chats would later change only this function and the copy.
- **Watching check**: per recipient, keyed by user and task.
  A recipient counts as watching if any live `TaskPresence` row exists for them on that task.
  If they're watching, nothing is created for them.
- **Web presence beacon**: while a sandbox chat is open and the tab is visible, the web chat beacons the existing task presence endpoint on the same interval mobile uses.
  It sends `DELETE` as soon as the tab is hidden or the chat closes.
  The `device_id` is a per-tab ID generated in memory on each page load, not stored in sessionStorage, because duplicated tabs copy it.
  Each tab creates and deletes only its own row, and rows from crashed tabs expire through the existing 60s TTL.
  The presence API must accept a `device_id` that isn't a mobile push-token UUID, while mobile suppression keeps working.
  A web presence row also suppresses mobile pushes for that chat, which is the correct behavior.

### Delivery through in-app notifications

- **New `NotificationType`**: `posthog_ai_attention`, with an icon and label in the frontend maps.
  No migration is needed, because the type choices are a callable.
  The type shows up in in-app notification preferences automatically.
- **The dispatcher calls the notifications facade's `create_notification`** for each recipient, with:
  - target: the recipient user
  - priority: normal, so a bell row and no toast
  - title "PostHog", and one generic body per kind, to be checked with the copy skill: "PostHog AI finished your chat", "PostHog AI needs your input", "PostHog AI ran into an error"
  - `resource_type` "task" and `resource_id` the task ID
  - `source_url` `/project/<team_id>/ai?task=<task_id>`
  - an idempotency key per event
- **Preferences**: the existing per-type, per-project in-app preference for `posthog_ai_attention` is the switch.
  `create_notification` already filters by it.
  There is no separate user-wide key, which differs slightly from the issue's "single switch"; the PR description says so.
- **Flags**: the feature needs both a new flag and the existing `real-time-notifications` flag, since the whole delivery path sits behind it.

### Browser notifications (frontend)

- **Opt-in "Show PostHog AI notifications in this browser"**: in personal notification settings, off by default.
  It's stored in localStorage under a key that includes the user ID, so the next person on a shared computer starts with it off.
  Turning it on requests permission.
  On load, if `Notification.permission` isn't `granted`, the setting shows as off.
- **One elected tab per browser**: tabs elect a leader with the Web Locks API, falling back to `BroadcastChannel` where Web Locks isn't available.
  Only the leader shows browser notifications.
- **The leader keeps the notification stream open while hidden**, but only while the opt-in is on and permission is granted.
  Every other tab keeps pausing its stream when hidden, as today.
- **Showing**: when the leader receives a `posthog_ai_attention` event, it calls `new Notification(title, { body, tag: <task_id> })`.
  The shared tag makes a newer notification for the same chat replace the older one.
- **Clicking**: the tab that showed the notification focuses itself, navigates to `source_url`, and closes the notification.
  There's no attempt to find another tab already showing the chat.

### Analytics

- `posthog_ai notification sent`: captured on the server for each notification created, with its ID and kind.
- `posthog_ai notification shown`: captured by the leader tab when it displays a browser notification, with the notification ID.
- `posthog_ai notification clicked`: captured from the click handler, with the notification ID.
- The kind for `shown` and `clicked` comes from joining on the ID with `sent`, because the stream payload carries no metadata.
- `posthog_ai notifications toggled`: captured when the PostHog AI preference or the browser opt-in changes.

## Testing Decisions

A good test drives the feature through its public entry point and asserts what a caller or user would observe.
It doesn't assert internal calls.
Stubs sit only at true boundaries: the notifications facade, browser APIs, timers.

- **Dispatcher (main backend seam)**: call the existing `notify_task_run_*` entry points, following the existing push dispatcher tests, and assert whether a `posthog_ai_attention` notification was created and with what fields. Cases:
  - each notifying kind creates one, and cancel doesn't
  - a live `TaskPresence` row suppresses it, and an expired one doesn't
  - one recipient watching doesn't suppress another
  - tasks outside `posthog_ai`, non-interactive runs, and chats on the LangGraph engine don't notify
  - cooldowns
  - title, body, resource and URL
  - the type turned off in preferences creates nothing

  Use `captureOnCommitCallbacks` as the existing tests do.
- **Presence API**: accepts a per-tab `device_id`, following the existing presence tests.
- **Presence beacon logic**: a kea logic test with fake timers and a stubbed `visibilityState`. Cases:
  - a visible tab sends the beacon
  - hiding the tab or leaving the chat sends `DELETE`
  - two logic instances (two tabs) use different IDs and never delete each other's row
- **Browser notification logic**: a kea logic test with stubbed `Notification`, Web Locks and `BroadcastChannel`. Cases:
  - only the leader shows a notification for a `posthog_ai_attention` event
  - nothing shows with the opt-in off or permission not granted
  - other notification types never show
  - the tag is the task ID
  - clicking focuses and navigates to `source_url`
  - the leader keeps the stream open while hidden only when opted in
- **Settings**: the opt-in flow with permission granted or denied, the per-user storage key, and the setting showing off when permission isn't granted.

## Out of Scope

- Notifications when every PostHog tab is closed (server-side Web Push).
- Mobile push for chats started on the web. The existing mobile path stays unchanged.
- Email notifications.
- Organization-level admin controls.
- A prompt inside the chat asking users to enable browser notifications.
- Chats on the LangGraph (older) engine.
- A "Turn off" action button on the notification.
- Preferring a tab that already shows the chat when electing the leader or handling a click.
- Shared chats. The recipient function and per-recipient watching check are the only preparation.

## Further Notes

- The comment asking whether anyone is already working on the issue has been posted. It still describes Web Push, so the PR description should explain the change of approach.
- Browsers may freeze or discard tabs that stay in the background for a long time, for example with Chrome's Memory Saver. A discarded leader tab misses events until it's reloaded; the bell row still appears.
- The feature only reaches users who also have `real-time-notifications` enabled.
