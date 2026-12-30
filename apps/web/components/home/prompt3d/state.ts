export type Vector = [number, number, number]

export const ring = { radius: 1.10, tube: .20, turns: 1 } as const
const fullTurn = Math.PI * 2

export function shapeFrame(progress: number) {
  const phase = progress * fullTurn
  const lift = .13 * Math.sin(2 * phase)
  const center: Vector = [0, .34 + lift, 0]
  const satellite: Vector = [1.42 * Math.cos(phase + .7), .48 + .65 * Math.sin(phase + .7), .96 * Math.sin(phase)]

  return {
    phase,
    center,
    satellite,
    ringYaw: phase * ring.turns,
    ringPitch: .30 + .24 * Math.sin(phase),
    ringBank: -.28 + .21 * Math.cos(phase),
    coreYaw: -.5 - phase,
  }
}

export type ShapeFrame = ReturnType<typeof shapeFrame>
