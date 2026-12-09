# PostHog AI sandbox runtime ("PostHog AI 2.0") deep dive

Research notes from the code at commit `7bee3c85924`. Paths are repo-relative with line numbers.
"(inferred)" marks a claim I reasoned to but did not read directly.
Companion notes: `.scratch/ai-agent-chat/ai-agent-chat-research.md` (whole chat, both runtimes) and `.scratch/tasks/coding-tasks-research.md` (the `products/tasks` machinery this runtime sits on).

## Summary

- The sandbox runtime does not run an agent inside Django. Every chat turn is a `products/tasks` **TaskRun**. A Temporal workflow boots a sandbox (Modal in production, Docker locally), starts the in-repo `@posthog/agent` `agent-server` there, and the agent drives Claude Code (or Codex) over ACP.
- **The browser has two ways to start that turn:**
  1. **"New view"**, the default for flagged users. The side panel and `/ai` render the task runner (`SidePanelRunner` / TaskTracker). It calls the tasks API directly: `tasksCreate` + `tasksRunCreate` for a new chat, and `runs/{run}/command/` `user_message` for follow-ups. No `Conversation` row is involved (inferred, see §2.5).
  2. **Legacy Max view with the "sandbox" toggle.** `maxThreadLogic` calls `POST /conversations/{id}/open/`. `SandboxSession` then creates or follows up the task run for that `Conversation`.
- **Tools** are the PostHog MCP server, mounted into the agent as an HTTP MCP server with a per-run OAuth token. The v2 server exposes one `exec` tool (`search`, `info`, `call`, …) over every `products/*/mcp/tools.yaml` tool.
- **Model calls** go through a PostHog LLM gateway: the Python `llm-gateway` by default, or the Go ai-gateway when `posthog_ai` is listed in `AI_GATEWAY_PRODUCTS` and a run token exists. The one exception is a user's own Claude/Codex subscription. This answers open question 5 from the first pass.
- **Streaming:** the agent's ACP notifications go into a Redis stream `task-run-stream:{run}` and an S3 JSONL run log. The browser reads SSE from Django or the agent-proxy with `Last-Event-ID` resume. `runStreamLogic` appends every frame to one ordered log, and the pure `foldLogToThread` projects that log into thread items.

## 1. Opt-in and runtime selection

**Server gate**
- PostHog AI 2.0 access is decided by the `phai-2-beta` flag (`products/tasks/backend/access.py:212-216`).
  - The `grandfathered` variant always admits.
  - The `beta` variant applies payload rules: an org cutoff date, a trust score, and startup/prepaid funding (`access.py:273-315`).
  - Lookups fail closed to `UNRESOLVED` (`access.py:273-281`, `:288-290`).
- The page render injects `posthog_app_context.posthog_ai_access` from a cached decision (`posthog/utils.py:1008-1014`).

**Frontend flag**
- `phai-sandbox-mode` is defined at `frontend/src/lib/constants.tsx:463`. The frontend **overwrites** it with that server decision (`frontend/src/lib/logic/featureFlagLogic.ts:67-71`), so in practice the flag mirrors `phai-2-beta` access.

**View choice**
- `aiShellLogic.phaiViewMode` defaults to `'new'` and is persisted per device (`frontend/src/layout/ai/aiShellLogic.ts:77-85`).
- `effectivePhaiView` is the stored choice when the flag is on, and `'legacy'` otherwise (`aiShellLogic.ts:113-125`).
- `Max.tsx` renders `PhaiSidePanelChat` (the task runner) for `'new'`, and the legacy conversation UI otherwise (`frontend/src/scenes/max/Max.tsx:221`, `:248-250`). `PhaiSidePanelChat` mounts `SidePanelRunner` from `products/posthog_ai/frontend/api/runner` (`frontend/src/scenes/max/components/PhaiSidePanelChat.tsx:9-30`).

**Legacy view toggle**
- `SandboxModeToggle` shows only with the flag on and is locked once the conversation has messages (`frontend/src/scenes/max/components/SandboxModeToggle.tsx:18-45`).
- Sandbox mode is also set from `#panel=max:mode=sandbox` (`maxThreadLogic.tsx:3043-3047`), from a loaded `conversation.is_sandbox` (`:1765-1767`), and from an inbox "Open task" bind (`:2159-2165`).

**Where `agent_runtime` is set**
- The model default is `langgraph`. The help text says it is stamped at create time and never re-evaluated (`products/posthog_ai/backend/models/assistant.py:134-140`). Despite that, it is changed in several places:
  - `create` always stamps `LANGGRAPH` (`ee/api/conversation.py:516-525`).
  - `open` creates new rows as `SANDBOX` (`ee/api/conversation.py:782-790`).
  - `_handle_first_message` sets `SANDBOX` when it links a task, "whatever runtime it was born on" (`products/posthog_ai/backend/message_routing.py:304-316`).
  - A `TaskRun` post-save receiver flips a LangGraph conversation to `SANDBOX` when its mirrored task gets its first real run, if the owner has access (`products/posthog_ai/backend/receivers.py:128-151`).

