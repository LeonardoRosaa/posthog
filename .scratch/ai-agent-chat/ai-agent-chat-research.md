> For sandbox-runtime detail, see `.scratch/ai-agent-chat/sandbox-runtime-research.md`.

# How the PostHog AI chat works, end to end

Research notes from the code at commit `7bee3c85924`. Paths are repo-relative with line numbers.
"(inferred)" marks a claim I reasoned to but did not read directly.

## Summary

- The in-app assistant ("PostHog AI", formerly "Max") is **one product with two runtimes**, chosen per conversation by `Conversation.agent_runtime` (`langgraph` | `sandbox`) and fixed at create time (`products/posthog_ai/backend/models/assistant.py:46-48`, `:134-140`).
  - **`langgraph`** is the in-repo agent under `ee/hogai/`. The docs call it legacy and frozen (`products/posthog_ai/README.md`, "There are two runtimes"; `frontend/src/scenes/max/AGENTS.md` §1). It is still the default for new rows (`assistant.py:137`, `ee/api/conversation.py:516-525`).
  - **`sandbox`** ("PostHog AI 2.0") runs a Claude Code/Codex agent in a `products/tasks` sandbox. PostHog capabilities reach it as MCP tools. It is gated by `phai-sandbox-mode`, which the frontend overrides with the server's access gate (`frontend/src/lib/constants.tsx:463`, `frontend/src/lib/logic/featureFlagLogic.ts:67-71`).
- **LangGraph path:** `POST /conversations/` validates the message. It starts a Temporal `chat-agent` workflow, and an activity in that workflow runs a LangGraph graph (title generator ‖ slash-command router → root agent ⇄ tools loop, plus a memory collector). The activity writes events to a Redis stream. Django reads that stream and sends it back as SSE on the same POST response.
- The root agent is Claude Sonnet (`claude-sonnet-4-6`) with extended thinking, bound to `MaxTool`s. Agent modes (product analytics, SQL, replay, …) change which tools it gets. A `switch_mode` tool changes mode, and a `task` tool spawns subagents as child Temporal workflows.
- State lives in LangGraph checkpoints in Postgres (`DjangoCheckpointer`). Approvals and client-side tools use LangGraph `interrupt()` and are resumed with a `resume_payload`.
- **Sandbox path:** `POST /conversations/{id}/open/` creates or signals a `products/tasks` Task/TaskRun. The frontend then opens SSE on the tasks run stream (Django or the agent-proxy), with `Last-Event-ID` resume. The detailed task/sandbox machinery is in `.scratch/tasks/coding-tasks-research.md`.

## 0. Which agent chats exist

| Chat | Entry | Notes |
| --- | --- | --- |
| PostHog AI, LangGraph runtime | `ConversationViewSet.create` (`ee/api/conversation.py:473`) | Main in-repo agent; the focus of sections 1–7 |
| PostHog AI, sandbox runtime | `ConversationViewSet.open` (`ee/api/conversation.py:732`) | Agent runs in a tasks sandbox; see §9 |
| Deep research | Same `create`, `agent_mode=research` → `ResearchAgentWorkflow` (`ee/api/conversation.py:561-578`) | Graph under `ee/hogai/research_agent/` |
| MCP "tool call" conversations | `ee/api/max_tools.py:65` creates `Conversation.Type.TOOL_CALL` | Traces tagged `ai_product="mcp"` (`ee/hogai/core/runner.py:180`) |
| Slack | `Conversation.Type.SLACK`, `slack_thread_key` (`assistant.py:59`, `:98-103`) | Runner accepts `slack_thread_context` (`ee/hogai/chat_agent/runner.py:77`) |
| Coding tasks (`/tasks`) | `products/tasks` | Separate product. The sandbox runtime reuses it. See `.scratch/tasks/coding-tasks-research.md` |

## 1. Entry points (LangGraph runtime)

- **Routing:** `projects_router.register(r"conversations", ConversationViewSet, ...)` (`ee/urls.py:46`). Frontend URL builder: `ApiRequest.conversations()` → `.../conversations` (`frontend/src/lib/api.ts:1730-1735`).
- **Auth and team scoping:** `TeamAndOrgViewSetMixin` with `scope_object = "conversation"` (`ee/api/conversation.py:304-308`).
  - `safely_get_queryset` limits every action except `retrieve` to `user=request.user`. It hides deleted rows and, outside impersonation, internal ones (`:334-364`).
  - `create` loads by id, then checks `conversation.user != request.user or conversation.team != self.team` (`:499-503`).
- **Quotas and throttles:**
  - AI credit quota → `QuotaLimitExceeded` (402) (`:481-484`).
  - Burst/sustained AI throttles on `create`/`open`. Skipped in DEBUG and for paying orgs (`organization.customer_id`). Research has its own throttle (`:392-433`).
