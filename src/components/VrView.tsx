import { useEffect, useEffectEvent, useRef } from "react";
import type { Look, VrMode } from "../vr";

const VERTEX = `#version 300 es
out vec2 position;
void main() {
  // One triangle that covers the whole view.
  position = vec2(gl_VertexID == 1 ? 3 : -1, gl_VertexID == 2 ? 3 : -1);
  gl_Position = vec4(position, 0, 1);
}`;

/** For each point of the view, finds which part of the video lies in that direction. */
const FRAGMENT = `#version 300 es
precision highp float;
const float PI = 3.14159265359;
in vec2 position;
out vec4 color;
uniform sampler2D frame;
uniform vec2 reach;
uniform vec2 turn;
uniform float span;
uniform vec2 eye;

void main() {
  vec3 ray = normalize(vec3(position * reach, -1));
  float c = cos(turn.y), s = sin(turn.y);
  ray = vec3(ray.x, c * ray.y - s * ray.z, s * ray.y + c * ray.z);
  c = cos(turn.x), s = sin(turn.x);
  ray = vec3(c * ray.x - s * ray.z, ray.y, s * ray.x + c * ray.z);
  vec2 at = vec2(atan(ray.x, -ray.z) / span, -asin(clamp(ray.y, -1.0, 1.0)) / PI) + 0.5;
  if (at.x < 0.0 || at.x > 1.0) {
    color = vec4(0, 0, 0, 1);
    return;
  }
  // Stay half a pixel away from the edges, where the other eye's picture begins.
  vec2 edge = 0.5 / (vec2(textureSize(frame, 0)) * eye);
  color = vec4(textureLod(frame, clamp(at, edge, 1.0 - edge) * eye, 0.0).rgb, 1);
}`;

interface Renderer {
  gl: WebGL2RenderingContext;
  reach: WebGLUniformLocation | null;
  turn: WebGLUniformLocation | null;
  span: WebGLUniformLocation | null;
  eye: WebGLUniformLocation | null;
}

interface Props {
  video: HTMLVideoElement;
  mode: VrMode;
  look: Look;
  /** In CSS pixels. */
  width: number;
  height: number;
}

/** Shows a VR video as seen by one eye, looking in one direction. */
export function VrView({ video, mode, look, width, height }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<Renderer>(null);

  const draw = useEffectEvent((newFrame: boolean) => {
    if (!renderer.current || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    const { gl, reach, turn, span, eye } = renderer.current;
    if (newFrame) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    const element = canvas.current!;
    const columns = Math.round(width * devicePixelRatio);
    const rows = Math.round(height * devicePixelRatio);
    // Setting the size makes a new buffer, even if it is the same size.
    if (element.width !== columns || element.height !== rows) {
      element.width = columns;
      element.height = rows;
      gl.viewport(0, 0, columns, rows);
    }
    const up = Math.tan(radians(look.fov) / 2);
    gl.uniform2f(reach, (up * width) / height, up);
    gl.uniform2f(turn, radians(look.yaw), radians(look.pitch));
    gl.uniform1f(span, radians(mode.span));
    gl.uniform2f(eye, mode.layout === "lr" ? 0.5 : 1, mode.layout === "tb" ? 0.5 : 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  });

  useEffect(() => {
    const gl = canvas.current!.getContext("webgl2", { antialias: false });
    if (!gl) return;
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, FRAGMENT],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    gl.useProgram(program);
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const uniform = (name: string) => gl.getUniformLocation(program, name);
    renderer.current = {
      gl,
      reach: uniform("reach"),
      turn: uniform("turn"),
      span: uniform("span"),
      eye: uniform("eye"),
    };

    let request = 0;
    const next = () => {
      draw(true);
      request = video.requestVideoFrameCallback(next);
    };
    next();
    // The callback for a frame can come before a seek ends, when it cannot be read yet.
    const redraw = () => draw(true);
    video.addEventListener("loadeddata", redraw);
    video.addEventListener("seeked", redraw);
    return () => {
      video.removeEventListener("loadeddata", redraw);
      video.removeEventListener("seeked", redraw);
      video.cancelVideoFrameCallback(request);
      renderer.current = null;
      gl.deleteProgram(program);
      gl.deleteTexture(texture);
    };
  }, [video]);

  useEffect(() => draw(false), [mode, look, width, height]);

  return <canvas ref={canvas} className="vr-view" aria-hidden="true" />;
}

function radians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}
