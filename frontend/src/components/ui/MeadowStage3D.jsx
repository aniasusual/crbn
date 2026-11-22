import { useEffect, useRef } from 'react';
import * as THREE from 'three';

/* ============================================================================
   Exact 3D Procedural Meadow Engine from https://www.theboringblog.ai/
   220,000 Instanced 3D Grass Blades, HalfFloat Baked Hill/Wash/Patch Terrain,
   3D Wildflower Sprites on Live Swaying Stems, Petal Specks & Cursor Wake
   ============================================================================ */

const INK_COLOR_HEX = '#4a5c37';
const PAINT_EXTENT = 96;

const PETAL_COLORS = [
  '#f4dd86',
  '#fdf7e4',
  '#e8938a',
  '#e9adc5',
  '#c9b6dd',
  '#f0c874',
  '#f7f2e2',
  '#d9e3f0',
  '#eab8a0',
  '#cfe0a8',
  '#f2c9dd',
  '#e7d4f2',
];

const PETAL_CORES = ['#e6b953', '#d98f3c', '#7e5a2a', '#f0d67a', '#c2603f'];

const DAISY_KINDS = [
  { petals: 7, rx: 22, ry: 42, at: 62, eye: 26, fill: '#fdfdf7', core: '#e5dc82' },
  { petals: 5, rx: 30, ry: 34, at: 54, eye: 22, fill: '#f6e79a', core: '#d08b34' },
  { petals: 13, rx: 9, ry: 48, at: 60, eye: 30, fill: '#fbf6ec', core: '#c9772f' },
  { petals: 6, rx: 26, ry: 38, at: 58, eye: 20, fill: '#f0b9c6', core: '#b8577a' },
  { petals: 8, rx: 16, ry: 44, at: 60, eye: 24, fill: '#cfd6ee', core: '#7d6bb0' },
  { petals: 4, rx: 34, ry: 30, at: 50, eye: 18, fill: '#f8d9a4', core: '#a4562c' },
];

const PALETTES = {
  day: {
    grass: '#84a555',
    pale: '#99ab6d',
    deep: '#052e42',
    warm: '#d73d09',
    cold: '#bfb788',
    sunHeight: 37,
    sunAmount: 0.07,
    sunEdge: 0.31,
    shadow: 0.64,
    shadowSoft: 0.26,
  },
  dusk: {
    grass: '#9c9a4a',
    pale: '#d8b46a',
    deep: '#35203a',
    warm: '#ff8a2b',
    cold: '#e0b884',
    sunHeight: 5,
    sunAmount: 0.34,
    sunEdge: 0.55,
    shadow: 0.8,
    shadowSoft: 0.3,
  },
  night: {
    grass: '#36443a',
    pale: '#4a5647',
    deep: '#060f19',
    warm: '#7d3a1c',
    cold: '#566276',
    sunHeight: 3,
    sunAmount: 0.06,
    sunEdge: 0.2,
    shadow: 0.4,
    shadowSoft: 0.45,
  },
};

const COLOR_KEYS = ['grass', 'pale', 'deep', 'warm', 'cold'];
const LIGHT_KEYS = ['sunHeight', 'sunAmount', 'sunEdge', 'shadow', 'shadowSoft'];

const THEME_DRIVERS = {
  light: { night: 0, gold: 0 },
  evening: { night: 0.34, gold: 1 },
  dark: { night: 1, gold: 0 },
};

/* ---- Verbatim GLSL Shader Modules ---- */

const NOISE_GLSL = `
  float hash21(vec2 p){
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }
  float vnoise(vec2 p){
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
               mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p){
    return 0.58 * vnoise(p) + 0.28 * vnoise(p * 2.13 + 3.7) + 0.14 * vnoise(p * 4.37 + 11.2);
  }
  vec3 washAt(vec2 xz, vec3 base, vec3 pale, vec3 deep, float amount, float sharp){
    float n = fbm(xz * 0.34);
    vec3 tone = mix(deep, pale, smoothstep(mix(0.24, 0.47, sharp), mix(0.76, 0.53, sharp), n));
    return mix(base, tone, amount);
  }
  vec3 washAt(vec2 xz, vec3 base, vec3 pale, vec3 deep, float amount){
    return washAt(xz, base, pale, deep, amount, 0.0);
  }
  vec3 patchAt(vec2 xz, vec3 c, vec3 warm, vec3 cold, float amount, float sharp){
    float m = fbm(xz * 1.05 + 21.7);
    float here = smoothstep(mix(0.58, 0.655, sharp), mix(0.79, 0.675, sharp), m);
    float side = smoothstep(0.42, 0.58, fbm(xz * 0.17 + 5.1));
    return mix(c, mix(cold, warm, side), here * amount);
  }
  vec3 patchAt(vec2 xz, vec3 c, vec3 warm, vec3 cold, float amount){
    return patchAt(xz, c, warm, cold, amount, 0.0);
  }
`;

const HILLS_GLSL = `
  uniform float uHills, uHillSize;
  uniform vec2  uHillSeed;

  float hillsAt(vec2 xz){
    if (uHills <= 0.0) return 0.0;
    vec2 p = xz / max(uHillSize, 0.5) + uHillSeed;
    return (vnoise(p) * 0.72 + vnoise(p * 2.31 + 5.1) * 0.28 - 0.5) * 4.0 * uHills;
  }

  vec3 hillNormal(vec2 xz, float h0){
    if (uHills <= 0.0) return vec3(0.0, 1.0, 0.0);
    float d = max(uHillSize, 0.5) * 0.08;
    return normalize(vec3(h0 - hillsAt(xz + vec2(d, 0.0)), d, h0 - hillsAt(xz + vec2(0.0, d))));
  }
`;

const HILL_SHADOW_GLSL = `
  float hillShadow(vec2 xz, float h0, vec3 sunDir){
    if (uHills <= 0.0) return 0.0;
    float run = max(length(sunDir.xz), 1e-3);
    vec2  dir = sunDir.xz / run;
    float climb = sunDir.y / run;
    float reach = min(uHills * 3.0 / max(climb, 0.12), uHillSize * 2.5);
    float s = 0.0;
    for (int k = 1; k <= 10; k++) {
      float d = reach * float(k) * 0.1;
      float over = hillsAt(xz + dir * d) - (h0 + climb * d);
      s = max(s, over / max(uHills, 0.001));
    }
    return clamp(s * 2.5, 0.0, 1.0);
  }
`;

const TONE_GLSL = `
  vec3 softLight(vec3 b, vec3 s){
    return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, s));
  }
  vec3 tone(vec3 c, vec3 colour, float amount){
    return softLight(c, mix(vec3(0.5), colour, clamp(amount, 0.0, 1.0)));
  }
`;

const SUN_GLSL = `
  uniform vec3  uSunDir;
  uniform vec3  uSunColor, uShadeColor;
  uniform float uSunAmount, uSunEdge;
  ${TONE_GLSL}

  vec3 reliefTone(vec3 c, vec3 n, float amount){
    if (amount <= 0.0) return c;
    float rel = dot(normalize(n), uSunDir) - uSunDir.y;
    return tone(c, rel > 0.0 ? uSunColor : uShadeColor, abs(rel) * amount);
  }

  vec3 sunTone(vec3 c, vec3 n){
    if (uSunAmount <= 0.0) return c;
    float w = mix(1.0, 0.02, uSunEdge);
    float k = smoothstep(-w, w, dot(normalize(n), uSunDir));
    return tone(c, mix(uShadeColor, uSunColor, k), uSunAmount);
  }
`;

const SHADOW_GLSL = `
  uniform vec4  uCasters[16];
  uniform vec2  uSunSkew;
  uniform float uShadowAmount, uShadowSoft;

  float castShadow(vec2 xz){
    if (uShadowAmount <= 0.0) return 0.0;
    float s = 0.0;
    for (int i = 0; i < 16; i++) {
      vec4 c = uCasters[i];
      vec2 pa = xz - c.xz;
      vec2 ba = uSunSkew * c.y;
      float t = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
      float d = length(pa - ba * t) / max(c.w, 1e-4);
      float here = 1.0 - smoothstep(mix(0.96, 0.05, uShadowSoft), 1.0, d);
      s = max(s, step(1e-4, c.w) * here * mix(1.0, 0.45, t));
    }
    return s * uShadowAmount;
  }
`;