- **Request body** (`MessageSerializer`, `:105-159`):

  | Field | Meaning |
  | --- | --- |
  | `content` (≤ 40,000 chars, `:83`) | User text. `null` = resume streaming / continue generation |
  | `conversation` (UUID, client-minted) | Gets or creates the row (`:506-526`) |
  | `trace_id` (UUID, required) | LLM-analytics trace id |
  | `contextual_tools` | `{tool_name: context}` from mounted frontend `MaxTool`s |
  | `ui_context` | `MaxUIContext` (dashboards, insights, events…); validated into `HumanMessage` (`:128-140`) |
  | `billing_context` | Large spend history is stripped to fit Temporal's 2 MB payload limit (`:98-102`) |
  | `agent_mode` | `AgentMode` enum (`posthog/schema_enums.py:139-152`) |
  | `resume_payload` | Approve/reject/form/client-tool result for a pending interrupt |
  | `is_sandbox` | Rejected here; sandbox must use `open` (`:536-541`) |

- **State checks:** a new message on a non-idle conversation → `Conflict` 409 (`:551-552`). A `null` content on an idle conversation without a resume payload → 400 (`:554-555`).
- **Response:** `text/event-stream` built by `sse_streaming_response` (`:642-647`). That helper releases DB connections before streaming (`posthog/api/streaming.py:312-338`).
- **Other actions on the viewset:**
  - `queue` GET/POST, `queue/{id}` PATCH/DELETE, `queue/clear`: queued follow-ups, max 2 (`:649-716`, `ee/hogai/queue.py:34-36`, `:97`).
  - `cancel` PATCH (`:858-880`).
  - `destroy` soft-deletes, plus the linked task (`:886-892`).
  - `append_message` writes an `AssistantMessage` into the checkpoint without running the agent (`:894-925`).
  - `list`/`retrieve` use `ConversationMinimalSerializer`/`ConversationSerializer` (`:435-442`).

## 2. Transport (LangGraph runtime)

Pipeline: **Django view → Temporal workflow → activity runs the graph → Redis stream → Django reads it → SSE**.

1. `AgentExecutor.astream` (`ee/hogai/core/executor.py:69-88`):
   - If the conversation is not `IDLE`, it reconnects: `stream_conversation()` only.
   - Otherwise it calls `start_workflow`. That deletes any stale stream (`:109`) and starts a workflow with id `conversation-{id}` on `MAX_AI_TASK_QUEUE`, policy `USE_EXISTING` / `ALLOW_DUPLICATE` (`:66`, `:153-160`). It polls `describe()` for up to 60 s until the workflow is RUNNING (`:193-223`).
2. `ChatAgentWorkflow` (`chat-agent`) runs one activity, `process_chat_agent_activity`, with a 30-minute timeout, 3 attempts, and a 5-minute heartbeat timeout (`posthog/temporal/ai/chat_agent.py:37-43`, `:140-164`).
3. The activity builds a `ChatAgentRunner` and pipes `runner.astream()` into `ConversationRedisStream.write_to_stream(..., activity.heartbeat, emit_completion=False)` (`chat_agent.py:219-238`, `:326-328`). Each write is `XADD` with an approximate maxlen of 1,000 and the TTL refreshed (`ee/hogai/stream/redis_stream.py:373-381`). The key is `conversation-stream:{id}` (`:60`, `:109-111`).
4. **Completion:** after the run, the activity either calls `mark_complete()` or, if a queued message exists, starts a new workflow `conversation-{id}-queued-{qid}` that writes to the **same stream key**. In that case it does not mark complete, so the reader carries on into the queued turn (`chat_agent.py:290-351`; continuity inferred from the reused `stream_key` at `:294`). An approval event clears the queue and stops it (`:214-216`, `:330-333`).
5. **Reader:**
   - `wait_for_stream` polls `EXISTS` with linear backoff for up to 60 s (`redis_stream.py:223-271`).
   - `read_stream` loops `XREAD` from id `"0"`, blocking 50 ms and reading 8 entries per call. It returns on `STREAM_STATUS complete` and raises on `error` (`:273-355`).
   - The executor deletes the stream when its reader finishes (`executor.py:275-279`).
6. **SSE framing:** `AssistantSSESerializer` emits `event: <type>\ndata: <json>\n\n` (`ee/hogai/utils/sse.py:15-59`). The view sends a `: keepalive` comment every 15 s (`ee/api/conversation.py:605-623`).

**Event types** (`AssistantEventType`, `posthog/schema_enums.py:344-351`; stream union at `redis_stream.py:64-101`):