**Where `agent_runtime` is read**
- `create` refuses sandbox rows (`ee/api/conversation.py:536-541`), and `open` refuses non-sandbox rows (`:751-752`).
- `ConversationSerializer.get_messages` returns `[]` for sandbox (`ee/hogai/api/serializers.py:329-338`).
- Frontend: `Thread.tsx:127`, `maxThreadLogic.tsx:1318`, `Thread.tsx:408`.

**Existing LangGraph conversations**
- After each LangGraph turn, `ConversationMirrorWorkflow` copies the turn into a task "import run" S3 log (`posthog/temporal/ai/chat_agent.py:165-180`; `products/posthog_ai/backend/conversation_mirror.py:1-14`).
- Users without 2.0 access do not see those copies in task lists (`receivers.py:73-96`).
- Before a real run starts on a copied task, a start guard catches up the copy. It refuses the run if the owner lacks access or the copy is behind (`receivers.py:98-125`).
- Once the conversation flips to sandbox, `Thread.tsx` renders the legacy thread, then a "Message history was converted to the new format" divider, then the live sandbox thread (`frontend/src/scenes/max/Thread.tsx:180-210`).

## 2. `POST /conversations/{id}/open/` (legacy-view path)

### 2.1 Request and response
- **Request:** `SandboxOpenSerializer` (`ee/api/conversation.py:241-288`):

  | Field | Notes |
  | --- | --- |
  | `content` (≤ 40,000) | Omitted or null = warm a sandbox |
  | `trace_id` | Optional |
  | `attached_context[]` | `{type, id?, name?, value?}`. Marked deprecated; the live path wraps context client-side (`:205-231`) |
  | `initial_permission_mode` | Default `auto` |
  | `task_id` | Binds a new row to an existing visible Task; validated against team and visibility, and Pi tasks are rejected (`:233-239`, `:278-288`) |

  Item types and limits come from `products/posthog_ai/backend/context_wrapper.py:23-34` (max 32 items, 4,096 chars of text).
- **Response:** `200 {task_id, run_id, trace_id, run_status, just_created_run}` (`ee/api/conversation.py:291-300`; model `message_routing.py:65-75`). A warm that provisioned nothing returns 204, and the new row is deleted (`ee/api/conversation.py:825-830`). The client is `frontend/src/lib/api.ts:6720-6744`.

### 2.2 Auth, access and quota
- `TeamAndOrgViewSetMixin` with `scope_object = "conversation"` (`ee/api/conversation.py:304-308`).
- AI-credit quota → 402 (`:735-738`).
- `get_posthog_ai_access_decision(...).allowed` is checked before any lookup. A denied caller gets a 400 with the misleading text "This conversation is not on the sandbox runtime." (`:739-741`).
- The same AI burst and sustained throttles as `create` apply (`:366-433`).
- Row lookup checks user and team (`:776-796`). `SandboxSession.open` also rejects a task created by another user and detaches it (`message_routing.py:124-131`).
- When there is content and no title, the conversation title is set to `content[:80]` (`ee/api/conversation.py:754-757`).
- A first message auto-selects a repository through `select_repository_for_message` (`:798-813`).

### 2.3 Routing inside `SandboxSession.open` (`products/posthog_ai/backend/message_routing.py:124-180`)

| Case | What happens |
| --- | --- |
| No content | **Warm** (`:187-254`): enforce warm quota and pool cap; create a task without a run under a `SELECT FOR UPDATE` row lock; `warm_task_run(extra_state={interaction_origin, systemPrompt, initial_permission_mode, inactivity_timeout_seconds})` |
| No task yet | **First message** (`:256-348`): `create_and_run_task(profile=POSTHOG_AI, title=content[:80], mode="interactive", inactivity_timeout_seconds=600, start_workflow=False)`; seed `PostHogAIRunState` (`systemPrompt`, `attached_context`, `pending_user_message`, …) into run state; link `conversation.task` and flip the runtime under the row lock; then `dispatch_task_processing_workflow(posthog_mcp_scopes="full")`. If dispatch fails, the conversation is unlinked |
| Run `queued`/`in_progress` | **Follow-up** (`:350-404`): `signal_task_followup_message(workflow_id, wrapped)`; on failure → 409; drop the warm flag; append a `_posthog/user_message` log entry carrying `_meta.attached_context` (`:523-539`) |
| Run terminal | **Resume** (`:406-475`): under the lock, create a successor run `task.create_run(mode="interactive", extra_state={resume_from_run_id, pending_user_message, systemPrompt, …})` plus resume-snapshot carry state; dispatch the workflow; a concurrent winner → 409 |

