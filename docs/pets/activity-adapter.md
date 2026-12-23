# The activity adapter

`integration/activity-adapter-v1.mjs` turns Clui's typed session events into one primary action, a status label and structured detail for the pet to show. `integration/feature-routing-v1.json` is its written policy: what each event and each action means, priorities, required host hooks and known limits. Everything here is read from those two files in the bundle.

The adapter only maps events. It opens no window and subscribes to nothing. Clui has to feed it correlated events and connect the hooks below; copying its action table alone gives none of these semantics.

## Clui runs a fork

The upstream adapter is the baseline, kept byte-identical in `src/pet/vendor/upstream/`. Clui's pet code runs a fork of it, because the upstream module:

- has no way to export or restore a session's state, which a pet attaching to a running session needs;
- overwrites a session's history when `openSession` is called again for the same handle;
- never ends the turn on a local command's result (`localCommand` set), so `/usage` would leave the pet busy;
- lists exactly the 48 DomainEvent types Clui had at `ede8f1a` (`DOMAIN_EVENTS`) and ignores any type not in that list. Clui's `DomainEvent` union in `src/shared/events.ts` has grown since (for example `model-replied`), and the fork must route or explicitly ignore every type in it.

The fork's own divergence note, beside it, names the upstream hash and every change, and is the authority on how the fork differs. The rest of this page is the upstream contract the fork keeps.

> Unverified at time of writing: the fork (planned as `src/pet/lib/activity.mjs`) and its divergence note did not exist yet.

## Lifecycle and output

```js
import {PetActivityAdapter, PetActivityPlayer} from './vendor/upstream/activity-adapter-v1.mjs'

const adapter = new PetActivityAdapter({now: () => performance.now()})
adapter.openSession(handleId, {generation})
adapter.beginTurn(handleId, userTurnId)
adapter.select(handleId, relatedSideHandles)
const view = new PetActivityPlayer(manifest, adapter)

adapter.ingest({handleId, generation, turnId: userTurnId, eventId, event})
const state = view.update(msSinceLastUpdate, performance.now())
// state.frame is {source, index}: draw it as in rendering.md
// show state.statusLabel beside the pet and expose it to accessibility
```

This sequence was run in Node against the installed bundle with the `clud` manifest: a Bash `tool-use-start` gives `primary.action` `bash`, a Write `permission-request` takes over as `permission` with `attentionCount` 1, and re-sending an `eventId` is rejected.

### Constructor

`new PetActivityAdapter({now = () => performance.now(), outcomeMs = 1400})`. `now` must be monotonic. `outcomeMs` is how long an outcome notice owns the display, at least 100; it throws `RangeError` below that.

### Session and turn

| Call | Rule |
|---|---|
| `openSession(handleId, {generation})` | `generation` is an integer. Call it with a new generation whenever the CLI process is replaced. The first session opened becomes the selected one |
| `closeSession(handleId)` | When the session goes away. Background-task tombstones live until this or a new generation, so a long session holds metadata proportional to its task history |
| `beginTurn(handleId, turnId)` | Only for a new user request, never for each `message-start`. Cancels the previous turn's open tools |
| `select(handleId, relatedHandles)` | Which session drives the sprite, and which related side sessions' attention may take over. Unrelated sessions are ignored. Throws if `handleId` isn't open |

### Ingesting events

`ingest({handleId, generation, turnId, eventId, event})` returns `true` when it accepted the event and `false` when it dropped it. It drops an event when:

- the handle isn't open, or `generation` isn't the session's current one;
- `event.type` isn't in `DOMAIN_EVENTS`;
- a turn event, or a result that belongs to the user, arrives with a `turnId` other than the session's current one;
- its `eventId` was already seen. The window is the last 512 ids per session, so replaying older history needs a rebuild or a new generation, not a re-send.

Pass the typed `DomainEvent` payload, not a raw CLI envelope. Capture the handle, generation and turn when work starts; a callback must send the values it captured, not whatever is current when it fires.

A result counts as the user's when it is neither `fromTaskNotification` nor `fromPeer`, or when `answersUser` is `true`. A background or peer result can't finish the user's request otherwise. `sendNowPending` on a result keeps the turn busy and holds back its outcome cue.

### The snapshot

`view.update(deltaMs, now)` returns the adapter's snapshot plus `frame` and `dismissed` from the player.

| Field | Contents |
|---|---|
| `primary` | `{action, semantic, episode, owner, handleId}`. `owner` is `attention`, `operation`, `turn`, `background`, `notice` or `idle` |
| `statusLabel` | Notice text and the `Watching (N)` or `Background work (N)` label, joined with ` · `. Can be empty |
| `attentionCount` | Open requests across the selected and related sessions |
| `backgroundCount` | Running background tasks and workflows |
| `monitors` | `[{taskId, handleId, wakes, sharedWake}]` for running Monitors |
| `notices` | Active outcome notices, newest first, with `expiresAt` |
| `nextDeadline` | When the next notice expires, or `Infinity` |
| `frame`, `dismissed` | From the transition player |