| SSE `event` | Payload | Source |
| --- | --- | --- |
| `conversation` | `ConversationMinimalSerializer` JSON | First yield for a new conversation, and again after the title is generated (`ee/hogai/core/runner.py:292-321`) |
| `message` | Human echo, streaming/complete `AssistantMessage`, `AssistantToolCallMessage`, `ArtifactMessage`, `FailureMessage`, … | Stream processor |
| `update` | `AssistantUpdateEvent` / `SubagentUpdateEvent` (progress under a tool call id) | `ee/hogai/chat_agent/stream_processor.py:218-240` |
| `status` | `AssistantGenerationStatusEvent` (`generation_error`; `ack` is dropped and only drives heartbeats) | `redis_stream.py:174-183` |
| `approval` | `ApprovalPayload` (proposal id, preview, payload) | Interrupt handling (`runner.py:496-512`) |
| `sandbox` | ACP frame (legacy bridge only) | Handled client-side at `maxThreadLogic.tsx:3431` |

**Reconnect and resume:**
- The frontend calls `reconnectToStream` when a loaded conversation is in progress. It sends `content: null` (`frontend/src/scenes/max/maxThreadLogic.tsx:2239-2257`).
- A 409 on send also reconnects, up to 5 attempts, and clears the thread on the first replayed event, because the replay starts from `"0"` (`maxThreadLogic.tsx:1603-1623`, `:3287-3293`).
- Network errors retry with linear backoff while the conversation is in progress, up to 15 attempts (`:1524-1580`).
- There is no `Last-Event-ID` on this path. Every reconnect replays the whole Redis stream.

## 3. Agent architecture (LangGraph runtime)

**Graph** (`AssistantGraph.compile_full_graph`, `ee/hogai/chat_agent/graph.py:130-139`):

```
START ─┬─> TITLE_GENERATOR ─> END                                  (graph.py:31-38)
       └─> SLASH_COMMAND_HANDLER ─┬─> END            (/usage /remember /feedback /ticket handled)
                                  ├─> [ROOT ‖ MEMORY_COLLECTOR]   (Send fan-out)
                                  └─> MEMORY_ONBOARDING → … → ROOT (first run only)
ROOT ─(tool_calls?)─> [ROOT_TOOLS × N via Send] ─> ROOT … ─> END
MEMORY_COLLECTOR ⇄ MEMORY_COLLECTOR_TOOLS ─> END
```

- Slash commands: `ee/hogai/chat_agent/slash_commands/nodes.py:28-33`. The router is at `:75-101`.
- Memory onboarding chain: `graph.py:49-91`.
- Root/tools loop: `ee/hogai/core/loop_graph/graph.py:26-51`. Both nodes are `AgentLoopGraphNode`, which builds a mode manager per call and delegates to `manager.node` or `manager.tools_node` (`ee/hogai/core/loop_graph/nodes.py:31-55`).
- **Root decision:** `AgentExecutable.router` returns END when the last `AssistantMessage` has no tool calls. Otherwise it sends one `ROOT_TOOLS` branch per tool call, which gives parallel tool execution (`ee/hogai/core/agent_modes/executables.py:218-225`). `AgentToolsExecutable.router` goes back to `root` after a tool result (`:579-583`).
- **Limits:**
  - `MAX_TOOL_CALLS = 24` per generation. After that the tools are unbound and a "hard limit" human message forces an answer (`executables.py:98`, `:270-273`, `:309-315`).
  - Graph `recursion_limit` is 96 (`runner.py:531`). Hitting it yields "I've reached the maximum number of steps…" (`runner.py:327-339`).
- **Modes** (`ee/hogai/chat_agent/mode_manager.py`):
  - Default registry (`:51-59`): product_analytics (default, `:117`), sql, session_replay, error_tracking, flags, survey, llm_analytics, plus customer_analytics behind a flag (`:93-94`).
  - **Plan** supermode, flag-gated (`:140-141`): a separate registry and toolkit (`:61-70`, `:149-158`). Entering it sets `supermode=PLAN, agent_mode=SQL` (`ee/hogai/chat_agent/executables.py:46-68`). Leaving it is the fictitious `execution` mode (`mode_manager.py:38-48`, `executables.py:119-122`).
  - Each mode is an `AgentModeDefinition` with a toolkit, a node class and a tools node class (`ee/hogai/core/agent_modes/factory.py:9-20`). Example: product analytics adds `CreateInsightTool, UpsertDashboardTool, UpsertAlertTool` (`ee/hogai/core/agent_modes/presets/product_analytics.py:58-69`).
  - The mode changes only after the tools node runs `switch_mode`. The new mode is read from the tool artifact (`executables.py:205-209`, `:549-559`).
  - A mode context message is injected on the first turn and on each switch (`ee/hogai/context/context.py:673-720`).
