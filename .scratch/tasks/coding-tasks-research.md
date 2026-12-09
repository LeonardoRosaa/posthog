# How coding tasks work (PostHog Tasks)

Research notes from the code at commit `7bee3c85924`.
Paths are relative to this file. "Unverified" means I could not confirm the claim in code.

## Summary

- A **Task** is the unit of work (title, description = the agent's prompt, repository, integrations). A **TaskRun** is one execution of it. Task status is *derived* from its latest run by a post-save signal, not set directly.
- Every entry point (REST `POST tasks/` with `start_run`, `POST tasks/{id}/run/`, MCP `tasks-create-and-run` / `tasks-run-create`, PostHog AI `create_task` / `run_task`, Slack, workflows, signals) ends in `Task.create_run()` and then `enqueue_or_start_workflow()`. That call either starts the Temporal `process-task` workflow after commit or writes an outbox row (`TaskWorkflowDispatch`) for a dispatcher.
- `ProcessTaskWorkflow` loads context, marks the run `in_progress`, provisions a sandbox (Modal in production, Docker locally, plus a `hogland` backend), clones the repo with a GitHub token, starts the `agent-server` from the `@posthog/agent` npm package, then waits in an event loop. The loop is driven by signals (heartbeat, turn state, follow-ups, `complete_task`) and timers (inactivity, wall-clock cap, CI follow-up, sandbox TTL).
- The agent is an ACP server wrapping Claude (Agent SDK) or Codex. Its first prompt is `task.description`. A cloud system prompt (in `packages/agent`) tells it to commit with signed-commit tools and to open **draft** PRs.
- The agent reports PRs by PATCHing `output.pr_url`/`pr_urls`. A Celery reconciler checks each PR against GitHub and records it in `state.verified_pr_urls`. That list is copied into `Task.pr_urls`. A GitHub `pull_request` webhook consumer is a second path.
- A background run that ends normally has **no explicit "done" signal**. The agent only PATCHes a terminal status on error, or when it calls its `finish` tool. Otherwise the workflow exits on its inactivity timeout and marks the run `completed`.
- Several statements in `process_task/README.md` and `sandboxes-setup-guide.md` are stale: the inactivity timeout, the paths, the `tasks` flag check, the permission classes and the frontend files. Details are in [Doc vs code discrepancies](#doc-vs-code-discrepancies).
- **GitLab:** a task can target a GitLab project behind the `tasks-gitlab` flag, and the agent has GitLab prompts. Every backend run-start path still refuses it with "GitLab task runs are not available yet.", and the clone command hard-codes `github.com`.

## End-to-end flow

```mermaid
sequenceDiagram
    autonumber
    participant C as Client (Web / Desktop / MCP / PostHog AI)
    participant API as Django API (TaskViewSet / facade)
    participant DB as Postgres (Task, TaskRun)
    participant T as Temporal (process-task)
    participant SB as Sandbox (Modal / Docker)
    participant AG as agent-server (@posthog/agent)
    participant R as Redis stream / agent-proxy
    participant GH as GitHub

    C->>API: POST /tasks/ (start_run) or POST /tasks/{id}/run/
    API->>DB: Task.create_run() -> TaskRun QUEUED (state.mode, pending_dispatch, ...)
    API->>T: on commit: start_workflow("process-task", id=task-processing-{task}-{run}) or outbox row
    T->>DB: get_task_processing_context, update_task_run_status("in_progress")
    T->>SB: prepare_sandbox_for_repository (GitHub token, OAuth token, env vars), create_sandbox_for_repository
    T->>SB: clone_repository_in_sandbox (git clone https://x-access-token:...@github.com/...), checkout_branch_in_sandbox
    T->>AG: start_agent_server (/scripts/node_modules/.bin/agent-server --taskId --runId --mode ...), poll /health
    AG->>API: GET task (description = first prompt), PATCH run status=in_progress
    T->>AG: relay_sandbox_events: GET {sandbox}/events (SSE)
    AG-->>R: events (direct ingest to agent-proxy or Django), or SSE relayed into the Redis stream
    T-->>T: heartbeat / agent_state_changed / agent_turn_completed signals
    AG->>GH: git_signed_commit, gh pr create --draft
    AG->>API: PATCH run output.pr_url / pr_urls
    API->>GH: Celery reconcile_task_run_pull_request -> state.verified_pr_urls -> Task.pr_urls
    T->>GH: CI follow-up every 15 min idle: get_pr_context, send follow-up prompt (max 3)
    alt agent calls finish / errors, or user cancels
        AG->>API: PATCH status=completed|failed (or POST .../cancel/)
        API->>T: signal complete_task(status)
    else no activity
        T-->>T: inactivity timer fires -> status "completed" (timed_out_inactivity)
    end
    T->>SB: resume snapshot (interactive + Modal), read_sandbox_logs, cleanup_sandbox
    T->>DB: update_task_run_status(terminal) -> Task.status derived to idle
```

## 1. Data model

### Task ([models.py:426](../../products/tasks/backend/models.py:426))

- `Runtime`: `acp` (default) or `pi` ([models.py:427](../../products/tasks/backend/models.py:427), field at [698](../../products/tasks/backend/models.py:698)).
- `Status`: `queued | running | idle | done` ([431](../../products/tasks/backend/models.py:431)). `StatusReason` gives the cause, such as `turn_closed`, `user_stopped` or `unexpected_failure` ([437](../../products/tasks/backend/models.py:437)).
- `OriginProduct`: about 30 origins, including `user_created`, `slack`, `posthog_ai`, `signal_report`, `workflow` and `review_hog` ([450](../../products/tasks/backend/models.py:450)). `SERVER_ONLY_ORIGIN_PRODUCTS` are rejected from API callers, because some origins route to unbilled or internally funded gateway products ([508](../../products/tasks/backend/models.py:508)).
- Repository fields:
  - `github_integration` (team installation) and `github_user_integration` (personal link).
  - `repository_integration_id`: a non-GitHub connection id, today GitLab ([603](../../products/tasks/backend/models.py:603)).
  - `repository` (`org/repo`) and `repositories` ([612](../../products/tasks/backend/models.py:612)).
- Outputs mirrored from runs: `head_branch` and `pr_urls` ([647-648](../../products/tasks/backend/models.py:647)).
- Other fields: `description` (the agent's prompt), `json_schema` (structured output), `ci_prompt`, `state` (shared across runs) ([696](../../products/tasks/backend/models.py:696)), `internal`, `archived`.

**Task status is derived.** `TRANSITIONS` defines the allowed moves ([task_run_sync.py:23](../../products/tasks/backend/task_run_sync.py:23)). `derive_task_status` maps the latest run's status ([task_run_sync.py:67](../../products/tasks/backend/task_run_sync.py:67)):

| TaskRun status | Task status |
| --- | --- |
| `NOT_STARTED` | `queued`, or `idle` when scheduled |
| `QUEUED` | `queued` |
| `IN_PROGRESS` | `running` |
| `COMPLETED` | `idle` / `turn_closed` |
| `FAILED` | `idle` / `unexpected_failure` |
| `CANCELLED` | `idle` / `user_stopped` |

The sync runs from a `post_save` receiver on TaskRun ([task_run_sync.py:228](../../products/tasks/backend/task_run_sync.py:228)). `sync_task_status` writes a `TaskStatusChange` audit row ([task_run_sync.py:160](../../products/tasks/backend/task_run_sync.py:160), model at [models.py:3905](../../products/tasks/backend/models.py:3905)). `Task.pr_urls` is rebuilt from runs' `state.verified_pr_urls` ([task_run_sync.py:105](../../products/tasks/backend/task_run_sync.py:105)). `done` is reachable in `TRANSITIONS` but `derive_task_status` never returns it. Unverified: what writes `done`.

### TaskRun ([models.py:2680](../../products/tasks/backend/models.py:2680))

- `Status`: `not_started | queued | in_progress | completed | failed | cancelled` ([2681](../../products/tasks/backend/models.py:2681)). `Environment`: `local | cloud`.
- `output` JSON holds `pr_url`, `pr_urls`, `head_branch`, `final_message`, `pr_state` and `pr_merged` ([2737](../../products/tasks/backend/models.py:2737)).
- `state` JSON is the run's working memory ([2751](../../products/tasks/backend/models.py:2751)). Common keys:
  - set at creation: `mode` (`background`/`interactive`), `repositories`, `pr_base_branch`, `pending_dispatch`
  - sandbox: `sandbox_id`, `sandbox_url`
  - run settings: `runtime_adapter`, `model`, `reasoning_effort`, `pr_authorship_mode`, `run_source`
  - resume: `resume_from_run_id`, `snapshot_external_id`
  - results: `verified_pr_urls`, `workflow_id`, `stream_generation`
- `Task.create_run()` builds that state ([models.py:1081](../../products/tasks/backend/models.py:1081)):
  - It carries forward the sandbox template, config snapshot, resume summary and lineage.
  - It applies team/user AI defaults and the billing product.
  - It creates the row as `QUEUED`, or `NOT_STARTED` when scheduled ([1277](../../products/tasks/backend/models.py:1277)).
  - It emits `task_run_created` on commit.
- Terminal writes:
  - `mark_completed` / `mark_failed` take row locks through `_save_terminal_status`, publish a stream state event, capture analytics and send a push ([3600-3652](../../products/tasks/backend/models.py:3600)).
  - `is_terminal` is `{completed, failed, cancelled}` ([3891](../../products/tasks/backend/models.py:3891)).
  - TaskRuns cannot be deleted.
- `get_workflow_id` returns `task-processing-{task_id}-{run_id}`, unless a prefix is persisted in state ([3083](../../products/tasks/backend/models.py:3083)).
- `prepare_for_cloud_resume` requeues the same run with `same_run_resume` and `mode=interactive` ([2950](../../products/tasks/backend/models.py:2950)).
- Logs are JSONL in object storage at `tasks/logs/team_{t}/task_{id}/run_{run}.jsonl` ([3187](../../products/tasks/backend/models.py:3187)). `append_log` drops `agent_message_chunk` entries and tags new files with a 30-day TTL ([3291-3304](../../products/tasks/backend/models.py:3291)).

### Related models

- `TaskWorkflowDispatch`: the outbox for workflow starts and restarts. It moves `pending → claimed → accepted | dead` under a lease ([models.py:3943](../../products/tasks/backend/models.py:3943)).
- `SandboxSession`: a usage ledger with one row per provider sandbox ([4095](../../products/tasks/backend/models.py:4095)).
- `SandboxSnapshot`: cached repository filesystem images, keyed by integration and repos ([4277](../../products/tasks/backend/models.py:4277)).
- `SandboxEnvironment`:
  - network level `trusted | full | custom`. The default is `FULL`, with a NOTE that it should become `TRUSTED` once an egress proxy exists ([4385-4401](../../products/tasks/backend/models.py:4385)).
  - allowed domains, encrypted env vars, repository scope.
- `SandboxCustomImage` ([4515](../../products/tasks/backend/models.py:4515)), `TaskArtifact` ([3998](../../products/tasks/backend/models.py:3998)), `TaskSession` (Pi runtime sessions) ([2199](../../products/tasks/backend/models.py:2199)).

## 2. Entry points

### REST

- Both viewsets use `IsAuthenticated` and `APIScopePermission` with `scope_object = "task"` ([api.py:531](../../products/tasks/backend/presentation/views/api.py:531), [2097](../../products/tasks/backend/presentation/views/api.py:2097)).
- **`TaskViewSet.create`** handles `POST /api/projects/{id}/tasks/` ([api.py:860](../../products/tasks/backend/presentation/views/api.py:860)):
  - It supports idempotency replay, through the `options`/`source`/`idempotency_key` "public create" fields ([public_create.py:21](../../products/tasks/backend/public_create.py:21), [75](../../products/tasks/backend/public_create.py:75)).
  - With `start_run` it requires the `tasks-mcp-agent-run-start` flag (`_agent_run_enabled`), the Desktop code-access gate (`code_access_required_response`) and usage limits.
  - It then calls `tasks_facade.create_task_and_run` ([facade/api.py:8160](../../products/tasks/backend/facade/api.py:8160)). Otherwise it calls `create_task` ([8232](../../products/tasks/backend/facade/api.py:8232)).
  - A run failure comes back as `run_error` in a 201 response.
- **`TaskViewSet.run`** handles `POST .../tasks/{id}/run/` ([api.py:1605](../../products/tasks/backend/presentation/views/api.py:1605)). It applies sandbox-origin rules (nested-run and fan-out caps), visibility, the Pi flag, Desktop access and usage limits, then calls `tasks_facade.run_task` ([facade/api.py:10049](../../products/tasks/backend/facade/api.py:10049)). `run_task` then:
  - refuses GitLab tasks ([10093](../../products/tasks/backend/facade/api.py:10093));
  - validates `resume_from_run_id` and the base branch;
  - tries to **activate a matching prewarmed sandbox** instead of creating a run ([10247](../../products/tasks/backend/facade/api.py:10247));
  - builds `extra_state` (runtime/model, PR authorship, sandbox environment, custom image, artifacts, `pending_dispatch` [10633](../../products/tasks/backend/facade/api.py:10633));
  - calls `task.create_run(...)` ([10657](../../products/tasks/backend/facade/api.py:10657)) and `_trigger_task_processing_workflow` ([10725](../../products/tasks/backend/facade/api.py:10725), defined at [6897](../../products/tasks/backend/facade/api.py:6897)).
- **`TaskRunViewSet`** ([api.py:2087](../../products/tasks/backend/presentation/views/api.py:2087)):
  - `start` ([2420](../../products/tasks/backend/presentation/views/api.py:2420)) dispatches an existing `not_started`/`queued` run.
  - `cancel` ([2532](../../products/tasks/backend/presentation/views/api.py:2532)), `partial_update` ([2584](../../products/tasks/backend/presentation/views/api.py:2584)) and `set_output` ([2619](../../products/tasks/backend/presentation/views/api.py:2619)) change a run's status and output.
  - `command` ([3762](../../products/tasks/backend/presentation/views/api.py:3762)) proxies to the agent's `/command`. `stream` ([4460](../../products/tasks/backend/presentation/views/api.py:4460)) is SSE. `resume_in_cloud` ([4324](../../products/tasks/backend/presentation/views/api.py:4324)) requeues a run.
  - A sandbox agent calls these endpoints back with its OAuth token.
- **Warm runs:** `POST tasks/warm/` and `tasks/{id}/warm/` prewarm sandboxes ([api.py:1861](../../products/tasks/backend/presentation/views/api.py:1861), [1942](../../products/tasks/backend/presentation/views/api.py:1942)).

### Dispatch ([workflow_dispatch.py:502](../../products/tasks/backend/logic/services/workflow_dispatch.py:502))

`enqueue_or_start_workflow` has two modes:

- With `TASKS_WORKFLOW_DISPATCH_OUTBOX_ENABLED`, it inserts a `TaskWorkflowDispatch` row ([517](../../products/tasks/backend/logic/services/workflow_dispatch.py:517)). The `run_task_workflow_dispatcher` command claims and starts these rows ([run_task_workflow_dispatcher.py:124](../../products/tasks/backend/management/commands/run_task_workflow_dispatcher.py:124)).
- Otherwise it calls `execute_task_processing_workflow` from `execute_after_commit` ([551](../../products/tasks/backend/logic/services/workflow_dispatch.py:551)).

`execute_task_processing_workflow` ([client.py:366](../../products/tasks/backend/temporal/client.py:366)):

- stamps per-run rollout flags into state ([168](../../products/tasks/backend/temporal/client.py:168));
- calls `start_workflow("process-task", …)` on `settings.TASKS_TASK_QUEUE` with `ALLOW_DUPLICATE_FAILED_ONLY` and up to 3 workflow attempts ([234-256](../../products/tasks/backend/temporal/client.py:234));
- terminalizes the run when the start fails ([92](../../products/tasks/backend/temporal/client.py:92)).

The task queue is `tasks-task-queue`, or `development-task-queue` when `DEBUG` ([settings/temporal.py:293](../../posthog/settings/temporal.py:293), [391](../../posthog/settings/temporal.py:391)).

### Other creators

- **PostHog AI**:
  - `CreateTaskTool` (`create_task`) calls `Task.objects.create` directly, with origin `user_created` and the team's GitHub integration. It then runs `task.create_run()` and `enqueue_or_start_workflow` ([max_tools.py:63-104](../../products/tasks/backend/max_tools.py:63)).
  - `RunTaskTool` does the same for an existing task ([max_tools.py:145](../../products/tasks/backend/max_tools.py:145)).
  - These tools bypass `facade.create_task` validation and the Desktop gate. Unverified whether that is intentional.
- **MCP** ([tools.yaml](../../products/tasks/mcp/tools.yaml)):
  - `tasks-create` (flag `tasks`, no run) ([215](../../products/tasks/mcp/tools.yaml:215));
  - `tasks-create-and-run` (flag `tasks-mcp-agent-run-start`) ([257](../../products/tasks/mcp/tools.yaml:257));
  - `tasks-run-create` ([417](../../products/tasks/mcp/tools.yaml:417)).
  - All three map to the REST operations above.
  - Sandbox-token rules (no nesting, a fan-out cap of 10, rate limits) are documented in [task-run-api.md:6-15](../../docs/internal/task-run-api.md:6). The code side is `_sandbox_run_starter` and `_reserve_sandbox_agent_run` ([api.py:1725](../../products/tasks/backend/presentation/views/api.py:1725), [1749](../../products/tasks/backend/presentation/views/api.py:1749)). I did not trace the cap values.
- **Integration hooks**: `integration_hooks.py` only nulls FKs when an integration is deleted ([integration_hooks.py:13](../../products/tasks/backend/integration_hooks.py:13)). It does not create tasks.
- **Frontend**: the web UI is the `TaskTracker` scene at `/tasks` in `products/posthog_ai` ([posthog_ai/manifest.tsx:11-33](../../products/posthog_ai/manifest.tsx:11)). The composer is `EmbeddedTaskComposer` from `products/posthog_ai/frontend/api/runner` ([SpaceTaskComposer.tsx:2](../../products/tasks/frontend/spaces/SpaceTaskComposer.tsx:2)). `products/tasks/frontend` has the Spaces scenes. PostHog Desktop (`products/desktop`) is the main client. I did not trace the frontend calls.

## 3. Orchestration (`process-task`)

`ProcessTaskWorkflow` ([workflow.py:374](../../products/tasks/backend/temporal/process_task/workflow.py:374)). Input: `run_id`, `create_pr`, `posthog_mcp_scopes`, `prewarmed`, `initial_message`, `resumed_sandbox` ([256](../../products/tasks/backend/temporal/process_task/workflow.py:256)).

1. **Context:** `get_task_processing_context` (2 min, 3 attempts) ([1936](../../products/tasks/backend/temporal/process_task/workflow.py:1936), activity at [get_task_processing_context.py:927](../../products/tasks/backend/temporal/process_task/activities/get_task_processing_context.py:927)).
   - It fails on a stale ownership version, a missing `created_by`, a missing Slack actor or an inaccessible sandbox environment ([951-1000](../../products/tasks/backend/temporal/process_task/activities/get_task_processing_context.py:951)).
   - It resolves flags, the sandbox backend, the network policy and the model access.
   - A `local`-environment run is refused without changes ([workflow.py:1172](../../products/tasks/backend/temporal/process_task/workflow.py:1172)).
2. **`_provision_and_start_agent`** ([1682](../../products/tasks/backend/temporal/process_task/workflow.py:1682)):
   - `update_task_run_status("in_progress")` ([1687](../../products/tasks/backend/temporal/process_task/workflow.py:1687)), `task_run_started` analytics, optional Slack update.
   - `_get_sandbox_for_repository` ([1952](../../products/tasks/backend/temporal/process_task/workflow.py:1952)):
     - `prepare_sandbox_for_repository` (5 min, 3 attempts);
     - `create_sandbox_for_repository`;
     - for a resume snapshot, `inject_fresh_tokens_on_resume`, falling back to a fresh sandbox and invalidating the snapshot on a dead-sandbox error;
     - parallel `clone_repository_in_sandbox` per repo, 5 min each, attempts = retry delays + 1 ([2088-2105](../../products/tasks/backend/temporal/process_task/workflow.py:2088)). A failed non-primary clone continues without that repo; the primary clone fails the run behind patch `tasks-fail-run-on-primary-clone-failure` ([152](../../products/tasks/backend/temporal/process_task/workflow.py:152));
     - `checkout_branch_in_sandbox` for a single repo with a branch, skipped on resume ([2183](../../products/tasks/backend/temporal/process_task/workflow.py:2183));
     - optional `materialize_context_layer_in_sandbox`.
     - With the "overlap" boot, the agent is launched before the clone and waits on a repo-ready file.
   - `_run_wizard_if_configured` runs only for wizard and onboarding runs ([1726](../../products/tasks/backend/temporal/process_task/workflow.py:1726)).
   - `start_agent_server`, or `await_agent_server_ready` on the overlap path ([1733](../../products/tasks/backend/temporal/process_task/workflow.py:1733)), then `sandbox_started` analytics.
3. **Background loops:**
   - the `relay_sandbox_events` activity ([1201](../../products/tasks/backend/temporal/process_task/workflow.py:1201));
   - permission-response delivery ([1209](../../products/tasks/backend/temporal/process_task/workflow.py:1209));
   - GitHub credential refresh ([1212](../../products/tasks/backend/temporal/process_task/workflow.py:1212));
   - the optional dev-stack preview.
4. **First message:** `input.initial_message` is queued as a follow-up ([1221](../../products/tasks/backend/temporal/process_task/workflow.py:1221)). For a non-interactive run, `forward_pending_user_message` runs instead. Otherwise the agent starts from `task.description` on boot.
5. **Main loop** `while not self._task_completed` ([1231](../../products/tasks/backend/temporal/process_task/workflow.py:1231)):
   - If history is large, it calls `continue_as_new` and keeps the sandbox ([1255](../../products/tasks/backend/temporal/process_task/workflow.py:1255); threshold `TASKS_CONTINUE_AS_NEW_HISTORY_THRESHOLD`=4000, [settings/temporal.py:196](../../posthog/settings/temporal.py:196)).
   - `_wait_for_event` races several waits ([783](../../products/tasks/backend/temporal/process_task/workflow.py:783)):
     - an external signal;
     - the inactivity timer;
     - the wall-clock cap;
     - the sandbox TTL lead;
     - the CI follow-up timer;
     - the self-driving quota recheck.
   - Events and what they do:
     - `TIMEOUT_REACHED` / `MAX_DURATION_REACHED` leave the loop ([1258](../../products/tasks/backend/temporal/process_task/workflow.py:1258)).
     - `CI_FOLLOW_UP` calls `_should_run_ci_follow_up`. Through `get_pr_context` or the babysit snapshot, it compares the PR fingerprint and unresolved threads. On `FIRE`, `_dispatch_ci_follow_up` sends `DEFAULT_CI_MESSAGE`, or the task's `ci_prompt`, as a follow-up ([879](../../products/tasks/backend/temporal/process_task/workflow.py:879), [1110](../../products/tasks/backend/temporal/process_task/workflow.py:1110), [constants.py:189](../../products/tasks/backend/temporal/constants.py:189)). The babysit path can call `mark_pr_ready` ([1072](../../products/tasks/backend/temporal/process_task/workflow.py:1072)); behavior is documented in [task-pr-review-handover.md](../../docs/internal/task-pr-review-handover.md).
     - `SANDBOX_TTL_APPROACHING` rotates to a fresh sandbox or takes a resume snapshot ([1306](../../products/tasks/backend/temporal/process_task/workflow.py:1306)).
     - `QUOTA_RECHECK` can cancel self-driving runs ([1392](../../products/tasks/backend/temporal/process_task/workflow.py:1392)).
     - `SANDBOX_GONE` ([1423](../../products/tasks/backend/temporal/process_task/workflow.py:1423)).
     - `SIGNAL_RECEIVED` dispatches the next follow-up or resets timers ([1425](../../products/tasks/backend/temporal/process_task/workflow.py:1425)).
6. **Terminal status** ([1482-1498](../../products/tasks/backend/temporal/process_task/workflow.py:1482)):
   - A `complete_task` signal uses its status.
   - The wall-clock cap gives `completed` only for a signal-report run that delivered a PR, else `failed`.
   - A lost agent fails a `workflow`-origin run.
   - Any other inactivity exit is **`completed`**, except an onboarding run that delivered nothing, which is `failed`.
   - `update_task_run_status` refuses to restart a terminal run and never overwrites a terminal status ([update_task_run_status.py:91-104](../../products/tasks/backend/temporal/process_task/activities/update_task_run_status.py:91)). It also refreshes cost and records token usage.
7. **Exceptions:** `CancelledError` gives `cancelled`; any other exception gives `failed` with the activity cause's message and `error_type` ([1513](../../products/tasks/backend/temporal/process_task/workflow.py:1513), [1561](../../products/tasks/backend/temporal/process_task/workflow.py:1561)).
8. **`finally`** ([1615](../../products/tasks/backend/temporal/process_task/workflow.py:1615)): for an interactive Modal run, take a resume snapshot ([1644](../../products/tasks/backend/temporal/process_task/workflow.py:1644)); then `read_sandbox_logs`, `cleanup_sandbox` (with stream completion) ([1648](../../products/tasks/backend/temporal/process_task/workflow.py:1648)), and signals spend settlement.

**Signals** on the workflow ([3411-3560](../../products/tasks/backend/temporal/process_task/workflow.py:3411)):

- `complete_task(status, error)`;
- `heartbeat(agent_active)`, which resets `_last_active_time`;
- `client_activity`;
- `agent_state_changed`, `agent_turn_completed`;
- `send_followup_message`, `send_steer_message`, `send_permission_response`;
- Slack relay signals.

**Timers** ([temporal/constants.py:21-116](../../products/tasks/backend/temporal/constants.py:21)):

- Inactivity: 30 min by default, 60 min for `user_created`, a per-task override clamped to 2 h, a profile's `idle_minutes`, or the PostHog AI value ([resolve_inactivity_timeout, 50](../../products/tasks/backend/temporal/constants.py:50)).
  - When a CI follow-up is scheduled, the floor is `CI_FOLLOW_UP_DELAY`+1 min = 16 min.
  - An in-flight turn has a 10 min floor.
  - An unused prewarm idles out after 10 min (`WARM_IDLE_TIMEOUT`).
- CI follow-up: 15 min, at most 3 rounds.
- Wall-clock cap `TASKS_MAX_RUN_DURATION_SECONDS`: 3 h by default ([settings/temporal.py:211](../../posthog/settings/temporal.py:211)). Interactive runs are exempt.

Other registered workflows include `create-snapshot-for-repository`, `build-sandbox-image`, `bake-dev-stack-image`, the Slack relay and gateway usage ([temporal/__init__.py](../../products/tasks/backend/temporal/__init__.py)). `execute-sandbox` and `task-management` exist but are not in `WORKFLOWS`, which matches the setup guide's note.

## 4. Sandbox

### Provider selection ([sandbox.py:1058](../../products/tasks/backend/logic/services/sandbox.py:1058))

`SANDBOX_PROVIDER` selects the provider:

- `docker` → `DockerSandbox`, which needs `DEBUG` or `TEST`;
- `MODAL_DOCKER`, `MODAL_EVALS` → dev-only Modal variants;
- `hogland` → dev only;
- default → `ModalSandbox`.

In production, `hogland` is chosen per run by the `tasks-hogland-sandbox` flag through `get_sandbox_class_for_run_backend` ([1102](../../products/tasks/backend/logic/services/sandbox.py:1102)).

| | Docker | Modal |
| --- | --- | --- |
| Agent port | 47821 ([docker_sandbox.py:90](../../products/tasks/backend/logic/services/docker_sandbox.py:90)) | 8080 ([agent_server_launcher.py:71](../../products/tasks/backend/logic/services/agent_server_launcher.py:71)) |
| Image | built from `Dockerfile.sandbox-base`, or `-local` with `LOCAL_POSTHOG_CODE_MONOREPO_ROOT` ([docker_sandbox.py:261](../../products/tasks/backend/logic/services/docker_sandbox.py:261), [1338](../../products/tasks/backend/logic/services/docker_sandbox.py:1338)) | `ghcr.io/posthog/posthog-sandbox-base` and variants ([modal_sandbox.py:132](../../products/tasks/backend/logic/services/modal_sandbox.py:132)) |
| API URL | `localhost`→`host.docker.internal`, `:8010`→`:8000` ([docker_sandbox.py:504](../../products/tasks/backend/logic/services/docker_sandbox.py:504)), `--add-host host-gateway` ([588](../../products/tasks/backend/logic/services/docker_sandbox.py:588)) | `SANDBOX_API_URL` or `SITE_URL` (`get_sandbox_api_url`, [utils.py:542](../../products/tasks/backend/temporal/process_task/utils.py:542)) |

- Sandbox name is `task-sandbox-{task_id}` ([utils.py:1639](../../products/tasks/backend/temporal/process_task/utils.py:1639)).
- Sandbox TTL is 6 h, or 15 min in tests ([sandbox_config.py:6](../../products/tasks/backend/logic/services/sandbox_config.py:6)).
- The image pins `@posthog/agent` `AGENT_VERSION=2.4.321`, installed from a checksummed release tarball or npm ([Dockerfile.sandbox-base:265-279](../../products/tasks/backend/sandbox/images/Dockerfile.sandbox-base:265)).
- `git-guard.sh` blocks `git commit` and `git push` in the sandbox ([git-guard.sh:4](../../products/tasks/backend/sandbox/images/git-guard.sh:4)).

### Clone and credentials

`prepare_sandbox_for_repository` ([provision_sandbox.py:713](../../products/tasks/backend/temporal/process_task/activities/provision_sandbox.py:713)) performs these steps:

1. **Snapshot lookup:** it looks up a `SandboxSnapshot` for the repos.
2. **GitHub token** (`_resolve_sandbox_github_token`, [427](../../products/tasks/backend/temporal/process_task/activities/provision_sandbox.py:427)):
   - A run with `github_read_access` gets a read-only token.
   - Otherwise it calls `get_sandbox_github_token` ([utils.py:1443](../../products/tasks/backend/temporal/process_task/utils.py:1443)) and `_resolve_sandbox_github_token` ([utils.py:1493](../../products/tasks/backend/temporal/process_task/utils.py:1493)). The order depends on `PrAuthorshipMode` ([utils.py:110](../../products/tasks/backend/temporal/process_task/utils.py:110)).
   - **USER:** a caller-supplied cached token, then the acting user's `UserIntegration` (refreshed on demand), then the team installation token.
   - **BOT:** the team installation token, then the personal integration.
   - Tokens are scoped to the run's repositories.
   - User-authorable origins are `user_created`, `slack` and `posthog_ai` ([utils.py:134](../../products/tasks/backend/temporal/process_task/utils.py:134)).
3. **PostHog OAuth token:** it mints one with `create_oauth_access_token_for_run` ([temporal/oauth.py:273](../../products/tasks/backend/temporal/oauth.py:273)), valid for 6 h ([posthog/temporal/oauth.py:347](../../posthog/temporal/oauth.py:347)). Scopes come from `dispatched_run_scopes` ([temporal/oauth.py:164](../../products/tasks/backend/temporal/oauth.py:164)).
4. **Environment:** it builds the sandbox env with `_build_environment_variables` ([564](../../products/tasks/backend/temporal/process_task/activities/provision_sandbox.py:564)).

That env contains:

- `POSTHOG_PERSONAL_API_KEY` (the OAuth token), `POSTHOG_API_URL`, `POSTHOG_PROJECT_ID`, `POSTHOG_TASK_ID`, **`POSTHOG_TASK_RUN_ID`**, `JWT_PUBLIC_KEY`;
- filtered user env vars from the `SandboxEnvironment`;
- `GITHUB_TOKEN` / `GH_TOKEN`;
- `LLM_GATEWAY_URL` (from `SANDBOX_LLM_GATEWAY_URL`) and gateway env vars;
- MCP and skills vars, OTEL vars, the network-restricted marker and the git identity;
- `POSTHOG_RESUME_RUN_ID`, `POSTHOG_WIZARD_API_KEY` and context-layer vars when they apply.

The clone itself:

- `SandboxBase.clone_repository` runs `git clone --single-branch [--depth 1] https://x-access-token:{token}@github.com/{org}/{repo}.git` into `{working_dir}/repos/{org}/{repo}` ([sandbox.py:596-626](../../products/tasks/backend/logic/services/sandbox.py:596)).
- The host is **always github.com**.
- The token is redacted from logs (`GITHUB_CLONE_TOKEN_PATTERN`, [337](../../products/tasks/backend/logic/services/sandbox.py:337)).
- Clone retries are described in [sandboxes-setup-guide.md:120](../../docs/internal/sandboxes-setup-guide.md:120). Their code is `clone_repository_in_sandbox` ([provision_sandbox.py:1173](../../products/tasks/backend/temporal/process_task/activities/provision_sandbox.py:1173)).

**GitLab** is gated at task creation by `tasks-gitlab` and by `gitlab_repository_error`: gitlab.com only, exactly one shared project, token scopes checked ([serializers.py:1200](../../products/tasks/backend/presentation/serializers.py:1200), [gitlab_repository_access.py:15](../../products/tasks/backend/gitlab_repository_access.py:15)). Run start is refused in `run_task`, `bootstrap_task_run` and `start` ([facade/api.py:6727](../../products/tasks/backend/facade/api.py:6727), [7099](../../products/tasks/backend/facade/api.py:7099), [10093](../../products/tasks/backend/facade/api.py:10093)).

## 5. The agent

### Launch

`start_agent_server` ([start_agent_server.py:831](../../products/tasks/backend/temporal/process_task/activities/start_agent_server.py:831)) calls `_prepare_launch` ([466](../../products/tasks/backend/temporal/process_task/activities/start_agent_server.py:466)). `_prepare_launch`:

- mints a scoped OAuth token for MCP;
- creates the event-ingest run JWT;
- resolves the PostHog MCP config plus user, imported and relayed MCP servers;
- applies agentsh network-policy domains;
- looks up a protected base branch.

The launcher command ([agent_server_launcher.py:392-427](../../products/tasks/backend/logic/services/agent_server_launcher.py:392)) is:

```text
env … POSTHOG_CODE_RUNTIME_ADAPTER=… POSTHOG_CODE_MODEL=… POSTHOG_TASK_RUN_EVENT_INGEST_TOKEN=… \
  ./node_modules/.bin/agent-server --port {port} --repositoryPath … --taskId … --runId … --mode … \
  --createPr … [--autoPublish] [--baseBranch] [--mcpServers JSON] [--allowedDomains] …  > /tmp/agent-server.log
```

- It runs from `/scripts`. The env prefix comes from `build_agent_runtime_env_prefix` ([sandbox.py:362](../../products/tasks/backend/logic/services/sandbox.py:362)).
- The activity then polls `/health`.

### Runtime

- `@posthog/agent` lives at `packages/agent/packages/agent`. Its bin is `agent-server` ([package.json:141](../../packages/agent/packages/agent/package.json:141)).
- `AgentServer` is a Hono server that exposes `GET /events` (SSE) and `POST /command` (JSON-RPC) around an ACP connection to a Claude adapter (Agent SDK) or a Codex subprocess ([README.md](../../packages/agent/packages/agent/README.md)).
- `Task.runtime=pi` uses a separate `pi-agent-server`.
- `products/tasks/scripts/runAgent.mjs` exists, but nothing in the backend references it.

### Prompting

- **First prompt:** the pending user message, the run's prompt override, or `task.description` ([agent-server.ts:3228](../../packages/agent/packages/agent/src/server/agent-server.ts:3228)).
- **System prompt:** appended by `CloudTaskPrompt.buildCloudSystemPrompt` ([harness …/task-system-prompt/cloud.ts:200](../../packages/agent/packages/harness/src/extensions/task-system-prompt/cloud.ts:200)). It covers:
  - signed commits through `git_signed_commit`/`merge`/`rewrite`, because `git commit`/`push` are blocked ([224](../../packages/agent/packages/harness/src/extensions/task-system-prompt/cloud.ts:224));
  - `posthog/` branch prefixes;
  - **draft** PRs with the repo's PR template ([412-418](../../packages/agent/packages/harness/src/extensions/task-system-prompt/cloud.ts:412), [496](../../packages/agent/packages/harness/src/extensions/task-system-prompt/cloud.ts:496));
  - public-repo safety;
  - a GitLab variant.
- **Backend prompts:** `prompts.py` only holds the wizard PR prompt and the shell-efficiency text ([prompts.py:23](../../products/tasks/backend/prompts.py:23), [310](../../products/tasks/backend/prompts.py:310)). The CI follow-up prompt is in `temporal/constants.py:189`.
- **Models:** `model_catalog.py` is the single source for adapters, models and efforts. Defaults: `claude` → `claude-sonnet-5-5`, `codex` → `gpt-6.1-sol` ([model_catalog.py:301](../../products/tasks/backend/model_catalog.py:301)). Adapters are `claude` and `codex` ([utils.py:144](../../products/tasks/backend/temporal/process_task/utils.py:144)).
- **Run options:** `run_options.py` maps public `TaskRunOptions` onto run settings and state keys ([run_options.py:26-66](../../products/tasks/backend/run_options.py:26)).
- **Model traffic:** goes through the LLM gateway via `LLM_GATEWAY_URL` and gateway env vars. I did not trace gateway routing.

### Reporting back

- **Status:**
  - The agent PATCHes `status=in_progress` after starting the session ([agent-server.ts:2726](../../packages/agent/packages/agent/src/server/agent-server.ts:2726)).
  - It PATCHes `failed` on fatal errors ([1295](../../packages/agent/packages/agent/src/server/agent-server.ts:1295)).
  - It PATCHes only for `error` stop reasons ([4971](../../packages/agent/packages/agent/src/server/agent-server.ts:4971)).
  - The `finish` tool PATCHes `completed`/`failed` ([finish.ts:47-125](../../packages/agent/packages/harness/src/extensions/local-tools/tools/finish.ts:47)).
  - The PATCH lands in `facade.update_task_run` ([facade/api.py:3787](../../products/tasks/backend/facade/api.py:3787)). On a terminal transition it calls `signal_workflow_completion` → `complete_task` ([3998](../../products/tasks/backend/facade/api.py:3998), [3579](../../products/tasks/backend/facade/api.py:3579)).
- **Events, two legs:**
  1. *Direct ingest*, the default except for Slack runs ([get_task_processing_context.py:620](../../products/tasks/backend/temporal/process_task/activities/get_task_processing_context.py:620)). The agent POSTs NDJSON to `TASKS_AGENT_PROXY_INGEST_URL/v1/runs/{run}/ingest`, or to Django `…/runs/{run}/event_stream/` ([event-stream-sender.ts:133-142](../../packages/agent/packages/agent/src/server/event-stream-sender.ts:133), Django handler [asgi.py:181](../../posthog/asgi.py:181)). The standalone agent-proxy writes to the same Redis streams and calls Django's `agent_proxy_callback` for side effects: `heartbeat`, `awaiting_input`, `permission_requested`, `turn_failed`, `budget_steer`, `process_killed` ([agent_proxy_callback.py:135-170](../../products/tasks/backend/agent_proxy_callback.py:135), route at [urls.py:239](../../posthog/urls.py:239), [agent-proxy README](../../services/agent-proxy/README.md)).
  2. *Relay*: the `relay_sandbox_events` activity always runs. It reads the sandbox `GET /events` SSE ([relay_sandbox_events.py:220](../../products/tasks/backend/temporal/process_task/activities/relay_sandbox_events.py:220)) and writes the Redis stream `task-run-stream:{run}` ([redis_stream.py:38](../../products/tasks/backend/logic/stream/redis_stream.py:38)). It sends signals: `heartbeat` every 30 s while work is in flight ([81](../../products/tasks/backend/temporal/process_task/activities/relay_sandbox_events.py:81), [672](../../products/tasks/backend/temporal/process_task/activities/relay_sandbox_events.py:672)), and `agent_state_changed(False)` / `agent_turn_completed` on turn end ([566](../../products/tasks/backend/temporal/process_task/activities/relay_sandbox_events.py:566)). It persists the final message, dispatches turn-completed pushes for interactive runs, and brokers permission requests.
- **Awaiting input:** `dispatch_awaiting_input` handles interactive runs only. It dedupes per run and request id for 24 h and shares a cooldown ([awaiting_input.py:14](../../products/tasks/backend/awaiting_input.py:14)). It sends a mobile push through `push_dispatcher` ([push_dispatcher.py:99](../../products/tasks/backend/push_dispatcher.py:99)).
- **Follow-ups / CI nudges:** delivered as `user_message` over the agent's `POST /command` ([agent_command.py:282](../../products/tasks/backend/logic/services/agent_command.py:282), [396](../../products/tasks/backend/logic/services/agent_command.py:396)).
- **Durable log:** the agent calls `append_log` ([posthog-api.ts:394](../../packages/agent/packages/agent/src/posthog-api.ts:394)). At teardown, `read_sandbox_logs` also runs.

## 6. Outputs

### PRs

1. The agent finds GitHub PR or GitLab MR URLs in tool output ([pr-url-detector.ts:1](../../packages/agent/packages/agent/src/pr-url-detector.ts:1)).
2. It checks ownership: the PR was created in the last 5 min by this login, or its head branch belongs to the run.
3. It PATCHes `output` with `pr_url`/`pr_urls` ([agent-server.ts:5500](../../packages/agent/packages/agent/src/server/agent-server.ts:5500)). It syncs the current branch into `branch` and `output.head_branch` ([4890](../../packages/agent/packages/agent/src/server/agent-server.ts:4890)).
4. `merge_pr_output` / `read_pr_urls` keep a primary URL and a deduplicated list ([pr_urls.py:21](../../products/tasks/backend/pr_urls.py:21), [55](../../products/tasks/backend/pr_urls.py:55)).
5. Each new URL schedules a Celery `reconcile_task_run_pull_request` ([pr_reconciliation.py:70](../../products/tasks/backend/logic/services/pr_reconciliation.py:70)). It fetches the PR through the task's GitHub integration and checks that the head repo and branch match the run (`find_task_run`). It then appends the URL to `state.verified_pr_urls` and writes `pr_state`/`pr_merged` ([211](../../products/tasks/backend/logic/services/pr_reconciliation.py:211)).
6. `sync_task_pr_urls` copies the result into `Task.pr_urls`.
7. **Webhooks:** the `tasks_pr_backstop` consumer for `pull_request` ([webhook_consumers.py:24](../../products/tasks/backend/webhook_consumers.py:24)) runs `handle_pull_request_event` ([webhooks.py:284](../../products/tasks/backend/webhooks.py:284)). It matches by URL, branch and repo, records URL and state, records merges, cancels or completes wizard runs on close or merge, and sends PR-outcome pushes and Slack notices.
8. Draft → ready is optional, behind `tasks-pr-auto-ready` ([mark_pr_ready.py:36](../../products/tasks/backend/temporal/process_task/activities/mark_pr_ready.py:36)).

### Finish

There are five ways a run finishes:

- **Explicit:** a terminal PATCH, `set_output` for structured-output tasks ([facade/api.py:4057-4080](../../products/tasks/backend/facade/api.py:4057)), or `cancel`.
- **Cancel:** `cancel_task_run` interrupts the turn and signals `complete_task("cancelled")`. If no workflow is running, it cleans up directly and finalizes ([cancellation.py:103](../../products/tasks/backend/facade/cancellation.py:103), [198-226](../../products/tasks/backend/facade/cancellation.py:198)).
- **Implicit:** inactivity, which gives `completed` (section 3, step 6).
- **Errors:** the activity exception becomes `failed`.
- **Pi:** a Pi turn error becomes `complete_task("failed")` ([relay_sandbox_events.py:577](../../products/tasks/backend/temporal/process_task/activities/relay_sandbox_events.py:577)).

### Error telemetry

- `ProcessTaskError` subclasses `ApplicationError`. It captures the cause to error tracking unless `capture=False`, and sets `type` so retry policies can match it ([exceptions.py:26-55](../../products/tasks/backend/exceptions.py:26)).
- `ProcessTaskFatalError` is non-retryable. `ProcessTaskTransientError` is retryable.
- User-actionable errors such as `CredentialUnavailableError` and `RepositoryAccessError` also subclass `NonReportableError` ([exceptions.py:294](../../products/tasks/backend/exceptions.py:294), [317](../../products/tasks/backend/exceptions.py:317); [posthog/temporal/common/errors.py:10](../../posthog/temporal/common/errors.py:10)).
- `truncate_error_message` keeps the last 500 chars ([error_telemetry.py:6](../../products/tasks/backend/error_telemetry.py:6)).
- `task_run_failed` is captured once: by the PATCH or by the status activity.
- Startup failures are recorded in `state.startup_failure`, per [task-run-api.md:29-40](../../docs/internal/task-run-api.md:29). Code: `_record_agent_startup_failure` in `start_agent_server.py`. I did not trace it field by field.
- Events are listed in [INSTRUMENTATION.md](../../products/tasks/docs/INSTRUMENTATION.md).

## 7. Local development

Per [sandboxes-setup-guide.md](../../docs/internal/sandboxes-setup-guide.md) and the [debugging skill](../../.agents/skills/debugging-local-task-agent-runs/SKILL.md), with the code checked:

1. Create a personal GitHub App. `python manage.py create_github_app` automates it. Put the `GITHUB_APP_*` values in `.env` (guide lines 3-75).
2. Run `python manage.py setup_background_agents`. It writes the JWT keys, creates the Array OAuth app, creates the `tasks` flag for every team and builds the skills bundle ([setup_background_agents.py:40-160](../../products/tasks/backend/management/commands/setup_background_agents.py:40)).
3. Set `SANDBOX_PROVIDER=docker` with `DEBUG=1`. Leave `SANDBOX_API_URL` unset, because the Docker rewrite handles it. Set `SANDBOX_LLM_GATEWAY_URL=http://host.docker.internal:3308` and `SANDBOX_MCP_URL`. Enable the `ai_features` intent so the llm-gateway runs, and set `LLM_GATEWAY_ANTHROPIC_API_KEY` (skill lines 15-36). Settings are at [settings/temporal.py:92-150](../../posthog/settings/temporal.py:92).
4. Run `hogli start`. The temporal-django-worker polls `development-task-queue`.
5. Create a task at `/tasks` (the `TaskTracker` scene) or in PostHog Desktop, then run it.
6. **Debug:**
   - `docker ps | grep task-sandbox-<task>`
   - `docker exec <cid> tail -f /tmp/agent-server.log` (path confirmed at [agent_server_launcher.py:426](../../products/tasks/backend/logic/services/agent_server_launcher.py:426))
   - Temporal UI at `localhost:8081`, workflow `task-processing-<task>-<run>`
   - durable log `tasks/logs/team_*/task_*/run_*.jsonl` ([settings/object_storage.py:38](../../posthog/settings/object_storage.py:38))
7. **Optional:**
   - Modal locally: `MODAL_TOKEN_*` plus an ngrok `SANDBOX_API_URL`.
   - Local agent changes: `LOCAL_POSTHOG_CODE_MONOREPO_ROOT=./packages/agent`.
   - Fast shutdown for testing: `TASKS_INACTIVITY_TIMEOUT_SECONDS`.
8. Inside a cloud task on the dev-stack VM: run `bootstrap-dev-stack`, then `hogli start -y -d` and `hogli wait`, then poll `/tmp/posthog-preview/status.json` ([cloud-task-sandbox.md](../../docs/internal/cloud-task-sandbox.md)).

## Doc vs code discrepancies

These are cases where the docs and the code disagree. The code was trusted in each case.

| Doc claim | Code |
| --- | --- |
| "2-hour inactivity timeout" ([process_task/README.md:32](../../products/tasks/backend/temporal/process_task/README.md:32), 66, 117) | 30 min by default, 60 min for user-created runs, 2 h only as the per-task clamp ([constants.py:21-84](../../products/tasks/backend/temporal/constants.py:21)). The setup guide's "30 minutes" is closer, but it misses the user-origin, CI and in-flight floors. |
| Steps `get_sandbox_for_repository` and `start_agent_server` are activities | `_get_sandbox_for_repository` is a workflow method made of 4+ activities (prepare, create, clone, checkout). |
| `client.py` checks the `tasks` flag before starting | No such check in [client.py:366-466](../../products/tasks/backend/temporal/client.py:366). The `tasks` flag gates MCP tools ([tools.yaml:241](../../products/tasks/mcp/tools.yaml:241)) and possibly the UI. Unverified where it blocks workflow execution, as the setup guide's troubleshooting row claims. |
| "`PostHogFeatureFlagPermission` + `APIScopePermission` on all endpoints" | `IsAuthenticated, APIScopePermission` ([api.py:531](../../products/tasks/backend/presentation/views/api.py:531)) |
| `backend/services/*.py` paths | Actual paths are `backend/logic/services/*.py` |
| `npx agent-server`; `scripts/runAgent.mjs` is the entrypoint | `/scripts/node_modules/.bin/agent-server`, and `runAgent.mjs` is unreferenced |
| Frontend `TaskDetailPage.tsx` / `TaskSessionView.tsx` | Not present. The UI is `products/posthog_ai/.../TaskTracker`. |
| `POSTHOG_TASK_RUN_ID` is described in `cloud-task-sandbox.md` as part of the dev-stack VM env | It is set for every cloud sandbox ([provision_sandbox.py:572](../../products/tasks/backend/temporal/process_task/activities/provision_sandbox.py:572)) |
| README env table (5 vars) | It omits `POSTHOG_TASK_ID`, `POSTHOG_TASK_RUN_ID`, `GH_TOKEN`, `LLM_GATEWAY_URL` and others |
| "Agent server calls PATCH with terminal status" (README step 8) | Only on error or through the `finish` tool. A normal background run ends on the inactivity timer. |

## Open questions

- What writes `Task.status = done`? `derive_task_status` never produces it. A manual or close action is likely. Unverified.
- Is the `tasks` flag enforced anywhere server-side for REST or workflow start, or is it UI and MCP only?
- Why do `CreateTaskTool` and `RunTaskTool` (PostHog AI) create tasks directly instead of going through `facade.create_task` / `run_task`, which hold the Desktop gate, usage limits and GitLab refusal?
- Which surfaces set `TASKS_WORKFLOW_DISPATCH_OUTBOX_ENABLED` in production, and how does the dispatcher run? Its deployment is not in the repo.
- How is `hogland` selected and what does it provide ([hogland_sandbox.py](../../products/tasks/backend/logic/services/hogland_sandbox.py))? Not traced.
- Under direct event ingest, which leg is authoritative for heartbeats: the relay activity or the agent-proxy callback? Both send `heartbeat`. The dedupe relies on the 60 s cache key in `heartbeat_workflow` ([models.py:3103](../../products/tasks/backend/models.py:3103)).
- What remains before GitLab runs are enabled? The clone URL is hard-coded and the run-start refusals are in place. The agent side already has GitLab prompts and MR detection.
- I did not verify the exact sandbox-run fan-out and rate-limit values in [task-run-api.md](../../docs/internal/task-run-api.md).
