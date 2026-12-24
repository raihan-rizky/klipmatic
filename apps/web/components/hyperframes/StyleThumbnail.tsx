'use client'

import { useState } from 'react'
import examples from '../../../../packages/hyperframes/assets/style-examples.json'
import { findLunaProfile } from '../../../../packages/hyperframes/src/luna-profiles'
import styles from './hyperframes.module.css'

type StyleExample = { poster: string; clip: string; description: string; width: number; height: number }
export const styleExamples: Readonly<Record<string, StyleExample>> = examples

export function StyleThumbnail({ id }: { id: string }) {
  const example = styleExamples[id]
  const [failedUrl, setFailedUrl] = useState<string>()
  const profile = findLunaProfile(id)
  const colors = profile?.palette?.length ? profile.palette : profile ? [profile.background, profile.ink] : []
  return <span className={styles.styleThumbnail} aria-hidden="true">
    {example && failedUrl !== example.poster
      ? <img src={example.poster} width={example.width} height={example.height} alt="" loading="lazy" decoding="async"
          onError={() => setFailedUrl(example.poster)} />
      : <span className={styles.styleThumbnailPalette}>
        {colors.map((color, index) => <i key={index} style={{ backgroundColor: color }} />)}
      </span>}
  </span>
}
