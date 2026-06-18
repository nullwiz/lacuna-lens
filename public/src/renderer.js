const VERTEX_SHADER = `#version 300 es
in vec3 a_position;
in vec3 a_color;
uniform mat4 u_matrix;
uniform float u_pointSize;
uniform float u_pixelRatio;
out vec3 v_color;

void main() {
  vec4 position = u_matrix * vec4(a_position, 1.0);
  gl_Position = position;
  float perspective = clamp(1.8 / max(0.3, position.w), 0.55, 4.5);
  gl_PointSize = u_pointSize * u_pixelRatio * perspective;
  v_color = a_color;
}`;

const FRAGMENT_SHADER = `#version 300 es
precision mediump float;
in vec3 v_color;
out vec4 outColor;

void main() {
  vec2 coord = gl_PointCoord - vec2(0.5);
  float dist = length(coord);
  if (dist > 0.5) discard;
  float alpha = smoothstep(0.5, 0.12, dist);
  outColor = vec4(v_color, alpha);
}`;

const LINE_VERTEX_SHADER = `#version 300 es
in vec3 a_position;
in vec3 a_color;
in float a_alpha;
uniform mat4 u_matrix;
out vec3 v_color;
out float v_alpha;

void main() {
  gl_Position = u_matrix * vec4(a_position, 1.0);
  v_color = a_color;
  v_alpha = a_alpha;
}`;

const LINE_FRAGMENT_SHADER = `#version 300 es
precision mediump float;
in vec3 v_color;
in float v_alpha;
out vec4 outColor;

void main() {
  outColor = vec4(v_color, v_alpha);
}`;