- **Subagents:** `TaskTool` (`ee/hogai/tools/task.py:115-220`, flag-gated in `ee/hogai/chat_agent/toolkit.py:95-96`) starts a nested `ChatAgentWorkflow` with these settings:
  - `use_checkpointer=False` and its own stream key `conversation-stream:{conv}:{tool_call}-{span}`.
  - Workflow id `subagent-{conv}-{tool_call}-{exec}` (`ee/hogai/tools/subagent_executor.py:12-20`).
  - Uses `SUBAGENT_CHAT_AGENT_MODE_REGISTRY` (`mode_manager.py:72-80`, `:133-134`).
  - Child updates are re-dispatched as `SubagentUpdateEvent`s to the parent stream (`task.py:165-178`).
  - Traces nest through `SubagentCallbackHandler` (`runner.py:80-101`).
- **Cancellation checks:** every `AssistantNode.__call__` reads the conversation and raises `GenerationCanceled` if its status is `CANCELING`. Subagents skip the check (`ee/hogai/core/node.py:35-58`, `:68-72`).

## 4. Tools (LangGraph runtime)

- **Base class:** `MaxTool(BaseTool)` with `response_format="content_and_artifact"`. The artifact becomes the message's `ui_payload` (`ee/hogai/tool.py:80-83`, `executables.py:542-547`).
  - `__init_subclass__` requires the class name to end in `Tool`. It also requires `name` to be in the `AssistantTool` enum (from `frontend/src/queries/schema/schema-assistant-messages.ts:453`) and adds the class to `CONTEXTUAL_TOOL_NAME_TO_TOOL` (`tool.py:191-201`).
  - Subclasses implement `_arun_impl` (`tool.py:105-107`). Access control runs before it, through `get_required_resource_access` and `check_object_access` (`:236-257`, `:323-365`).
- **Registration:**
  - *Static:* `DEFAULT_TOOLS` (read_taxonomy, read_data, search, list_data, list_feature_flags, todo_write, switch_mode, create_form, create_notebook, skills tools), plus flag-gated task, `task` and memory tools (`ee/hogai/chat_agent/toolkit.py:44-99`). Each mode toolkit adds its own (§3). `AgentToolkitManager.get_tools` instantiates them through `create_tool_class` (`ee/hogai/core/agent_modes/toolkit.py:97-148`).
  - *Contextual (frontend-mounted):* `ChatAgentToolkitManager` reads `contextual_tools` from the config and resolves each name with `get_contextual_tool_class`. That function imports every `products/*/backend/max_tools.py` by convention (`ee/hogai/registry.py:15-33`, `toolkit.py:108-134`). There are 16 such modules (for example `products/replay/backend/max_tools.py:115`).
  - *MCP gateway tool* (flag) and Anthropic server-side `web_search` (max 5 uses) are appended (`toolkit.py:136-148`).
- **Contextual tool prompt:** each mounted tool's `context_prompt_template` is filled with its frontend context. The result is injected as a `ContextMessage` before the start message (`tool.py:88-93`, `:271-298`; `context.py:643-658`, `:632-641`).
- **Execution:** `AgentToolsExecutable.arun` finds the tool call, re-resolves the tool and invokes it (`executables.py:352-397`, `:444-466`).
  - Unknown tool → `ROOT_TOOL_DOES_NOT_EXIST`.
  - `MaxToolError` → a summary with a retry hint.
  - Any other exception → "internal error, do not retry" (`:361-395`, `:485-528`).
  - A tool may return `ToolMessagesArtifact` to emit messages directly (`:537-540`).
- **Human-in-the-loop:**
  - *Dangerous operations:* `is_dangerous_operation` → `interrupt(ApprovalRequest)`. The proposal id is a uuid5 of conversation + tool call (`tool.py:109-126`, `:367-443`). The runner streams an `approval` event and stores card metadata in `Conversation.approval_decisions`. It deliberately does not call `aupdate_state`, so the checkpoint keeps its pending node (`runner.py:496-520`, `:763-792`).
  - Resume: `resume_payload` → `Command(resume={interrupt_id: payload})`. A reject with feedback rejects the whole batch. Stale pending approvals are auto-rejected (`runner.py:557-657`, `:823-828`).
  - *Client-side tools:* `request_client_execution()` → `interrupt(ClientToolCallRequest)`. The frontend runs the handler and resumes with `{action: 'client_tool_result', ...}` (`tool.py:445-461`; `maxThreadLogic.tsx:2477-2486`).
  - *Forms:* a `MultiQuestionForm` interrupt is answered with `resume_payload {action: 'form'}` (`runner.py:488-491`; `maxThreadLogic.tsx:2400-2419`).
- **How results reach the UI:**
  - The tool result is an `AssistantToolCallMessage` with `ui_payload={tool_name: artifact}`, streamed as `message`.
  - The frontend calls the mounted tool's `callback(toolResult)` for contextual tools and `TOOL_DEFINITIONS[...].onResult` (`maxThreadLogic.tsx:3350-3377`).
  - Static (mode-level) tools fire callbacks from the `AssistantMessage.tool_calls` args (`:3379-3386`).
  - Progress text inside a tool arrives as `update` events keyed by tool call id (`maxThreadLogic.tsx:3309-3315`).