const FIELD_GLSL = `
  uniform sampler2D uField;
  uniform float uFieldExtent;

  vec4 fieldAt(vec2 xz){
    return texture2D(uField, xz / uFieldExtent + 0.5);
  }
`;

const FIELD_BAKE_VERT = `
  varying vec2 vXZ;
  uniform float uFieldExtent;
  void main(){
    vXZ = (uv - 0.5) * uFieldExtent;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FIELD_BAKE_FRAG = `
  uniform vec3  uGrass, uGrassPale, uGrassDeep, uWarm, uCold;
  uniform float uVary, uPatch, uRelief;
  uniform float uShadowAmount;
  varying vec2  vXZ;
  ${NOISE_GLSL}
  ${HILLS_GLSL}
  ${SUN_GLSL}
  ${HILL_SHADOW_GLSL}
  void main(){
    float h = hillsAt(vXZ);
    vec3 c = washAt(vXZ, uGrass, uGrassPale, uGrassDeep, uVary);
    c = patchAt(vXZ, c, uWarm, uCold, uPatch);
    c = sunTone(c, vec3(0.0, 1.0, 0.0));
    c = reliefTone(c, hillNormal(vXZ, h), uSunAmount * uRelief);
    c = tone(c, uShadeColor, hillShadow(vXZ, h, uSunDir) * uShadowAmount);
    gl_FragColor = vec4(c, h);
  }
`;

const GROUND_VERT = `
  varying vec2 vXZ;
  ${FIELD_GLSL}
  void main(){
    vXZ = position.xz;
    gl_Position = projectionMatrix * modelViewMatrix
      * vec4(position + vec3(0.0, fieldAt(vXZ).a, 0.0), 1.0);
  }
`;

const GROUND_FRAG = `
  uniform sampler2D uPaint;
  uniform float uExtent, uReveal, uEdge;
  uniform vec3  uInkColor;
  varying vec2  vXZ;
  ${NOISE_GLSL}
  ${FIELD_GLSL}
  ${SUN_GLSL}
  ${SHADOW_GLSL}
  void main(){
    vec4 p = texture2D(uPaint, vXZ / uExtent + 0.5);
    float rim = 1.0 - smoothstep(0.0, 0.30, p.b);
    rim *= rim;
    float coast = (fbm(vXZ * 0.55)   - 0.5) * 0.36
                + (fbm(vXZ * 1.90)   - 0.5) * 0.30
                + (vnoise(vXZ * 6.2) - 0.5) * 0.22;
    float wobble = (fbm(vXZ * 2.1) - 0.5) * 0.09;
    float e = p.r + wobble + coast * rim;
    if (e < 0.5) discard;
    if ((1.0 - p.b) > uReveal) discard;

    if ((e - 0.5) < fwidth(e) * uEdge) {
      gl_FragColor = vec4(uInkColor, 1.0);
    } else {
      vec3 c = fieldAt(vXZ).rgb;
      c = tone(c, uShadeColor, castShadow(vXZ));
      gl_FragColor = vec4(c, 1.0);
    }
    #include <colorspace_fragment>
  }
`;

const BLADE_VERT = `
  attribute vec3  iPos;
  attribute vec4  iParams;
  attribute vec2  iFace;
  attribute vec2  iLean;
  attribute float iDelay;
  attribute float iInk;
  attribute float iShape;
  attribute float iRank;

  uniform float uTime, uWind, uGust, uGrow, uCrop, uInkAmount, uVary, uPatch, uWidth;
  uniform vec2  uWindDir;
  uniform vec4  uBall;
  uniform vec4  uTrail[8];
  uniform vec3  uInkColor, uGrass, uGrassPale, uGrassDeep, uWarm, uCold;
  varying vec3  vColor;
  varying float vAcross;
  varying float vHalf;
  varying float vToTip;
  varying float vInked;
  uniform float uGrassDepth, uDensity;
  uniform vec2  uCullPad;
  ${NOISE_GLSL}
  ${FIELD_GLSL}
  ${SUN_GLSL}
  ${SHADOW_GLSL}

  void main(){
    float t = position.y;

    vec4 rootClip = projectionMatrix * modelViewMatrix * vec4(iPos.x, 0.0, iPos.z, 1.0);
    vec2 rootNdc = rootClip.xy / rootClip.w;
    if (abs(rootNdc.x) > uCullPad.x || abs(rootNdc.y) > uCullPad.y) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return;
    }
    float thin = smoothstep(uDensity, uDensity - 0.14, iRank);
    if (thin <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }

    vec4 field = fieldAt(iPos.xz);
    float ground = field.a;

    float g = clamp((uGrow - iDelay) / 0.32, 0.0, 1.0);
    g = g * g * (3.0 - 2.0 * g);
    if (g <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }

    vInked = 1.0 - step(uInkAmount, iInk);

    vec3 toCam = cameraPosition - iPos;
    toCam.y = 0.0;
    vec3 f = normalize(toCam);
    vec3 r = normalize(cross(vec3(0.0, 1.0, 0.0), f));
    vec3 side = normalize(r * iFace.x + f * iFace.y);

    float phase = iParams.w;
    vec3 push = vec3(iLean.x, 0.0, iLean.y) * iParams.z;

    float wave = fbm(iPos.xz * 0.13 - uWindDir * uTime * 1.15) * 2.0 - 1.0;
    float flutter = sin(uTime * 3.3 + phase * 2.1) * 0.09;
    float force = max(0.0, uWind * (0.42 + uGust * wave) + flutter * uWind);
    push += vec3(uWindDir.x, 0.0, uWindDir.y) * force;

    float squash = 0.0;
    if (uBall.w > 0.0) {
      vec2 d = iPos.xz - uBall.xz;
      float dist = length(d);
      float k = 1.0 - smoothstep(uBall.w * 0.5, uBall.w * 2.1, dist);
      push += vec3(d.x, 0.0, d.y) / max(dist, 0.001) * k * 1.7;
      squash = k;

      for (int i = 0; i < 8; i++) {
        vec2 td = iPos.xz - uTrail[i].xy;
        float tdist = length(td);
        float tk = (1.0 - smoothstep(uBall.w * 0.4, uBall.w * 1.7, tdist)) * uTrail[i].z;
        push += vec3(td.x, 0.0, td.y) / max(tdist, 0.001) * tk * 1.1;
        squash = max(squash, tk * 0.8);
      }
    }

    float pl = length(push);
    if (pl > 1.5) push *= 1.5 / pl;

    float h = iParams.x * g * uCrop * (1.0 - 0.6 * clamp(squash, 0.0, 1.0)) * thin;

    float outer = mix(0.5, 0.36, clamp((iShape - 2.0) / 2.6, 0.0, 1.0));
    float w = iParams.y * uWidth * pow(max(0.0, 1.0 - pow(t, iShape)), outer);

    vAcross = position.x * 2.0;
    vHalf = w * 0.5;
    vToTip = (1.0 - t) * h;

    float curve = t * t;
    float wobble = sin(t * 6.5 + phase * 4.0) * 0.018;
    float over = dot(push, push);

    vec3 p = iPos + vec3(0.0, ground, 0.0)
      + side * (position.x * w + wobble * h)
      + push * (curve * h)
      + vec3(0.0, 1.0, 0.0) * (t * h * (1.0 - 0.18 * min(over, 2.0) * curve));

    float loose = step(0.05, iPos.y);
    p += loose * (
      vec3(uWindDir.x, 0.0, uWindDir.y) * (sin(uTime * 0.31 + phase) * 0.5 + 0.5) * (0.7 + uWind)
      + vec3(0.0, sin(uTime * 0.47 + phase * 1.4) * 0.17, 0.0)
      + vec3(-uWindDir.y, 0.0, uWindDir.x) * cos(uTime * 0.26 + phase * 0.8) * 0.45);

    vec3 green = field.rgb;
    green = tone(green, uShadeColor, uGrassDepth * (1.0 - smoothstep(0.0, 0.62, t)));
    green = tone(green, uShadeColor, castShadow(iPos.xz));

    vColor = green;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const BLADE_FRAG = `
  uniform bool uWireframe;
  uniform vec3 uWireColor;
  uniform float uLine;
  uniform vec3  uInkColor;
  varying vec3  vColor;
  varying float vAcross;
  varying float vHalf;
  varying float vToTip;
  varying float vInked;
  void main(){
    float d = min((1.0 - abs(vAcross)) * vHalf, vToTip);
    float px = max(fwidth(d), 1e-6);
    float e = 1.0 - smoothstep(uLine * px * 0.35, uLine * px * 1.15, d);
    gl_FragColor = vec4(uWireframe ? uWireColor : mix(vColor, uInkColor, e * vInked), 1.0);
    #include <colorspace_fragment>
  }
`;

