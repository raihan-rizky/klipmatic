import styles from './guideIllustration.module.css'

const drawings = {
  link: <>
    <span className={styles.socket}><i /></span>
    <span className={styles.chain} />
  </>,
  transcript: <span className={styles.transcript}>
    <i className={styles.marker} />
    <i className={styles.words} />
  </span>,
  crop: <span className={styles.shot}>
    <i className={styles.mountains} />
    <i className={styles.cropGate}><i /></i>
  </span>,
  swatches: <span className={styles.deck}>
    <i className={styles.backSwatch} /><i className={styles.middleSwatch} />
    <i className={styles.typeSwatch}>Aa</i>
  </span>,
  prompt: <span className={styles.brief}>
    <i className={styles.firstLine} /><i className={styles.newLine} />
    <i className={styles.insertion} />
  </span>,
  timeline: <span className={styles.timeline}>
    <i className={styles.firstCut} /><i className={styles.secondCut} />
    <i className={styles.audioTrack} /><i className={styles.playhead} />
  </span>,
}

export function GuideIllustration({ name }: { name: keyof typeof drawings }) {
  return <span className={styles.frame} aria-hidden="true" data-guide-cue={name}>
    {drawings[name]}
  </span>
}
