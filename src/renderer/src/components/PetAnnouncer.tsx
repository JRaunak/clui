import { useEffect } from 'react'
import { useSession } from '../store'
import { useSay } from '../lib/useSay'

/**
 * The pet's announcements (specs/M9-phrases.md §4), as main lets them through. Silent for the session on screen, side
 * chat included: its own Gate and transcript already speak.
 */
export function PetAnnouncer(): JSX.Element {
  const [said, say] = useSay()
  useEffect(
    () =>
      window.clui.onPetAnnounce(({ text, handle }) => {
        const st = useSession.getState()
        const owner = st.sideSessions[handle]?.side?.parent ?? handle
        if (owner !== st.activeHandleId) say(text)
      }),
    [say]
  )
  return (
    <div className="sr-only" role="status" aria-live="polite">
      {said}
    </div>
  )
}
