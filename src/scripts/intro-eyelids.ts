type EyePose = { position: number; image: HTMLImageElement };
type Draw = (from: number, to: number, blend: number) => void;

const LIDS = new Map([
  [0, [834, 827, 811, 774, 772, 750]],
  [0.27, [809, 804, 803, 782, 770, 767]],
  [0.54, [794, 789, 789, 769, 759, 760]],
  [0.79, [779, 780, 781, 755, 737, 737]],
  [1, [767, 765, 770, 738, 719, 719]],
]);
const ART_SIZE = 1254;

const vertexSource = `
attribute vec2 point;
varying vec2 uv;
void main() {
  gl_Position = vec4(point, 0.0, 1.0);
  uv = vec2((point.x + 1.0) * 0.5, (1.0 - point.y) * 0.5);
}`;

const fragmentSource = `
precision highp float;
varying vec2 uv;
uniform sampler2D beforePose;
uniform sampler2D afterPose;
uniform float progress;
uniform vec3 beforeLeft, afterLeft, beforeRight, afterRight;

float lashHeight(float x, vec3 heights, vec3 anchors) {
  float left = clamp((x - anchors.x) / (anchors.y - anchors.x), 0.0, 1.0);
  float right = clamp((x - anchors.y) / (anchors.z - anchors.y), 0.0, 1.0);
  return mix(mix(heights.x, heights.y, left), heights.z, right);
}

float lidDisplacement(vec2 p, vec3 anchors, vec3 first, vec3 last, vec4 edges) {
  float fromY = lashHeight(p.x, first, anchors);
  float toY = lashHeight(p.x, last, anchors);
  float targetY = mix(fromY, toY, progress);
  float across = smoothstep(edges.x, edges.y, p.x) * (1.0 - smoothstep(edges.z, edges.w, p.x));
  // Align the upper lashes locally. Preserve the pose outside the eye sockets.
  float nearLash = 1.0 - smoothstep(17.0, 75.0, abs(p.y - targetY));
  return (toY - fromY) * across * nearLash / 1254.0;
}

void main() {
  vec2 p = uv * 1254.0;
  float shift = lidDisplacement(p, vec3(428.0, 502.0, 540.0), beforeLeft, afterLeft, vec4(359.0, 421.0, 546.0, 590.0));
  shift += lidDisplacement(p, vec3(765.0, 846.0, 882.0), beforeRight, afterRight, vec4(715.0, 766.0, 893.0, 946.0));
  vec4 fromColor = texture2D(beforePose, uv - vec2(0.0, progress * shift));
  vec4 toColor = texture2D(afterPose, uv + vec2(0.0, (1.0 - progress) * shift));
  gl_FragColor = mix(fromColor, toColor, progress);
}`;

function drawWithGpu(canvas: HTMLCanvasElement, poses: EyePose[]) {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: false, premultipliedAlpha: true });
  if (!gl || poses.some(pose => !LIDS.has(pose.position))) return null;

  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
    gl.deleteShader(shader);
    return null;
  };

  const vertex = compile(gl.VERTEX_SHADER, vertexSource);
  const fragment = compile(gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) return null;

  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }

  const geometry = gl.createBuffer();
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, geometry);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
  const point = gl.getAttribLocation(program, 'point');
  gl.enableVertexAttribArray(point);
  gl.vertexAttribPointer(point, 2, gl.FLOAT, false, 0, 0);

  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  const textures = poses.map(({ image }) => {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  });

  const tracks = poses.map(({ position }) => {
    const values = LIDS.get(position)!;
    return [new Float32Array(values.slice(0, 3)), new Float32Array(values.slice(3))];
  });
  const progress = gl.getUniformLocation(program, 'progress');
  const beforeLeft = gl.getUniformLocation(program, 'beforeLeft');
  const beforeRight = gl.getUniformLocation(program, 'beforeRight');
  const afterLeft = gl.getUniformLocation(program, 'afterLeft');
  const afterRight = gl.getUniformLocation(program, 'afterRight');
  gl.uniform1i(gl.getUniformLocation(program, 'beforePose'), 0);
  gl.uniform1i(gl.getUniformLocation(program, 'afterPose'), 1);
  gl.viewport(0, 0, canvas.width, canvas.height);

  let boundFrom = -1;
  let boundTo = -1;
  const draw: Draw = (from, to, blend) => {
    if (boundFrom !== from) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, textures[from]);
      gl.uniform3fv(beforeLeft, tracks[from][0]);
      gl.uniform3fv(beforeRight, tracks[from][1]);
      boundFrom = from;
    }
    if (boundTo !== to) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, textures[to]);
      gl.uniform3fv(afterLeft, tracks[to][0]);
      gl.uniform3fv(afterRight, tracks[to][1]);
      boundTo = to;
    }
    gl.uniform1f(progress, blend);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  return {
    draw,
    isLost: () => gl.isContextLost(),
    dispose() {
      textures.forEach(texture => gl.deleteTexture(texture));
      gl.deleteBuffer(geometry);
      gl.deleteProgram(program);
    },
  };
}

function drawWithCanvas(canvas: HTMLCanvasElement, poses: EyePose[]): Draw | null {
  const context = canvas.getContext('2d');
  if (!context) return null;

  return (from, to, blend) => {
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.globalAlpha = 1 - blend;
    context.drawImage(poses[from].image, 0, 0, canvas.width, canvas.height);
    if (from === to) return;

    context.globalCompositeOperation = 'lighter';
    context.globalAlpha = blend;
    context.drawImage(poses[to].image, 0, 0, canvas.width, canvas.height);
    context.globalCompositeOperation = 'source-over';
    context.globalAlpha = 1;
  };
}

export function createEyelidRenderer(canvas: HTMLCanvasElement, poses: EyePose[]) {
  if (poses.length < 2) return null;

  const mobile = window.innerWidth <= 700;
  const resolution = Math.min(poses.at(-1)!.image.naturalWidth, mobile ? 736 : 960);
  canvas.width = canvas.height = resolution;

  const gpuCanvas = canvas.cloneNode() as HTMLCanvasElement;
  const gpu = drawWithGpu(gpuCanvas, poses);
  const fallback = drawWithCanvas(canvas, poses);
  if (!gpu && !fallback) return null;
  if (gpu) canvas.replaceWith(gpuCanvas);

  return {
    display(position: number) {
      let draw = gpu?.draw ?? fallback!;
      if (gpu && fallback && gpu.isLost()) {
        if (gpuCanvas.isConnected) gpuCanvas.replaceWith(canvas);
        draw = fallback;
      }

      const to = poses.findIndex(pose => pose.position >= position);
      if (to <= 0 || poses[to].position === position) {
        const index = to >= 0 ? to : poses.length - 1;
        draw(index, index, 0);
        return;
      }
      const from = to - 1;
      const span = poses[to].position - poses[from].position;
      draw(from, to, (position - poses[from].position) / span);
    },
    dispose: () => gpu?.dispose(),
  };
}
