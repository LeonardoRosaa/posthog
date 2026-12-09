# 01: Undo or change a rating in the sandbox thread

Source: https://github.com/PostHog/posthog/issues/123096

**What to build:** In the sandbox PostHog AI thread, in both the Lemon and Quill skins, a user can undo or change the rating on an answer.
Both rating buttons stay visible after a rating.
Clicking the active rating removes it, and the answer goes back to unrated.
Clicking the other rating switches to it.
Any change away from "Bad answer" closes its feedback form, whether the form holds unsent text or shows the thank-you message.
Unsent text is thrown away, and text already sent stays sent.
Rating the answer as bad again opens an empty form.
Every change is recorded, so the feedback data shows each user's latest rating for each answer.

This ticket also adds the shared rule that decides the next rating: clicking the active rating gives no rating, and clicking any other rating gives that rating.
Ticket 02 reuses it for the legacy thread.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Both "Good answer" and "Bad answer" stay visible after the user rates an answer, in both skins
- [x] Clicking the active rating removes it, and the removal is also cleared from the ratings saved in the browser, so a reload shows the answer as unrated
- [x] Clicking the other rating switches to it
- [x] The active button keeps its filled icon, is marked as pressed for screen readers, and its tooltip and accessible name say clicking removes the rating. The wording goes through `/writing-user-facing-copy`
- [x] Removing or switching away from "Bad answer" closes the feedback form in any state. Unsent text is dropped, and text already sent is not retracted
- [x] Rating the answer as bad again opens an empty form
- [x] Each change sends the `$ai_metric` event with the `quality` metric right away, with no debounce. The value is `good`, `bad`, or `none` for a removal
- [x] Each rating event carries a `previous_rating` property (`good`, `bad` or `none`) and keeps all its current properties
- [x] Reports that filter on `good` or `bad` keep working unchanged
- [x] One Jest test renders the Lemon skin and clicks through it. It covers rating good, switching to bad (the form opens), removing (the form closes), and the event each click sends
- [ ] Before-and-after Storybook screenshots of the unrated, good, bad with the form open, and bad after sending states. Any story written only for this check stays out of the commit _(Not done here: the parent session runs the browser check after ticket 02.)_

## Resolution

Uncommitted on `feat/posthog-ai-undo-answer-rating`.

- `nextRating(current, clicked)` lives in `messageRatingsLogic.ts` and is exported from `api/logics`, so ticket 02 imports it from there.
- `useTurnRating` computes the next rating, saves it or calls `clearRating`, sends the event, clears the draft, and opens the form only when the new rating is bad.
- `captureTurnRating` takes a `TurnRatingValue` (`good`, `bad`, `none`) and a `previousRating`, sent as `previous_rating`.
- Both skins always render both buttons. The active one keeps its filled icon, sets `aria-pressed`, and its tooltip and accessible name read "Remove rating". `QuillFooterButton` gained an optional `pressed` prop for this.
- `TurnFeedbackActions.test.tsx` covers switching and removing with the events sent, dropping an unsent draft, and closing the thank-you message. Each case fails when the toggle rule or the form reset is broken.

