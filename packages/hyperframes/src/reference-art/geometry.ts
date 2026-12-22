import type { ModelPart } from './data'

// Interleaved positions and unit normals in a unit bounding box. This factory is also embedded in offline bundles.
export function modelGeometry(part: ModelPart) {
  const vertices: number[] = []
  type Point = [number, number, number]
  const vertex = (p: Point, n: Point) => vertices.push(...p, ...n)
  if (part.mesh === 'tube' || part.mesh === 'loft') {
    const stations = part.stations!
    const normalize = (v: Point): Point => {
      const length = Math.hypot(...v) || 1
      return [v[0]/length,v[1]/length,v[2]/length]
    }
    const cross = (a: Point,b: Point): Point =>
      [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]]
    let side: Point = [1,0,0]
    const rings = stations.map((s,j) => {
      const a=stations[Math.max(0,j-1)]!, b=stations[Math.min(j+1,stations.length-1)]!
      const axis = normalize([b[0]!-a[0]!, b[1]!-a[1]!, b[2]!-a[2]!])
      // Parallel transport the previous section to avoid a twist at near-vertical tangents.
      let up: Point = [0,0,1]
      if (part.mesh === 'tube') {
        const perpendicular = cross(axis,side)
        up = normalize(Math.hypot(...perpendicular) > .001 ? perpendicular : cross(axis,[0,1,0]))
        side = normalize(cross(up,axis))
      }
      return Array.from({length:32}, (_,k) => {
        const angle=k*2*Math.PI/32, c=Math.cos(angle), d=Math.sin(angle)
        const n=normalize([side[0]*c+up[0]*d, side[1]*c+up[1]*d, side[2]*c+up[2]*d])
        const p = [0,1,2].map(i=>(s[i]!+side[i]!*c*s[3]!+up[i]!*d*(s[4]??s[3]!))*.5) as Point
        return {p,n}
      })
    })
    for (let j=1; j<rings.length; j++) for (let i=0; i<32; i++) {
      for (const [dx,dy] of [[0,0],[1,0],[1,1],[0,0],[1,1],[0,1]] as const) {
        const v = rings[j-1+dy]![(i+dx)%32]!
        vertex(v.p,v.n)
      }
    }
    return new Float32Array(vertices)
  }
  if (part.mesh === 'box') {
    for (let axis = 0; axis < 3; axis++) for (const side of [-1, 1]) {
      const normal: Point = [0, 0, 0]
      normal[axis] = side
      for (const [u, v] of [[-1,-1], [1,-1], [1,1], [-1,-1], [1,1], [-1,1]] as const) {
        const p: Point = [0, 0, 0]
        p[axis] = side * .5
        p[(axis + 1) % 3] = u * .5
        p[(axis + 2) % 3] = v * .5
        vertex(p, normal)
      }
    }
    return new Float32Array(vertices)
  }

  // Each (radius,height) curve is revolved about Y. Duplicate rim stations retain crisp cap normals.
  const stations: [number, number][] = []
  const smooth = part.mesh === 'sphere' || part.mesh === 'torus'
  if (part.mesh === 'lathe') stations.push(...part.profile!)
  else if (part.mesh === 'cylinder') stations.push([0,-1], [1,-1], [1,1], [0,1])
  else if (part.mesh === 'cone') stations.push([0,-1], [1,-1], [0,1])
  else for (let j = 0; j <= 24; j++) {
    const a = part.mesh === 'sphere' ? Math.PI * (j / 24 - .5) : 2 * Math.PI * j / 24
    stations.push(part.mesh === 'sphere' ? [Math.cos(a), Math.sin(a)] : [.75 + .25 * Math.cos(a), .25 * Math.sin(a)])
  }
  const slices = 40
  for (let j = 1; j < stations.length; j++) {
    const [r0,y0] = stations[j-1]!, [r1,y1] = stations[j]!
    for (let i = 0; i < slices; i++) for (const [dx,dy] of [[0,0],[1,0],[1,1],[0,0],[1,1],[0,1]] as const) {
      const angle = (i+dx) * 2 * Math.PI / slices, c = Math.cos(angle), s = Math.sin(angle)
      const r = dy ? r1 : r0, y = dy ? y1 : y0
      const nr = smooth ? (part.mesh === 'sphere' ? r : r-.75) : y1-y0
      const ny = smooth ? y : r0-r1, length = Math.hypot(nr,ny) || 1
      vertex([r*c*.5,y*.5,r*s*.5], [c*nr/length,ny/length,s*nr/length])
    }
  }
  return new Float32Array(vertices)
}
