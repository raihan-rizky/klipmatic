'use client'

import { useState } from 'react'
import { CATALOG_PROFILES, matchesLunaProfile } from '../../../../packages/hyperframes/src/luna-profiles'
import { StyleThumbnail } from './StyleThumbnail'
import styles from './hyperframes.module.css'

const categories = Array.from(new Set(CATALOG_PROFILES.map(profile => profile.category)))
const pageSize = 18

export function StyleProfileList({ query, value, onChoose, hasOtherMatches }: {
  query: string; value: string | null; onChoose: (id: string) => void; hasOtherMatches: boolean
}) {
  const [category, setCategory] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const results = CATALOG_PROFILES.filter(profile => (!category || profile.category === category) &&
    matchesLunaProfile(profile, query))
  return <section aria-label="Gaya animasi 2D">
    <p className={styles.muted} aria-live="polite">{query || category ? results.length + ' hasil gaya 2D' : CATALOG_PROFILES.length + ' gaya 2D'}</p>
    <label className={styles.galleryCategory}>Kategori gaya 2D
      <select value={category} onChange={event => { setCategory(event.target.value); setLimit(pageSize) }}>
        <option value="">Semua kategori</option>
        {categories.map(name => <option key={name}>{name}</option>)}
      </select>
    </label>
    <div className={styles.galleryGrid}>
      {results.slice(0, limit).map(profile => <button key={profile.id} type="button" className={styles.starterCard}
        aria-label={'Pilih ' + profile.name} aria-pressed={value === profile.id} onClick={() => onChoose(profile.id)}>
        <StyleThumbnail id={profile.id} />
        <span className={styles.starterName}>{profile.name}{value === profile.id && <span aria-hidden="true">✓</span>}</span>
      </button>)}
    </div>
    {!results.length && !hasOtherMatches && <p className={styles.muted}>Gaya tidak ditemukan</p>}
    {results.length > limit && <button type="button" className={styles.secondary} onClick={() => setLimit(limit + pageSize)}>Lihat lebih banyak</button>}
  </section>
}
