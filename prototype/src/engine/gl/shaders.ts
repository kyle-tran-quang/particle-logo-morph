/* GLSL ES 3.00 sources. See SPEC.md §3 for the maths. */

const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;

/* ------------------------------------------------------------------ particles */
export const VS_PARTICLE = `${HEAD}
layout(location = 0) in vec4 a0;
layout(location = 1) in vec4 a1;
layout(location = 2) in vec4 a2;
layout(location = 3) in vec4 a3;

uniform float u_res;      // canvas edge, px
uniform float u_S;        // px per unit
uniform float u_ph;       // loop phase 0..2pi
uniform float u_tp;       // t / P
uniform float u_pan;
uniform vec2  u_rot;      // cos/sin theta
uniform vec2  u_tilt;     // cos/sin phi
uniform vec2  u_roll;     // cos/sin roll (rotation around the line of sight)
uniform float u_G;        // layer gap
uniform float u_D;        // perspective distance
uniform float u_grain;    // px (already scaled by res/1080)
uniform float u_gs;       // 1.3 * 255 * brightness / q * density
uniform float u_stagger;
uniform int   u_fr;       // 30 Hz grain frame
uniform float u_half;
uniform float u_capScale;
uniform float u_neck;
uniform float u_mouth;
uniform float u_prof[32];  // funnel profile f(a), a = i/31 (funnelProfile.buildProfileLut)
uniform float u_rhoN[64];  // neck cross-section radius ratio per angular bin (bin centres)
uniform float u_rhoM[64];  // mouth cross-section radius ratio per angular bin
uniform float u_cross;     // 0 = circular, 1 = fully follows rhoN/rhoM
uniform vec2  u_cc;
uniform float u_flow;
uniform float u_twist;
uniform float u_conn;      // connector mode: 0 funnel, 1 tunnel, 2 filaments
uniform float u_bend;      // filaments: 0 = straight A->B, 1 = bent through the waypoint C (a2.z)
uniform float u_funnelOn;
uniform float u_funnelGain;
uniform vec3  u_pa;
uniform vec3  u_pb;
uniform vec3  u_pcore;

out vec3 v_col;

float sm(float x) { x = clamp(x, 0.0, 1.0); return x * x * (3.0 - 2.0 * x); }
// same as funnelProfile.sampleLut
float profile(float a) {
  float t = clamp(a, 0.0, 1.0) * 31.0;
  int i = min(30, int(floor(t)));
  return mix(u_prof[i], u_prof[i + 1], t - float(i));
}
// linear interpolation between bin centres, circular wrap. bin i covers theta in [-pi + i*2pi/64, -pi + (i+1)*2pi/64)
float rhoAt(float th, bool neck) {
  float t = (th + 3.14159265358979) * (64.0 / 6.28318530717959) - 0.5;
  float fl = floor(t);
  float f = t - fl;
  int i0 = ((int(fl) % 64) + 64) % 64;
  int i1 = (i0 + 1) % 64;
  return neck ? mix(u_rhoN[i0], u_rhoN[i1], f) : mix(u_rhoM[i0], u_rhoM[i1], f);
}
// r(a, ang) = base(a) * cross(a, ang)
float funnelR(float a, float ang) {
  float p = profile(a);
  float base = u_neck + (u_mouth - u_neck) * p;
  // u_cross is uniform, so this branch is coherent. At 0 (default) cs is exactly 1: skip the atan and the two table lookups.
  if (u_cross <= 0.0) return base;
  float ang2 = atan(sin(ang), cos(ang)); // wrap to (-pi, pi]
  float cs = mix(1.0, mix(rhoAt(ang2, true), rhoAt(ang2, false), p), u_cross);
  return base * cs;
}
// mirrors anchors.ts unpackAnchor (12 bits per axis)
vec2 unpackAnchor(float p) {
  float yy = floor(p / 4096.0);
  float xx = p - yy * 4096.0;
  return vec2(xx, yy) * (2.0 / 4095.0) - 1.0;
}
uint hash32(uint i, uint f) {
  uint x = (i ^ (f * 0x9E3779B1u)) * 0x85EBCA6Bu;
  x ^= x >> 13;
  x *= 0xC2B2AE35u;
  x ^= x >> 16;
  return x;
}

void main() {
  int type = int(a1.x + 0.5);
  float k = a1.y;
  float delay = a1.z;
  float gain = a1.w;
  vec2 s;
  float z;
  vec3 col;

  if (type == 5) {
    if (u_funnelOn < 0.5) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 1.0;
      v_col = vec3(0.0);
      return;
    }
    float pp = fract(a0.x + k * u_flow * u_tp);
    float qq = 2.0 * pp - 1.0;
    float aq = abs(qq);
    float aw = max(aq, 1e-6) * sqrt(max(aq, 1e-6)); // = pow(aq, 1.5)
    float sg = qq < 0.0 ? -aw : aw;
    if (u_conn < 0.5) {
      float psi = a0.y + u_twist * sg - u_ph;
      float rr = funnelR(aw, psi) + a3.w;
      s = rr * vec2(cos(psi), sin(psi));
    } else {
      // tunnel / filaments: shrinking copies of the artwork, or strands from anchor A (capA) to anchor B (capB)
      float sc = (u_neck + (u_mouth - u_neck) * profile(aw)) / max(u_mouth, 1e-4) * mix(1.0, u_capScale, aw);
      vec2 m;
      if (u_conn < 1.5) {
        m = a0.zw - u_cc;
      } else {
        vec2 pA = unpackAnchor(a2.x) - u_cc;
        vec2 pB = unpackAnchor(a2.y) - u_cc;
        if (a2.z > 0.5 && u_bend > 0.001) {
          // waypoint strand: quadratic Bezier through Cb = mix(mid, C, bend) at t = 1/2 (mirrors bezierPoint in gl/connectorMath.ts)
          vec2 pC = unpackAnchor(a2.z - 1.0) - u_cc;
          vec2 mid = 0.5 * (pA + pB);
          vec2 cb = mix(mid, pC, u_bend);
          vec2 p1 = 2.0 * cb - mid;
          float tt = sm(0.5 * (sg + 1.0));
          m = (1.0 - tt) * (1.0 - tt) * pA + 2.0 * (1.0 - tt) * tt * p1 + tt * tt * pB;
        } else {
          m = mix(pA, pB, sm(0.5 * (sg + 1.0)));
        }
      }
      float swa = u_twist * 0.35 * (1.0 - aw) * sin(u_ph + 2.0 * sg);
      float cw = cos(swa);
      float sw = sin(swa);
      s = vec2(m.x * cw - m.y * sw, m.x * sw + m.y * cw) * sc;
      if (u_conn < 1.5) s *= (1.0 + a3.w * 2.0);
    }
    z = sg * u_half * u_G;
    float edge = sm(pp / 0.07) * sm((1.0 - pp) / 0.07);
    float ng = exp(-sg * sg / 0.05);
    gain = (0.55 + 1.5 * ng) * edge * u_funnelGain;
    float wc = pow(max(aw, 1e-6), 0.8);
    vec3 endc = qq < 0.0 ? u_pa : u_pb;
    col = mix(u_pcore, endc, wc);
  } else {
    col = a2.rgb;
    if (type < 2) {
      s = (a0.xy - u_cc) * u_capScale;
    } else if (type == 2) {
      s = a0.xy - u_cc;
    } else {
      float ak = abs(k);
      float ang = a0.x;
      float rk = funnelR(ak / u_half, ang);
      float rr = type == 3 ? rk + a0.y : rk * a0.y;
      s = vec2(cos(ang), sin(ang)) * rr;
      float w = 0.18 + 0.4 * (ak - 1.0) / max(1.0, u_half - 2.0);
      vec3 tint = k < 0.0 ? u_pa : u_pb;
      col = mix(u_pcore, tint, w);
    }
    z = k * u_G + 0.03 * sin(u_ph + k * 0.9);
    gain = gain * (1.0 + 0.30 * sin(u_ph - k * 0.8));
  }

  // collapse into the flat icon
  float ce = sm((u_pan - u_stagger * delay) / 0.6);
  vec2 qa = a0.zw - u_cc;
  vec2 pos = s + (qa - s) * ce;
  z *= (1.0 - ce);
  gain += (a2.w - gain) * ce;
  col = mix(col, a3.rgb, ce);
  pos += u_cc * ce;

  // camera
  float xr = pos.x * u_rot.x - pos.y * u_rot.y;
  float yr = pos.x * u_rot.y + pos.y * u_rot.x;
  float sy = yr * u_tilt.x + z * u_tilt.y;
  float sz = -yr * u_tilt.y + z * u_tilt.x;
  float f = u_D / (u_D + sz);
  float xs = xr * u_roll.x - sy * u_roll.y;
  float ys = xr * u_roll.y + sy * u_roll.x;
  float X = u_res * 0.5 + xs * u_S * f;
  float Y = u_res * 0.5 + ys * u_S * f;
  gain *= clamp(1.0 - sz * 0.18, 0.55, 1.35);

  // 30 Hz film grain
  uint hh = hash32(uint(gl_VertexID), uint(u_fr));
  X += ((float(hh & 255u) + float((hh >> 8) & 255u)) / 255.0 - 1.0) * u_grain;
  Y += ((float((hh >> 16) & 255u) + float(hh >> 24)) / 255.0 - 1.0) * u_grain;

  // snap to pixel centres (screen y is down, GL y is up)
  float xi = floor(X + 0.5);
  float yi = floor(Y + 0.5);
  gl_Position = vec4((xi + 0.5) / u_res * 2.0 - 1.0, 1.0 - (yi + 0.5) / u_res * 2.0, 0.0, 1.0);
  gl_PointSize = 1.0;
  v_col = col * (gain * u_gs);
}
`;