- **Context dedupe:** before each follow-up, entity refs already sent anywhere in the resume chain (run state plus every logged user message) are pruned, then the message is wrapped (`message_routing.py:156-162`, `:477-521`).
- The 10-minute inactivity timeout is a constant (`message_routing.py:56-62`).

### 2.4 Data model
- `Conversation.task` is a FK to `tasks.Task`, one Task per conversation (`assistant.py:141-149`).
- `current_run` = `task.latest_run` (`assistant.py:151-156`).
- `sandbox_task_id`/`sandbox_run_id` are deprecated (`assistant.py:121-133`).
- `messages_json` is documented as "stored messages for non-LangGraph modes" (`assistant.py:115-120`). The serializer ignores it for sandbox rows (`ee/hogai/api/serializers.py:331-338`).
- The list and retrieve serializers embed a `task` DTO (`ee/hogai/api/serializers.py:266-295`; viewset `ee/api/conversation.py:444-461`).

### 2.5 New-view path (no `/open/`)
- `taskTrackerSceneLogic.submitNewTask` does the following:
  - Wraps the description with `wrapWithPosthogContext` (`products/posthog_ai/frontend/scenes/TaskTracker/taskTrackerSceneLogic.ts:1126`).
  - Calls `tasksCreate` with `title: ''`, `origin_product: posthog_ai`, `pending_user_message`, `initial_permission_mode` and warm-reuse hints (`:1158-1192`).
  - If no warm run was activated, calls `tasksRunCreate` (`:1209-1232`).
- An empty title triggers `generate_task_title` (`products/tasks/backend/facade/api.py:8607-8610`). That function uses Claude through the gateway client (`products/tasks/backend/logic/services/title_generator.py:14-23`, `:62-72`).
- I found no `Conversation` creation on this path. The only `Conversation.objects.create` calls are in `ee/api/conversation.py:518` and `:782` (inferred: new-view chats are task-only).

## 3. The sandbox and the agent process

**Workflow and environment**
- `dispatch_task_processing_workflow` starts the tasks `process-task` workflow. Detail: `.scratch/tasks/coding-tasks-research.md` §2–3.
- The sandbox class comes from `SANDBOX_PROVIDER`. A per-run `hogland` backend is also possible (`products/tasks/backend/logic/services/sandbox.py:1095-1110`).
- Modal images are `ghcr.io/posthog/posthog-sandbox-base` and variants (`products/tasks/backend/logic/services/modal_sandbox.py:131-136`).
- The base image installs `@posthog/agent` `2.4.321` from a checksummed release tarball or npm (`products/tasks/backend/sandbox/images/Dockerfile.sandbox-base:265-279`). The source lives in-repo at `packages/agent/packages/agent/`.

**Launch**
- `agent_server_launcher` runs `./node_modules/.bin/agent-server --port … --taskId … --runId … --mode …` plus MCP, domain and permission flags. Logs go to `/tmp/agent-server.log` (`products/tasks/backend/logic/services/agent_server_launcher.py:392-427`).
- `_prepare_launch` mints the run's PostHog OAuth token and resolves MCP configs (`products/tasks/backend/temporal/process_task/activities/start_agent_server.py:466-567`).

**Task profile**
- `POSTHOG_AI` sets: `runtimes=("acp",)`, the `default_base` template, full network, `inherit_user_defaults`, `personal_mcp`, `mcp_scopes="full"`, `mcp_store_servers`, `oauth_app=POSTHOG_AI`, GitHub write access, 10-minute idle/inactivity timeouts, `billing_product="posthog_ai"` (`products/posthog_ai/backend/task_profiles.py:18-67`).
- Warm pool caps: 2 per user, 10 per org (`task_profiles.py:40`).

**System prompt**
- `PromptService.build()` returns `{"type": "preset", "preset": "claude_code", "append": POSTHOG_AI_SYSTEM_PROMPT + governed_metrics_catalog_prompt()}` (`products/posthog_ai/backend/services/system_prompt/service.py:39-50`). The prompt text is at `prompt.py:24` and frames the agent as a "product-engineering agent".
- The prompt is stored in run state as `systemPrompt` (`products/posthog_ai/backend/run_state.py:25`). That key is server-owned, so it cannot be PATCHed (`products/tasks/backend/facade/api.py:3217`).
- In the agent, `buildSessionSystemPrompt` joins the run-state prompt with the cloud append, the product-engineer prefix and the rich-output prompt (`packages/agent/packages/agent/src/server/agent-server.ts:271-292`, `:4546-4561`).
- For `posthog_ai` runs with no `systemPrompt`, the agent only logs `posthog_ai_run_state_system_prompt_missing` (`agent-server.ts:2289-2297`).
- **Gap:** I found no code on the new-view `tasksCreate` path that seeds `systemPrompt`. Only `message_routing.py` calls `PromptService` (`:210`, `:270`, `:432`). See open question 1.

