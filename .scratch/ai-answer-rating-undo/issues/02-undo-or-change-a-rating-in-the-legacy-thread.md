# 02: Undo or change a rating in the legacy thread

Source: https://github.com/PostHog/posthog/issues/123096

**What to build:** The legacy (LangGraph) PostHog AI thread gets the same undo and change behavior as the sandbox thread in ticket 01, in both the Lemon and Quill skins.
It uses the shared next-rating rule and the button wording that ticket 01 settled.
The legacy thread's rating events carry the same properties as the sandbox thread's, so one query covers both threads.

**Blocked by:** 01 (Undo or change a rating in the sandbox thread). It supplies the shared rule and the agreed button wording.

**Status:** done

- [x] Both rating buttons stay visible after a rating, in both skins
- [x] Clicking the active rating removes it, including from the ratings saved in the browser. Clicking the other rating switches to it
- [x] The active button looks, reads and is announced the same way as in the sandbox thread
- [x] The feedback form follows the same rules as ticket 01: any change away from "Bad answer" closes it, unsent text is dropped, and rating bad again opens an empty form
- [x] The rating is sent as a `$ai_metric` event through the general capture call instead of the trace-metric helper. That helper can't send extra properties
- [x] The event keeps the trace id, the `quality` metric name and the value (`good`, `bad` or `none`) it sends today, and adds `previous_rating`
- [x] Nothing happens when there is no trace id, which is how the legacy thread behaves today
- [x] One Jest test renders the Lemon skin and clicks through the same states as ticket 01, checking the event each click sends
- [ ] Before-and-after Storybook screenshots of the same states as ticket 01. Any story written only for this check stays out of the commit (left for the parent session's browser check)

## Resolution

Uncommitted on `feat/posthog-ai-undo-answer-rating`.

- `frontend/src/scenes/max/messages/useAnswerRating.ts`: uses `nextRating`. Saves or clears the rating, drops the unsent draft, and opens the form only on bad. It sends `$ai_metric` through `posthog.capture` with the same `$ai_trace_id`, `$ai_metric_name` and `$ai_metric_value` that `captureTraceMetric` sent, plus `previous_rating`. A missing trace id still does nothing.
- `SuccessActions.tsx` (Lemon) and `quill/QuillSuccessActions.tsx`: both buttons always shown (unless `hideRatingAndRetry`), active one labelled "Remove rating" with `aria-pressed`.
- `SuccessActions.test.tsx` (new, owner team-surfaces): runs over both skins. It covers switching and removing with the exact event payloads, and dropping a draft then reopening an empty form. Breaking `nextRating` or the draft reset turns it red.
