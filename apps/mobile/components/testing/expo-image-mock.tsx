/** A stand-in for expo-image: records the props of every mounted image by recyclingKey, so a test can fire onLoad or onError. */
import { useEffect } from 'react'

type ImageProps = { recyclingKey?: string; source?: { uri: string }; onLoad?: (e: { source?: { url?: string } }) => void; onError?: () => void }

export const images = new Map<string, ImageProps>()
export const resetImages = () => images.clear()

export function Image(props: ImageProps) {
  const key = props.recyclingKey ?? ''
  images.set(key, props)
  useEffect(() => () => void images.delete(key), [key])
  return null
}