export const FS_PARTICLE = `${HEAD}
in vec3 v_col;
out vec4 o;
void main() { o = vec4(v_col, 0.0); }
`;

/* ------------------------------------------------------------------ fullscreen helpers */
export const VS_FULL = `${HEAD}
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

/** hue-preserving tone map of the accumulator, scaled by u_alpha, added into the composite */
export const FS_RESOLVE = `${HEAD}
uniform sampler2D u_acc;
uniform float u_alpha;
out vec4 o;
void main() {
  vec4 a = texelFetch(u_acc, ivec2(gl_FragCoord.xy), 0);
  a = min(a, vec4(60000.0));
  float mx = max(a.r, max(a.g, a.b));
  if (!(mx > 0.0)) { o = vec4(0.0); return; }
  vec3 c = a.rgb * ((1.0 - exp(-mx * (0.85 / 220.0))) / mx);
  o = vec4(c * u_alpha, 0.0);
}
`;

/* ------------------------------------------------------------------ vector image quad */
export const VS_QUAD = `${HEAD}
uniform float u_res;
uniform float u_S;
out vec2 v_uv;
void main() {
  vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vec2 px = vec2(u_res * 0.5) + (c * 2.0 - 1.0) * u_S;
  gl_Position = vec4(px.x / u_res * 2.0 - 1.0, 1.0 - px.y / u_res * 2.0, 0.0, 1.0);
  v_uv = c;
}
`;

export const FS_QUAD = `${HEAD}
uniform sampler2D u_tex;
uniform float u_vec;
in vec2 v_uv;
out vec4 o;
void main() { vec4 t = texture(u_tex, v_uv); o = vec4(t.rgb * u_vec, t.a * u_vec); } // premultiplied; alpha saturates to 1 on the opaque clear
`;

/* ------------------------------------------------------------------ bloom */
/** composite -> half res, squared (bilinear tap on the 2x2 block corner = box filter) */
export const FS_BRIGHT = `${HEAD}
uniform sampler2D u_src;
uniform vec2 u_dst;
out vec4 o;
void main() {
  vec3 c = texture(u_src, gl_FragCoord.xy / u_dst).rgb;
  o = vec4(c * c, 1.0);
}
`;

export const FS_DOWN = `${HEAD}
uniform sampler2D u_src;
uniform vec2 u_dst;
uniform vec2 u_texel; // 1 / source size
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / u_dst;
  vec2 d = u_texel;
  vec3 c = texture(u_src, uv + vec2(-d.x, -d.y)).rgb
         + texture(u_src, uv + vec2( d.x, -d.y)).rgb
         + texture(u_src, uv + vec2(-d.x,  d.y)).rgb
         + texture(u_src, uv + vec2( d.x,  d.y)).rgb;
  o = vec4(c * 0.25, 1.0);
}
`;

/** additive (blend ONE,ONE) up-sample of a smaller level into the larger one */
export const FS_UP = `${HEAD}
uniform sampler2D u_src;
uniform vec2 u_dst;
uniform float u_w;
out vec4 o;
void main() { o = vec4(texture(u_src, gl_FragCoord.xy / u_dst).rgb * u_w, 0.0); }
`;

/** composite + bloom -> default framebuffer */
export const FS_FINAL = `${HEAD}
uniform sampler2D u_comp;
uniform sampler2D u_bloom;
uniform vec2 u_size;
uniform float u_strength;
uniform float u_transparent;
out vec4 o;
void main() {
  vec4 s = texelFetch(u_comp, ivec2(gl_FragCoord.xy), 0);
  vec3 c = s.rgb + texture(u_bloom, gl_FragCoord.xy / u_size).rgb * u_strength;
  if (u_transparent > 0.5) {
    // premultiplied output: light is its own coverage, so alpha is at least the brightest channel (keeps rgb <= a)
    c = min(c, vec3(1.0));
    o = vec4(c, clamp(max(s.a, max(c.r, max(c.g, c.b))), 0.0, 1.0));
  } else {
    o = vec4(c, 1.0);
  }
}
`;