export class PointCloudRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.backend = "WebGL2";
    this.gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
    if (!this.gl) throw new Error("WebGL2 is not available in this browser.");

    this.program = createProgram(this.gl, VERTEX_SHADER, FRAGMENT_SHADER);
    this.lineProgram = createProgram(this.gl, LINE_VERTEX_SHADER, LINE_FRAGMENT_SHADER);
    this.positionBuffer = this.gl.createBuffer();
    this.colorBuffer = this.gl.createBuffer();
    this.linePositionBuffer = this.gl.createBuffer();
    this.lineColorBuffer = this.gl.createBuffer();
    this.lineAlphaBuffer = this.gl.createBuffer();
    this.count = 0;
    this.lineCount = 0;
    this.positions = new Float32Array();
    this.colors = new Float32Array();
    this.neighborGraph = [];
    this.pointSize = 4;
    this.rotation = { x: -0.42, y: 0.72 };
    this.pan = { x: 0, y: 0 };
    this.distance = 7.2;
    this.selectedIndex = -1;
    this.hoverIndex = -1;
    this.screenCache = [];
    this.dirty = true;
    this.clearColor = [0.07, 0.08, 0.09, 1];

    this.attribs = {
      position: this.gl.getAttribLocation(this.program, "a_position"),
      color: this.gl.getAttribLocation(this.program, "a_color")
    };
    this.lineAttribs = {
      position: this.gl.getAttribLocation(this.lineProgram, "a_position"),
      color: this.gl.getAttribLocation(this.lineProgram, "a_color"),
      alpha: this.gl.getAttribLocation(this.lineProgram, "a_alpha")
    };
    this.uniforms = {
      matrix: this.gl.getUniformLocation(this.program, "u_matrix"),
      pointSize: this.gl.getUniformLocation(this.program, "u_pointSize"),
      pixelRatio: this.gl.getUniformLocation(this.program, "u_pixelRatio")
    };
    this.lineUniforms = {
      matrix: this.gl.getUniformLocation(this.lineProgram, "u_matrix")
    };

    this.initEvents();
    this.resize();
    requestAnimationFrame(() => this.frame());
  }

  capabilities() {
    return {
      backend: this.backend,
      supportsPointSprites: true,
      supportsNeighborEdges: true,
      supportsLod: true,
      picking: "cpu-projected"
    };
  }

  setData(positions, colors, neighborGraph = []) {
    const gl = this.gl;
    this.positions = positions;
    this.colors = colors;
    this.neighborGraph = neighborGraph || [];
    this.count = positions.length / 3;

    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);
    this.rebuildLineBuffers();
    this.fit();
    this.dirty = true;
  }

  updateColors(colors) {
    this.colors = colors;
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.colorBuffer);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, colors, this.gl.STATIC_DRAW);
    this.rebuildLineBuffers();
    this.dirty = true;
  }

  setPointSize(size) {
    this.pointSize = Number(size || 4);
    this.dirty = true;
  }

  setTheme(theme) {
    this.clearColor = theme === "light" ? [0.985, 0.988, 0.99, 1] : [0.07, 0.08, 0.09, 1];
    this.dirty = true;
  }

  fit() {
    this.distance = 7.2;
    this.pan = { x: 0, y: 0 };
    this.dirty = true;
  }

  pick(clientX, clientY, maxDistance = 13) {
    this.updateScreenCache();
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best = -1;
    let bestDistance = maxDistance;
    for (let i = 0; i < this.screenCache.length; i += 1) {
      const point = this.screenCache[i];
      if (!point.visible) continue;
      const distance = Math.hypot(point.x - x, point.y - y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i;
      }
    }
    return best;
  }

  setSelected(index) {
    this.selectedIndex = index;
    this.dirty = true;
  }

  screenPoint(index) {
    this.updateScreenCache();
    return this.screenCache[index] || null;
  }

  initEvents() {
    let dragging = false;
    let last = null;

    this.canvas.addEventListener("pointerdown", (event) => {
      dragging = true;
      last = { x: event.clientX, y: event.clientY, shift: event.shiftKey };
      this.canvas.setPointerCapture(event.pointerId);
    });

    this.canvas.addEventListener("pointermove", (event) => {
      if (!dragging || !last) return;
      const dx = event.clientX - last.x;
      const dy = event.clientY - last.y;
      if (last.shift || event.shiftKey) {
        this.pan.x += dx / 220;
        this.pan.y -= dy / 220;
      } else {
        this.rotation.y += dx / 190;
        this.rotation.x += dy / 190;
        this.rotation.x = Math.max(-1.45, Math.min(1.45, this.rotation.x));
      }
      last = { x: event.clientX, y: event.clientY, shift: event.shiftKey };
      this.dirty = true;
    });

    this.canvas.addEventListener("pointerup", (event) => {
      dragging = false;
      last = null;
      this.canvas.releasePointerCapture(event.pointerId);
    });

    this.canvas.addEventListener("wheel", (event) => {
      event.preventDefault();
      this.distance *= Math.exp(event.deltaY * 0.001);
      this.distance = Math.max(2.2, Math.min(26, this.distance));
      this.dirty = true;
    }, { passive: false });

    window.addEventListener("resize", () => this.resize());
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.floor(rect.width * dpr));
    const height = Math.max(1, Math.floor(rect.height * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      this.gl.viewport(0, 0, width, height);
      this.dirty = true;
    }
  }

  frame() {
    this.resize();
    if (this.dirty) {
      this.draw();
      this.dirty = false;
    }
    requestAnimationFrame(() => this.frame());
  }

  draw() {
    const gl = this.gl;
    const matrix = this.currentMatrix();
    gl.clearColor(this.clearColor[0], this.clearColor[1], this.clearColor[2], this.clearColor[3]);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);

    this.drawLines(gl, matrix);

    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.uniforms.matrix, false, matrix);
    gl.uniform1f(this.uniforms.pointSize, this.pointSize);
    gl.uniform1f(this.uniforms.pixelRatio, Math.min(2, window.devicePixelRatio || 1));

    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.enableVertexAttribArray(this.attribs.position);
    gl.vertexAttribPointer(this.attribs.position, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuffer);
    gl.enableVertexAttribArray(this.attribs.color);
    gl.vertexAttribPointer(this.attribs.color, 3, gl.FLOAT, false, 0, 0);

    gl.drawArrays(gl.POINTS, 0, this.count);
    this.screenCache = [];
  }

  drawLines(gl, matrix) {
    if (!this.lineCount) return;

    gl.useProgram(this.lineProgram);
    gl.uniformMatrix4fv(this.lineUniforms.matrix, false, matrix);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.linePositionBuffer);
    gl.enableVertexAttribArray(this.lineAttribs.position);
    gl.vertexAttribPointer(this.lineAttribs.position, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineColorBuffer);
    gl.enableVertexAttribArray(this.lineAttribs.color);
    gl.vertexAttribPointer(this.lineAttribs.color, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineAlphaBuffer);
    gl.enableVertexAttribArray(this.lineAttribs.alpha);
    gl.vertexAttribPointer(this.lineAttribs.alpha, 1, gl.FLOAT, false, 0, 0);

    gl.drawArrays(gl.LINES, 0, this.lineCount);
  }

  rebuildLineBuffers() {
    const graph = this.neighborGraph || [];
    const maxEdges = 90000;
    const seen = new Set();
    const positions = [];
    const colors = [];
    const alphas = [];

    for (let i = 0; i < graph.length && seen.size < maxEdges; i += 1) {
      const neighbors = graph[i] || [];
      for (const neighbor of neighbors) {
        const j = Number(neighbor.index);
        if (!Number.isInteger(j) || j < 0 || j >= this.count || j === i) continue;
        const a = Math.min(i, j);
        const b = Math.max(i, j);
        const key = `${a}:${b}`;
        if (seen.has(key)) continue;
        seen.add(key);

        pushPoint(positions, this.positions, a);
        pushPoint(positions, this.positions, b);

        const color = averageColor(this.colors, a, b);
        colors.push(color[0], color[1], color[2], color[0], color[1], color[2]);

        const similarity = Number.isFinite(neighbor.similarity) ? neighbor.similarity : 0.75;
        const alpha = 0.035 + clamp01((similarity - 0.45) / 0.55) * 0.115;
        alphas.push(alpha, alpha);
      }
    }

    const gl = this.gl;
    this.lineCount = positions.length / 3;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.linePositionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(positions), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineColorBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(colors), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineAlphaBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(alphas), gl.STATIC_DRAW);
  }

  currentMatrix() {
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    const projection = perspective(Math.PI / 4, aspect, 0.1, 100);
    let view = identity();
    view = multiply(view, translation(this.pan.x, this.pan.y, -this.distance));
    view = multiply(view, rotationX(this.rotation.x));
    view = multiply(view, rotationY(this.rotation.y));
    return multiply(projection, view);
  }

  updateScreenCache() {
    if (this.screenCache.length === this.count) return;
    const matrix = this.currentMatrix();
    const rect = this.canvas.getBoundingClientRect();
    this.screenCache = new Array(this.count);
    for (let i = 0; i < this.count; i += 1) {
      const clip = transformPoint(matrix, [
        this.positions[i * 3],
        this.positions[i * 3 + 1],
        this.positions[i * 3 + 2]
      ]);
      const visible = clip[3] > 0 && Math.abs(clip[0]) <= clip[3] && Math.abs(clip[1]) <= clip[3];
      const nx = clip[0] / clip[3];
      const ny = clip[1] / clip[3];
      this.screenCache[i] = {
        x: (nx * 0.5 + 0.5) * rect.width,
        y: (-ny * 0.5 + 0.5) * rect.height,
        visible
      };
    }
  }
}