## 5. State and persistence (LangGraph runtime)

- **`Conversation`** (`ee_conversation`, `products/posthog_ai/backend/models/assistant.py:30-156`):
  - Fields: `user`, `team`, `status` (idle/in_progress/canceling), `type` (assistant/tool_call/deep_research/slack), `title` (≤ 250), `topic`, `is_internal`, `approval_decisions`, `messages_json` (sandbox cache), `agent_runtime`, `task` FK.
  - `sandbox_task_id`/`sandbox_run_id` are deprecated.
- **Checkpoints:** `ConversationCheckpoint`, `…Blob` and `…Write` models (`assistant.py:159-200+`), written by `DjangoCheckpointer(BaseCheckpointSaver)` (`ee/hogai/django_checkpoint/checkpointer.py:61`). It is the global default checkpointer for every graph (`ee/hogai/core/base.py:20-21`, `:90-96`). `thread_id` = conversation id (`runner.py:534`).
  - **Compaction:** idle conversations are compacted after 7 days. It is opt-in by team id and currently limited to `team_id ≤ 2` (`ee/hogai/django_checkpoint/compaction.py:18-25`).
- **`AssistantState`** (`ee/hogai/utils/types/base.py:303-323`, `:426-442`, `:511-520`):
  - `messages` uses the `add_and_merge_messages` reducer.
  - Other fields: `start_id`, `graph_status`, `agent_mode`, `supermode`, `root_tool_call_id`, `root_tool_calls_count`, `root_conversation_start_id` (the summarized-window start).
  - **Long-conversation compaction:** above 400k tokens the root summarizes the history with Claude and inserts a summary `ContextMessage` (`executables.py:153-184`; `ee/hogai/core/agent_modes/compaction_manager.py:52`; `ee/hogai/utils/conversation_summarizer/summarizer.py:76`).
- **Turn lifecycle:**
  - The runner sets `status=IN_PROGRESS` for the whole stream and `IDLE` in `finally` (`runner.py:731-748`).
  - On an LLM or unhandled error it resets state with `get_reset_state()` and yields a `FailureMessage` (`runner.py:340-453`).
  - Already-persisted message ids are marked streamed so a resume does not resend them (`runner.py:566-569`).
- **Thread history:**
  - `GET /conversations/{id}/` uses `ConversationSerializer.get_messages`. LangGraph conversations return `messages_json` if set. Otherwise the serializer compiles the graph, replays the root checkpoint (`checkpoint_ns=""`) and enriches artifacts (`ee/hogai/api/serializers.py:61-100`, `:329-352`).
  - `pending_approvals` combines `approval_decisions` with interrupt payloads from the checkpoint (`:369-410`).
  - The list is ordered by `-updated_at, -id` and needs a non-null title (`ee/api/conversation.py:352-361`).
- **Titles:** `TitleGeneratorNode` runs in parallel with the main flow on the first message (OpenAI `gpt-5.6-luna`, low effort). It can also classify `topic` (flag), saves the row and emits `ConversationTitleAction` through the stream writer (`ee/hogai/core/title_generator/nodes.py:30-109`). The runner then re-yields a `conversation` event (`runner.py:683-688`, `:316-321`).
- **Cancellation:** `PATCH /cancel` → `AgentExecutor.cancel_workflow` (`ee/hogai/core/executor.py:317-359`). It does the following, then sets `IDLE` in `finally`:
  - Sets `CANCELING`, which nodes detect (§3).
  - Cancels the `conversation-{id}` workflow.
  - Cancels running `subagent-{id}-*` and `conversation-{id}-queued-*` workflows through a visibility query.
  - Clears the queue and deletes the Redis stream.
- **Mirror to tasks:** after each LangGraph turn, if a flag is on, the workflow starts a detached `ConversationMirrorWorkflow`. It copies the turn into a task "import run" S3 log, so the sandbox UI can render and resume the chat (`posthog/temporal/ai/chat_agent.py:165-180`; `products/posthog_ai/backend/conversation_mirror.py:1-14`).

## 6. LLM calls

| Use | Model | Where |
| --- | --- | --- |
| Root agent | Anthropic `claude-sonnet-4-6`, thinking budget 10,240, `max_tokens` 16,384, effort `medium`, interleaved thinking + fine-grained tool streaming betas, parallel tool calls | `ee/hogai/core/agent_modes/executables.py:102`, `:242-273` |
| Conversation summary | `claude-sonnet-5` | `ee/hogai/utils/conversation_summarizer/summarizer.py:76` |
| Title / topic | OpenAI `gpt-5.6-luna` | `ee/hogai/core/title_generator/nodes.py:83-98` |
| Memory nodes | `gpt-4.1`, `gpt-5-mini`, `gpt-6-luna` | `ee/hogai/chat_agent/memory/nodes.py:235`, `:310`, `:368`, `:441` |

