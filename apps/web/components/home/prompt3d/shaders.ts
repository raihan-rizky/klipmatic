export const vertexSource = `
  attribute vec3 position, normal;
  uniform vec3 origin, sines, cosines, right, up, forward;
  uniform mediump vec3 eye;
  uniform vec2 lens;
  uniform float scale;
  varying mediump vec3 worldNormal, localPoint, worldPoint;

  vec3 rotate(vec3 p) {
    vec3 pitch = vec3(p.x, p.y * cosines.x - p.z * sines.x, p.y * sines.x + p.z * cosines.x);
    vec3 yaw = vec3(pitch.x * cosines.y + pitch.z * sines.y, pitch.y, pitch.z * cosines.y - pitch.x * sines.y);
    return vec3(yaw.x * cosines.z - yaw.y * sines.z, yaw.x * sines.z + yaw.y * cosines.z, yaw.z);
  }

  void main() {
    localPoint = position;
    worldPoint = rotate(position * scale) + origin;
    worldNormal = rotate(normal);
    vec3 relative = worldPoint - eye;
    float distance = dot(relative, forward);
    gl_Position = vec4(dot(relative, right) * lens.x, dot(relative, up) * lens.y, 1.007 * distance - .3, distance);
  }
`

export const fragmentSource = `
  precision mediump float;
  uniform vec3 eye, pigment;
  uniform float brushed;
  varying vec3 worldNormal, localPoint, worldPoint;

  void main() {
    vec3 n = normalize(worldNormal);
    vec3 view = normalize(eye - worldPoint);
    vec3 key = normalize(vec3(-.48, .78, .72));
    vec3 rimKey = normalize(vec3(.83, .13, -.5));
    float diffuse = max(0.0, dot(n, key));
    float bounce = max(0.0, dot(n, rimKey));
    float specular = pow(max(0.0, dot(reflect(-key, n), view)), 26.0);
    float rim = pow(1.0 - max(0.0, dot(n, view)), 3.0);
    float machined = .95 + .05 * cos(length(localPoint.xz) * 76.0);
    float grooves = mix(1.0, machined, brushed);
    vec3 color = pigment * grooves * (.37 + .56 * diffuse + .14 * bounce);
    color += vec3(.27, .25, .17) * specular + vec3(.15, .16, .11) * rim;
    gl_FragColor = vec4(color, 1.0);
  }
`
