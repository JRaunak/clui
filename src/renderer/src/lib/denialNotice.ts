import type { DenialSource, PermissionDenial, UncheckedKind } from '../../../shared/events'
import { PERMISSION_MODE_LABELS } from '../../../shared/settings'

export type NoticeSource = Exclude<DenialSource, 'you'> | 'unchecked' | undefined

const UNCHECKED_CODES = new Map<string, UncheckedKind>([
  ['auto_mode_no_check_in_session', 'no_check_in_session'],
  ['auto_mode_stop_no_check_in_session', 'no_check_in_session'],
  ['auto_mode_stop_no_verdict', 'no_verdict'],
  ['auto_mode_stop_no_result_for_calls', 'no_verdict']
])

const uncheckedOf = (d: PermissionDenial): UncheckedKind | undefined => d.unchecked ?? (d.code ? UNCHECKED_CODES.get(d.code) : undefined)

/** Which notice a denial joins. A call auto mode couldn't check was never judged, so it never
 *  reads as the classifier holding it back. */
export const noticeGroup = (d: PermissionDenial): DenialSource | 'unchecked' | undefined => (uncheckedOf(d) ? 'unchecked' : d.source)

/** The gate's "Asked because" text for a decision_reason_code with copy of its own, else for a call auto mode
 *  couldn't check (`unchecked`). */
export const askedBecause = (code: string | undefined, unchecked?: boolean): string | undefined =>
  code === 'plan_ask_no_auto_mode_verdict'
    ? `${PERMISSION_MODE_LABELS.plan}'s automatic check gave no answer on this action. That isn't a judgment that it's unsafe.`
    : code === 'org_ask_ceiling'
      ? "Your organization's policy asks for approval on this tool."
      : unchecked
        ? `${PERMISSION_MODE_LABELS.auto} mode's safety check isn't available right now, so Claude is asking you instead. That isn't a judgment that this action is unsafe.`
        : undefined

/** A safety denial never says whether its path is protected in every mode or only needs the user's
 *  approval (2.1.329). Interactive prompts for the second kind instead of denying it, so a safety
 *  denial there is the first kind; any other mode gets the hedged hint. */
export function noticeCopy(
  source: NoticeSource,
  denials: readonly PermissionDenial[],
  interactive: boolean
): { headline: string; label: string; hint?: string; reasonInHint?: true } {
  const one = denials.length === 1
  const count = one ? '1 action' : `${denials.length} actions`
  const switchTo = `switch to ${PERMISSION_MODE_LABELS.default}, then ask Claude to try again.`
  switch (source) {
    case 'safety': {
      const copy = { headline: `${count} stopped by a safety check`, label: 'Actions stopped by a safety check' }
      if (!interactive)
        return { ...copy, hint: `To approve ${one ? 'it' : 'them'} yourself, ${switchTo} Some actions stay blocked in every mode.` }
      const reason = one ? denials[0]?.reason : undefined
      if (!reason) return { ...copy, hint: `Claude Code blocks ${one ? 'this' : 'these'} in every permission mode.` }
      return { ...copy, hint: /[.!?]$/.test(reason) ? reason : `${reason}.`, reasonInHint: true }
    }
    case 'classifier':
      return {
        headline: `${count} held back by ${PERMISSION_MODE_LABELS.auto} mode`,
        label: `Actions held back by ${PERMISSION_MODE_LABELS.auto} mode`,
        hint: interactive ? 'Ask Claude to try again.' : `To approve ${one ? 'it' : 'them'} yourself, ${switchTo}`
      }
    case 'unchecked': {
      const it = one ? 'it' : 'them'
      const its = one ? "it's" : "they're"
      const auto = PERMISSION_MODE_LABELS.auto
      const kinds = new Set(denials.map(uncheckedOf))
      const kind = kinds.size === 1 ? [...kinds][0] : undefined
      // Already in Interactive, a retry asks the user, so there's no mode to switch to.
      const retry = interactive ? 'Ask Claude to try again.' : `To approve ${it} yourself, ${switchTo}`
      return {
        headline: `${count} not checked, so ${one ? 'it' : 'they'} didn't run`,
        label: `Actions ${auto} mode couldn't check`,
        hint:
          kind === 'no_check_in_session'
            ? `${auto} mode's check isn't running in this session. ${retry}`
            : kind === 'no_verdict'
              ? `${auto} mode's check gave no answer, which isn't a judgment that ${its} unsafe. ${interactive ? retry : `Ask Claude to try again, or switch to ${PERMISSION_MODE_LABELS.default} to approve ${it} yourself.`}`
              : `This isn't a judgment that ${its} unsafe. ${retry}`
      }
    }
    case 'rule':
      return { headline: `${count} blocked by your permission settings`, label: 'Actions blocked by your permission settings' }
    default:
      return { headline: `${count} blocked`, label: 'Blocked actions' }
  }
}
