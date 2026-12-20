import type { PaintedPiece, SamplePose } from './data'

export function paintingStudio(sample: SamplePose) {
  type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
  const paths = new WeakMap<PaintedPiece, Path2D>()
  let grain: CanvasPattern | null = null
  function paper(ctx: Context) {
    if (grain) return grain
    const tile = 'ownerDocument' in ctx.canvas ? ctx.canvas.ownerDocument.createElement('canvas') : new OffscreenCanvas(64,64)
    tile.width = tile.height = 64
    const ink = tile.getContext('2d') as Context
    const dots = ink.createImageData(64,64)
    let seed = 19
    for (let i = 0; i < dots.data.length; i += 4) {
      seed = Math.imul(seed,1664525)+1013904223 | 0
      dots.data[i] = dots.data[i+1] = dots.data[i+2] = seed < 0 ? 255 : 0
      dots.data[i+3] = 3 + (seed >>> 28)
    }
    ink.putImageData(dots,0,0)
    grain = ctx.createPattern(tile,'repeat')
    return grain
  }
  return function paint(ctx: Context, pieces: PaintedPiece[], w: number, h: number, progress: number, duration: number) {
    ctx.save()
    ctx.beginPath(); ctx.rect(0,0,w,h); ctx.clip()
    ctx.scale(w/100,h/100)
    const poses: DOMMatrix[] = []
    for (let i=0; i<pieces.length; i++) {
      const piece = pieces[i]!
      let path = paths.get(piece)
      if (!path) { path = new Path2D(piece.d); paths.set(piece,path) }
      const u = sample(piece,progress,duration)
      const [x,y] = piece.pivot ?? [50,50], [dx,dy] = piece.shift ?? [0,0]
      const parent = piece.parent === undefined ? new DOMMatrix() : poses[piece.parent]!
      const pose = parent.translate(dx*u+x,dy*u+y).rotate((piece.swing ?? 0)*u).translate(-x,-y)
      poses.push(pose)
      ctx.save()
      ctx.transform(pose.a,pose.b,pose.c,pose.d,pose.e,pose.f)
      let fill: string | CanvasGradient = piece.color
      if (piece.shade || piece.surface === 'foil') {
        const ramp = ctx.createLinearGradient(0,0,88,100)
        ramp.addColorStop(0,piece.color)
        if (piece.surface === 'foil') { ramp.addColorStop(.48,piece.shade ?? '#f8e4ae'); ramp.addColorStop(.55,piece.color) }
        ramp.addColorStop(1,piece.shade ?? piece.color)
        fill = ramp
      }
      if (piece.surface === 'paper' || piece.surface === 'luminous') {
        const unit = Math.min(w,h)
        ctx.shadowColor = piece.surface === 'paper' ? '#150f2745' : piece.color
        ctx.shadowBlur = unit*(piece.surface === 'paper' ? .007 : .023)
        ctx.shadowOffsetY = piece.surface === 'paper' ? unit*.006 : 0
      }
      if (piece.stroke) {
        ctx.strokeStyle=fill; ctx.lineJoin='round'; ctx.lineCap='round'; ctx.lineWidth=piece.stroke; ctx.stroke(path)
      } else {
        ctx.fillStyle=fill; ctx.fill(path,'evenodd')
        if (piece.surface==='paper' || piece.surface==='ink') {
          ctx.shadowColor='transparent'
          ctx.clip(path,'evenodd')
          // Paint grain in output-pixel space, so the fibres keep their physical scale as an object moves.
          ctx.scale(100/w,100/h)
          ctx.fillStyle=paper(ctx) ?? 'transparent'; ctx.fillRect(-w,-h,w*3,h*3)
        }
      }
      ctx.restore()
    }
    ctx.restore()
  }
}
