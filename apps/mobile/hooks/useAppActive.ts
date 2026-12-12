import { useEffect, useState } from 'react'
import { AppState } from 'react-native'

/** True while the app is in the foreground ('inactive', the app switcher, counts as not active). */
export function useAppActive(): boolean {
  const [active, setActive] = useState(AppState.currentState === 'active')
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setActive(s === 'active'))
    return () => sub.remove()
  }, [])
  return active
}
