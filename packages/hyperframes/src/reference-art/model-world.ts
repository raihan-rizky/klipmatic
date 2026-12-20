import type { ArtModel, ModelPart, SamplePose } from './data'
import type { modelGeometry } from './geometry'

// Build once per renderer. Only validated numbers and material identifiers enter this context.
// Mesh positions, parent transforms and cameras are sampled from absolute scene time to support random seeking.
export function modelWorld(geometry: typeof modelGeometry, canvas: HTMLCanvasElement | OffscreenCanvas, sample: SamplePose) {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: true, preserveDrawingBuffer: true,
    premultipliedAlpha: true, stencil: true }) as WebGLRenderingContext | null
  if (!gl) throw new Error('This illustrated style requires WebGL.')
  const g = gl
  const program = g.createProgram()!
  function shader(type: number, source: string) {
    const handle = g.createShader(type)!
    g.shaderSource(handle, source)
    g.compileShader(handle)
    if (!g.getShaderParameter(handle, g.COMPILE_STATUS)) throw new Error('Could not prepare the illustrated material.')
    g.attachShader(program, handle)
    g.deleteShader(handle)
  }
  shader(g.VERTEX_SHADER, `
    precision highp float; precision mediump int;
    attribute vec3 pos,normal; uniform mat4 pose; uniform vec3 size;
    uniform vec2 camera,aspect; uniform vec3 keyDirection; uniform float floorHeight; uniform int shadow;
    uniform vec3 target; uniform float zoom; uniform int ortho;
    varying vec3 n,local,world,eye;
    void main() {
      vec3 p=(pose*vec4(pos*size,1.)).xyz;
      if(shadow==1) {
        p.xz-=keyDirection.xz*(p.y-floorHeight)/max(.18,keyDirection.y);
        p.y=floorHeight+.001;
      }
      float a=camera.x,b=camera.y;
      vec3 right=vec3(cos(a),0.,-sin(a)), back=vec3(sin(a)*cos(b),sin(b),cos(a)*cos(b));
      vec3 up=cross(back,right);
      vec3 offset=p-target;
      float depth=4.5-dot(offset,back);
      vec2 xy=vec2(dot(right,offset),dot(up,offset))*aspect*zoom;
      gl_Position=ortho==1 ? vec4(xy*(3.35/4.5),(depth-4.5)*.09,1.) : vec4(xy*3.35,1.015*depth-.23,depth);
      n=normalize(mat3(pose)*(normal/size));local=pos;world=p;eye=ortho==1 ? back : back*4.5-offset;
    }`)
  shader(g.FRAGMENT_SHADER, `
    precision highp float; precision mediump int;
    varying vec3 n,local,world,eye;uniform vec3 pigment,keyDirection,keyColor,fillColor;
    uniform float ambient;uniform int finish,shadow;
    float noise(vec3 p){return fract(sin(dot(p,vec3(12.9898,78.233,52.13)))*43758.5453);}
    void main() {
      if(shadow==1){gl_FragColor=vec4(.04,.025,.06,.19);return;}
      vec3 N=normalize(n),V=normalize(eye),L=normalize(keyDirection);
      float lit=max(0.,dot(N,L)), rim=pow(1.-abs(dot(N,V)),3.);
      float spec=pow(max(0.,dot(N,normalize(V+L))),finish==1?42.:22.);
      vec3 result=pigment*(ambient*fillColor+(1.-ambient)*lit*keyColor+.08*N.y)+vec3(.07*spec);
      if(finish==1){
        float band=pow(.5+.5*sin(dot(reflect(-V,N),vec3(2.,4.,1.))),4.);
        result=pigment*(ambient*fillColor+.4*lit*keyColor+.55*band)+vec3(spec*.65+rim*.12);
      }
      if(finish==2)result=mix(pigment,vec3(.83,.96,1.),.25+rim*.7)+vec3(spec*.6);
      if(finish==3)result*=.89+.13*noise(floor(local*210.))+.025*sin(local.y*72.+sin(local.z*31.));
      if(finish==4)result*=.8+.20*abs(sin(local.z*80.+sin(local.x*7.+local.y*3.)*3.))+.05*noise(floor(local*170.));
      if(finish==5)result=pigment*(.94+.20*lit)+vec3(.1*rim);
      gl_FragColor=vec4(result,finish==2?.36+.48*rim:1.);
    }`)
  g.linkProgram(program)
  if (!g.getProgramParameter(program,g.LINK_STATUS)) throw new Error('Could not link the illustrated materials.')
  g.useProgram(program)
  const position = g.getAttribLocation(program,'pos'), normal = g.getAttribLocation(program,'normal')
  g.enableVertexAttribArray(position); g.enableVertexAttribArray(normal)
  const uniform = (name: string) => g.getUniformLocation(program,name)
  const pose = uniform('pose'), size = uniform('size'), camera = uniform('camera'), aspect = uniform('aspect')
  const target = uniform('target'), zoom = uniform('zoom'), ortho = uniform('ortho')
  const pigment = uniform('pigment'), finish = uniform('finish')
  const keyDirection = uniform('keyDirection'), keyColor = uniform('keyColor'), fillColor = uniform('fillColor')
  const ambient = uniform('ambient'), floorHeight = uniform('floorHeight'), shadow = uniform('shadow')
  function rgb(location: WebGLUniformLocation | null, hex: string) {
    const v = parseInt(hex.slice(1),16)
    g.uniform3f(location,(v>>16)/255,((v>>8)&255)/255,(v&255)/255)
  }
  const buffers = new Map<string, { handle: WebGLBuffer; count: number }>()
  const materials = ['matte','metal','glass','stone','wood','glow']
  const rad = Math.PI/180
  function draw(model: ArtModel, width: number, height: number, progress: number, duration: number) {
    if (g.isContextLost()) throw new Error('The illustrated scene lost its WebGL context.')
    if (canvas.width !== width || canvas.height !== height) { canvas.width=width; canvas.height=height }
    g.viewport(0,0,width,height)
    g.clearColor(0,0,0,0); g.clear(g.COLOR_BUFFER_BIT|g.DEPTH_BUFFER_BIT|g.STENCIL_BUFFER_BIT)
    g.enable(g.DEPTH_TEST)
    g.enable(g.BLEND)
    g.blendFuncSeparate(g.SRC_ALPHA,g.ONE_MINUS_SRC_ALPHA,g.ONE,g.ONE_MINUS_SRC_ALPHA)
    const t = Math.min(1,Math.max(0,progress)), eased = t*t*(3-2*t)
    let yaw = model.view[0]+eased*model.orbit, pitch = model.view[1], magnification = 1
    let x = 0, y = 0, z = 0
    if (model.cameraStops) {
      const stops = model.cameraStops
      const index = Math.max(1,stops.findIndex(stop => stop[0] >= t*100))
      const first = stops[index-1]!, last = stops[index]!
      const f = (t*100-first[0])/(last[0]-first[0]), u = f*f*(3-2*f)
      const at = (i: 1|2|3|4|5|6) => first[i]+(last[i]-first[i])*u
      yaw=at(1); pitch=at(2); magnification=at(3); x=at(4); y=at(5); z=at(6)
    }
    g.uniform2f(camera,yaw*rad,pitch*rad)
    g.uniform3f(target,x,y,z); g.uniform1f(zoom,magnification); g.uniform1i(ortho,Number(model.projection === 'orthographic'))
    g.uniform2f(aspect,Math.min(1,height/width),Math.min(1,width/height))
    g.uniform3fv(keyDirection,model.light ?? [-.6,.88,.72])
    g.uniform1f(ambient,model.lighting?.ambient ?? .46)
    rgb(keyColor,model.lighting?.key ?? '#fff5e7')
    rgb(fillColor,model.lighting?.fill ?? '#e4efff')
    const matrices: DOMMatrix[] = []
    function paint(part: ModelPart, matrix: DOMMatrix) {
      const key = (part.stations || part.profile) ? part.mesh + JSON.stringify(part.stations ?? part.profile) : part.mesh
      let buffer = buffers.get(key)
      if (!buffer) {
        const handle = g.createBuffer()!, data = geometry(part)
        buffer = { handle, count:data.length/6 }
        // Keep repeated editor seeks or large takes from accumulating GPU buffers for every unique profile.
        if (buffers.size >= 128) {
          const oldest = buffers.keys().next().value!
          g.deleteBuffer(buffers.get(oldest)!.handle)
          buffers.delete(oldest)
        }
        buffers.set(key,buffer)
        g.bindBuffer(g.ARRAY_BUFFER,handle); g.bufferData(g.ARRAY_BUFFER,data,g.STATIC_DRAW)
      } else g.bindBuffer(g.ARRAY_BUFFER,buffer.handle)
      g.vertexAttribPointer(position,3,g.FLOAT,false,24,0); g.vertexAttribPointer(normal,3,g.FLOAT,false,24,12)
      g.uniformMatrix4fv(pose,false,matrix.toFloat32Array())
      g.uniform3fv(size,part.size)
      rgb(pigment,part.color)
      g.uniform1i(finish,materials.indexOf(part.material))
      g.drawArrays(g.TRIANGLES,0,buffer.count)
    }
    model.parts.forEach((part,i) => {
      const u = sample(part,t,duration)
      const at = (n: 0|1|2) => part.at[n]+((part.to ?? part.at)[n]-part.at[n])*u
      const angle = (n: 0|1|2) => (part.rotation?.[n] ?? 0)+(part.spin?.[n] ?? 0)*u
      const parent = part.parent === undefined ? new DOMMatrix() : matrices[part.parent]!
      const matrix = parent.translate(at(0),at(1),at(2)).rotate(angle(0),angle(1),angle(2))
      matrices[i] = matrix
    })
    if (model.floor) {
      const y=model.floor.y
      paint({mesh:'box',size:[24,.01,24],material:'matte',at:[0,y,0],color:model.floor.color},new DOMMatrix().translate(0,y-.005,0))
      g.uniform1f(floorHeight,y); g.uniform1i(shadow,1); g.depthMask(false)
      g.enable(g.STENCIL_TEST); g.stencilFunc(g.EQUAL,0,255); g.stencilOp(g.KEEP,g.KEEP,g.INCR)
      model.parts.forEach((part,i) => { if (part.material!=='glass') paint(part,matrices[i]!) })
      g.disable(g.STENCIL_TEST); g.depthMask(true); g.uniform1i(shadow,0)
    }
    model.parts.forEach((part,i) => { if (part.material!=='glass') paint(part,matrices[i]!) })
    g.depthMask(false)
    model.parts.forEach((part,i) => { if (part.material==='glass') paint(part,matrices[i]!) })
    g.depthMask(true)
    return canvas
  }
  return {draw, dispose() {
    for (const buffer of buffers.values()) g.deleteBuffer(buffer.handle)
    buffers.clear(); g.deleteProgram(program)
    g.getExtension('WEBGL_lose_context')?.loseContext()
  }}
}
