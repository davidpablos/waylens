/**
 * Custom WebGL2 MapLibre GL layer for 60 FPS GPU-accelerated routing visualization:
 *   - Explored road networks with live wavefront highlight & instant timeline scrubbing
 *   - Race / Duel overlay (two simultaneous search traces with distinct cartographic inks)
 *   - Elevated 3D parabolic shortcut arcs for Contraction Hierarchies
 *   - CH Hierarchy X-Ray backbone overlay (rank-colored arterial skeleton)
 *   - Miter-free per-segment optimal route ribbon with subtle traveling pulse
 */

export const ALGO_PALETTES = {
  dijkstra: {
    name: 'Dijkstra',
    primary: [0.39, 0.53, 0.92],   // steel blue
    secondary: [0.58, 0.68, 0.96],
    hex: '#6488ea',
  },
  astar: {
    name: 'A* (Haversine)',
    primary: [0.18, 0.70, 0.60],   // verdigris teal
    secondary: [0.38, 0.82, 0.72],
    hex: '#2fb39a',
  },
  bi_astar: {
    name: 'Bidirectional A*',
    primary: [0.30, 0.69, 0.49],   // forward sage
    secondary: [0.87, 0.42, 0.34], // backward terracotta
    hex: '#4caf7d',
  },
  alt: {
    name: 'ALT (Landmarks)',
    primary: [0.88, 0.66, 0.18],   // ochre brass
    secondary: [0.96, 0.82, 0.42],
    hex: '#e0a82e',
  },
  ch: {
    name: 'Contraction Hierarchies',
    primary: [0.91, 0.36, 0.16],   // forward signal vermilion
    secondary: [0.58, 0.77, 0.98], // backward ice steel-blue
    hex: '#e85d2a',
  },
};

const EXPLORED_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;
layout(location = 1) in float aStep;
layout(location = 2) in float aCost;
layout(location = 3) in float aSide;

uniform mat4 uMatrix;
uniform float uCurrentStep;
uniform float uWaveWindow;

out float vVisible;
out float vWaveHeat;
out float vCost;
out float vSide;

void main() {
  gl_Position = uMatrix * vec4(aPos, 0.0, 1.0);
  if (aStep > uCurrentStep) {
    vVisible = 0.0;
    vWaveHeat = 0.0;
  } else {
    vVisible = 1.0;
    float age = (uCurrentStep - aStep) / max(1.0, uWaveWindow);
    vWaveHeat = clamp(1.0 - age, 0.0, 1.0);
  }
  vCost = aCost;
  vSide = aSide;
}
`;

const EXPLORED_FS = `#version 300 es
precision highp float;

uniform vec3 uPrimaryColor;
uniform vec3 uSecondaryColor;
uniform float uOpacity;

in float vVisible;
in float vWaveHeat;
in float vCost;
in float vSide;

out vec4 fragColor;

void main() {
  if (vVisible < 0.5) discard;

  bool isBack = (vSide > 0.5 && vSide < 1.5) || (vSide > 2.5);
  bool isShortcut = vSide > 1.5;

  vec3 base = isBack ? uSecondaryColor : uPrimaryColor;
  vec3 cooled = mix(base * 0.62, base * 1.08, 1.0 - 0.5 * vCost);
  if (isShortcut) {
    cooled = mix(cooled, vec3(0.98, 0.91, 0.72), 0.30);
  }

  // Crisp warm-bone wavefront highlight on freshly settled roads
  float hot = pow(vWaveHeat, 2.5);
  vec3 finalRgb = mix(cooled, vec3(0.99, 0.97, 0.92), hot * 0.85);
  float alpha = uOpacity * mix(0.45, 0.96, hot);
  if (isShortcut) alpha = min(1.0, alpha * 1.2);

  fragColor = vec4(finalRgb, alpha);
}
`;

const ARC_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in float aStep;
layout(location = 2) in float aT;
layout(location = 3) in float aMeta;

uniform mat4 uMatrix;
uniform float uCurrentStep;

out float vVisible;
out float vT;
out float vMeta;

void main() {
  gl_Position = uMatrix * vec4(aPos, 1.0);
  vVisible = aStep <= uCurrentStep ? 1.0 : 0.0;
  vT = aT;
  vMeta = aMeta;
}
`;