const SPECK_VERT = `
  attribute vec3  iPos;
  attribute vec3  iColor;
  attribute vec3  iCore;
  attribute vec3  iSize;
  uniform float uTime, uWind, uGrow;
  varying vec2 vUv;
  varying vec3 vColor;
  varying vec3 vCore;
  ${FIELD_GLSL}
  void main(){
    vec2 cell = vec2(mod(iSize.z, 2.0), floor(iSize.z * 0.5));
    vUv = (uv + cell) * 0.5;
    vColor = iColor;
    vCore = iCore;

    float g = clamp((uGrow - 0.72) / 0.3, 0.0, 1.0);
    g = g * g * (3.0 - 2.0 * g);
    if (g <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }

    vec4 mv = modelViewMatrix * vec4(iPos + vec3(0.0, fieldAt(iPos.xz).a, 0.0), 1.0);
    float sway = sin(uTime * 1.3 + iSize.y) * 0.018 * uWind;
    float ca = cos(iSize.y), sa = sin(iSize.y);
    vec2 turned = vec2(position.x * ca - position.y * sa, position.x * sa + position.y * ca);
    mv.xy += turned * (iSize.x * g) + vec2(sway, 0.0);
    gl_Position = projectionMatrix * mv;
  }
`;

const SPECK_FRAG = `
  uniform sampler2D uMap;
  uniform vec3 uInkColor;
  varying vec2 vUv;
  varying vec3 vColor;
  varying vec3 vCore;
  void main(){
    vec4 t = texture2D(uMap, vUv);
    if (t.a < 0.5) discard;
    float petal = t.r, core = t.g;
    float line = clamp(1.0 - petal - core, 0.0, 1.0);
    vec3 c = (vColor * petal + vCore * core + uInkColor * line) / max(0.001, petal + core + line);
    gl_FragColor = vec4(c, 1.0);
    #include <colorspace_fragment>
  }
`;

/* ---- Exact Procedural Builders ---- */

function mulberry32(seed) {
  let t = seed >>> 0;
  return () => {
    let e = Math.imul((t = (t + 0x6d2b79f5) >>> 0) ^ (t >>> 15), 1 | t);
    e = (e + Math.imul(e ^ (e >>> 7), 61 | e)) ^ e;
    return ((e ^ (e >>> 14)) >>> 0) / 0x100000000;
  };
}

function hash21Js(x, y) {
  const s = 43758.5453123 * Math.sin(127.1 * x + 311.7 * y);
  return s - Math.floor(s);
}

function vnoiseJs(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash21Js(ix, iy);
  const b = hash21Js(ix + 1, iy);
  const c = hash21Js(ix, iy + 1);
  const d = hash21Js(ix + 1, iy + 1);
  const ab = a + (b - a) * ux;
  return ab + uy * (c + (d - c) * ux - ab);
}

function makeIsland(rng, cx, cz, r, lobes = 4, frayFn = null) {
  const terms = [];
  for (let i = 0; i < lobes; i++) {
    terms.push({
      f: 2 + 2 * i + (rng() < 0.5 ? 1 : 0),
      a: (0.11 / Math.pow(i + 1, 1.7)) * (0.6 + 0.8 * rng()),
      p: rng() * Math.PI * 2,
    });
  }
  for (let i = 0; i < 2; i++) {
    terms.push({
      f: 7 + Math.floor(7 * rng()),
      a: 0.03 + 0.032 * rng(),
      p: rng() * Math.PI * 2,
    });
  }
  const invR = 1 / Math.max(r, 4);
  return {
    cx,
    cz,
    r,
    radiusAt: (ang) => {
      let s = 0;
      for (const term of terms) s += term.a * Math.sin(ang * term.f + term.p);
      return r * (1 + s);
    },
    fray: frayFn ? (x, z) => frayFn(x, z) * invR : () => 0,
  };
}

function makeField(seed) {
  const rng = mulberry32(seed);
  const hashInt = (x, y) => {
    let n = (Math.imul(x, 0x165667b1) + Math.imul(y, 0x27d4eb2f) + 0x4bf19f61 * seed) | 0;
    n = Math.imul(n ^ (n >>> 13), 0x4bf19f61);
    return ((n ^ (n >>> 16)) >>> 0) / 0x100000000;
  };
  const noiseInt = (x, y) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const a = hashInt(ix, iy);
    const b = hashInt(ix + 1, iy);
    const c = hashInt(ix, iy + 1);
    const d = hashInt(ix + 1, iy + 1);
    const ab = a + (b - a) * ux;
    return ab + uy * (c + (d - c) * ux - ab);
  };
  const fray = (x, z) =>
    (noiseInt(0.125 * x, 0.125 * z) - 0.5) * 2.3 +
    (noiseInt(0.34 * x + 17, 0.34 * z + 17) - 0.5) * 1.4 +
    (noiseInt(0.66 * x + 40, 0.66 * z + 40) - 0.5) * 1.7;

  const islands = [makeIsland(rng, 0, 0, 12, 3, fray)];
  const extra = 6 + Math.floor(4 * rng());
  for (let i = 0; i < extra; i++) {
    const ang = (i / extra) * Math.PI * 2 + 0.9 * rng();
    const dist = 14.8 + 6.4 * rng();
    islands.push(
      makeIsland(rng, Math.cos(ang) * dist * 1.15, Math.sin(ang) * dist * 0.8, 1.1 + 2.1 * rng(), 2, fray)
    );
  }
  const [p0, p1, p2] = [6.28 * rng(), 6.28 * rng(), 6.28 * rng()];
  return {
    rng,
    islands,
    density: (pt) => {
      const wave =
        Math.sin(1.25 * pt.x + p0) * Math.cos(1.05 * pt.z + p1) +
        0.55 * Math.sin((pt.x + pt.z) * 2.1 + p2);
      return THREE.MathUtils.clamp(0.46 + 0.4 * wave + 0.4 * pt.u * pt.u, 0.18, 1);
    },
  };
}

