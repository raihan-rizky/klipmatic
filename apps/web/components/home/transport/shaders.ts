import { FILM_HEIGHT, FOOTAGE, FRAME_PITCH, PICTURE_HEIGHT, PICTURE_WIDTH, SOURCE_BAND_HEIGHT } from './state'

const pictureInsetX = (1 - PICTURE_WIDTH / FRAME_PITCH) / 2
const pictureInsetY = (1 - PICTURE_HEIGHT / FILM_HEIGHT) / 2

export const vertexSource = `
  attribute vec3 position, normal;
  attribute vec2 uv;
  attribute float material;
  uniform vec3 origin, dimensions, offset, right, up, forward;
  uniform mediump vec3 eye;
  uniform vec2 yaw, pitch, projection;
  varying mediump vec3 worldNormal, worldPoint, localPoint;
  varying mediump vec2 texcoord;
  varying mediump float surface;

  vec3 turn(vec3 p) {
    vec3 tilted = vec3(p.x, pitch.x * p.y - pitch.y * p.z, pitch.x * p.z + pitch.y * p.y);
    return vec3(yaw.x * tilted.x + yaw.y * tilted.z, tilted.y, yaw.x * tilted.z - yaw.y * tilted.x);
  }

  void main() {
    worldPoint = turn(position * dimensions + offset) + origin;
    worldNormal = normalize(turn(normal / dimensions));
    localPoint = position;
    texcoord = uv;
    surface = material;
    vec3 relative = worldPoint - eye;
    float depth = dot(relative, forward);
    gl_Position = vec4(dot(relative, right) * projection.x, dot(relative, up) * projection.y, 1.007 * depth - .28, depth);
  }
`

export const fragmentSource = `
  #ifdef GL_FRAGMENT_PRECISION_HIGH
  precision highp float;
  #else
  precision mediump float;
  #endif
  uniform sampler2D photo, registration;
  uniform mediump vec3 eye;
  uniform float travel, gate, lift;
  uniform vec2 cropWindow, scan;
  varying mediump vec3 worldNormal, worldPoint, localPoint;
  varying mediump vec2 texcoord;
  varying mediump float surface;

  vec3 landscape(vec2 uv) {
    return texture2D(photo, vec2(uv.x, ${1 - FOOTAGE.centerY} + (uv.y - .5) * ${SOURCE_BAND_HEIGHT})).rgb;
  }

  void main() {
    vec3 n = normalize(worldNormal);
    vec3 view = normalize(eye - worldPoint);
    vec3 key = normalize(vec3(-.45, .84, .66));
    vec3 fill = normalize(vec3(.69, .32, -.53));
    vec3 lime = vec3(.84, 1.0, .29);
    float diffuse = max(0.0, dot(n, key));
    float bounce = max(0.0, dot(n, fill));
    float rim = pow(1.0 - abs(dot(n, view)), 2.0);
    float shine = pow(max(0.0, dot(reflect(-key, n), view)), 20.0);
    float alpha = 1.0;
    vec3 color;

    if (surface < .5) {
      float frame = texcoord.x - travel;
      float x = fract(frame);
      float y = texcoord.y;
      float edge = min(y, 1.0 - y);
      float holeX = abs(fract(frame * 8.0) - .5);
      vec2 hole = vec2(holeX / .245, abs(edge - .058) / .024);
      if (length(pow(hole, vec2(4.0))) < 1.0) discard;

      color = vec3(.52, .40, .258) * (.72 + .28 * diffuse);
      color += vec3(.20, .14, .066) * (.40 * rim + .25 * shine);
      if (edge < .013 || abs(edge - .095) < .004) color *= .63;

      if (edge > ${pictureInsetY} && x > ${pictureInsetX} && x < ${1 - pictureInsetX}) {
        vec2 imageUv = (vec2(x, y) - vec2(${pictureInsetX}, ${pictureInsetY})) / vec2(${1 - 2 * pictureInsetX}, ${1 - 2 * pictureInsetY});
        vec3 ink = landscape(imageUv);
        float luma = dot(ink, vec3(.30, .58, .12));
        color = mix(ink, vec3(luma), .13) * (.73 + .24 * diffuse + .05 * bounce);
        float selected = gate * step(0.0, frame) * (1.0 - step(1.0, frame));
        float cropX = (imageUv.x - cropWindow.x) / cropWindow.y;
        float inside = step(0.0, cropX) * step(cropX, 1.0);
        float outsideShade = (1.0 - inside) * (1.0 - cropWindow.y);
        color *= 1.0 - selected * outsideShade * .45;
        color = mix(color, ink, selected * inside * (.72 - .48 * lift));
        float beam = abs(cropX - scan.x + (imageUv.y - .5) * .12);
        float sweep = (1.0 - smoothstep(.005, .032, beam)) * scan.y * selected * inside;
        color = mix(color, lime, sweep * .62);
      } else if (edge < .032 && x < .20 && fract(x * 52.0) < .42) {
        color *= .48;
      }
    } else if (surface > 5.5) {
      float ink = clamp((texture2D(registration, texcoord).g - .032) / .968, 0.0, 1.0);
      if (ink < .01) discard;
      vec3 cap = vec3(.15, .17, .14) * (.48 + .52 * diffuse) + .12 * rim + .26 * shine;
      color = mix(cap, lime * (.84 + .16 * diffuse), ink);
    } else if (surface > 4.5) {
      color = landscape(vec2(cropWindow.x + texcoord.x * cropWindow.y, texcoord.y));
    } else if (surface > 3.5) {
      color = lime * (.70 + .27 * diffuse) + .10 * shine;
      alpha = gate;
    } else {
      float brush = cos(length(localPoint.xz) * 194.0) * .021;
      vec3 metal = surface < 1.5 ? vec3(.173, .195, .18) : surface < 2.5 ? vec3(.68, .71, .65) : vec3(.73, .51, .28);
      vec3 warm = vec3(1.0, .88, .72) * shine;
      color = metal * (.46 + .48 * diffuse + .11 * bounce + brush);
      color += vec3(.13, .16, .12) * rim + .29 * warm;
    }

    gl_FragColor = vec4(color, alpha);
  }
`