- **Wrappers:** `MaxChatAnthropic` / `MaxChatOpenAI` extend the LangChain chat models with `MaxChatMixin` (`ee/hogai/llm.py:255-345`, `:604`, `:698`).
  - The mixin appends a project/org/user system message after the system block: project name, timezone, current datetime, org, user name and email, region (`llm.py:292-339`). It can be disabled with `inject_context`.
  - It sets billing flags and adds PostHog properties.
- **Gateway:** if `AI_GATEWAY_URL`/`AI_GATEWAY_API_KEY` resolve (`posthog/llm/gateway_client.py:291-309`), `MaxChatAnthropic` points `anthropic_api_url` at the internal Go ai-gateway. A direct "fallback twin" retries on gateway failure before any output (`llm.py:716-734`, `:458-560`; timeout `:60-64`). Gateway-served generations skip the local `$ai_generation` capture because the gateway records it (`llm.py:150-168`).
- **Traces:** `MaxCallbackHandler` sends LLM-analytics events with `$ai_session_id` = conversation id. It uses the regional client, and EU also sends to US (`ee/hogai/core/runner.py:182-233`).
- **Prompts:**
  - Root system prompt pieces live in `ee/hogai/chat_agent/prompts/` (`base.py`, `plan.py`). `ChatAgentPromptBuilder` and `ChatAgentPlanPromptBuilder` assemble them (`ee/hogai/chat_agent/prompt_builder.py:37-127`).
  - The second system message is core memory (`ee/hogai/core/shared_prompts.py`). Groups and billing context are mustache variables (`ee/hogai/core/agent_modes/prompt_builder.py:17-114`).
  - The first system message gets `cache_control` with a 1 h TTL, and the last human or tool message gets ephemeral cache control (`executables.py:186-189`, `:329-341`).
  - Prompting guidance for contributors: `ee/hogai/PROMPTING_GUIDE.md`.
- **Context injection on the first turn of each human message** (`AssistantContextManager._get_context_messages`, `ee/hogai/context/context.py:632-641`) adds three `ContextMessage`s before the start message (`:107-117`, `:667-671`):
  1. The mode prompt.
  2. The contextual-tools reminder.
  3. The formatted `ui_context` from the frontend. Dashboards and insights are executed and formatted within a char budget (`:238-260`).

  Identical context messages are deduplicated (`:660-665`).
- **Core memory:** the `CoreMemory` model per team (`assistant.py:239`), read by `_aget_core_memory_text`. It can be disabled by flag (`ee/hogai/core/mixins.py:31-43`). Memory onboarding and the memory collector nodes maintain it (§3). The `/remember` slash command also writes it.

## 7. Frontend (LangGraph path)

| Piece | Role |
| --- | --- |
| `frontend/src/scenes/max/maxGlobalLogic.tsx:258` | Global: conversation history list (`api.conversations.list`, `:313`), registered tool map (`:446-455`) |
| `frontend/src/scenes/max/maxLogic.tsx:395` | Scene and panel state; loads a conversation (`:892`) |
| `frontend/src/scenes/max/maxThreadLogic.tsx:746` | Per-thread logic. `askMax` builds `contextual_tools` from mounted tools and `ui_context` from `maxContextLogic.compiledContext` (`:2085-2088`), handles auto-reject of pending approvals (`:2143-2157`), then dispatches `streamConversation` (`:2190-2203`) |
| `streamConversation` listener (`maxThreadLogic.tsx:1272-1699`) | Optimistic human bubble (`:1326-1334`). `api.conversations.stream` POST with an `AbortController` (`:1471-1488`; client at `frontend/src/lib/api.ts:6690-6709`). Reads the body with `eventsource-parser` (`:1490-1518`). Retry/409/402/429 handling (`:1519-1676`) |
| `onEventImplementation` (`maxThreadLogic.tsx:3274-3478`) | Maps SSE events to thread actions. Messages with a `temp-`/missing id are "loading" and replaced in place. Completed messages replace from the last completed index (`:3387-3413`) |
| `frontend/src/scenes/max/maxContextLogic.ts:300`, `:857` | Collects scene `maxContext` selectors into `MaxUIContext` (see `frontend/src/scenes/max/README.md`) |
| `useMaxTool` / `<MaxTool>` (`frontend/src/scenes/max/useMaxTool.ts:114-160`) | Registers a contextual tool (identifier, context, callback) in `aiShellLogic`. LangGraph only |
| `frontend/src/scenes/max/max-constants.tsx:233` | `TOOL_DEFINITIONS` (display name, icon, `onResult`, product, flag) |
| `frontend/src/scenes/max/Thread.tsx:122-231` | Branches on `agent_runtime`: the sandbox renders `ThreadView` bound to `runStreamLogic` (`:160-175`). LangGraph uses `LegacyThread` (`:231`) |
| `Thread.tsx:999-1079` | `ToolCallsAnswer`: `todo_write` → `PlanningAnswer`. Other tools → `LangGraphActivity` cards with optional widgets (recordings, replay vision) |
| `DangerousOperationApprovalCard.tsx`, `messages/*` | Approval cards and visualization/notebook/form presenters |
| Cancel | `stopGeneration` → `api.conversations.cancel` (LangGraph) or `cancelSandboxRun` (`maxThreadLogic.tsx:2212-2216`) |