function makePaint() {
  const data = new Uint8Array(1024 * 1024 * 4);
  const depth = new Float32Array(1048576);
  const bufA = new Float32Array(1048576);
  const bufB = new Float32Array(1048576);
  const tex = new THREE.DataTexture(data, 1024, 1024, THREE.RGBAFormat);
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.colorSpace = '';
  tex.needsUpdate = true;

  const toWorld = (idx) => (idx / 1023 - 0.5) * PAINT_EXTENT;
  const toGrid = (val) => THREE.MathUtils.clamp((val / PAINT_EXTENT + 0.5) * 1023, 0, 1023);

  let inside = [];
  let fringe = [];
  let halo = [];
  const invKernel = 1 / 61;
  const colAcc = new Float32Array(64);

  function relax(blur = true) {
    if (blur) {
      for (let k = 0; k < 1048576; k++) {
        bufA[k] = THREE.MathUtils.smoothstep(data[4 * k] / 255, 0.34, 0.66);
      }
      for (let pass = 0; pass < 3; pass++) {
        for (let row = 0; row < 1024; row++) {
          const rowOff = 1024 * row;
          let sum = 0;
          for (let dx = -30; dx <= 30; dx++) {
            sum += bufA[rowOff + (dx < 0 ? 0 : dx > 1023 ? 1023 : dx)];
          }
          for (let col = 0; col < 1024; col++) {
            bufB[rowOff + col] = sum * invKernel;
            const addIdx = col + 30 < 1023 ? col + 31 : 1023;
            const subIdx = col > 30 ? col - 30 : 0;
            sum += bufA[rowOff + addIdx] - bufA[rowOff + subIdx];
          }
        }
        for (let col0 = 0; col0 < 1024; col0 += 64) {
          const span = Math.min(64, 1024 - col0);
          colAcc.fill(0, 0, span);
          for (let dy = -30; dy <= 30; dy++) {
            const rOff = (dy < 0 ? 0 : dy > 1023 ? 1023 : dy) * 1024 + col0;
            for (let c = 0; c < span; c++) colAcc[c] += bufB[rOff + c];
          }
          for (let row = 0; row < 1024; row++) {
            const outOff = 1024 * row + col0;
            const addOff = (row + 30 < 1023 ? row + 31 : 1023) * 1024 + col0;
            const subOff = (row > 30 ? row - 30 : 0) * 1024 + col0;
            for (let c = 0; c < span; c++) {
              bufA[outOff + c] = colAcc[c] * invKernel;
              colAcc[c] += bufB[addOff + c] - bufB[subOff + c];
            }
          }
        }
      }
      for (let k = 0; k < 1048576; k++) {
        depth[k] = THREE.MathUtils.clamp(2.2 * bufA[k], 0, 1);
        data[4 * k + 2] = Math.round(255 * depth[k]);
      }
    }
    inside = [];
    fringe = [];
    halo = [];
    for (let k = 0; k < 1048576; k++) {
      const v = data[4 * k];
      if (v > 150) inside.push(k);
      else if (v > 38) fringe.push(k);
      else if (v > 3) halo.push(k);
    }
    tex.needsUpdate = true;
  }

  return {
    n: 1024,
    extent: PAINT_EXTENT,
    data,
    depth,
    tex,
    seed(islands) {
      data.fill(0);
      for (let k = 0; k < 1048576; k++) data[4 * k + 1] = 128;
      for (const isl of islands) {
        const reach = isl.r * 1.8 + 1.4;
        const x0 = Math.max(0, Math.floor(toGrid(isl.cx - reach)));
        const x1 = Math.min(1023, Math.ceil(toGrid(isl.cx + reach)));
        const z0 = Math.max(0, Math.floor(toGrid(isl.cz - reach)));
        const z1 = Math.min(1023, Math.ceil(toGrid(isl.cz + reach)));
        const fray = isl.fray ?? (() => 0);
        for (let gz = z0; gz <= z1; gz++) {
          const wz = toWorld(gz);
          const dz = wz - isl.cz;
          for (let gx = x0; gx <= x1; gx++) {
            const wx = toWorld(gx);
            const dx = wx - isl.cx;
            const u = Math.hypot(dx, dz) / isl.radiusAt(Math.atan2(dz, dx)) + fray(wx, wz);
            if (u >= 1.44) continue;
            const cov = u <= 0.84 ? 1 : Math.pow(1 - (u - 0.84) / 0.6, 2.6);
            const idx = (1024 * gz + gx) * 4;
            data[idx] = Math.max(data[idx], Math.round(255 * cov));
          }
        }
      }
      relax(true);
    },
    at(wx, wz, out = { zone: 0, thick: 0, depth: 0 }) {
      const idx = (1024 * Math.round(toGrid(wz)) + Math.round(toGrid(wx))) * 4;
      out.zone = data[idx] / 255;
      out.thick = data[idx + 1] / 128;
      out.depth = data[idx + 2] / 255;
      return out;
    },
    pointAt(flatIdx, rng, out = { x: 0, z: 0 }) {
      const gx = flatIdx % 1024;
      const gz = (flatIdx - gx) / 1024;
      const cell = PAINT_EXTENT / 1023;
      out.x = toWorld(gx) + (rng() - 0.5) * cell;
      out.z = toWorld(gz) + (rng() - 0.5) * cell;
      return out;
    },
    lists: () => ({ inside, fringe, halo }),
    dispose() {
      tex.dispose();
    },
  };
}

function makeUniforms(reducedMotion) {
  return {
    uTime: { value: 0 },
    uWind: { value: reducedMotion ? 0 : 0.55 },
    uGrow: { value: 0 },
    uCrop: { value: 1 },
    uReveal: { value: 0 },
    uLine: { value: 1.45 },
    uInkAmount: { value: 0.02 },
    uInkColor: { value: new THREE.Color(INK_COLOR_HEX) },
    uGrass: { value: new THREE.Color('#84a555') },
    uGrassPale: { value: new THREE.Color('#99ab6d') },
    uGrassDeep: { value: new THREE.Color('#052e42') },
    uVary: { value: 0.69 },
    uPatch: { value: 1.0 },
    uWarm: { value: new THREE.Color('#d06a49') },
    uCold: { value: new THREE.Color('#bfb788') },
    uWidth: { value: 0.47 },
    uEdge: { value: 0 },
    uGust: { value: 0.85 },
    uWindDir: { value: new THREE.Vector2(1, 0.35).normalize() },
    uBall: { value: new THREE.Vector4(9999, 0, 9999, 0) },
    uTrail: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, 0)) },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunSkew: { value: new THREE.Vector2(0, 0) },
    uSunColor: { value: new THREE.Color('#fff4d6') },
    uShadeColor: { value: new THREE.Color('#333c66') },
    uSunAmount: { value: 0.07 },
    uSunEdge: { value: 0.31 },
    uShadowAmount: { value: 0.64 },
    uShadowSoft: { value: 0.26 },
    uGrassDepth: { value: 0.63 },
    uCasters: { value: Array.from({ length: 16 }, () => new THREE.Vector4(0, 0, 0, 0)) },
    uDensity: { value: 1 },
    uCullPad: { value: new THREE.Vector2(2, 2) },
    uHills: { value: 0.6 },
    uHillSize: { value: 9.5 },
    uHillSeed: { value: new THREE.Vector2(0, 0) },
  };
}

function sunUniforms(u) {
  return {
    uSunDir: u.uSunDir,
    uSunColor: u.uSunColor,
    uShadeColor: u.uShadeColor,
    uSunAmount: u.uSunAmount,
    uSunEdge: u.uSunEdge,
  };
}

function shadowUniforms(u) {
  return {
    uCasters: u.uCasters,
    uSunSkew: u.uSunSkew,
    uShadowAmount: u.uShadowAmount,
    uShadowSoft: u.uShadowSoft,
  };
}

function fieldSlots(bake) {
  return {
    uField: { value: bake.texture },
    uFieldExtent: { value: bake.extent },
  };
}

function makeFieldBake(u, extent, relief) {
  const rt = new THREE.WebGLRenderTarget(1024, 1024, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
    generateMipmaps: false,
  });
  rt.texture.colorSpace = '';

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uGrass: u.uGrass,
      uGrassPale: u.uGrassPale,
      uGrassDeep: u.uGrassDeep,
      uWarm: u.uWarm,
      uCold: u.uCold,
      uVary: u.uVary,
      uPatch: u.uPatch,
      uRelief: { value: relief },
      uFieldExtent: { value: extent },
      ...sunUniforms(u),
      uHills: u.uHills,
      uHillSize: u.uHillSize,
      uHillSeed: u.uHillSeed,
      uShadowAmount: u.uShadowAmount,
      uShadowSoft: u.uShadowSoft,
    },
    vertexShader: FIELD_BAKE_VERT,
    fragmentShader: FIELD_BAKE_FRAG,
    depthTest: false,
    depthWrite: false,
  });

  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  const bakeScene = new THREE.Scene();
  bakeScene.add(quad);
  const bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  let lastSig = null;

  const scalarKeys = [
    'uHills',
    'uHillSize',
    'uSunAmount',
    'uSunEdge',
    'uShadowAmount',
    'uShadowSoft',
    'uVary',
    'uPatch',
  ];
  const colorKeys = [
    'uGrass',
    'uGrassPale',
    'uGrassDeep',
    'uWarm',
    'uCold',
    'uSunColor',
    'uShadeColor',
  ];

  return {
    texture: rt.texture,
    extent,
    ensure(renderer) {
      const parts = [
        u.uHillSeed.value.x.toFixed(3),
        u.uHillSeed.value.y.toFixed(3),
        u.uSunDir.value.x.toFixed(4),
        u.uSunDir.value.y.toFixed(4),
        u.uSunDir.value.z.toFixed(4),
        mat.uniforms.uRelief.value.toFixed(3),
      ];
      for (const k of scalarKeys) parts.push(u[k].value.toFixed(4));
      for (const k of colorKeys) parts.push(u[k].value.getHex());
      const sig = parts.join(',');
      if (sig === lastSig) return false;
      lastSig = sig;
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(rt);
      renderer.render(bakeScene, bakeCam);
      renderer.setRenderTarget(prev);
      return true;
    },
    dispose() {
      rt.dispose();
      mat.dispose();
      quad.geometry.dispose();
    },
  };
}