**Model**
- The model is a run choice. If none is set, the backend default is `claude-sonnet-5-5` for the Claude adapter and `gpt-6.1-sol` for Codex (`products/tasks/backend/model_catalog.py:298-303`).
- The profile allows overriding `model`, `adapter` and `reasoning_effort` (`task_profiles.py:22-33`). The composer can pin a model (`taskTrackerSceneLogic.ts:1136-1156`).
- The agent package has its own fallback `DEFAULT_GATEWAY_MODEL = "claude-opus-5-5"` (`packages/agent/packages/agent-contracts/src/cloud-task-models.ts:66`). When it applies is unverified.

**Gateway (resolves open question 5)**
- `buildGatewayEnv` maps `origin_product=posthog_ai` → gateway product `posthog_ai` (`packages/agent/packages/agent/src/utils/gateway.ts:25-31`).
- `resolveGatewayTarget` picks the Go ai-gateway only if `AI_GATEWAY_URL` is set and `AI_GATEWAY_PRODUCTS` lists the product (`gateway.ts:205-246`). It falls back to Python if `AI_GATEWAY_TOKEN` is missing (`packages/agent/packages/agent/src/server/gateway-env.ts:80-95`). Otherwise the target is the Python gateway at `LLM_GATEWAY_URL` or the region default with a `/posthog_ai` slug (`gateway.ts:76-108`).
- The result is written into `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and `OPENAI_BASE_URL` for the CLI, with attribution headers (task id, run id, origin, team) (`gateway-env.ts:96-206`; `packages/agent/packages/agent/src/adapters/claude/session/options.ts:338-352`).
- **Exception:** with a user's own Claude subscription (`machineAuth.oauthToken`), the CLI is pointed at `https://api.anthropic.com` directly (`options.ts:892-918`). The tasks side detects this through `*_model_access == "own-subscription"` (`products/tasks/backend/temporal/oauth.py:270`).

## 4. Tools and context

**PostHog MCP**
- `get_sandbox_ph_mcp_configs` returns one HTTP MCP server named `posthog` at `SANDBOX_MCP_URL` or `MCP_SERVER_URL` (`products/tasks/backend/temporal/process_task/utils.py:910-968`). It sends these headers:
  - `Authorization: Bearer <run OAuth token>`
  - `x-posthog-project-id`
  - `x-posthog-mcp-version: 2`
  - `x-posthog-read-only` (false for `"full"` scopes)
  - consumer, `X-PostHog-Task-Id` and `X-PostHog-Task-Origin` (the last two attribute writes to the task)
  - exclude-tools
- User, imported and relayed MCP servers are appended (`start_agent_server.py:528-567`).
- MCP v2 exposes a single `exec` tool with verbs `help, learn, tools, search, info, schema, call` (`services/mcp/src/tools/exec.ts:335-341`). The tools themselves come from each product's `products/<name>/mcp/tools.yaml` (`products/posthog_ai/README.md`, "There is no backend integration API").
- Write scopes: the open path dispatches with `posthog_mcp_scopes="full"` (`message_routing.py:318-330`, `:458-465`).

**Auth back to PostHog**
- The run OAuth token (`create_oauth_access_token_for_run`, `products/tasks/backend/temporal/oauth.py:273`) authenticates both MCP and the agent's REST callbacks.
- A separate run-scoped ingest token is used for event ingest (`start_agent_server.py:497-511`).
- Codex subscriptions get a separate run token (`start_agent_server.py:512-514`).

**Frontend context to the agent**
- Context is text prepended to the user message:
  - `<posthog_trusted_context>` holds only `instructions` items.
  - `<posthog_untrusted_context>` holds everything else, behind hardening prose.
  - Client side: `wrapWithPosthogContext` (`products/posthog_ai/frontend/utils/posthogContextBlock.ts:129`). Deprecated server side: `ContextService.wrap_user_message` (`products/posthog_ai/backend/context_wrapper.py:73-155`).
- Sources:
  - The shell store `attachedContextLogic`, fed by `useAttachedContext` (`products/posthog_ai/frontend/hooks/useAttachedContext.ts:19`), `useSceneAgentPanel` (`frontend/src/scenes/max/useSceneAgentPanel.ts:37`), or kea providers (`frontend/src/layout/ai/attachedContextLogic.ts:66`, `:149`).
  - The composer `@` picker (`products/posthog_ai/frontend/AGENTS.md` §3).
  - On the legacy-view path, `posthogAiContextLogic` projects scenes' old `maxContext` selectors into attachments (`frontend/src/scenes/max/posthogAiContextLogic.tsx:122-131`, `:187`). `maxThreadLogic` then merges both stores into `attached_context` (`maxThreadLogic.tsx:1351-1401`).