const ARC_FS = `#version 300 es
precision highp float;

uniform vec3 uArcColor;
uniform vec3 uWinColor;
uniform float uTime;
uniform float uOpacity;
uniform float uIsXray;
uniform float uShowAllArcs;

in float vVisible;
in float vT;
in float vMeta;

out vec4 fragColor;

void main() {
  if (vVisible < 0.5) discard;

  float archGlow = sin(vT * 3.14159265);
  if (uIsXray > 0.5) {
    float t = clamp((vMeta - 0.70) * 3.3, 0.0, 1.0);
    vec3 col = mix(vec3(0.36, 0.55, 0.82), vec3(0.91, 0.36, 0.16), t);
    fragColor = vec4(col, uOpacity * (0.14 + 0.52 * archGlow));
    return;
  }

  bool isWin = vMeta > 0.5;
  if (isWin) {
    float pulse = 0.55 + 0.45 * sin(vT * 8.0 - uTime * 4.0);
    vec3 col = mix(uWinColor, vec3(1.0, 0.98, 0.92), pulse * 0.55);
    fragColor = vec4(col, 0.98);
  } else {
    if (uShowAllArcs < 0.5) discard;
    fragColor = vec4(uArcColor, uOpacity * (0.08 + 0.18 * archGlow));
  }
}
`;

const RIBBON_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aNormal;
layout(location = 2) in float aSide;
layout(location = 3) in float aDistNorm;

uniform mat4 uMatrix;
uniform float uHalfWidth;

out float vSide;
out float vDist;

void main() {
  vec2 offset = aNormal * (aSide * uHalfWidth);
  gl_Position = uMatrix * vec4(aPos + offset, 0.0000012, 1.0);
  vSide = aSide;
  vDist = aDistNorm;
}
`;

const RIBBON_FS = `#version 300 es
precision highp float;

uniform vec3 uColor;
uniform float uTime;
uniform float uReveal;

in float vSide;
in float vDist;

out vec4 fragColor;

void main() {
  if (vDist > uReveal) discard;
  float edge = 1.0 - smoothstep(0.42, 1.0, abs(vSide));
  float core = 1.0 - smoothstep(0.0, 0.52, abs(vSide));
  float photon = pow(0.5 + 0.5 * sin((vDist * 16.0) - uTime * 5.0), 5.0);
  vec3 col = mix(uColor, vec3(1.0, 0.99, 0.96), core * 0.72 + photon * 0.35);
  fragColor = vec4(col, edge * 0.96);
}
`;

function compileProgram(gl, vsSource, fsSource) {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  gl.shaderSource(vs, vsSource);
  gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
    throw new Error(`VS compile error: ${gl.getShaderInfoLog(vs)}`);
  }
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  gl.shaderSource(fs, fsSource);
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
    throw new Error(`FS compile error: ${gl.getShaderInfoLog(fs)}`);
  }
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`Program link error: ${gl.getProgramInfoLog(prog)}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