## 8. Sequence: one message (LangGraph runtime)

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant FE as maxThreadLogic (kea)
    participant API as ConversationViewSet.create
    participant EX as AgentExecutor (Django)
    participant T as Temporal chat-agent
    participant A as process_chat_agent_activity
    participant G as LangGraph AssistantGraph
    participant LLM as Anthropic (via ai-gateway or direct)
    participant R as Redis stream conversation-stream:{id}
    participant PG as Postgres (Conversation, checkpoints)

    U->>FE: askMax(prompt)
    FE->>FE: collect contextual_tools + ui_context, add optimistic human bubble
    FE->>API: POST /conversations/ {content, conversation, trace_id, ui_context, contextual_tools, agent_mode}
    API->>PG: get or create Conversation (user+team check, quota, throttle)
    API->>EX: astream(ChatAgentWorkflow, inputs) inside SSE response
    EX->>R: DEL stale stream
    EX->>T: start_workflow id=conversation-{id} (USE_EXISTING)
    T->>A: execute activity (30 min, heartbeat)
    A->>PG: status=in_progress; load checkpoint (DjangoCheckpointer)
    A->>G: graph.astream(state, stream_mode=[values, custom, messages])
    par title
        G->>LLM: gpt title/topic
        G->>PG: save title
    and main
        G->>G: slash command? else Send(ROOT, MEMORY_COLLECTOR)
        loop root <-> tools (<=24 calls)
            G->>LLM: Claude Sonnet + system prompts + context messages + bound MaxTools
            LLM-->>G: streamed chunks / tool_calls
            G->>G: ROOT_TOOLS x N (MaxTool._arun_impl, maybe interrupt for approval)
        end
    end
    G-->>A: updates -> stream processor -> (event, message)
    A->>R: XADD each event (+ heartbeat)
    EX->>R: XREAD from 0 (block 50ms)
    R-->>EX: StreamEvent
    EX-->>API: AssistantOutput
    API-->>FE: SSE event: conversation/message/update/status/approval (+ keepalive)
    FE->>FE: onEventImplementation -> replace/append messages, tool callbacks
    A->>PG: checkpoint writes; status=idle
    A->>R: STREAM_STATUS complete (or start queued workflow)
    EX->>R: DEL stream
    FE->>U: rendered reply, tool cards, approval card