- **Contextual tools (`useMaxTool`):** the backend `MaxTool` is not used. When a user opens PostHog AI from a tool in the new view, the hook registers a `page` item and a hidden `tool_context` item holding the tool's JSON context, up to 4,096 chars (`frontend/src/scenes/max/useMaxTool.ts:80-97`, `:230-241`). The tool `callback` does not fire on sandbox (`products/posthog_ai/README.md`, "Do not use").
- **Reacting to tool calls instead:** `toolStreamEventsLogic` / `useToolStreamListener` / `useMcpToolApplyBack` (`products/posthog_ai/README.md`, "Seam 3").
- **Other instructions:** `agent_instructions` (personal or project instructions) is a server-owned run-state key passed to the agent (`products/tasks/backend/facade/api.py:668-679`).

## 5. Streaming

**Producer**
- The agent sends ACP notifications by NDJSON POST:
  - to the agent-proxy `…/v1/runs/{run}/ingest`, when `TASKS_AGENT_PROXY_INGEST_URL` is set;
  - otherwise to Django `…/tasks/{t}/runs/{r}/event_stream/` (`packages/agent/packages/agent/src/server/event-stream-sender.ts:132-142`; `start_agent_server.py:483-487`). Django handles it in an ASGI shortcut (`posthog/asgi.py:178-183`).
- A Temporal relay activity also reads the sandbox `GET /events` SSE (`products/tasks/backend/temporal/process_task/activities/relay_sandbox_events.py:220`).
- Events land in Redis `task-run-stream:{run}` (`products/tasks/backend/logic/stream/redis_stream.py:38`).
- The durable copy is the per-run S3 JSONL log at `{tasks_folder}/logs/team_{t}/task_{task}/run_{run}.jsonl` (`products/tasks/backend/models.py:3186-3194`, append at `:3293-3313`).

