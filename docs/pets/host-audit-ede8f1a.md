# Host audit before integration (historical)

> Historical record. This audit was made on 9 December 2026 against Clui commit `ede8f1af3c70df0402440b058ee87a1c1ca338f0` (`ede8f1a`), the same snapshot the routing contract's `sourceCommit` names. Every line reference below is to that commit; read them with `git show ede8f1a:<path>`, not against the current tree. Findings describe Clui as it was then. Check current code before acting on any of them.

The audit checked whether Clui, before any pet code existed, could supply what the bundle's activity adapter and renderer need. It found one Clui defect, one routing policy gap, and a list of host work. It found no asset defect, and none of its findings needed new artwork.

## Findings

### H1 · P2 · Process exit left dead requests and automatic checks visible

At `ede8f1a`, the store's `process-exit` handler (`src/renderer/src/store.ts:4356`) cleared busy and compaction, marked the session exited, and retired background tasks and monitors. It did not clear `pendingPermissions` or `checkingTools`, or give unfinished tool rows a terminal state. After an abrupt CLI exit during a Write permission request, the sidebar still said "Needs you: Allow Write" and the Gate stayed mounted; an exit during an automatic check left the row saying "checking". Feeding real `permission-request` and `permission-check` events before exits with code `0`, `1` and `null` reproduced all six cases.

The upstream adapter already clears these states on `process-exit`, so installing it over the unfixed store would have left the pet and Clui's own UI disagreeing about whether the user was needed.

Later: `f2a5ab0` ("End what a dead session process left open") addressed this in the store.

### H2 · P2 · Browser tab state had no routing policy

The adapter's `browserEvent` accepts only `site-request` and `login-request`. Clui's `tab-state` patches also carried three states the audit found no policy for:

| State at `ede8f1a` | Source | Existing pose that fits |
|---|---|---|
| `loginWall: 'hardware'` (security key, device-bound passkey) | `src/shared/browser.ts:20`, `src/main/browser/manager.ts:265` | `login`, when the agent's operation needs the user to sign in |
| `netAsk` (local-network consent) | `src/shared/browser.ts:22`, `src/main/browser/manager.ts:743` | `permission`, when in the pet's attention scope |
| `drive: 'user'` (user took over the browser) | `src/shared/browser.ts:2`, `src/main/browser/manager.ts:779` | a labelled wait only if agent work is actually paused |

Upstream then added the policy to `feature-routing-v1.json` (`browserEventPolicies`, summarised in [activity-adapter.md](activity-adapter.md#browser-tab-state)). The host normalization itself is Clui's to build.

## Host work the audit listed

At `ede8f1a` Clui had no pet registry, player, adapter, renderer, asset copy, settings, IPC channel or window. The audit's list of what integration would need:

| Area | Requirement |
|---|---|
| Packaging | Ship the registry-selected manifests, their WebP strips and spawn tokens, and every integration module, with paths preserved and hashes checked. No masters or provenance |
| Event identity | `TaggedEvent` carried only `handleId` and `event` (`src/shared/ipc.ts:186`). Stable process generations, user-turn ids and replay ids had to be captured where they originate. The process guard in `src/main/cli/session.ts:195` was internal |
| Subscriptions | Attach to the typed event subscription (`src/renderer/src/store.ts:1864`), selection and side-session changes, browser events, process lifecycle and real user sends. A `message-start` is not a new user turn |
| Attention | `respondPermission` dequeued optimistically (`src/renderer/src/store.ts:3505`), its IPC returned `Promise<void>`, and the CLI write could return silently when the child was gone (`src/main/cli/session.ts:671`). "Answer accepted" had to be defined before it could resolve pet attention |
| Surface outcomes | Keep the typed `SurfaceReply` (`src/renderer/src/store.ts:1847`) and its five outcomes, with the original turn and generation in async callbacks |
| Drops | Use per-item insertion results and attachment identity before and after (`src/renderer/src/components/Composer.tsx:138`). `attach()` returning `true` didn't prove anything was inserted |
| Monitor | Track the task apart from its launch result and foreground work; hook the user's stop intent (`src/renderer/src/store.ts:3383`) |
| Display | 512 logical stage, native cells, DPR, one floor origin per avatar, async decode with episode guards, bounded residency, a visible and accessible `statusLabel` |
| Lifecycle and accessibility | Pickup, lost capture and landing; transparent completed dismissal; return from hidden; session changes; reduced-motion changes; timer suspension. Clui's CSS reduced-motion support does not pick pet stills |
| Acceptance | The installed host on light and dark desktops at 84, 112 and 140 nominal px, high DPI, focus, minimize and restore, Spaces and fullscreen, display changes and quit. Measured idle and active CPU, decode latency, memory and GPU residency. Reference tests establish none of these |

Later: `93092fc` ("Keep a Gate up until main says its answer landed") changed the attention answer path, and `7583ca5` ("Install the locked pet assets before packaging") added the asset install. The rest of the list is integration work.

## Animation coverage

The audit's routing inventory had 61 cases (all 18 of Clui's browser tools at the time, the core tool families, foreground and background agents, blocking and non-blocking waits, and fallbacks for unknown tools), and every route ended at an existing action. Its conclusions:

- Monitor needs no new art. `surface-inspect` with the `Watching (N)` label shows watching, `receive-message` with "Monitor event received" shows a wake, and `stopped` or `blocked` with the precise label shows end, stop or failure.
- Browser navigation, snapshots, screenshots, input and debug reads all reuse `browser`.
- Failure, stopped, not-run, retry and limit outcomes work with existing art plus their labels.
- `TaskStop`, `ListAgents` and `ReportFindings` fell back to `generic-tool`. Mapping them to `tasks` or a presentation cue would be a routing refinement, not new art. A `TaskStop` call must not claim the target stopped before that is confirmed.
- Settings, history, costs, context metadata, navigation and nested tool events need no animation.

## What it verified

At `ede8f1a`: the existing Clui suite passed (4,375 tests), both TypeScript projects type-checked, and the seven source hashes in the routing contract matched. A review of 348 runtime frames from six avatars at nominal 84 px on alternating light and dark backgrounds found no new defect; that was not a full animation review. No pet rendering or performance was measured, because no pet host existed.
