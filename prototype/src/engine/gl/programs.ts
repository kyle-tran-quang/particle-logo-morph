import {
  FS_BRIGHT, FS_DOWN, FS_FINAL, FS_PARTICLE, FS_QUAD, FS_RESOLVE, FS_UP,
  VS_FULL, VS_PARTICLE, VS_QUAD,
} from './shaders';

type Loc = WebGLUniformLocation | null;

export interface Program<K extends string> {
  prog: WebGLProgram;
  u: Record<K, Loc>;
}

function compile(gl: WebGL2RenderingContext, type: number, src: string, label: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('WebGL: could not create a shader object.');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) ?? '';
    gl.deleteShader(sh);
    throw new Error(`WebGL: ${label} shader failed to compile: ${log}`);
  }
  return sh;
}

export function buildProgram<K extends string>(
  gl: WebGL2RenderingContext, vs: string, fs: string, label: string, names: readonly K[],
): Program<K> {
  const v = compile(gl, gl.VERTEX_SHADER, vs, `${label} vertex`);
  const f = compile(gl, gl.FRAGMENT_SHADER, fs, `${label} fragment`);
  const prog = gl.createProgram();
  if (!prog) throw new Error('WebGL: could not create a program object.');
  gl.attachShader(prog, v);
  gl.attachShader(prog, f);
  gl.linkProgram(prog);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? '';
    gl.deleteProgram(prog);
    throw new Error(`WebGL: ${label} program failed to link: ${log}`);
  }
  const u = {} as Record<K, Loc>;
  for (const n of names) u[n] = gl.getUniformLocation(prog, n);
  return { prog, u };
}

const PARTICLE_UNIFORMS = [
  'u_res', 'u_S', 'u_ph', 'u_tp', 'u_pan', 'u_rot', 'u_tilt', 'u_roll', 'u_G', 'u_D', 'u_grain', 'u_gs',
  'u_stagger', 'u_fr', 'u_half', 'u_capScale', 'u_neck', 'u_mouth', 'u_prof', 'u_rhoN', 'u_rhoM', 'u_cross', 'u_cc', 'u_flow',
  'u_twist', 'u_conn', 'u_bend', 'u_funnelOn', 'u_funnelGain', 'u_pa', 'u_pb', 'u_pcore',
] as const;

export interface Programs {
  particle: Program<typeof PARTICLE_UNIFORMS[number]>;
  resolve: Program<'u_acc' | 'u_alpha'>;
  quad: Program<'u_res' | 'u_S' | 'u_tex' | 'u_vec'>;
  bright: Program<'u_src' | 'u_dst'>;
  down: Program<'u_src' | 'u_dst' | 'u_texel'>;
  up: Program<'u_src' | 'u_dst' | 'u_w'>;
  final: Program<'u_comp' | 'u_bloom' | 'u_size' | 'u_strength' | 'u_transparent'>;
}

export function buildPrograms(gl: WebGL2RenderingContext): Programs {
  return {
    particle: buildProgram(gl, VS_PARTICLE, FS_PARTICLE, 'particle', PARTICLE_UNIFORMS),
    resolve: buildProgram(gl, VS_FULL, FS_RESOLVE, 'resolve', ['u_acc', 'u_alpha'] as const),
    quad: buildProgram(gl, VS_QUAD, FS_QUAD, 'vector', ['u_res', 'u_S', 'u_tex', 'u_vec'] as const),
    bright: buildProgram(gl, VS_FULL, FS_BRIGHT, 'bloom bright-pass', ['u_src', 'u_dst'] as const),
    down: buildProgram(gl, VS_FULL, FS_DOWN, 'bloom down', ['u_src', 'u_dst', 'u_texel'] as const),
    up: buildProgram(gl, VS_FULL, FS_UP, 'bloom up', ['u_src', 'u_dst', 'u_w'] as const),
    final: buildProgram(gl, VS_FULL, FS_FINAL, 'final', ['u_comp', 'u_bloom', 'u_size', 'u_strength', 'u_transparent'] as const),
  };
}

export function deletePrograms(gl: WebGL2RenderingContext, p: Programs): void {
  gl.deleteProgram(p.particle.prog);
  gl.deleteProgram(p.resolve.prog);
  gl.deleteProgram(p.quad.prog);
  gl.deleteProgram(p.bright.prog);
  gl.deleteProgram(p.down.prog);
  gl.deleteProgram(p.up.prog);
  gl.deleteProgram(p.final.prog);
}