**Wire format** (`products/posthog_ai/frontend/types/wireTypes.ts:15-95`)
- `{type:"notification", event_id, timestamp, notification:{jsonrpc, method, params}}` carries ACP `session/update` (`agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `current_mode_update`, … at `:123-242`) and `_posthog/*` methods (`user_message`, `turn_complete`, `permission_request`/`_resolved`, `status`, `usage_update`, `error`, `compact_boundary`, `turn_suggestion`, … at `:489-506`).
- `{type:"task_run_state"}` is a status/output snapshot.
- `{type:"keepalive"}`.
- `{type:"permission_request"}` is hoisted by the relay.
- The SSE `event: stream-end` is the durable end sentinel (`products/posthog_ai/frontend/logics/runStreamLogic.ts:238-243`). The stream can also send `event: error` and `event: end` (rotation).

**Read paths**
- `stream_token` returns a run-scoped read token and `stream_base_url = TASKS_AGENT_PROXY_PUBLIC_URL`, or null for Django (`products/tasks/backend/presentation/views/api.py:3686-3709`; `products/tasks/backend/facade/api.py:6060-6065`).
- The client tries the proxy `GET {base}/v1/runs/{run}/stream?resync=1` with a Bearer token. It falls back to Django `GET tasks/{t}/runs/{r}/stream/` with session auth (`frontend/src/lib/api.ts:5225-5265`; `runStreamLogic.ts:277-299`, `:5172-5213`). It re-mints the token on 401, up to 5 times (`runStreamLogic.ts:199`).
- The proxy is a Hono/Node service over the same Redis streams. Side effects go through a Django callback (`services/agent-proxy/README.md`, Routes).

**Resume**
- The `Last-Event-ID` header carries the last committed event id. `?start=latest` tails from now, for follow-ups (`api.py:4468-4469`; `maxThreadLogic.tsx:1439`).
- "Thin-tail" runs serve history from the S3 log under `log-<n>` ids (`api.py:4476-4490`).
- The resume cursor is mirrored to `sessionStorage` under `posthog-ai:stream-resume:{run}` (`runStreamLogic.ts:249-258`).
- Backoff: 2 s → 30 s, 10 attempts per drop and 30 overall. A connection that lasted 60 s is forgiven (`runStreamLogic.ts:186-207`, `:309-313`).

**Client pipeline (`runStreamLogic`, keyed by `streamKey`)**
- `bootstrapRun`: a terminal run replays `logs/` and stays read-only. A live run connects SSE first, buffers frames, reads the `logs/` snapshot, and then dedupes the buffered tail against it (`runStreamLogic.ts:3150-3166`). `logs/` concatenates the whole resume chain (`api.py:3555-3571`).
- `openSseForRun` handles `stream-end`, `error` and `end` events and ingests the rest (`runStreamLogic.ts:4994-5060`).
- The ordered, append-only `log` is the single source of truth. `tool_call_update`s are merged per tool call (`products/posthog_ai/frontend/AGENTS.md` §3).
- `foldLogToThread(entries)` → `{threadItems, toolInvocations}` (`runStreamLogic.ts:1914-1916`). It is pure and resumable from `turn_complete` checkpoints (`:1918-1925`). The session-update switch is at `:2551-2581`.
- Thread item types: `human_message, assistant_message, assistant_thought, tool_invocation, turn_separator, error, status, compact_boundary, conversation_cleared, task_notification, progress, debug` (`products/posthog_ai/frontend/types/streamTypes.ts:140-152`).
- The context blocks are stripped from replayed user messages (`AGENTS.md` §3).

## 6. Commands and permissions

**The relay:** `POST tasks/{t}/runs/{r}/command/` with JSON-RPC (`products/tasks/backend/presentation/views/api.py:3743-3762`).
- Methods: `user_message, cancel, close, permission_response, set_config_option, mcp_response, side_question`, plus Pi commands.
- `user_message` is signalled into the workflow (`api.py:3836-3860`). Other methods are proxied to the sandbox agent-server's `/command` (`api.py:4015-4021`, helper `:4149`; agent `packages/agent/packages/agent/src/server/agent-server.ts:950`).
- No sandbox → 409 `run_ended` for a terminal run, or 503 `sandbox_not_ready` with `Retry-After: 2` (`api.py:3951-3990`).
- Code-access gates apply to `user_message`/`permission_response` (`api.py:3823-3834`).

**Cancel**
- `runStreamLogic.cancelRun` → command `cancel` (`runStreamLogic.ts:5527`). The agent handles it at `agent-server.ts:1794`.
- `ConversationViewSet.cancel` is LangGraph-only (`ee/api/conversation.py:860-861`). `stopGeneration` branches to `cancelSandboxRun` (`maxThreadLogic.tsx:2212-2214`).
- A warm release also cancels through the relay (`maxThreadLogic.tsx:1861-1863`).

**Permission flow end to end**
1. The agent's tool needs approval. `relayPermissionToClient` broadcasts `{type:"permission_request", requestId, options, toolCall}` and persists `_posthog/permission_request` to the log, so a later client can recover it. It then waits with no timeout (`agent-server.ts:5946-5975`).
2. The browser parses the frame with `parsePermissionRequestFrame`. That function needs a `requestId`, a `toolCallId` and at least one option. It maps the MCP name, and an `AskUserQuestion` with `_meta.codeToolKind==='question'` becomes a question form (`runStreamLogic.ts:1025-1080`).
3. Policy `defaultPermissionDecision` (`products/posthog_ai/frontend/policy/toolPolicy.ts:42-66`):
   - Auto-allows PostHog `exec` calls in the project and built-ins.
   - Prompts for connected-project sub-tools, other `mcp__*` servers, unnamed tools and questions.
   - `bypassPermissions` mode is "full auto" (`:17-19`).
   - Auto-allow picks `allow_once` (`:69-72`).
4. A prompt renders `PermissionInput` (`products/posthog_ai/frontend/components/PermissionInput.tsx:512`). It uses an optional product `PermissionPreview` from the registry (`:446`).
5. `respondToPermission` → `deliverPermission` → command `permission_response {requestId, optionId, customInput, answers}`. On success it marks the request resolved, so a replay does not re-surface it (`runStreamLogic.ts:5429-5500`).
6. Server side: `validate_permission_response_target`, then the relay (`api.py:3942-3949`). `classify_permission_response` requires `result.resolved=true` (`api.py:4030-4033`, description `:3753`). The agent's `resolvePermission` rejects unknown ids and options (`agent-server.ts:1921-1945`).
7. The default `initial_permission_mode` is `auto` on both send paths (`message_routing.py:52`; `runStreamLogic.ts:208`; `ee/api/conversation.py:261-268`).

## 7. Frontend map (`products/posthog_ai/frontend/`)

| Tier / piece | Location |
| --- | --- |
| Public facade, four tiers, no barrel | `api/readableRun`, `api/runSurface`, `api/runner`, `api/primitives`, `api/composer`, `api/logics`, `api/types`, `api/tools` (`products/posthog_ai/frontend/AGENTS.md` §1) |
| Runner surfaces | `SidePanelRunner`, `EmbeddedRunner`, `EmbeddedTaskComposer` (`api/runner.ts:12-27`); scene `scenes/TaskTracker/` (`taskTrackerSceneLogic.ts`, `components/TaskComposer.tsx`, `SidePanelRunnerImpl.tsx`) |
| Stream logic | `logics/runStreamLogic.ts` (SSE, log, fold, permissions; about 5,900 lines) |
| Interaction logic | `logics/runInteractionLogic.ts`: follow-ups as one `user_message` per turn, queueing, mode via `set_config_option` (`:1560-1603`), and `startNewRun` resume with `resume_from_run_id` (`:1696-1760`) |
| Context | `frontend/src/layout/ai/attachedContextLogic.ts` (shell-owned), `logics/chatContextLogic.ts`, `logics/contextPickerLogic.ts` (`AGENTS.md` §3) |
| Tool-event bus | `logics/toolStreamEventsLogic.ts` |
| Thread rendering | `components/ThreadView.tsx:126` calls `lookupToolRenderer` for each invocation (`:164`). Also `ActivityGroupRows.tsx:50`, `tool/ToolCallCard.tsx:27`, and lemon/quill skins (`AGENTS.md` §4) |
| Tool cards | `components/tool/toolRegistry.tsx:160-218`: built-ins (`Edit`/`Write`, exec verbs, `posthog-code-tools`, `AskUserQuestion`), then the manifest `frontend/src/posthogAiToolRenderers.ts:1-3` (product lists such as CDP, error tracking, logs). `lookupToolRenderer(key, fromPostHogExec)` enforces `requiresPostHogOrigin` and otherwise falls back to `BuiltinToolRenderer` (`:203-218`). Exec calls are resolved to the inner tool by `utils/toolResolver.ts:126-148` |
| Permission UI | `components/PermissionInput.tsx`, `policy/` |

**`Thread.tsx` branch** (`frontend/src/scenes/max/Thread.tsx`)
- A sandbox runtime without legacy history binds `runStreamLogic({streamKey: sandboxConversationKey})` and renders `ThreadView` (`:160-177`).
- A converted conversation renders legacy, then the divider, then `ThreadView` (`:180-210`).
- Everything else renders `LegacyThread` (`:212-221`).
- The side panel registers the foreground stream for apply-back (`:129-138`).
- `SandboxComposerSurfaces` renders only for sandbox and the flag (`:404-410`).

## 8. Persistence and history

- **Source of truth:** the S3 run log, plus `TaskRun.state` (prompt, context, permission mode, `resume_from_run_id`) and `TaskRun` status.
- A follow-up on a live run appends to that run's log (`message_routing.py:523-539`). A follow-up after a terminal run creates a successor run, which forms a resume chain (`:406-475`).
- **Reload on the legacy view:** `maxThreadLogic` loads the conversation and calls `bootstrapSandboxRun({taskId, runId: conversation.task.latest_run})` (`maxThreadLogic.tsx:3105-3117`). The `logs/` endpoint concatenates every ancestor run's log (`api.py:3555-3571`).
- **Reload on the new view:** the runner reads tasks and runs directly. `/ai?task=<id>` selects an embedded task (`AGENTS.md` §1, `api/runner`).
- **History list:** for the legacy view, the conversations `list` filters on a non-null title and `type` (`ee/api/conversation.py:352-361`). For the new view, history is the task list (`products/posthog_ai/frontend/AGENTS.md` §1, "Shared AI navigation owns task history").
- **Titles:**
  - Open path: `conversation.title = content[:80]` (`ee/api/conversation.py:755-757`) and task title `content[:80]` (`message_routing.py:274`).
  - New view: an LLM title from `generate_task_title` (`products/tasks/backend/facade/api.py:8607-8610`).
- **Follow-up queue:** client-side. Staged rows drain as one `user_message` when the turn completes (`runInteractionLogic.ts:701`, `:1413-1430`).

## 9. Sequence: one message (legacy view, `/open/`)

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant FE as maxThreadLogic
    participant RS as runStreamLogic
    participant API as ConversationViewSet.open
    participant SS as SandboxSession
    participant T as Temporal process-task
    participant SB as Sandbox (Modal/Docker)
    participant AG as agent-server (@posthog/agent)
    participant GW as LLM gateway (Python or Go)
    participant MCP as PostHog MCP (exec)
    participant R as Redis task-run-stream + S3 log
    participant PX as agent-proxy or Django stream

    U->>FE: send prompt (sandbox mode)
    FE->>RS: pushSandboxHumanMessage (optimistic echo)
    FE->>API: POST /conversations/{id}/open {content, trace_id, attached_context, initial_permission_mode}
    API->>API: quota, access gate (phai-2-beta), throttle, get/create Conversation (runtime=sandbox)
    API->>SS: open(data, repository)
    alt first message
        SS->>SS: create_and_run_task(POSTHOG_AI) + seed systemPrompt/context in run state, link task
        SS->>T: dispatch_task_processing_workflow(scopes=full)
    else run live
        SS->>T: signal_task_followup_message(wrapped)
    else run terminal
        SS->>T: create successor run (resume_from_run_id) + dispatch
    end
    API-->>FE: {task_id, run_id, just_created_run}
    FE->>RS: openSseForRun(taskId, runId, startLatest=!just_created_run)
    RS->>API: GET runs/{r}/stream_token -> {token, stream_base_url}
    RS->>PX: GET /v1/runs/{r}/stream (Bearer) or Django runs/{r}/stream (Last-Event-ID)
    T->>SB: provision sandbox, mint OAuth token, resolve MCP configs
    T->>AG: launch agent-server --taskId --runId --mode interactive
    AG->>GW: Claude Code / Codex model calls (ANTHROPIC_BASE_URL = gateway)
    AG->>MCP: exec "call <tool> {...}" (Bearer run token)
    opt needs approval
        AG-->>R: permission_request (+ _posthog/permission_request in log)
        R-->>RS: SSE frame -> parsePermissionRequestFrame -> toolPolicy
        RS->>API: POST runs/{r}/command permission_response (auto or user click)
        API->>AG: proxy /command -> resolvePermission
    end
    AG-->>R: NDJSON ACP notifications (ingest) -> XADD + append S3 log
    R-->>PX: XREAD
    PX-->>RS: SSE notification frames, keepalive
    RS->>RS: append to log -> foldLogToThread -> threadItems
    RS-->>U: ThreadView renders messages, thoughts, tool cards (toolRegistry)
    AG-->>R: _posthog/turn_complete
    RS->>FE: turn complete -> release streaming lock
```

On the new view, the first three steps are `tasksCreate` / `tasksRunCreate` from `taskTrackerSceneLogic`, and follow-ups are `command user_message` from `runInteractionLogic`. Everything from `stream_token` onward is the same.

## 10. Gaps vs LangGraph, and open questions

**Visible in code: LangGraph has, sandbox lacks or changes**

| Feature | LangGraph | Sandbox |
| --- | --- | --- |
| Agent modes / plan supermode | `ee/hogai/chat_agent/mode_manager.py:51-158` | None. A chosen mode is sent as an `instructions` note (`maxThreadLogic.tsx:1349-1350`, `:1402-1409`) |
| Deep research | `ResearchAgentWorkflow` via `create` (`ee/api/conversation.py:561-578`) | Not on `open` |
| Billing context in prompt | `billing_context` field (`ee/api/conversation.py:116`) | Not in `SandboxOpenSerializer` (`:241-276`) |
| Core memory (`CoreMemory`, `/remember`, memory onboarding/collector) | `ee/hogai/core/mixins.py:31-43`; `ee/hogai/chat_agent/graph.py:49-111` | No reference in `products/posthog_ai/backend` or the agent. Closest is `agent_instructions` (`products/tasks/backend/facade/api.py:668`) |
| `MaxTool` contextual tools + frontend `callback` | `ee/hogai/registry.py`; `maxThreadLogic.tsx:3350-3377` | Hidden `tool_context` text only; `callback` LangGraph-only (`useMaxTool.ts:80-97`; `products/posthog_ai/README.md`) |
| Server-side slash commands (`/usage /remember /feedback /ticket`) | `ee/hogai/chat_agent/slash_commands/nodes.py:28-33` | Agent-advertised commands (`available_commands_update`, `runStreamLogic.ts:3332`). The PostHog-specific ones are not ported (inferred) |
| Rich `ui_context` (dashboards/insights executed and inlined) | `ee/hogai/context/context.py:238-260` | References only; the agent fetches through MCP (`products/posthog_ai/README.md`, Seam 1) |
| LLM title + topic classification | `ee/hogai/core/title_generator/nodes.py:30-109` | Open path: truncated `content[:80]`; new view: LLM task title, no topic |
| Replay vision scan widget | LangGraph widget | No registry declaration yet (`frontend/src/scenes/max/AGENTS.md` §4) |
| Self-hosted without infra | Needs an Anthropic key (`aiShellLogic.ts:104-112`) | Needs sandbox + MCP + gateway infra (inferred) |

**Sandbox adds:** a code sandbox with repo checkout and PRs, warm pool, Codex adapter, user/third-party MCP servers, file attachments, multi-tab-safe follow-ups via row locks, `Last-Event-ID` resume, and an agent-proxy read plane.

**Open questions**
1. **`systemPrompt` on the new view:** `taskTrackerSceneLogic` → `tasksCreate(origin_product=posthog_ai)` does not obviously seed it, and only `message_routing.py` calls `PromptService`. The agent just warns when it is missing (`agent-server.ts:2289-2297`). Either it is seeded somewhere I missed, or new-view runs run without the PostHog AI prompt.
2. **Conversation rows on the new view:** I found no `Conversation` created on the tasks-API path (§2.5). Unclear whether the legacy `conversations` list still matters for new-view users.
3. **Default model:** the backend default is `claude-sonnet-5-5` (`model_catalog.py:301-302`), but the agent-contracts constant is `claude-opus-5-5`. I did not trace which one wins when team or user defaults are empty.
4. **Gateway in production:** whether `posthog_ai` is in `AI_GATEWAY_PRODUCTS` (Go vs Python gateway) is deploy configuration, not repo code.
5. **When approval is required:** I did not trace which permission modes make the agent call `relayPermissionToClient` rather than deciding locally. Only the client policy is mapped (§6).
6. **Mirrored LangGraph chats:** how a user starts the first real run on a mirrored task in the UI (the entry point that triggers `mark_conversation_sandbox_on_first_run`) is not traced.
7. **Error text:** the access-denied 400 on `open` says "not on the sandbox runtime" (`ee/api/conversation.py:740-741`), which looks like a copy slip.
8. **`messages_json`:** it is documented for sandbox, but the serializer ignores it for sandbox rows. I could not find what writes it.
