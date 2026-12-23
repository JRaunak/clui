# Loading and drawing a pet

How to turn a registry entry into pixels: which files to load, the stage geometry, where the pet sits on screen, how playback and cleanup work, and what reduced motion changes. Field names are described in [README.md](README.md#what-the-bundle-contains). Function signatures here are from the bundle's `integration/roster-renderer-v1.mjs`, `frame-playback.mjs` and `transition-player-v2.mjs`.

## Load one avatar

1. Read `references/runtime-roster.json` from the bundle root and pick the `avatars[]` entry by `id`.
2. Load `entry.manifest` and check its SHA-256 against `entry.manifestSha256`. A mismatch is an error; there is no fallback avatar.
3. Resolve each source's `src` relative to the manifest's directory (the package directory). Every file the avatar can use is listed in `entry.files` with its hash.
4. Load the still map at `registry.reducedMotion.path` and validate this avatar's entry before using it (see [Reduced motion](#reduced-motion)).

Load only the active avatar and the strips it needs now, in a bounded cache. Never decode the whole roster.

## The stage

Every frame is drawn on a 512 × 512 logical stage. Sources come in two cell sizes, 512 × 512 and 256 × 256 (`kleaf` and `detective-conan` use both). A source cell is drawn at its native size, centered on the stage: a `[w, h]` cell goes at `[(512 - w) / 2, (512 - h) / 2]`.

The stage scales by `nominalPetSize / 256`, where `nominalPetSize` is the pet's nominal size in CSS px. At a nominal 112 px:

| Source cell | Drawn at | Drawn size |
|---|---|---|
| 512 | (0, 0) | 224 × 224 |
| 256 | (56, 56) | 112 × 112 |

The whole stage is 224 CSS px square. The margins around the character hold props, bubbles and movement. Never crop to the middle 256, fit to opaque bounds, re-register, or recenter individual poses. Registration is already baked into the pixels.

`roster-renderer-v1.mjs` exports `LOGICAL_STAGE` (512) and `NOMINAL_BASE` (256).

## Drawing a frame

Set the canvas CSS size to `512 * nominalPetSize / 256` and its backing `width` and `height` to that times `devicePixelRatio`. Then:

```js
import {drawRosterFrame} from './vendor/upstream/roster-renderer-v1.mjs'

// frame is {source, index} from the player; image is that source's decoded strip
const source = manifest.sources[frame.source]
drawRosterFrame(ctx, image, source, frame.index, nominalPetSize, devicePixelRatio)
```

`drawRosterFrame(ctx, image, source, index, nominalSize = 112, dpr = 1)` clears the whole backing canvas, sets the DPR transform, turns off image smoothing, and draws cell `index` of the horizontal strip at the centered placement. It returns that placement. It throws `RangeError` on a bad DPR, a cell larger than 512, or an index outside `0 .. source.frames - 1`.

`sourcePlacement(source, nominalSize)` returns the same placement without drawing: `{x, y, width, height, canvasSize}` in CSS px.

Decode a strip before drawing it. Decoding is asynchronous, so tag each decode with the episode it was started for and drop the result if a newer episode has taken over. Keep the canvas and the window transparent.

## Placing the pet on a floor

To stand pets on a shared floor line, compute one stage origin per avatar:

```js
import {stageOriginForGround} from './vendor/upstream/roster-renderer-v1.mjs'

const origin = stageOriginForGround({centerX, floorY}, entry.idleSoleY, nominalPetSize)
// {x, y, width, height}: where the full stage goes, in the same units as centerX and floorY
```

`idleSoleY` is the lower boundary of the idle pose's soles on the 512 stage, measured and reviewed per avatar. At nominal 112, `clud` (`idleSoleY` 374) with `centerX` 500 and `floorY` 800 gets `{x: 388, y: 636.375, width: 224, height: 224}`.

The origin is fixed for the avatar. It is not a per-frame correction: sitting, leaning, pickup, hops and departures keep their drawn movement relative to it. If the native window needs integer bounds, round the window and carry the fractional remainder inside the canvas.

Take `idleSoleY` from the registry. The ground map (`registry.groundAnchors.path`) has matching `groundY` values and the measurement detail, but its `runtimeManifestSha256` fields were recorded against earlier manifests and don't match the current ones for 9 of 12 avatars. Don't gate on them.

## Ben 10 spawn tokens

`flamevine`, `echo` and `dino` have a `spawnToken` in their manifest: a small token image (`src`, `size` `[147, 147]`, `nominalSizeBase` 256) dragged before the pet hatches. Its fields include `tokenHotspot`, `sceneHotspot`, `sceneCell` and `action` (`"hatch"`).

```js
import {spawnPlacement} from './vendor/upstream/roster-renderer-v1.mjs'

const {token, scene, action} = spawnPlacement(manifest.spawnToken, [x, y], nominalPetSize)
```

`token` is where to draw the token so its hotspot sits under the pointer. `scene` is the stage origin for the arrival, computed from the drop point and `sceneHotspot`. This is a separate positioning mode: don't also apply the floor origin. A spawn token is not a file drop.

## Playback

An action's frames and timings live in its manifest `phases`. Don't assume six frames or a fixed rate.

- `entry` runs once, then moves to `hold` if the action has one, otherwise to `sample`.
- `hold` loops or stays `static` until its owner ends it. A static phase has one frame and no time limit.
- `sample` is a finite clip (`once`) or a loop.
- `exit` is the transition out when an action completes. An action with `interruptionPaths` in its policy takes its cleanup frames from there instead.

`frame-playback.mjs` exports `samplePhase(phase, elapsedMs)`, which returns `{frame, finished, nextChangeMs}` for a single phase. A clip finishing doesn't mean the operation it shows succeeded; only the owner's real result ends a `hold` or a looping `sample`.

### The transition player

Use `TransitionPlayer` from `transition-player-v2.mjs` for anything beyond a single phase. It owns cleanup: when an action is interrupted or ends early, it plays the frames that remove whatever props that action had already put on stage, using the manifest's `reviewTransitionPolicy` (`interruptionPaths` per reached phase and frame, `interruptionDurationsMs[reason][phase][position]`, `cleanupFrameMs` as the fallback), before `onComplete` or `onCancel` takes over.

| Member | Does |
|---|---|
| `new TransitionPlayer(manifest)` | Starts on `idle` |
| `start(id, episode)` | Starts an action. Same action and episode again is a no-op, so the playhead and props are kept. Otherwise any needed cleanup runs first |
| `finish('complete' \| 'cancel', episode)` | Ends the current action, only if `episode` matches. A stale episode is ignored |
| `acknowledgeDrop(id, hoverEpisode, receiptEpisode)` | Turns a `drop-hover` into a `drop-file`, `drop-image` or `drop-folder` receipt |
| `advance(ms)` | Moves time forward by a monotonic delta |
| `frame()` | The current `{source, index}` |
| `id`, `episode`, `dismissed` | Current action, its episode, whether a dismissal has completed |

Rules that follow from it:

- Every action runs under an episode. Completion and cancellation must name the episode they belong to, so a late result can't end newer work.
- Higher-priority attention interrupts the visible action and cleans up its props. That doesn't complete the operation underneath. If it is still running when attention clears, it starts again through fresh setup with the same operation episode. Never restore a cached hold pose after its props were removed.
- Don't queue animations for operations that have already finished.
- Pickup holds while the pet is grabbed. Release or lost capture leads to `landing`.
- A completed dismissal sets `dismissed`, and `frame()` returns the dismiss action's transparent `terminalFrame`. Hide the window only then, never on a cancelled dismissal. Show the window again before an arrival or a new action from hidden.
- Use a monotonic clock for deltas.

`PetActivityPlayer` in the adapter wraps this player and drives it from adapter snapshots (see [activity-adapter.md](activity-adapter.md#lifecycle-and-output)). Don't draw straight from an adapter action name and lose its episode or its cleanup.

## Reduced motion

When the user prefers reduced motion, draw one reviewed still per action instead of animating. The player keeps running underneath, so completion, attention and cancellation behave exactly as before. A still never completes work.

The still map at `registry.reducedMotion.path` has `status: "visually-reviewed"` and, under `avatars[id]`, `package`, `manifestSha256`, `visuallyVerified` and `actions` (one `{frame: {source, index}}` per action id). Validate before use:

```js
import {validateStillMap, reducedMotionFrame} from './vendor/upstream/roster-renderer-v1.mjs'

validateStillMap(manifest, map.avatars[entry.id], manifestSha256, map.status)
```

It throws unless the map status is `visually-reviewed`, the entry's `visuallyVerified` is `true`, the entry's `manifestSha256` equals the hash you computed for the loaded manifest, the entry covers exactly the manifest's actions, and every still frame exists. All 12 installed avatars pass.

Then pick the frame from the player, not from the adapter's semantic action:

```js
const frame = reducedMotionFrame(view.player, map.avatars[entry.id])
```

`reducedMotionFrame(player, entry)` returns the transparent terminal frame once `player.dismissed` is set, and otherwise the still for `player.id`. The two can differ: when a finite cue's operation is still running, the player continues with `generic-tool` while `state.primary.action` still names the original cue. Selecting a still from `primary.action` would show the wrong pose.

Arrival and landing settle on a pose; quiet idle uses the manifest's `rest` frame.

## Redraw, timers and memory

- Redraw only when the selected frame or the label changes.
- While the pet is hidden or inactive, stop frame timers but keep feeding events, so state is current when it comes back.
- Decoded size of a source is `cell width × cell height × frames × 4` bytes (`decodedSourceBytes(source)` computes it). Six 512 px frames are 6 MiB, six 256 px frames 1.5 MiB. The largest strip in the roster decodes to 22,020,096 bytes; the whole roster would be 4,535,350,508 bytes. These are allocation arithmetic, not measured process memory: browser, decoder and GPU overhead come on top. Measure in Clui.