function tessellateArcs(arcBuffer, arcCount, isXray = false, segments = 16) {
  if (!arcCount) return { vertices: new Float32Array(0), vertexCount: 0 };
  const out = new Float32Array(arcCount * segments * 2 * 6);
  let p = 0;

  for (let i = 0; i < arcCount; i++) {
    const base = i * 8;
    const x1 = arcBuffer[base];
    const y1 = arcBuffer[base + 1];
    const x2 = arcBuffer[base + 2];
    const y2 = arcBuffer[base + 3];
    const step = arcBuffer[base + 4];
    const isWin = arcBuffer[base + 5];
    const rankNorm = arcBuffer[base + 6];

    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 1e-7) continue;

    const maxH = isWin > 0.5
      ? Math.min(0.00008, Math.max(0.000012, len * 0.38))
      : Math.min(0.00005, Math.max(0.000005, len * 0.25));
    const meta = isXray ? rankNorm : isWin;

    for (let s = 0; s < segments; s++) {
      const t0 = s / segments;
      const t1 = (s + 1) / segments;
      const z0 = Math.sin(t0 * Math.PI) * maxH;
      const z1 = Math.sin(t1 * Math.PI) * maxH;

      out[p++] = x1 + dx * t0; out[p++] = y1 + dy * t0; out[p++] = z0;
      out[p++] = step; out[p++] = t0; out[p++] = meta;

      out[p++] = x1 + dx * t1; out[p++] = y1 + dy * t1; out[p++] = z1;
      out[p++] = step; out[p++] = t1; out[p++] = meta;
    }
  }

  return { vertices: out.subarray(0, p), vertexCount: p / 6 };
}

/**
 * Miter-free per-segment quad geometry (6 vertices = 2 triangles per road segment).
 * Prevents any triangle-strip twisting or zig-zag artifacts on tight turns or roundabouts.
 */
function buildRouteRibbon(pathCoords) {
  const numPts = Math.floor(pathCoords.length / 2);
  if (numPts < 2) return { vertices: new Float32Array(0), vertexCount: 0 };

  const cumDist = new Float32Array(numPts);
  let total = 0;
  for (let i = 1; i < numPts; i++) {
    const dx = pathCoords[i * 2] - pathCoords[(i - 1) * 2];
    const dy = pathCoords[i * 2 + 1] - pathCoords[(i - 1) * 2 + 1];
    total += Math.hypot(dx, dy);
    cumDist[i] = total;
  }
  const invTotal = total > 0 ? 1.0 / total : 1.0;

  const numSegs = numPts - 1;
  const out = new Float32Array(numSegs * 6 * 6);
  let p = 0;

  const pushVert = (x, y, nx, ny, side, dist) => {
    out[p++] = x;
    out[p++] = y;
    out[p++] = nx;
    out[p++] = ny;
    out[p++] = side;
    out[p++] = dist;
  };

  for (let i = 0; i < numSegs; i++) {
    const x0 = pathCoords[i * 2];
    const y0 = pathCoords[i * 2 + 1];
    const x1 = pathCoords[(i + 1) * 2];
    const y1 = pathCoords[(i + 1) * 2 + 1];
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) continue;

    const nx = -dy / len;
    const ny = dx / len;
    const d0 = cumDist[i] * invTotal;
    const d1 = cumDist[i + 1] * invTotal;

    const tx = dx / len;
    const ty = dy / len;
    const cap = Math.min(len * 0.25, 0.000004);
    const sx0 = x0 - tx * cap;
    const sy0 = y0 - ty * cap;
    const sx1 = x1 + tx * cap;
    const sy1 = y1 + ty * cap;

    pushVert(sx0, sy0, nx, ny, -1.0, d0);
    pushVert(sx0, sy0, nx, ny, 1.0, d0);
    pushVert(sx1, sy1, nx, ny, -1.0, d1);
    pushVert(sx1, sy1, nx, ny, -1.0, d1);
    pushVert(sx0, sy0, nx, ny, 1.0, d0);
    pushVert(sx1, sy1, nx, ny, 1.0, d1);
  }

  return { vertices: out.subarray(0, p), vertexCount: p / 6 };
}

export class WaylensLayer {
  constructor() {
    this.id = 'waylens-webgl2-layer';
    this.type = 'custom';
    this.renderingMode = '3d';

    this.gl = null;
    this.map = null;

    this.exploredProg = null;
    this.arcProg = null;
    this.ribbonProg = null;

    this.slots = [this._createEmptySlot(), this._createEmptySlot()];

    this.xrayEnabled = false;
    this.xrayRoadBuf = null;
    this.xrayRoadVao = null;
    this.xrayRoadVerts = 0;
    this.xrayArcBuf = null;
    this.xrayArcVao = null;
    this.xrayArcVerts = 0;

    this.ribbonBuf = null;
    this.ribbonVao = null;
    this.ribbonVerts = 0;
    this.ribbonColor = [0.98, 0.94, 0.78];
    this.ribbonReveal = 1.0;

    this.showArcs = true;
    this.showAllExploredArcs = false;
    this.startTime = performance.now();
  }

