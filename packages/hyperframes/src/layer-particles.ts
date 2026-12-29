type ParticleContext = Pick<CanvasRenderingContext2D,
  'save' | 'restore' | 'globalAlpha' | 'fillStyle' | 'beginPath' | 'arc' | 'fill' | 'fillRect'>

export function paintParticles(
  ctx: ParticleContext, width: number, height: number,
  frame: number, start: number, end: number, fps: number, intensity: number,
) {
  const fadeFrames = Math.max(1, Math.min(.22 * fps, (end - start - 1) / 2))
  const fade = Math.min(1, (frame - start) / fadeFrames, (end - 1 - frame) / fadeFrames)
  if (fade <= 0 || intensity <= 0) return

  const loopFrames = Math.round(fps * 2.4)
  const time = ((frame - start) % loopFrames) / loopFrames
  const unit = Math.min(width, height)
  const opacity = ctx.globalAlpha * fade * intensity
  ctx.save()
  for (let index = 0; index < 32; index++) {
    const depth = (index * .732) % 1
    const phase = (time + index * .618034) % 1
    const drift = (.02 + depth * .024) * Math.sin(phase * 2 * Math.PI + index)
    const lane = .05 + ((index * .56984) % 1) * .16 + drift
    const x = width * (index % 2 ? 1 - lane : lane)
    const y = height * (.88 - phase * (.46 + depth * .29) + ((index * .437) % 1 - .5) * .21)
    const radius = unit * (.002 + depth * .0045)
    const light = opacity * Math.sin(phase * Math.PI) ** 2

    ctx.globalAlpha = light * .21
    ctx.fillStyle = '#d6ff3f'
    ctx.beginPath()
    ctx.arc(x, y, radius * 3, 0, 2 * Math.PI)
    ctx.fill()

    ctx.globalAlpha = light * .82
    ctx.fillStyle = '#fff5d7'
    ctx.beginPath()
    ctx.arc(x, y, radius, 0, 2 * Math.PI)
    ctx.fill()
    if (index % 5 === 0) {
      ctx.globalAlpha = light * .42
      ctx.fillRect(x - radius * 2.4, y - radius * .19, radius * 4.8, radius * .38)
      ctx.fillRect(x - radius * .19, y - radius * 2.4, radius * .38, radius * 4.8)
    }
  }
  ctx.restore()
}