```

## 9. Sandbox runtime ("PostHog AI 2.0") in brief

- **Opt-in:** `SandboxModeToggle` sets `isSandboxMode` for a fresh conversation (`frontend/src/scenes/max/components/SandboxModeToggle.tsx:18-35`). An inbox "Open task" bind forces sandbox mode too (`maxThreadLogic.tsx:2159-2165`). The runtime is fixed once the conversation exists.
- **Send:** the `streamConversation` sandbox branch does the following:
  - Echoes the message into `runStreamLogic` and merges legacy `sandboxAttachments` with `attachedContextLogic` items into `attached_context`. A selected agent mode becomes an `instructions` note (`maxThreadLogic.tsx:1336-1409`).
  - Calls `api.conversations.open` (`:1417-1425`; client at `frontend/src/lib/api.ts:6720-6744`).
  - Hands the returned `(task_id, run_id)` to `openSseForRun` (`:1435-1442`).
- **Backend `open`** (`ee/api/conversation.py:732-759`):
  - Checks quota and `get_posthog_ai_access_decision`, then creates the row as `agent_runtime=sandbox` (`:761-796`).
  - Auto-selects a repository for the first message (`:798-813`), then calls `SandboxSession.open` (`products/posthog_ai/backend/message_routing.py:124-180`), which branches:
    - No content → warm a run.
    - No task → `create_and_run_task(profile=POSTHOG_AI, mode="interactive")`. It seeds `PostHogAIRunState` with the system prompt and context, links the task under a row lock, then calls `dispatch_task_processing_workflow(posthog_mcp_scopes="full")` (`:256-348`).
    - Run queued or in progress → `signal_task_followup_message` to the live workflow (`:350-404`).
    - Terminal run → a successor run (`:406-475`).
- **Context wrapping:** `ContextService.wrap_user_message` prefixes `<posthog_trusted_context>` (`instructions` only) and `<posthog_untrusted_context>` blocks. Entities already sent earlier are pruned (`products/posthog_ai/backend/context_wrapper.py:73-155`; `message_routing.py:159-162`). The client-side equivalent is `wrapWithPosthogContext` (`products/posthog_ai/frontend/utils/posthogContextBlock.ts:129`).
- **Prompt and model:** `PromptService.build()` returns a Claude Code `preset` system prompt with PostHog AI text appended (`products/posthog_ai/backend/services/system_prompt/service.py:39-50`; text at `prompt.py:24`). The `POSTHOG_AI` task profile allows overriding `model`, `adapter` and `reasoning_effort`. It sets MCP scopes to `full`, enables MCP store servers, and uses an inactivity timeout of 10 minutes (`products/posthog_ai/backend/task_profiles.py:18-62`). Tools are PostHog MCP tools (`products/<name>/mcp/tools.yaml`) reached through the agent's `exec`, not `MaxTool`s (`products/posthog_ai/README.md`, "There is no backend integration API").
- **Transport:** `runStreamLogic.openSseForRun` (`products/posthog_ai/frontend/logics/runStreamLogic.ts:4994-5230`) does the following:
  - Resolves a proxy target through `stream_token` (`:277-299`). If none is returned, it falls back to Django `GET tasks/{t}/runs/{r}/stream/` (`frontend/src/lib/api.ts:5225-5265`; server `products/tasks/backend/presentation/views/api.py:4456-4480`).
  - Resumes with a `Last-Event-ID` header and capped exponential backoff of 2–30 s (`runStreamLogic.ts:309-313`).
  - History comes from the run's `logs/` snapshot (`api.py:3571`).
  - The `stream-end` sentinel ends the stream (`runStreamLogic.ts:238-243`).
- **Rendering:** `foldLogToThread` is a pure projection of the append-only ACP log (`runStreamLogic.ts:1914`). Tool cards come from `toolRegistry` / `lookupToolRenderer` (`products/posthog_ai/frontend/components/tool/toolRegistry.tsx:190-203`), filled from the central manifest `frontend/src/posthogAiToolRenderers.ts`. Permissions are parsed by `parsePermissionRequestFrame` (`runStreamLogic.ts:1025`) and routed through `policy/toolPolicy`.
- **Control:** cancel, permission replies and warm release all go through `POST tasks/{t}/runs/{r}/command/` (`api.py:3755-3800`; client `runStreamLogic.ts:5484`, `:5527`), not the conversations API (`ee/api/conversation.py:860-861`).
- **History:** sandbox conversations return `messages: []` from the conversations API, and the UI loads the run log instead (`ee/hogai/api/serializers.py:313-338`).

## 10. Open questions and things I could not confirm

1. **Which runtime dominates in production.** New rows default to `langgraph` (`assistant.py:137`). Sandbox needs the flag plus a user toggle, or the today-rail-nav path through `aiShellLogic.effectivePhaiView` (`frontend/src/layout/ai/aiShellLogic.ts:115-125`). The docs call LangGraph frozen, but I could not tell rollout share from code.
2. **Dead gateway branch:** `AgentExecutable._get_model` builds `MaxChatAnthropic(**model_kwargs)` in both branches of `if resolve_ai_gateway_config() is not None` (`executables.py:263-266`). Routing actually happens in `MaxChatAnthropic._via_ai_gateway`, so this looks like a leftover. Unverified whether that is intended.
3. **Concurrent readers on one Redis stream:** every `stream_conversation` deletes the stream in `finally` (`executor.py:278`). Two tabs streaming one conversation could cut each other off when the first reader ends. I did not test this.
4. **Queued-turn continuity:** I inferred that the open SSE carries on into a queued turn, because the activity skips `mark_complete` and the next workflow reuses `stream_key` (`chat_agent.py:294`, `:335-351`). I did not trace whether the reader's 30-minute `CONVERSATION_STREAM_TIMEOUT` or the frontend lock ends sooner.
5. **Sandbox LLM provider and gateway:** the sandbox agent runs `@posthog/agent` (Claude Agent SDK or Codex) outside this Python stack. I did not confirm from this repo whether its model calls go through the ai-gateway.
6. **Misleading error text:** `open` raises "This conversation is not on the sandbox runtime." when *access* is denied (`ee/api/conversation.py:740-741`). That wording looks like a copy slip.
7. **Model ids:** `claude-sonnet-4-6`, `claude-sonnet-5`, `gpt-5.6-luna` and `gpt-6-luna` are read verbatim from code. I did not check them against provider catalogs.
8. **Memory collector behaviour:** I did not read `MemoryCollectorNode` in depth. Its tool loop and write path to `CoreMemory` are summarized from graph wiring only (`graph.py:93-111`).
9. **Research agent:** `ee/hogai/research_agent/` shares the executor and Redis pipeline (`ee/api/conversation.py:561-578`). I did not map its graph.