  _createEmptySlot() {
    return {
      active: false,
      algorithm: 'dijkstra',
      vbo: null,
      vao: null,
      vertexCount: 0,
      arcVbo: null,
      arcVao: null,
      arcVerts: 0,
      currentStep: 0,
      maxStep: 1,
      opacity: 0.92,
      palette: ALGO_PALETTES.dijkstra,
    };
  }

  onAdd(map, gl) {
    this.map = map;
    this.gl = gl;

    this.exploredProg = compileProgram(gl, EXPLORED_VS, EXPLORED_FS);
    this.arcProg = compileProgram(gl, ARC_VS, ARC_FS);
    this.ribbonProg = compileProgram(gl, RIBBON_VS, RIBBON_FS);

    for (const slot of this.slots) {
      slot.vbo = gl.createBuffer();
      slot.vao = this._setupExploredVao(gl, slot.vbo);
      slot.arcVbo = gl.createBuffer();
      slot.arcVao = this._setupArcVao(gl, slot.arcVbo);
    }

    this.xrayRoadBuf = gl.createBuffer();
    this.xrayRoadVao = this._setupExploredVao(gl, this.xrayRoadBuf);
    this.xrayArcBuf = gl.createBuffer();
    this.xrayArcVao = this._setupArcVao(gl, this.xrayArcBuf);

    this.ribbonBuf = gl.createBuffer();
    this.ribbonVao = this._setupRibbonVao(gl, this.ribbonBuf);
  }