function buildGround(paint, u, bake) {
  const geo = new THREE.PlaneGeometry(paint.extent, paint.extent, 160, 160);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uPaint: { value: paint.tex },
      uExtent: { value: paint.extent },
      uReveal: u.uReveal,
      uEdge: u.uEdge,
      uInkColor: u.uInkColor,
      ...sunUniforms(u),
      ...shadowUniforms(u),
      ...fieldSlots(bake),
    },
    vertexShader: GROUND_VERT,
    fragmentShader: GROUND_FRAG,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return mesh;
}

function makeBladeRibbon(segs = 10) {
  const pos = [];
  const idx = [];
  for (let i = 0; i <= segs; i++) {
    const y = 1 - Math.pow(1 - i / segs, 1.7);
    pos.push(-0.5, y, 0, 0.5, y, 0);
  }
  for (let i = 0; i < segs; i++) {
    const b = 2 * i;
    idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
  }
  return {
    position: new THREE.Float32BufferAttribute(pos, 3),
    index: new THREE.Uint16BufferAttribute(idx, 1),
  };
}

function samplePaintPoint(rng, paint, list, scratchPt, scratchAt) {
  if (!list.length) return null;
  const pt = paint.pointAt(list[(rng() * list.length) | 0], rng, scratchPt);
  const info = paint.at(pt.x, pt.z, scratchAt);
  pt.y = 0;
  pt.depth = info.depth;
  pt.thick = info.thick;
  pt.u = 1 - info.depth;
  pt.zone = info.zone;
  return pt;
}

function buildBlades(field, paint, count, u, heightRange, bake) {
  const { rng, density } = field;
  const { inside, fringe, halo } = paint.lists();
  if (!inside.length) return null;

  const iPos = new Float32Array(3 * count);
  const iParams = new Float32Array(4 * count);
  const iFace = new Float32Array(2 * count);
  const iLean = new Float32Array(2 * count);
  const iDelay = new Float32Array(count);
  const iInk = new Float32Array(count);
  const iShape = new Float32Array(count);
  const iRank = new Float32Array(count);

  const flowers = [];
  const maxFlowers = THREE.MathUtils.clamp(Math.round(count / 110), 5, 40);
  const looseCount = THREE.MathUtils.clamp(Math.round(0.012 * count), 3, 40);
  const scratchPt = { x: 0, y: 0, z: 0, depth: 0, thick: 0, u: 0, zone: 0 };
  const scratchAt = { zone: 0, thick: 0, depth: 0 };

  let idx = 0;
  while (idx < count - looseCount) {
    const rPick = rng();
    const inHalo = halo.length > 0 && rPick < 0.36;
    const inFringe = !inHalo && rPick < 0.56;
    const isOuter = inHalo || inFringe;
    let C = samplePaintPoint(
      rng,
      paint,
      inHalo ? halo : inFringe && fringe.length ? fringe : inside,
      scratchPt,
      scratchAt
    );
    if (!C) break;
    if (inHalo) {
      if (rng() > 8 * C.zone) continue;
    } else if (!inFringe) {
      for (let tries = 0; tries < 4 && rng() > density(C) * C.thick; tries++) {
        C = samplePaintPoint(rng, paint, inside, scratchPt, scratchAt);
      }
    }

    const haloWeight = inHalo ? THREE.MathUtils.clamp(8 * C.zone, 0.15, 1) : 1;
    const rKind = rng();
    const kind = inHalo
      ? rKind < 0.5
        ? 'single'
        : rKind < 0.82 || haloWeight < 0.55
        ? 'tuft'
        : 'puff'
      : inFringe
      ? rKind < 0.45
        ? 'single'
        : rKind < 0.8
        ? 'tuft'
        : 'puff'
      : rKind < 0.1
      ? 'single'
      : rKind < 0.42
      ? 'tuft'
      : rKind < 0.93
      ? 'puff'
      : 'flower';

    const D = C.depth;
    const tallBoost = rng() < 0.1 ? 1.5 + 0.8 * rng() : 1;
    const puffBoost = kind === 'puff' && rng() < 0.28 * D + 0.04 ? 1.6 + 0.6 * rng() : 1;
    const clumpCount = Math.max(
      1,
      Math.round(
        (kind === 'single'
          ? rng() < 0.35
            ? 2
            : 1
          : kind === 'puff'
          ? inHalo
            ? 5 + 4 * rng()
            : 10 + rng() * (isOuter ? 6 : 14)
          : 4 + rng() * (isOuter ? 3 : 8)) *
          (puffBoost > 1 ? 1.8 : 1) *
          (inHalo ? 0.3 + 0.7 * haloWeight : 1)
      )
    );

    const spread =
      kind === 'single'
        ? 0.02
        : kind === 'puff'
        ? (0.17 + 0.2 * rng()) * puffBoost * (0.5 + 0.5 * D)
        : (0.07 + 0.2 * rng()) * (0.6 + 0.4 * D) * (inHalo ? 0.6 : 1);

    const baseH =
      (0.34 + 0.72 * D) *
      (heightRange.min + rng() * Math.max(0.02, heightRange.max - heightRange.min)) *
      (inHalo ? 0.44 + 0.36 * haloWeight : inFringe ? 0.55 : 1) *
      puffBoost *
      tallBoost *
      THREE.MathUtils.clamp(C.thick, 0.35, 1.8);

    const baseW = 0.105 * (0.75 + 0.55 * rng());
    const baseLean = 0.45 + 0.95 * rng();
    const delayBase = THREE.MathUtils.clamp(0.45 * C.u + 0.3 * rng(), 0, 0.75);
    const hasFlower = kind === 'flower' && flowers.length < maxFlowers;
    const total = Math.min(clumpCount + (hasFlower ? 1 : 0), count - idx);

    for (let j = 0; j < total; j++, idx++) {
      const isStem = hasFlower && j === 0;
      const ang = rng() * Math.PI * 2;
      const rad = isStem ? 0 : Math.sqrt(rng());
      const ox = Math.cos(ang) * rad * spread;
      const oz = Math.sin(ang) * rad * spread;
      const leafy = kind === 'puff' ? rng() < 0.88 : rng() < 0.3;
      const wispy = !leafy && rng() < (kind === 'puff' ? 0.45 : 0.3);

      let h =
        kind === 'puff'
          ? baseH * (0.35 + 0.8 * Math.sqrt(Math.max(0, 1 - rad * rad))) * (0.9 + 0.2 * rng())
          : baseH * (0.5 + 0.62 * (1 - rad)) * (0.85 + 0.3 * rng());
      let w = baseW * (0.75 + 0.5 * rng());
      let shape = 2.6;
      if (leafy) {
        h *= 0.85;
        w *= 2.4 + 0.9 * rng();
        shape = 3.4 + 1.3 * rng();
      }
      if (wispy) {
        h *= 1.9 + 0.7 * rng();
        w *= 0.55;
        shape = 1.5 + 0.4 * rng();
      }

      const leanAng = ang + (total > 1 ? j / (total - 1) - 0.5 : 0) * 2.4;
      const leanMag = baseLean * (0.3 + 0.7 * rad) * (wispy ? 1.5 : 1) * (0.35 + 0.65 * rng());
      const yaw = (rng() - 0.5) * 0.95;

      iPos.set([C.x + ox, 0, C.z + oz], 3 * idx);
      iParams.set(
        isStem
          ? [1.7 * baseH + 0.52, 0.42 * baseW, 0.3 * leanMag, 6.28 * rng()]
          : [h, w, leanMag, 6.28 * rng()],
        4 * idx
      );
      iFace.set([Math.cos(yaw), Math.sin(yaw)], 2 * idx);
      iLean.set([Math.cos(leanAng), Math.sin(leanAng)], 2 * idx);
      iDelay[idx] = THREE.MathUtils.clamp(delayBase + 0.04 * rng(), 0, 0.75);
      iInk[idx] = isStem ? 0 : Math.min(0.999, rng() * (0.45 + 0.75 * (1 - rad)));
      iRank[idx] = isStem ? 0 : rng();
      iShape[idx] = isStem ? 2.2 : shape;

      if (isStem) {
        flowers.push({
          i: idx,
          size: 0.3 + 0.14 * rng(),
          kind: (rng() * DAISY_KINDS.length) | 0,
        });
      }
    }
  }

  for (; idx < count; idx++) {
    const C = samplePaintPoint(rng, paint, inside, scratchPt, scratchAt);
    if (!C) break;
    const yaw = (rng() - 0.5) * 0.95;
    const leanAng = rng() * Math.PI * 2;
    iPos.set([C.x, 0.55 + 1.9 * rng(), C.z], 3 * idx);
    iParams.set([0.2 + 0.16 * rng(), 0.1 + 0.05 * rng(), 0.6 + 1.6 * rng(), 6.28 * rng()], 4 * idx);
    iFace.set([Math.cos(yaw), Math.sin(yaw)], 2 * idx);
    iLean.set([Math.cos(leanAng), Math.sin(leanAng)], 2 * idx);
    iDelay[idx] = 0.68 + 0.07 * rng();
    iInk[idx] = 0.6 * rng();
    iShape[idx] = 3.2 + 1.2 * rng();
    iRank[idx] = rng();
  }

  const ribbon = makeBladeRibbon(10);
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', ribbon.position);
  geo.setIndex(ribbon.index);
  geo.setAttribute('iPos', new THREE.InstancedBufferAttribute(iPos, 3));
  geo.setAttribute('iParams', new THREE.InstancedBufferAttribute(iParams, 4));
  geo.setAttribute('iFace', new THREE.InstancedBufferAttribute(iFace, 2));
  geo.setAttribute('iLean', new THREE.InstancedBufferAttribute(iLean, 2));
  geo.setAttribute('iDelay', new THREE.InstancedBufferAttribute(iDelay, 1));
  geo.setAttribute('iInk', new THREE.InstancedBufferAttribute(iInk, 1));
  geo.setAttribute('iShape', new THREE.InstancedBufferAttribute(iShape, 1));
  geo.setAttribute('iRank', new THREE.InstancedBufferAttribute(iRank, 1));
  geo.instanceCount = count;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uWireframe: { value: false },
      uWireColor: { value: new THREE.Color(INK_COLOR_HEX) },
      uTime: u.uTime,
      uWind: u.uWind,
      uGrow: u.uGrow,
      uCrop: u.uCrop,
      uLine: u.uLine,
      uInkAmount: u.uInkAmount,
      uInkColor: u.uInkColor,
      uGrass: u.uGrass,
      uGrassPale: u.uGrassPale,
      uGrassDeep: u.uGrassDeep,
      uVary: u.uVary,
      uPatch: u.uPatch,
      uWarm: u.uWarm,
      uCold: u.uCold,
      uWidth: u.uWidth,
      uGust: u.uGust,
      uWindDir: u.uWindDir,
      uBall: u.uBall,
      uTrail: u.uTrail,
      uGrassDepth: u.uGrassDepth,
      uDensity: u.uDensity,
      uCullPad: u.uCullPad,
      ...sunUniforms(u),
      ...shadowUniforms(u),
      ...fieldSlots(bake),
    },
    vertexShader: BLADE_VERT,
    fragmentShader: BLADE_FRAG,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  const group = new THREE.Group();
  group.add(mesh);

  return {
    group,
    geo,
    mat,
    flowers,
    data: { iPos, iParams, iLean, iDelay },
  };
}