function createProgram(gl, vertexSource, fragmentSource) {
  const vertex = createShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = createShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || "Could not link shader program.");
  }
  return program;
}

function createShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) || "Could not compile shader.");
  }
  return shader;
}

function identity() {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1
  ]);
}

function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, (2 * far * near) * nf, 0
  ]);
}

function translation(x, y, z) {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    x, y, z, 1
  ]);
}

function rotationX(angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return new Float32Array([
    1, 0, 0, 0,
    0, c, s, 0,
    0, -s, c, 0,
    0, 0, 0, 1
  ]);
}

function rotationY(angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return new Float32Array([
    c, 0, -s, 0,
    0, 1, 0, 0,
    s, 0, c, 0,
    0, 0, 0, 1
  ]);
}

function multiply(a, b) {
  const out = new Float32Array(16);
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      out[col * 4 + row] =
        a[0 * 4 + row] * b[col * 4 + 0] +
        a[1 * 4 + row] * b[col * 4 + 1] +
        a[2 * 4 + row] * b[col * 4 + 2] +
        a[3 * 4 + row] * b[col * 4 + 3];
    }
  }
  return out;
}

function transformPoint(m, p) {
  const x = p[0];
  const y = p[1];
  const z = p[2];
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
    m[3] * x + m[7] * y + m[11] * z + m[15]
  ];
}

function pushPoint(target, positions, index) {
  target.push(
    positions[index * 3],
    positions[index * 3 + 1],
    positions[index * 3 + 2]
  );
}

function averageColor(colors, a, b) {
  return [
    (colors[a * 3] + colors[b * 3]) * 0.5,
    (colors[a * 3 + 1] + colors[b * 3 + 1]) * 0.5,
    (colors[a * 3 + 2] + colors[b * 3 + 2]) * 0.5
  ];
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}
