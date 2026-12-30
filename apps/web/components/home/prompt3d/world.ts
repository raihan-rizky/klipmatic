import { cameraAt } from './camera'
import { crystal, hoop, plinth, type Mesh } from './geometry'
import { fragmentSource, vertexSource } from './shaders'
import { ring, shapeFrame, type Vector } from './state'

const graphite: Vector = [.30, .33, .25]
const cream: Vector = [.96, .94, .82]
const lime: Vector = [.84, 1, .25]
const brass: Vector = [.73, .62, .39]
const still: Vector = [0, 0, 0]

export function createShapePreview(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('webgl', { antialias: true, powerPreference: 'low-power' })
  if (!context) return null
  const gl = context
  const program = gl.createProgram()
  if (!program) return null
  const shaders: WebGLShader[] = []
  const buffers: WebGLBuffer[] = []

  function dispose() {
    for (const buffer of buffers) gl.deleteBuffer(buffer)
    for (const shader of shaders) gl.deleteShader(shader)
    gl.deleteProgram(program)
  }

  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]] as const) {
      const shader = gl.createShader(type)
      if (!shader) throw Error('WebGL shader allocation failed')
      shaders.push(shader)
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader) ?? 'WebGL shader failed')
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program) ?? 'WebGL program failed')
    gl.useProgram(program)

    function upload(mesh: Mesh) {
      const buffer = gl.createBuffer()
      if (!buffer) throw Error('WebGL buffer allocation failed')
      buffers.push(buffer)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh), gl.STATIC_DRAW)
      return { buffer, count: mesh.length / 6 }
    }

    const frameRing = upload(hoop(ring.radius, ring.tube))
    const thinRing = upload(hoop(1.24, .048))
    const base = upload(plinth())
    const core = upload(crystal())
    const position = gl.getAttribLocation(program, 'position')
    const normal = gl.getAttribLocation(program, 'normal')
    gl.enableVertexAttribArray(position)
    gl.enableVertexAttribArray(normal)
    gl.enable(gl.DEPTH_TEST)
    gl.clearColor(0, 0, 0, 0)
    const location = (name: string) => gl.getUniformLocation(program, name)
    const eye = location('eye'), forward = location('forward'), right = location('right'), up = location('up'), lens = location('lens')
    const origin = location('origin'), pigment = location('pigment'), sines = location('sines'), cosines = location('cosines')
    const size = location('scale'), surface = location('brushed')

    function draw(mesh: ReturnType<typeof upload>, point: Vector, color: Vector, rotation = still, scale = 1, brushed = 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffer)
      gl.vertexAttribPointer(position, 3, gl.FLOAT, false, 24, 0)
      gl.vertexAttribPointer(normal, 3, gl.FLOAT, false, 24, 12)
      gl.uniform3fv(origin, point)
      gl.uniform3fv(pigment, color)
      gl.uniform3fv(sines, rotation.map(Math.sin))
      gl.uniform3fv(cosines, rotation.map(Math.cos))
      gl.uniform1f(size, scale)
      gl.uniform1f(surface, brushed)
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count)
    }

    function render(progress: number) {
      const frame = shapeFrame(progress)
      const camera = cameraAt(frame)
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      gl.uniform3fv(eye, camera.eye)
      gl.uniform3fv(forward, camera.forward)
      gl.uniform3fv(right, camera.right)
      gl.uniform3fv(up, camera.up)
      gl.uniform2f(lens, camera.focal * canvas.height / canvas.width, camera.focal)

      draw(base, [0, -1.53, 0], graphite, still, 1, 1)
      draw(thinRing, [0, -1.49, 0], brass, [Math.PI / 2, 0, 0], 1.18)
      draw(frameRing, frame.center, lime, [frame.ringPitch, frame.ringYaw, frame.ringBank])
      draw(thinRing, frame.center, cream, [1.02, -frame.ringYaw, -.38], 1.20)
      draw(core, frame.center, cream, [.15, frame.coreYaw, .17], .75)
      draw(core, frame.satellite, brass, [.48, frame.coreYaw, .34], .19)
    }

    return { render, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}