  _setupExploredVao(gl, vbo) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    const stride = 5 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 16);
    gl.bindVertexArray(null);
    return vao;
  }

  _setupArcVao(gl, vbo) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    const stride = 6 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 16);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 20);
    gl.bindVertexArray(null);
    return vao;
  }

  _setupRibbonVao(gl, vbo) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    const stride = 6 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 16);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 20);
    gl.bindVertexArray(null);
    return vao;
  }

  setSlotTrace(slotIndex, result, opacity = 0.92) {
    if (!this.gl) return;
    const gl = this.gl;
    const slot = this.slots[slotIndex];

    if (!result) {
      slot.active = false;
      slot.vertexCount = 0;
      slot.arcVerts = 0;
      this.map?.triggerRepaint();
      return;
    }

    slot.active = true;
    slot.algorithm = result.algorithm;
    slot.palette = ALGO_PALETTES[result.algorithm] || ALGO_PALETTES.dijkstra;
    slot.maxStep = Math.max(1, result.maxStep);
    slot.currentStep = 0;
    slot.opacity = opacity;

    gl.bindBuffer(gl.ARRAY_BUFFER, slot.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, result.exploredBuffer, gl.STATIC_DRAW);
    slot.vertexCount = result.exploredEdgeCount * 2;

    if (result.shortcutArcCount > 0) {
      const tess = tessellateArcs(result.shortcutArcs, result.shortcutArcCount, false, 16);
      gl.bindBuffer(gl.ARRAY_BUFFER, slot.arcVbo);
      gl.bufferData(gl.ARRAY_BUFFER, tess.vertices, gl.STATIC_DRAW);
      slot.arcVerts = tess.vertexCount;
    } else {
      slot.arcVerts = 0;
    }

    this.map?.triggerRepaint();
  }

  setRouteRibbon(pathCoords, colorRgb = [0.98, 0.93, 0.72]) {
    if (!this.gl) return;
    const gl = this.gl;
    const ribbon = buildRouteRibbon(pathCoords);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ribbonBuf);
    gl.bufferData(gl.ARRAY_BUFFER, ribbon.vertices, gl.STATIC_DRAW);
    this.ribbonVerts = ribbon.vertexCount;
    this.ribbonColor = colorRgb;
    this.map?.triggerRepaint();
  }

  setXrayGeometry(roadBuffer, roadEdgeCount, arcBuffer, arcCount) {
    if (!this.gl) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.xrayRoadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, roadBuffer, gl.STATIC_DRAW);
    this.xrayRoadVerts = roadEdgeCount * 2;

    const cappedCount = Math.min(arcCount, 4000);
    const tess = tessellateArcs(arcBuffer, cappedCount, true, 12);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.xrayArcBuf);
    gl.bufferData(gl.ARRAY_BUFFER, tess.vertices, gl.STATIC_DRAW);
    this.xrayArcVerts = tess.vertexCount;
    this.map?.triggerRepaint();
  }

  setXrayEnabled(enabled) {
    this.xrayEnabled = enabled;
    this.map?.triggerRepaint();
  }

  setShowArcs(show) {
    this.showArcs = show;
    this.map?.triggerRepaint();
  }

  setShowAllExploredArcs(show) {
    this.showAllExploredArcs = show;
    this.map?.triggerRepaint();
  }

  setPlaybackState(step0, step1, ribbonReveal) {
    this.slots[0].currentStep = step0;
    this.slots[1].currentStep = step1;
    this.ribbonReveal = ribbonReveal;
    this.map?.triggerRepaint();
  }

  render(gl, options) {
    const matrix = options?.defaultProjectionData?.mainMatrix || options;
    if (!matrix) return;

    const elapsedSec = (performance.now() - this.startTime) * 0.001;

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.disable(gl.DEPTH_TEST);

    // 1. Optional CH Hierarchy X-Ray Backbone
    if (this.xrayEnabled) {
      if (this.xrayRoadVerts > 0) {
        gl.useProgram(this.exploredProg);
        gl.uniformMatrix4fv(gl.getUniformLocation(this.exploredProg, 'uMatrix'), false, matrix);
        gl.uniform1f(gl.getUniformLocation(this.exploredProg, 'uCurrentStep'), 2.0);
        gl.uniform1f(gl.getUniformLocation(this.exploredProg, 'uWaveWindow'), 0.0001);
        gl.uniform3fv(gl.getUniformLocation(this.exploredProg, 'uPrimaryColor'), [0.35, 0.56, 0.84]);
        gl.uniform3fv(gl.getUniformLocation(this.exploredProg, 'uSecondaryColor'), [0.91, 0.36, 0.16]);
        gl.uniform1f(gl.getUniformLocation(this.exploredProg, 'uOpacity'), 0.58);
        gl.bindVertexArray(this.xrayRoadVao);
        gl.drawArrays(gl.LINES, 0, this.xrayRoadVerts);
      }
      if (this.showArcs && this.xrayArcVerts > 0) {
        gl.useProgram(this.arcProg);
        gl.uniformMatrix4fv(gl.getUniformLocation(this.arcProg, 'uMatrix'), false, matrix);
        gl.uniform1f(gl.getUniformLocation(this.arcProg, 'uCurrentStep'), 2.0);
        gl.uniform3fv(gl.getUniformLocation(this.arcProg, 'uArcColor'), [0.36, 0.55, 0.82]);
        gl.uniform3fv(gl.getUniformLocation(this.arcProg, 'uWinColor'), [0.96, 0.84, 0.56]);
        gl.uniform1f(gl.getUniformLocation(this.arcProg, 'uTime'), elapsedSec);
        gl.uniform1f(gl.getUniformLocation(this.arcProg, 'uOpacity'), 0.36);
        gl.uniform1f(gl.getUniformLocation(this.arcProg, 'uIsXray'), 1.0);
        gl.uniform1f(gl.getUniformLocation(this.arcProg, 'uShowAllArcs'), 1.0);
        gl.bindVertexArray(this.xrayArcVao);
        gl.drawArrays(gl.LINES, 0, this.xrayArcVerts);
      }
    }

    // 2. Explored Search Graph
    gl.useProgram(this.exploredProg);
    const uMat = gl.getUniformLocation(this.exploredProg, 'uMatrix');
    const uStep = gl.getUniformLocation(this.exploredProg, 'uCurrentStep');
    const uWave = gl.getUniformLocation(this.exploredProg, 'uWaveWindow');
    const uPri = gl.getUniformLocation(this.exploredProg, 'uPrimaryColor');
    const uSec = gl.getUniformLocation(this.exploredProg, 'uSecondaryColor');
    const uOpa = gl.getUniformLocation(this.exploredProg, 'uOpacity');
    gl.uniformMatrix4fv(uMat, false, matrix);

    for (const slot of this.slots) {
      if (!slot.active || slot.vertexCount === 0 || slot.currentStep <= 0) continue;
      const waveWin = Math.max(8, slot.maxStep * 0.085);
      gl.uniform1f(uStep, slot.currentStep);
      gl.uniform1f(uWave, waveWin);
      gl.uniform3fv(uPri, slot.palette.primary);
      gl.uniform3fv(uSec, slot.palette.secondary);
      gl.uniform1f(uOpa, slot.opacity);
      gl.bindVertexArray(slot.vao);
      gl.drawArrays(gl.LINES, 0, slot.vertexCount);
    }

    // 3. Elevated 3D Shortcut Arcs for Contraction Hierarchies
    if (this.showArcs) {
      gl.useProgram(this.arcProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.arcProg, 'uMatrix'), false, matrix);
      gl.uniform1f(gl.getUniformLocation(this.arcProg, 'uTime'), elapsedSec);
      gl.uniform1f(gl.getUniformLocation(this.arcProg, 'uIsXray'), 0.0);
      gl.uniform1f(gl.getUniformLocation(this.arcProg, 'uShowAllArcs'), this.showAllExploredArcs ? 1.0 : 0.0);

      for (const slot of this.slots) {
        if (!slot.active || slot.arcVerts === 0 || slot.currentStep <= 0) continue;
        gl.uniform1f(gl.getUniformLocation(this.arcProg, 'uCurrentStep'), slot.currentStep);
        gl.uniform3fv(gl.getUniformLocation(this.arcProg, 'uArcColor'), slot.palette.secondary);
        gl.uniform3fv(gl.getUniformLocation(this.arcProg, 'uWinColor'), [0.96, 0.84, 0.52]);
        gl.uniform1f(gl.getUniformLocation(this.arcProg, 'uOpacity'), 0.78);
        gl.bindVertexArray(slot.arcVao);
        gl.drawArrays(gl.LINES, 0, slot.arcVerts);
      }
    }

    // 4. Optimal Route Crisp Ribbon (miter-free gl.TRIANGLES quads)
    if (this.ribbonVerts > 0 && this.ribbonReveal > 0.001) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      const zoom = this.map ? this.map.getZoom() : 12;
      const halfWidth = 0.000014 * Math.pow(2, 12.0 - zoom);

      gl.useProgram(this.ribbonProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.ribbonProg, 'uMatrix'), false, matrix);
      gl.uniform1f(gl.getUniformLocation(this.ribbonProg, 'uHalfWidth'), halfWidth);
      gl.uniform3fv(gl.getUniformLocation(this.ribbonProg, 'uColor'), this.ribbonColor);
      gl.uniform1f(gl.getUniformLocation(this.ribbonProg, 'uTime'), elapsedSec);
      gl.uniform1f(gl.getUniformLocation(this.ribbonProg, 'uReveal'), this.ribbonReveal);
      gl.bindVertexArray(this.ribbonVao);
      gl.drawArrays(gl.TRIANGLES, 0, this.ribbonVerts);
    }

    gl.bindVertexArray(null);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }
}
