import { cameraAt } from './camera'
import { chassis, filmBand, gateCorner, registrationHub, slide, sprocket, type Mesh } from './geometry'
import { fragmentSource, vertexSource } from './shaders'
import { FRAME_PITCH, ROLLER_X, SOURCE_ASPECT, type TransportFrame } from './state'

type Vector = [number, number, number]
const unit: Vector = [1, 1, 1]
const zero: Vector = [0, 0, 0]

export function createTransport(canvas: HTMLCanvasElement, image: HTMLImageElement, hubMark: HTMLImageElement | null) {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: true, powerPreference: 'low-power' })
  if (!gl) return null
  const program = gl.createProgram()
  if (!program) return null
  const shaders: WebGLShader[] = []
  const buffers: WebGLBuffer[] = []
  const textures: WebGLTexture[] = []
  const dispose = () => {
    buffers.forEach(buffer => gl.deleteBuffer(buffer))
    shaders.forEach(shader => gl.deleteShader(shader))
    textures.forEach(texture => gl.deleteTexture(texture))
    gl.deleteProgram(program)
  }

  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]] as const) {
      const shader = gl.createShader(type)
      if (!shader) throw new Error('WebGL shader allocation failed.')
      shaders.push(shader)
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'Shader error')
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'WebGL link error')
    gl.useProgram(program)
    const loc = (name: string) => gl.getUniformLocation(program, name)
    const camera = { eye: loc('eye'), right: loc('right'), up: loc('up'), forward: loc('forward'), projection: loc('projection') }
    const model = { origin: loc('origin'), dimensions: loc('dimensions'), rotation: loc('rotation') }
    const travel = loc('travel'), cropWindow = loc('cropWindow')
    const layout = [['position', 3, 0], ['normal', 3, 3], ['uv', 2, 6], ['material', 1, 8]] as const
    const attributes = layout.map(([name, size, offset]) => {
      const index = gl.getAttribLocation(program, name)
      gl.enableVertexAttribArray(index)
      return { index, size, offset }
    })
    function upload(mesh: Mesh) {
      const buffer = gl!.createBuffer()
      if (!buffer) throw new Error('WebGL buffer allocation failed.')
      buffers.push(buffer)
      gl!.bindBuffer(gl!.ARRAY_BUFFER, buffer)
      gl!.bufferData(gl!.ARRAY_BUFFER, new Float32Array(mesh), gl!.STATIC_DRAW)
      return { buffer, count: mesh.length / 9 }
    }
    const parts = {
      band: upload(filmBand()), wheel: upload(sprocket()), hub: upload(registrationHub()),
      chassis: upload(chassis()), slide: upload(slide()), corner: upload(gateCorner()),
    }
    function draw(part: keyof typeof parts, origin = zero, scale = unit, angle = 0) {
      const item = parts[part]
      gl!.bindBuffer(gl!.ARRAY_BUFFER, item.buffer)
      for (const a of attributes) gl!.vertexAttribPointer(a.index, a.size, gl!.FLOAT, false, 36, a.offset * 4)
      gl!.uniform3fv(model.origin, origin)
      gl!.uniform3fv(model.dimensions, scale)
      gl!.uniform2f(model.rotation, Math.cos(angle), Math.sin(angle))
      gl!.drawArrays(gl!.TRIANGLES, 0, item.count)
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    function bindImage(sampler: string, unit: number, source: HTMLImageElement) {
      const texture = gl!.createTexture()
      if (!texture) throw new Error('WebGL texture allocation failed.')
      textures.push(texture)
      gl!.activeTexture(gl!.TEXTURE0 + unit)
      gl!.bindTexture(gl!.TEXTURE_2D, texture)
      gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, source)
      gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR)
      gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR)
      gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE)
      gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE)
      gl!.uniform1i(loc(sampler), unit)
    }
    bindImage('photo', 0, image)
    if (hubMark) {
      bindImage('registration', 1, hubMark)
      gl.generateMipmap(gl.TEXTURE_2D)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    }
    gl.enable(gl.DEPTH_TEST)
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
      gl.uniform2f(camera.projection, lens.focal/ratio, lens.focal)
      gl.uniform1f(travel, frame.travel / FRAME_PITCH)
      gl.uniform2f(cropWindow, frame.cropLeft, frame.cropWidth)
      draw('chassis')
      draw('wheel', [-ROLLER_X,0,0], unit, frame.rollerAngle)
      if (hubMark) draw('hub', [-ROLLER_X,0,0], unit, frame.rollerAngle)
      draw('wheel', [ROLLER_X,0,0], unit, frame.rollerAngle)
      draw('band')

      const height = 1.60 + .96 * frame.lift
      const width = height * frame.aspect
      const sourceOffset = (frame.cropLeft + frame.cropWidth / 2 - .5) * 1.60 * SOURCE_ASPECT
      const cx = 1.5 * FRAME_PITCH - ROLLER_X + sourceOffset * (1 - frame.lift)
      const cy = .06 + .29 * frame.lift, cz = 1.04 + .8 * frame.lift
      draw('slide', [cx,cy,cz], [width,height,1])
      for (const x of [-1,1]) for (const y of [-1,1]) {
        draw('corner', [cx+x*(width/2+.04),cy+y*(height/2+.04),cz+.025], [-x,y,1])
      }
    } }
  } catch (error) {
    dispose()
    throw error
  }
}