Snapshots carry identifiers and semantics only, never transcript text, tool arguments, URLs, paths or attachment bytes. Keep those out of the pet's process too.

Replace the visible and accessible label with `statusLabel` on every update; an empty string clears it. It is how outcomes that share a pose stay distinguishable. It is not enough on its own: an open permission with no background work has `attentionCount` 1 and an empty `statusLabel`, so the host's label must also say when attention is pending.

Don't switch the sprite to `wait-mixed` just because background work exists. Background work shows in the label while foreground work keeps the sprite.

### Scheduling

After each accepted event, call `view.update`. Also schedule an update at `nextDeadline` when it is finite, and at the next frame boundary the renderer needs. Pass a monotonic delta.

Consecutive snapshots with the same primary action and episode keep the playhead and props. A higher-priority primary interrupts and cleans up the visible action without completing its operation; see [rendering.md](rendering.md#the-transition-player). If the tool's real result arrived during the interruption, the operation is not resumed.

When a finite cue (scheduling, worktree creation) acknowledges an operation that is still running after the clip, `PetActivityPlayer` continues with `generic-tool` until the real result, so `player.id` and `primary.action` differ. Pick reduced-motion stills from the player for that reason.

## Priorities

From `feature-routing-v1.json` `priority`, highest first. The adapter breaks ties among attention requests oldest first, and among everything else newest first.

| Priority | Candidate |
|---|---|
| 100 | Attention: permission, question, login, plan approval, elicitation, browser site and login requests |
| 90 | Automatic permission checking |
| 85 | Accepted drop receipt |
| 80 | Compaction |
| 75 | API retry, agent launch |
| 70 | A running foreground tool |
| 50 | Terminal outcome notice |
| 45 | Background, Monitor, workflow, peer and surface notices |
| 40 | Task list changed, plan mode entered or left (set in the adapter; the routing file's table has no 40 row) |
| 30 | Foreground stream: `thinking` or `responding` |
| 10 | Running background task |

## Outcomes

A terminal outcome has already happened before its notice starts. The notice owns the display for `outcomeMs` (1,400 ms by default) and then expires through the normal cleanup. Expiry is not a timeout that decides the operation succeeded, and it never resolves a request.

`outcomeOf(event)` classifies a tool result or turn result:

| Result | Outcome | Cue action |
|---|---|---|
| `notRun`, or `endReason.kind` `unchecked` | `not-run` (the call didn't execute; not a safety verdict) | `blocked` |
| `stopped`, or `endReason.kind` `stopped` or `cut` | `stopped` | `stopped` |
| `isError`, or `endReason.kind` `failed` | `failed` | `blocked` |
| `endReason.kind` `max-turns`, `budget`, `early` | that kind | `blocked` |
| anything else | `success` | `success` |

A successful tool result plays no cue; its tool simply ends. Other cues and their labels, from the adapter's label table:

| Source | Label |
|---|---|
| `rate-limit` with `info.status` `rejected` and no `extraUsage` | Rate limit reached (a warning, or a rejection with extra usage on, cues nothing) |
| `compact-status` `failed` | Compaction failed |
| `cli-message` with `blocked` | Prompt did not run |
| `error` with severity other than `info` | Process error |
| `process-exit` code `0` / non-zero / `null` | Process ended / Process failed / Process ended; status unknown |
| Background task terminal | Background work completed, failed or stopped |
| Running task missing from `bg-tasks-changed` | Background work no longer running; status unknown |
| Workflow end | Workflow completed, failed or stopped |

`api-retry` shows `retry` until real progress or a terminal result clears it. Progress events (message start, deltas, tool start and stop, turn complete, context usage, process exit) clear it.

`process-exit` also cancels the session's open tools and checks, cancels every open attention request, and marks running background tasks as ended with unknown status.

## Host hooks

`feature-routing-v1.json` `requiredHostHooks` lists 12. In Clui terms:

### Attention

- `permission-request` and `elicitation-request` open attention; `attentionAction(toolName)` picks the pose (`AskUserQuestion` and `McpElicitation` ask, `ExitPlanMode` plan approval, `BrowserLogin` login, everything else permission). A URL-mode elicitation stays a question unless a real authentication request says it is a login.
- Call `resolveAttention(handleId, requestId, {generation, cancelled})` only after the answer actually reached its owner. A `permission-cancel` event resolves it inside `ingest`. A tool result never resolves a request, including a browser tool's `WAITING`.
- A request can outlive the tool call that raised it. Keep it until that request resolves or is cancelled.
- Forward the browser's `site-request` and `login-request` with `browserEvent({handleId, generation, event})`. It returns `false` for every other browser event type.

### Monitor and background tasks

- A `bg-task-started` is a Monitor when its `taskType` is `monitor_ws` or its tool was `Monitor`, even if the launch result came first. A Monitor shows `surface-inspect` with the `Watching (N)` label, and the label persists while foreground work holds the sprite.
- Call `monitorStoppedByUser(handleId, taskId, {generation})` before sending the user's stop. A killed Monitor without that call is "Monitor ended", not "Monitor stopped". A task missing from an authoritative `bg-tasks-changed` list is "no longer running; status unknown", never success.
- A wake (`result` with `fromTaskNotification` and no `wokenRunId`) with several Monitors running marks them all `sharedWake` and labels the source uncertain.
- `bg-task-updated` has no run id, so deliver events in order within a generation. A terminal task can't be restarted by a delayed start with the same or no run id; reusing a task id needs a distinct `runId`.

### Surfaces

Call `surfaceReply({handleId, generation, turnId, requestId, reply, kind, artifact})` at the typed `SurfaceReply` boundary, with the real `reply.outcome`:

| `outcome` | Cue |
|---|---|
| `shown` | `present`, or `diff` when `kind` is `diff` |
| `prepared`, `deferred`, `pane-closed` | `prepare-document`, `prepare-visual`, `prepare-sheet` or `prepare-preview`, by `artifact` |
| `unavailable` | `blocked` |

`artifact` is `document`, `visual`, `sheet` or `preview`, from known surface metadata. It is dropped unless `turnId` matches the session's current turn. Don't parse prose tool results, and don't infer reading or editing from a surface opening. `surface_state` is metadata inspection only.

### Draft insertion

A drop receipt plays only after items were actually inserted into the intended draft. A DOM `drop` event or Composer's `attach()` returning `true` is not evidence. Dropping never sends a message.

```js
import {acceptedDropReceipt} from './vendor/upstream/activity-adapter-v1.mjs'

const receipt = acceptedDropReceipt({
  handleId: originalHandle,
  dropId,
  alive: !!destinationAfter,
  inputs: routedInputs,
  results: addToDraftResults,
  attemptedAttachments: processedAttachments,
  beforeAttachments: destinationBefore.draftAttachments,
  afterAttachments: destinationAfter?.draftAttachments ?? []
})
if (receipt) adapter.acknowledgeInsertion(receipt, {generation: originalGeneration})
```

- Only `{status: 'added', id}` results count (Clui's `AddRefResult`); `duplicate`, `cap`, `budget`, `invalid`, missing and refused items don't. A `folder` input, or a `path` input with `target: 'folder'`, counts as a folder; `image` as an image; the rest as files.
- An inline attachment counts only when its id is absent before and present after the insertion. Take both snapshots of the same destination synchronously around the store change.
- Use the original destination's handle and generation, even if the conversion finished after the selection changed. A removed destination gets no receipt (`alive` false returns `null`).
- A mixed drop gives one receipt cue and a label listing each accepted kind after `Added:`. The same `dropId` never replays.

### Browser tab state

The routing contract's `browserEventPolicies` cover more than the two request types the adapter handles. These need host normalization, correlated by handle, generation, tab and a stable per-state instance, and cleared on the matching resolution, tab close or process exit:

| Tab state | Pose |
|---|---|
| Hardware login wall during an agent operation | `login` |
| Local-network consent | `permission` |
| Explicit user takeover of an active agent browser operation | `wait-mixed`, labelled |

`tool-tab` binds a tool call to its tab. A user opening a tab, browsing by hand, typing into a page or a credential fill never creates agent activity. `filled` and `user-input` are explicit no-ops.

## Routing coverage

`feature-routing-v1.json` classifies all 48 upstream DomainEvent types (28 change state or cue, 20 explicit no-ops) and all 58 action ids. Its `sourceCommit` is `ede8f1af3c70df0402440b058ee87a1c1ca338f0`, and `sourceHashes` holds the hashes of the seven Clui source files it was checked against at that commit. Those hashes describe that commit, not current Clui.

Tool names map through `actionForTool(name, input)`: for example `Read` to `read-document`, `Bash` to `bash`, `Agent` and `Task` to `launch-agent` when `run_in_background` is true and `wait-mixed` otherwise, any `mcp__clui-browser__` tool to `browser`, other `mcp__` tools to `mcp`, and anything unknown to `generic-tool`. The CLI's and MCP servers' tool lists change, so the `generic-tool` fallback stays necessary.
