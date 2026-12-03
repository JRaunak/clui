import { useEffect, useId, useRef, useState } from 'react'
import {
  AUTO_COMPACT_MAX,
  AUTO_COMPACT_MIN,
  AUTO_COMPACT_STEP,
  DEFAULT_SETTINGS,
  THEME_CHOICES,
  THEME_LABELS,
  contextWindowForModel,
  deriveModelInfo,
  isModelSelector,
  type CluiSettings,
  type CompactProbe
} from '../../../../shared/settings'
import type { ModelListResult } from '../../../../shared/ipc'
import { fmtTokens } from '../../lib/formatTokens'
import { useSettings } from '../../lib/settings'
import { applyTheme } from '../../lib/theme'
import { Dropdown } from '../Dropdown'
import { FieldError } from '../LoginFields'
import { COMMIT_KEYS } from '../ModelEffortPicker'
import { Field, SAVE_FAILED, SwitchTrack, describedBy, useInstantSetting, useInstantText } from './shared'

const CUSTOM_ACW_HINT =
  'Claude summarizes older messages shortly before a conversation reaches this size. A larger window keeps more history in view, but each turn sends more tokens, and resuming a long session costs more. Applies to sessions you start or resume from now on.'

export function GeneralSection({ modelList }: { modelList: ModelListResult | null }): JSX.Element {
  const uid = useId()
  const theme = useInstantSetting('theme')
  const editor = useInstantText('editorCommand')
  const acw = useInstantSetting('autoCompactWindow')
  const model = useSettings((s) => s?.values.model ?? null)
  const [probe, setProbe] = useState<{ model: string; acw: CompactProbe | null } | null>(null)
  const [preview, setPreview] = useState<number | null>(null)
  const switchRef = useRef<HTMLButtonElement>(null)
  const sliderRef = useRef<HTMLInputElement>(null)

  // A pick paints in onChange; this repaints when the shown theme moves on its own, after a failed write or a reset.
  useEffect(() => {
    if (theme.value) applyTheme(theme.value)
  }, [theme.value])

  useEffect(() => {
    if (!model) return
    let live = true
    void window.clui.probeAutoCompact(model, null, 'auto').then(
      (v) => live && setProbe({ model, acw: v }),
      () => {}
    )
    return () => {
      live = false
    }
  }, [model])

  const auto = probe?.model === model ? probe : null
  const isAuto = acw.value === 'auto'
  const steps = typeof acw.value === 'number' ? (preview ?? acw.value / AUTO_COMPACT_STEP) : null
  const tokens = steps === null ? null : steps * AUTO_COMPACT_STEP
  const capped = tokens === null ? [] : [...new Set((modelList?.ids ?? []).filter((id) => !isModelSelector(id)).map(contextWindowForModel))].filter((w) => w < tokens).sort((a, b) => a - b)
  const capNote = capped.length
    ? `On ${capped.map(fmtTokens).join(' and ')} models this acts as ${capped.length === 1 ? `${fmtTokens(capped[0])}, ` : ''}their full window.`
    : null
  const probed = auto?.acw ? { ...auto.acw, model: auto.model } : null
  const autoWindow = probed && (probed.window === 'full' ? contextWindowForModel(probed.model) : probed.window)
  let autoLine = 'Leaves the window to the CLI, which picks one for each model.'
  if (probed && autoWindow) {
    const label = deriveModelInfo(probed.model).label
    autoLine = probed.fromSettings
      ? `Leaves the window to the CLI. For ${label} that's ${fmtTokens(autoWindow)}, set in your Claude Code settings.`
      : `${autoLine} For ${label} that's ${probed.window === 'full' ? `its full ${fmtTokens(autoWindow)} window` : fmtTokens(autoWindow)}.`
  }
  const acwHint = isAuto ? `${autoLine} Applies to sessions you start or resume from now on.` : CUSTOM_ACW_HINT
  const acwHintId = `${uid}-acw-hint`
  const capId = `${uid}-acw-cap`
  const acwErrId = `${uid}-acw-err`

  const turnAutoOff = (): void => {
    const w = autoWindow || 4 * AUTO_COMPACT_STEP
    acw.set(Math.min(AUTO_COMPACT_MAX, Math.max(AUTO_COMPACT_MIN, Math.round(w / AUTO_COMPACT_STEP) * AUTO_COMPACT_STEP)))
  }
  const resetAcw = (): void => {
    acw.reset()
    // Reset unmounts its own button; the slider is mounted only if Auto was off.
    ;(sliderRef.current ?? switchRef.current)?.focus()
  }
  const commit = (el: HTMLInputElement): void => {
    setPreview(null)
    const v = Number(el.value) * AUTO_COMPACT_STEP
    if (v !== acw.value) acw.set(v)
  }

  return (
    <>
      <Field
        label="Theme"
        hint="System matches your Mac's appearance. Light and Dark override it."
        hintId={`${uid}-theme-hint`}
        onReset={theme.overridden ? theme.reset : undefined}
        note={theme.failed && <FieldError id={`${uid}-theme-err`} text={SAVE_FAILED} />}
      >
        <Dropdown<CluiSettings['theme']>
          value={theme.value ?? DEFAULT_SETTINGS.theme}
          ariaLabel="Theme"
          dataUi="theme"
          ariaDescribedBy={describedBy(`${uid}-theme-hint`, theme.failed && `${uid}-theme-err`)}
          options={THEME_CHOICES.map((t) => ({ value: t, label: THEME_LABELS[t] }))}
          onChange={(t) => {
            theme.set(t)
            applyTheme(t)
          }}
        />
      </Field>

      <Field
        label="Auto-compact window"
        hint={acwHint}
        hintId={acwHintId}
        onReset={acw.value !== null && acw.value !== DEFAULT_SETTINGS.autoCompactWindow ? resetAcw : undefined}
        note={
          <>
            {capNote && (
              <p id={capId} className="text-meta text-dim">
                {capNote}
              </p>
            )}
            {acw.failed && <FieldError id={acwErrId} text={SAVE_FAILED} />}
          </>
        }
      >
        <button
          ref={switchRef}
          type="button"
          role="switch"
          aria-checked={isAuto}
          aria-disabled={acw.value === null || undefined}
          aria-describedby={describedBy(acwHintId, acw.failed && acwErrId)}
          onClick={() => acw.value !== null && (isAuto ? turnAutoOff() : acw.set('auto'))}
          className="group flex min-h-6 items-center gap-2 self-start rounded-md py-1 pr-1 text-left"
        >
          <SwitchTrack on={isAuto} />
          <span className="text-label text-content group-aria-disabled:text-faint">Auto</span>
        </button>
        {steps !== null && tokens !== null && (
          <div className="flex items-start gap-3">
            <div className="flex-1">
              <input
                ref={sliderRef}
                type="range"
                min={AUTO_COMPACT_MIN / AUTO_COMPACT_STEP}
                max={AUTO_COMPACT_MAX / AUTO_COMPACT_STEP}
                step={1}
                value={steps}
                aria-label="Auto-compact window"
                aria-valuetext={`${tokens.toLocaleString()} tokens`}
                aria-describedby={describedBy(acwHintId, !!capNote && capId, acw.failed && acwErrId)}
                onChange={(e) => setPreview(Number(e.target.value))}
                onMouseUp={(e) => commit(e.currentTarget)}
                onKeyUp={(e) => COMMIT_KEYS.has(e.key) && commit(e.currentTarget)}
                className="h-6 w-full accent-[var(--color-content)]"
              />
              <div className="mt-1 flex justify-between text-meta text-dim">
                <span>{fmtTokens(AUTO_COMPACT_MIN)}</span>
                <span>{fmtTokens(AUTO_COMPACT_MAX)}</span>
              </div>
            </div>
            <span className="flex h-6 w-10 shrink-0 items-center justify-end font-mono text-ui tabular-nums text-content">{fmtTokens(tokens)}</span>
          </div>
        )}
      </Field>

      <Field
        label="Editor command"
        hint="The command Clui runs to open changed files and diffs, such as code, cursor or subl."
        hintId={editor.hintId}
        onReset={editor.overridden ? editor.reset : undefined}
        note={editor.failed && <FieldError id={editor.errId} text={SAVE_FAILED} />}
      >
        <input
          aria-label="Editor command"
          data-ui="editor-command"
          className="w-full rounded border border-control-edge bg-bg px-2 py-1.5 font-mono text-xs text-content outline-none focus:border-accent focus:shadow-[0_0_0_1px_var(--color-accent)]"
          {...editor.inputProps}
        />
      </Field>
    </>
  )
}
