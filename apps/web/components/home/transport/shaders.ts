import { FOOTAGE, SOURCE_BAND_HEIGHT } from './state'

export const vertexSource = `
  attribute vec3 position;
  attribute vec3 normal;
  attribute vec2 uv;
  attribute float material;
  uniform vec3 origin, dimensions, eye, right, up, forward;
  uniform vec2 rotation, projection;
  varying vec3 worldNormal, worldPoint;
  varying vec2 texcoord;
  varying float surface;
  vec3 turn(vec3 p) {
    return vec3(rotation.x*p.x + rotation.y*p.z, p.y, rotation.x*p.z - rotation.y*p.x);
  }
  void main() {
    worldPoint = turn(position * dimensions) + origin;
    worldNormal = normalize(turn(normal / dimensions));
    texcoord = uv;
    surface = material;
    vec3 relative = worldPoint - eye;
    float depth = dot(relative, forward);
    gl_Position = vec4(dot(relative, right)*projection.x, dot(relative, up)*projection.y, 1.003*depth - .15, depth);
  }
`

export const fragmentSource = `
  precision highp float;
  uniform sampler2D photo, registration;
  uniform float travel;
  uniform vec2 cropWindow;
  uniform vec3 eye;
  varying vec3 worldNormal, worldPoint;
  varying vec2 texcoord;
  varying float surface;

  vec3 landscape(vec2 uv) {
    return texture2D(photo, vec2(uv.x, ${1 - FOOTAGE.centerY} + (uv.y-.5)*${SOURCE_BAND_HEIGHT})).rgb;
  }
  void main() {
    vec3 n = normalize(worldNormal);
    vec3 view = normalize(eye-worldPoint);
    vec3 key = normalize(vec3(-.45,.85,.65));
    float diffuse = max(0.0, dot(n,key));
    float rim = pow(1.0-abs(dot(n,view)), 2.0);
    float shine = pow(max(0.0,dot(reflect(-key,n),view)),24.0);
    vec3 color;
    if (surface < .5) {
      float frame = texcoord.x - travel;
      float x = fract(frame);
      float y = texcoord.y;
      float edge = min(y,1.0-y);
      float holeX = abs(fract(frame*8.0)-.5);
      vec2 hole = vec2(holeX/.245, abs(edge-.063)/.025);
      if (length(pow(hole,vec2(4.0))) < 1.0) discard;
      color = vec3(.64,.57,.40) * (.62 + .38*diffuse);
      if (edge < .012 || abs(edge-.105)<.004) color *= .55;
      if (edge > .116 && x > .025 && x < .975) {
        vec2 imageUv = vec2((x-.025)/.95,(y-.116)/.768);
        vec3 ink = landscape(imageUv);
        color = mix(ink, vec3(dot(ink,vec3(.30,.58,.12))),.19) * (.71+.22*diffuse);
        if (abs(x-.029)<.006 || abs(x-.971)<.006 || edge<.123) color *= .3;
      } else if (edge < .037 && x < .20 && fract(x*52.0)<.42) {
        color *= .45;
      }
      color += rim*.075;
    } else if (surface > 5.5) {
      float ink = clamp((texture2D(registration,texcoord).g-.032)/.968, 0.0, 1.0);
      if (ink < .01) discard;
      vec3 cap = vec3(.18,.19,.16) * (.40+.60*diffuse) + (.16*rim+.35*shine);
      color = mix(cap, vec3(.84,1.0,.247)*(.80+.20*diffuse), ink);
    } else if (surface > 4.5) {
      color = landscape(vec2(cropWindow.x + texcoord.x*cropWindow.y, texcoord.y));
    } else if (surface > 3.5) {
      color = vec3(.84,1.0,.247) * (.80+.20*diffuse);
    } else {
      vec3 metal = surface < 1.5 ? vec3(.18,.19,.16) : surface < 2.5 ? vec3(.71,.72,.64) : vec3(.77,.59,.33);
      color = metal * (.40+.60*diffuse) + (.16*rim+.35*shine);
    }
    gl_FragColor = vec4(color, 1.0);
  }
`
