import { cameraAt } from './camera'
import { chassis, filmBand, gateCorner, registrationHub, slide, sprocket, type Mesh } from './geometry'
import { fragmentSource, vertexSource } from './shaders'
import { FRAME_PITCH, ROLLER_X, type TransportFrame } from './state'

type Vector = [number, number, number]
type Placement = { origin?: Vector; scale?: Vector; offset?: Vector; yaw?: number; pitch?: number }
const unit: Vector = [1, 1, 1]
const zero: Vector = [0, 0, 0]

export function createTransport(canvas: HTMLCanvasElement, image: HTMLImageElement, hubMark: HTMLImageElement | null) {
  const context = canvas.getContext('webgl', { alpha: true, antialias: true, powerPreference: 'low-power' })
  if (!context) return null
  const gl = context
  const linked = gl.createProgram()
  if (!linked) return null
  const program = linked
  const shaders: WebGLShader[] = []
  const buffers: WebGLBuffer[] = []
  const textures: WebGLTexture[] = []

  function dispose() {
    for (const buffer of buffers) gl.deleteBuffer(buffer)
    for (const shader of shaders) gl.deleteShader(shader)
    for (const texture of textures) gl.deleteTexture(texture)
    gl.deleteProgram(program)
  }

  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]] as const) {
      const shader = gl.createShader(type)
      if (!shader) throw new Error('WebGL shader allocation failed.')
      shaders.push(shader)
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'WebGL compilation failed.')
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'WebGL link failed.')
    gl.useProgram(program)

    const loc = (name: string) => gl.getUniformLocation(program, name)
    const camera = { eye: loc('eye'), right: loc('right'), up: loc('up'), forward: loc('forward'), projection: loc('projection') }
    const model = { origin: loc('origin'), dimensions: loc('dimensions'), offset: loc('offset'), yaw: loc('yaw'), pitch: loc('pitch') }
    const cue = { gate: loc('gate'), lift: loc('lift'), scan: loc('scan'), travel: loc('travel'), cropWindow: loc('cropWindow') }
    const layout = [['position', 3, 0], ['normal', 3, 12], ['uv', 2, 24], ['material', 1, 32]] as const
    const attributes = layout.map(([name, size, offset]) => {
      const index = gl.getAttribLocation(program, name)
      gl.enableVertexAttribArray(index)
      return { index, size, offset }
    })

    function upload(mesh: Mesh) {
      const buffer = gl.createBuffer()
      if (!buffer) throw new Error('WebGL buffer allocation failed.')
      buffers.push(buffer)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh), gl.STATIC_DRAW)
      return { buffer, count: mesh.length / 9 }
    }

    const parts = {
      band: upload(filmBand()), wheel: upload(sprocket()), hub: upload(registrationHub()),
      chassis: upload(chassis()), slide: upload(slide()), corner: upload(gateCorner()),
    }

    function draw(part: keyof typeof parts, { origin = zero, scale = unit, offset = zero, yaw = 0, pitch = 0 }: Placement = {}) {
      const item = parts[part]
      gl.bindBuffer(gl.ARRAY_BUFFER, item.buffer)
      for (const a of attributes) gl.vertexAttribPointer(a.index, a.size, gl.FLOAT, false, 36, a.offset)
      gl.uniform3fv(model.origin, origin)
      gl.uniform3fv(model.dimensions, scale)
      gl.uniform3fv(model.offset, offset)
      gl.uniform2f(model.yaw, Math.cos(yaw), Math.sin(yaw))
      gl.uniform2f(model.pitch, Math.cos(pitch), Math.sin(pitch))
      gl.drawArrays(gl.TRIANGLES, 0, item.count)
    }

    function bindImage(sampler: string, slot: number, source: HTMLImageElement) {
      const texture = gl.createTexture()
      if (!texture) throw new Error('WebGL texture allocation failed.')
      textures.push(texture)
      gl.activeTexture(gl.TEXTURE0 + slot)
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.uniform1i(loc(sampler), slot)
    }

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    bindImage('photo', 0, image)
    if (hubMark) {
      bindImage('registration', 1, hubMark)
      gl.generateMipmap(gl.TEXTURE_2D)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    }
    gl.enable(gl.DEPTH_TEST)
    gl.enable(gl.BLEND)
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.clearColor(0, 0, 0, 0)

    return { dispose, render(frame: TransportFrame) {
      if (!canvas.width || !canvas.height) return
      const ratio = canvas.width / canvas.height
      const lens = cameraAt(frame, ratio)
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      gl.uniform3fv(camera.eye, lens.eye)
      gl.uniform3fv(camera.right, lens.right)
      gl.uniform3fv(camera.up, lens.up)
      gl.uniform3fv(camera.forward, lens.forward)
      gl.uniform2f(camera.projection, lens.focal / ratio, lens.focal)
      gl.uniform1f(cue.travel, frame.travel / FRAME_PITCH)
      gl.uniform1f(cue.gate, frame.gate)
      gl.uniform1f(cue.lift, frame.lift)
      gl.uniform2f(cue.scan, frame.scan, frame.exposure)
      gl.uniform2f(cue.cropWindow, frame.cropLeft, frame.cropWidth)
      const leftReel: Placement = { origin: [-ROLLER_X, 0, 0], yaw: frame.rollerAngle }
      draw('chassis')
      draw('wheel', leftReel)
      if (hubMark) draw('hub', leftReel)
      draw('wheel', { origin: [ROLLER_X, 0, 0], yaw: frame.rollerAngle })
      draw('band')

      if (frame.gate <= .001) return
      const { origin, yaw, pitch, width, height } = frame.clip
      const placement = { origin, yaw, pitch }
      if (frame.lift > .001) draw('slide', { ...placement, scale: [width, height, 1] })
      for (const x of [-1, 1]) {
        for (const y of [-1, 1]) {
          draw('corner', {
            ...placement,
            offset: [x * (width / 2 + .032), y * (height / 2 + .032), .033],
            scale: [-x, y, 1],
          })
        }
      }
    } }
  } catch (error) {
    dispose()
    throw error
  }
}