function petalAtlas() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.strokeStyle = '#000';
  ctx.lineJoin = ctx.lineCap = 'round';

  const drawPetals = (petals, rx, ry, dist, rot) => {
    ctx.fillStyle = '#f00';
    for (let i = 0; i < petals; i++) {
      ctx.save();
      ctx.rotate((i / petals) * Math.PI * 2 + rot);
      ctx.beginPath();
      ctx.ellipse(0, -dist, rx, ry, 0, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  };
  const drawEye = (r) => {
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, 2 * Math.PI);
    ctx.fillStyle = '#0f0';
    ctx.fill();
    ctx.stroke();
  };
  const cell = (cx, cy, fn) => {
    ctx.save();
    ctx.translate(128 * cx + 64, 128 * cy + 64);
    fn();
    ctx.restore();
  };

  ctx.lineWidth = 5;
  cell(0, 0, () => {
    drawPetals(5, 14, 22, 28, 0.3);
    drawEye(13);
  });
  cell(1, 0, () => {
    drawPetals(11, 5, 27, 30, 0.1);
    drawEye(12);
  });
  cell(0, 1, () => {
    drawPetals(4, 21, 17, 23, 0.8);
    drawEye(9);
  });
  cell(1, 1, () => {
    ctx.lineWidth = 3.5;
    for (const [ox, oy] of [
      [0, -17],
      [-16, 7],
      [16, 7],
      [0, 20],
    ]) {
      ctx.save();
      ctx.translate(ox, oy);
      drawPetals(5, 6, 9, 9, 0.2);
      drawEye(4.5);
      ctx.restore();
    }
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = '';
  tex.anisotropy = 4;
  return tex;
}

function daisyTexture(spec) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.translate(128, 128);
  ctx.strokeStyle = INK_COLOR_HEX;
  ctx.lineWidth = 7;
  ctx.lineJoin = ctx.lineCap = 'round';
  ctx.fillStyle = spec.fill;
  for (let i = 0; i < spec.petals; i++) {
    ctx.save();
    ctx.rotate((i / spec.petals) * Math.PI * 2 + 0.2);
    ctx.beginPath();
    ctx.ellipse(0, -spec.at, spec.rx, spec.ry, 0, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  ctx.beginPath();
  ctx.arc(0, 0, spec.eye, 0, 2 * Math.PI);
  ctx.fillStyle = spec.core;
  ctx.fill();
  ctx.stroke();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function buildSpecks(field, paint, count, u, atlasTex, bake) {
  const { rng, density } = field;
  const { inside } = paint.lists();
  if (!inside.length) return null;

  const iPos = new Float32Array(3 * count);
  const iColor = new Float32Array(3 * count);
  const iCore = new Float32Array(3 * count);
  const iSize = new Float32Array(3 * count);
  const col = new THREE.Color();
  const scratchPt = { x: 0, y: 0, z: 0, depth: 0, thick: 0, u: 0, zone: 0 };
  const scratchAt = { zone: 0, thick: 0, depth: 0 };

  for (let i = 0; i < count; i++) {
    let pt = samplePaintPoint(rng, paint, inside, scratchPt, scratchAt);
    for (let k = 0; k < 6 && rng() < density(pt) * pt.thick * (0.35 + 0.65 * pt.depth); k++) {
      pt = samplePaintPoint(rng, paint, inside, scratchPt, scratchAt);
    }
    const edgeBoost = 0.55 + 0.45 * (1 - pt.depth);
    iPos.set([pt.x, 0.04 + 0.3 * rng() * edgeBoost, pt.z], 3 * i);
    col.set(PETAL_COLORS[(rng() * PETAL_COLORS.length) | 0]);
    iColor.set([col.r, col.g, col.b], 3 * i);
    col.set(PETAL_CORES[(rng() * PETAL_CORES.length) | 0]);
    iCore.set([col.r, col.g, col.b], 3 * i);
    const cellIdx = (4 * rng()) | 0;
    const scaleAdj = cellIdx === 1 ? 0.78 : cellIdx === 3 ? 1.15 : 1;
    iSize.set([(0.15 + 0.15 * rng()) * edgeBoost * scaleAdj, 6.28 * rng(), cellIdx], 3 * i);
  }

  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3)
  );
  geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  geo.setAttribute('iPos', new THREE.InstancedBufferAttribute(iPos, 3));
  geo.setAttribute('iColor', new THREE.InstancedBufferAttribute(iColor, 3));
  geo.setAttribute('iCore', new THREE.InstancedBufferAttribute(iCore, 3));
  geo.setAttribute('iSize', new THREE.InstancedBufferAttribute(iSize, 3));
  geo.instanceCount = count;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: u.uTime,
      uWind: u.uWind,
      uGrow: u.uGrow,
      uInkColor: u.uInkColor,
      uMap: { value: atlasTex },
      ...fieldSlots(bake),
    },
    vertexShader: SPECK_VERT,
    fragmentShader: SPECK_FRAG,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  return mesh;
}

function makeTerrain(u) {
  function hillsAt(x, z) {
    const hills = u.uHills.value;
    if (hills <= 0) return 0;
    const sz = Math.max(u.uHillSize.value, 0.5);
    const seed = u.uHillSeed.value;
    const sx = x / sz + seed.x;
    const szz = z / sz + seed.y;
    return (0.72 * vnoiseJs(sx, szz) + 0.28 * vnoiseJs(2.31 * sx + 5.1, 2.31 * szz + 5.1) - 0.5) * 4 * hills;
  }
  return { hillsAt };
}

function makeTipOf(blades, u, hillsAt) {
  const push = new THREE.Vector3();
  return function tipOf(idx, time) {
    const { iPos, iParams, iLean, iDelay } = blades.data;
    const x = iPos[3 * idx];
    const z = iPos[3 * idx + 2];
    const y = iPos[3 * idx + 1] + hillsAt(x, z);
    const h0 = iParams[4 * idx];
    const leanMag = iParams[4 * idx + 2];
    const phase = iParams[4 * idx + 3];
    let g = THREE.MathUtils.clamp((u.uGrow.value - iDelay[idx]) / 0.32, 0, 1);
    g = g * g * (3 - 2 * g);

    const wd = u.uWindDir.value;
    push.set(iLean[2 * idx] * leanMag, 0, iLean[2 * idx + 1] * leanMag);
    const nx = 0.13 * x - wd.x * time * 1.15;
    const nz = 0.13 * z - wd.y * time * 1.15;
    const wave =
      2 *
        (0.58 * vnoiseJs(nx, nz) +
          0.28 * vnoiseJs(2.13 * nx + 3.7, 2.13 * nz + 3.7) +
          0.14 * vnoiseJs(4.37 * nx + 11.2, 4.37 * nz + 11.2)) -
      1;
    const wind = u.uWind.value;
    const flutter = 0.09 * Math.sin(3.3 * time + 2.1 * phase);
    const force = Math.max(0, wind * (0.42 + u.uGust.value * wave) + flutter * wind);
    push.x += wd.x * force;
    push.z += wd.y * force;

    let squash = 0;
    const ball = u.uBall.value;
    if (ball.w > 0) {
      const dx = x - ball.x;
      const dz = z - ball.z;
      const dist = Math.hypot(dx, dz) || 0.001;
      const k = 1 - THREE.MathUtils.smoothstep(dist, 0.5 * ball.w, 2.1 * ball.w);
      push.x += (dx / dist) * k * 1.7;
      push.z += (dz / dist) * k * 1.7;
      squash = k;
    }

    const h = h0 * g * u.uCrop.value * (1 - 0.6 * THREE.MathUtils.clamp(squash, 0, 1));
    const over = Math.min(push.lengthSq(), 2);
    return {
      x: x + push.x * h,
      y: y + h * (1 - 0.18 * over),
      z: z + push.z * h,
      g,
    };
  };
}

function blendDriver(dayVal, duskVal, nightVal, drv) {
  const dn = dayVal + (nightVal - dayVal) * drv.night;
  return dn + (duskVal - dn) * drv.gold;
}

export default function MeadowStage3D({ theme = 'light' }) {
  const stageRef = useRef(null);
  const targetDriversRef = useRef(THEME_DRIVERS[theme] || THEME_DRIVERS.light);

  useEffect(() => {
    targetDriversRef.current = THEME_DRIVERS[theme] || THEME_DRIVERS.light;
  }, [theme]);

  useEffect(() => {
    const container = stageRef.current;
    if (!container) return;

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(new THREE.Color('#faf8f2'), 0);
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const u = makeUniforms(reducedMotion);

    // Exact walked="/posts" camera framing from theboringblog.ai (grass anchored along the bottom edge)
    const walkElevation = 10 * (Math.PI / 180);
    const walkFrustum = 26.5 * (1 - 0.42); // 15.37
    const walkDistance = 60;
    const walkCentre = new THREE.Vector3(0, 8.75, 0);
    const shiftX = -5;
    u.uCrop.value = 0.4 / 0.54;

    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
    const azimuth = 0;

    function placeCamera() {
      const horiz = Math.cos(walkElevation) * walkDistance;
      camera.position.set(
        walkCentre.x + Math.cos(azimuth) * horiz,
        walkCentre.y + Math.sin(walkElevation) * walkDistance,
        walkCentre.z + Math.sin(azimuth) * horiz
      );
      camera.lookAt(walkCentre);
      camera.updateProjectionMatrix();
    }

    function resizeStage() {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (!w || !h) return;
      const aspect = w / h;
      camera.left = (-walkFrustum * aspect) / 2;
      camera.right = (walkFrustum * aspect) / 2;
      camera.top = walkFrustum / 2;
      camera.bottom = -walkFrustum / 2;
      placeCamera();
      renderer.setSize(w, h, false);
      camera.setViewOffset(w, h, -shiftX, 0, w, h);
    }

    // Seed terrain & paint island (exact seed = 7 from theboringblog.ai)
    const seed = 7;
    const hillRng = mulberry32((0x9e3779b9 ^ seed) >>> 0);
    u.uHillSeed.value.set(64 * hillRng(), 64 * hillRng());

    const field = makeField(seed);
    const paint = makePaint();
    paint.seed(field.islands.slice(0, 1));

    const bake = makeFieldBake(u, PAINT_EXTENT, 1.5);
    const groundMesh = buildGround(paint, u, bake);
    scene.add(groundMesh);

    const { hillsAt } = makeTerrain(u);
    const atlas = petalAtlas();
    const daisyTextures = DAISY_KINDS.map((spec) => daisyTexture(spec));
    const daisyMaterials = daisyTextures.map(
      (map) => new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false })
    );

    const bladeCount = reducedMotion ? 45000 : 180000;
    const blades = buildBlades(field, paint, bladeCount, u, { min: 0.05, max: 0.54 }, bake);
    if (blades) scene.add(blades.group);

    const tipOf = blades ? makeTipOf(blades, u, hillsAt) : null;
    const specks = buildSpecks(
      field,
      paint,
      THREE.MathUtils.clamp(Math.round(bladeCount / 45), 16, 400),
      u,
      atlas,
      bake
    );
    if (specks) scene.add(specks);

    const flowerGroup = new THREE.Group();
    scene.add(flowerGroup);
    const flowerSprites = (blades?.flowers ?? []).map((fl) => {
      const sprite = new THREE.Sprite(daisyMaterials[fl.kind]);
      sprite.scale.setScalar(fl.size);
      flowerGroup.add(sprite);
      return { ...fl, sprite };
    });

    // Pre-parsed Three.Color palettes for zero-allocation per-frame blending
    const parsedPalettes = Object.fromEntries(
      Object.entries(PALETTES).map(([modeKey, pal]) => [
        modeKey,
        Object.fromEntries(COLOR_KEYS.map((ck) => [ck, new THREE.Color(pal[ck])])),
      ])
    );
    const workColors = {
      grass: new THREE.Color(),
      pale: new THREE.Color(),
      deep: new THREE.Color(),
      warm: new THREE.Color(),
      cold: new THREE.Color(),
    };

    const currentDrivers = { ...targetDriversRef.current };
    let sunHeightDeg = PALETTES.day.sunHeight;

    function applyAtmosphereDrivers(drv) {
      for (const ck of COLOR_KEYS) {
        const dst = workColors[ck];
        dst.r = blendDriver(parsedPalettes.day[ck].r, parsedPalettes.dusk[ck].r, parsedPalettes.night[ck].r, drv);
        dst.g = blendDriver(parsedPalettes.day[ck].g, parsedPalettes.dusk[ck].g, parsedPalettes.night[ck].g, drv);
        dst.b = blendDriver(parsedPalettes.day[ck].b, parsedPalettes.dusk[ck].b, parsedPalettes.night[ck].b, drv);
      }
      u.uGrass.value.copy(workColors.grass);
      u.uGrassPale.value.copy(workColors.pale);
      u.uGrassDeep.value.copy(workColors.deep);
      u.uWarm.value.copy(workColors.warm);
      u.uCold.value.copy(workColors.cold);

      const lightVals = {};
      for (const lk of LIGHT_KEYS) {
        lightVals[lk] = blendDriver(PALETTES.day[lk], PALETTES.dusk[lk], PALETTES.night[lk], drv);
      }
      sunHeightDeg = lightVals.sunHeight;
      u.uSunAmount.value = lightVals.sunAmount;
      u.uSunEdge.value = lightVals.sunEdge;
      u.uShadowAmount.value = lightVals.shadow;
      u.uShadowSoft.value = lightVals.shadowSoft;
    }

    applyAtmosphereDrivers(currentDrivers);

    // Interactive cursor raycasting (exact uBall + uTrail wake physics from theboringblog.ai)
    const raycaster = new THREE.Raycaster();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const ndc = new THREE.Vector2();
    const hitPoint = new THREE.Vector3();
    const camDir = new THREE.Vector3();
    const ballState = {
      at: new THREE.Vector3(),
      here: false,
      r: 0,
      head: 0,
      trail: Array.from({ length: 8 }, () => ({ x: 0, z: 0, at: -99 })),
    };

    function raycastField(clientX, clientY) {
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -(((clientY - rect.top) / rect.height) * 2) + 1);
      raycaster.setFromCamera(ndc, camera);
      if (!raycaster.ray.intersectPlane(groundPlane, hitPoint)) return null;
      for (let iter = 0; iter < 2 && u.uHills.value > 0; iter++) {
        groundPlane.constant = -hillsAt(hitPoint.x, hitPoint.z);
        raycaster.ray.intersectPlane(groundPlane, hitPoint);
      }
      groundPlane.constant = 0;
      return hitPoint;
    }

    const onPointerMove = (e) => {
      const hit = raycastField(e.clientX, e.clientY);
      ballState.here = Boolean(hit);
      if (!hit) return;
      camera.getWorldDirection(camDir);
      const lift = 0.62 / Math.max(0.05, Math.abs(camDir.y));
      const bx = hit.x - camDir.x * lift;
      const bz = hit.z - camDir.z * lift;
      ballState.at.set(bx, hillsAt(bx, bz), bz);
    };

    const onPointerLeave = () => {
      ballState.here = false;
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerleave', onPointerLeave);
    window.addEventListener('blur', onPointerLeave);

    const ro = new ResizeObserver(resizeStage);
    ro.observe(container);
    resizeStage();

    // Sprout / grow animation
    let sproutClock = reducedMotion ? null : 0;
    if (reducedMotion) {
      u.uReveal.value = 1.2;
      u.uGrow.value = 1.2;
    }

    const easeOutCubic = (x) => 1 - Math.pow(1 - x, 3);
    let prevNow = performance.now();
    let rafId = 0;

    function tick(now) {
      const dt = Math.min(0.1, (now - prevNow) / 1000);
      prevNow = now;

      if (document.hidden) {
        rafId = requestAnimationFrame(tick);
        return;
      }

      u.uTime.value += dt;

      if (sproutClock !== null) {
        sproutClock += dt;
        const pReveal = Math.min(1, sproutClock / 2.2);
        const pGrow = Math.min(1, sproutClock / 1.8);
        u.uReveal.value = 1.2 * easeOutCubic(pReveal);
        u.uGrow.value = 1.2 * easeOutCubic(pGrow);
        if (pReveal >= 1) sproutClock = null;
      }

      // Smoothly interpolate Light / Evening / Dark 3D lighting
      const tgt = targetDriversRef.current;
      const dNight = tgt.night - currentDrivers.night;
      const dGold = tgt.gold - currentDrivers.gold;
      if (Math.abs(dNight) > 0.001 || Math.abs(dGold) > 0.001) {
        const k = 1 - Math.exp(-dt * 6.5);
        currentDrivers.night += dNight * k;
        currentDrivers.gold += dGold * k;
        if (Math.abs(tgt.night - currentDrivers.night) <= 0.001) currentDrivers.night = tgt.night;
        if (Math.abs(tgt.gold - currentDrivers.gold) <= 0.001) currentDrivers.gold = tgt.gold;
        applyAtmosphereDrivers(currentDrivers);
      }

      // Update cursor grass-parting ball & 8-step wake trail
      const targetR = ballState.here ? 1.15 : 0;
      const speedR = ballState.here ? 12 : 1.8;
      ballState.r += (targetR - ballState.r) * Math.min(1, dt * speedR);
      if (ballState.r < 0.01 && !ballState.here) ballState.r = 0;
      if (ballState.r > 0.001) {
        u.uBall.value.set(ballState.at.x, ballState.at.y, ballState.at.z, ballState.r);
      } else {
        u.uBall.value.set(9999, 0, 9999, 0);
      }
      if (ballState.here) {
        const cur = ballState.trail[ballState.head];
        if (Math.hypot(ballState.at.x - cur.x, ballState.at.z - cur.z) > 1.15 || cur.at < 0) {
          ballState.head = (ballState.head + 1) % ballState.trail.length;
          ballState.trail[ballState.head] = {
            x: ballState.at.x,
            z: ballState.at.z,
            at: u.uTime.value,
          };
        }
      }
      for (let i = 0; i < ballState.trail.length; i++) {
        const tr = ballState.trail[i];
        const fade = Math.max(0, 1 - (u.uTime.value - tr.at) / 20);
        u.uTrail.value[i].set(tr.x, tr.z, fade * fade * 0.8, 0);
      }

      // Sun direction & shadow skew
      const sunAz = azimuth + 20 * (Math.PI / 180);
      const sunEl = Math.max(2, sunHeightDeg) * (Math.PI / 180);
      u.uSunDir.value.set(
        Math.cos(sunAz) * Math.cos(sunEl),
        Math.sin(sunEl),
        Math.sin(sunAz) * Math.cos(sunEl)
      );
      const skewLen = Math.min(1 / Math.tan(sunEl), 6);
      u.uSunSkew.value.set(-Math.cos(sunAz) * skewLen, -Math.sin(sunAz) * skewLen);

      bake.ensure(renderer);

      // Ride 3D flower sprites on live swaying blade stem tips
      if (tipOf) {
        for (const fl of flowerSprites) {
          const tip = tipOf(fl.i, u.uTime.value);
          fl.sprite.position.set(tip.x, tip.y, tip.z);
          fl.sprite.scale.setScalar(fl.size * tip.g);
        }
      }

      renderer.render(scene, camera);
      rafId = requestAnimationFrame(tick);
    }

    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('blur', onPointerLeave);

      groundMesh.geometry.dispose();
      groundMesh.material.dispose();
      if (blades) {
        blades.geo.dispose();
        blades.mat.dispose();
      }
      if (specks) {
        specks.geometry.dispose();
        specks.material.dispose();
      }
      for (const tex of daisyTextures) tex.dispose();
      for (const mat of daisyMaterials) mat.dispose();
      atlas.dispose();
      paint.dispose();
      bake.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return <div ref={stageRef} className="bb-stage-3d" aria-hidden="true" />;
}
