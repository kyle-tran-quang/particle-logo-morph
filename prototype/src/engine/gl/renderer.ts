import type { Derived, GeometryResult, Params } from '../types';
import { RHO_BINS } from '../types';
import { buildProfileLut } from '../funnelProfile';
import { loopDuration, panAt } from '../timeline';
import { Bloom } from './bloom';
import { buildPrograms, deletePrograms, type Programs } from './programs';
import { createTarget, deleteTarget, type Target } from './targets';

const TAU = Math.PI * 2;
const clamp = (x: number, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
const smooth = (x: number) => x * x * (3 - 2 * x);

function hexTo(s: string, out: Float32Array, o: number, fallback: number): void {
  const m = /^#?([0-9a-f]{6})$/i.exec(s);
  const v = m ? parseInt(m[1], 16) : fallback;
  out[o] = ((v >> 16) & 255) / 255;
  out[o + 1] = ((v >> 8) & 255) / 255;
  out[o + 2] = (v & 255) / 255;
}

export const GL_ATTRS: WebGLContextAttributes = {
  // Needed for transparent WebM export. Normal frames always write alpha = 1, so the live preview is unchanged.
  alpha: true,
  antialias: false,
  depth: false,
  stencil: false,
  // false lets the browser flip instead of copy the full canvas every frame. Exports stay correct because
  // they render and then call toBlob / requestFrame synchronously in the same task (see player.ts, recorder.ts).
  preserveDrawingBuffer: false,
  powerPreference: 'high-performance',
};

/** All GL state for one canvas. Owns programs, VBOs, targets and the vector texture. */
export class Renderer {
  readonly gl: WebGL2RenderingContext;
  res = 0;
  count = 0;
  hasGeometry = false;
  /** When true the frame is written with real alpha (light on a transparent background) instead of on opaque black. */
  transparent = false;
  /** True when the live preview sits on a light backdrop, so frames are written with alpha. Exports override `transparent` themselves. */
  lightPreview = false;

  private progs!: Programs;
  private bloom: Bloom | null = null;
  private acc!: Target;
  private comp!: Target;
  private vao: WebGLVertexArrayObject | null = null;
  private bufs: WebGLBuffer[] = [];
  private tex: WebGLTexture | null = null;

  private p: Params | null = null;
  private derived: Derived | null = null;
  private geom: GeometryResult | null = null;
  // funnel shape uniforms: CPU-side caches (re-uploaded each frame; 32 + 2×64 floats is negligible and survives context restore)
  // The LUT is rebuilt only when the `shape` object (replaced by mergeDeep on edit) or the exponent changes: no per-frame allocation.
  private profShape: Params['shape'] | null = null;
  private profExp = NaN;
  private profLut: Float32Array = new Float32Array(0);
  private rhoN: Float32Array = new Float32Array(RHO_BINS).fill(1);
  private rhoM: Float32Array = new Float32Array(RHO_BINS).fill(1);
  private vectorSrc: HTMLCanvasElement | null = null;
  private readonly pal = new Float32Array(9); // a, b, core (linear sRGB 0..1)

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', GL_ATTRS) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 is not available in this browser, so the particle renderer cannot start.');
    this.gl = gl;
    this.init();
  }

  /** (Re)create every GPU resource. Used at start-up and after context restore. */
  init(): void {
    const gl = this.gl;
    const ext = gl.getExtension('EXT_color_buffer_float') ?? gl.getExtension('EXT_color_buffer_half_float');
    if (!ext) {
      throw new Error('This GPU/browser does not support rendering to floating-point textures (EXT_color_buffer_float), which the particle renderer needs.');
    }
    this.progs = buildPrograms(gl);
    this.vao = gl.createVertexArray();
    this.res = 0;
    this.allocTargets(this.p ? this.p.look.resolution : 1080);
    if (this.geom) this.upload(this.geom);
    if (this.vectorSrc) this.uploadVector(this.vectorSrc);
  }

  /** Called on context loss: GL objects are gone, forget the handles. Cached CPU data is kept for `init()`. */
  forget(): void {
    this.bloom = null;
    this.bufs = [];
    this.vao = null;
    this.tex = null;
  }

  dispose(): void {
    const gl = this.gl;
    if (gl.isContextLost()) { this.forget(); return; }
    this.freeTargets();
    this.freeGeometry();
    if (this.tex) gl.deleteTexture(this.tex);
    this.tex = null;
    if (this.vao) gl.deleteVertexArray(this.vao);
    this.vao = null;
    deletePrograms(gl, this.progs);
    this.geom = null;
    this.vectorSrc = null;
  }

  /* ------------------------------------------------------------ targets */
  private freeTargets(): void {
    const gl = this.gl;
    if (this.res === 0) return;
    deleteTarget(gl, this.acc);
    deleteTarget(gl, this.comp);
    this.bloom?.dispose();
    this.bloom = null;
  }

  private allocTargets(res: number): void {
    const gl = this.gl;
    this.canvas.width = res;
    this.canvas.height = res;
    this.acc = createTarget(gl, res, res, true);
    this.comp = createTarget(gl, res, res, false);
    this.bloom = new Bloom(gl, res);
    this.res = res;
  }

  /** Square output resolution. Resets the drawing buffer, so the caller must redraw. */
  resize(res: number): boolean {
    if (res === this.res && this.canvas.width === res && this.canvas.height === res) return false;
    this.freeTargets();
    this.res = 0;
    this.allocTargets(res);
    return true;
  }

  /* ------------------------------------------------------------ resources */
  private freeGeometry(): void {
    const gl = this.gl;
    for (const b of this.bufs) gl.deleteBuffer(b);
    this.bufs = [];
  }

  private upload(g: GeometryResult): void {
    const gl = this.gl;
    this.freeGeometry();
    const arrays = [g.a0, g.a1, g.a2, g.a3];
    gl.bindVertexArray(this.vao);
    for (let i = 0; i < 4; i++) {
      const b = gl.createBuffer();
      if (!b) throw new Error('WebGL: could not allocate a vertex buffer.');
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, arrays[i], gl.STATIC_DRAW);
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 0, 0);
      this.bufs.push(b);
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.count = Math.min(g.count, (g.a0.length >> 2), (g.a1.length >> 2), (g.a2.length >> 2), (g.a3.length >> 2));
    this.hasGeometry = this.count > 0;
  }

  setGeometry(g: GeometryResult): void {
    this.geom = g;
    this.derived = g.derived;
    this.rhoN = g.derived && g.derived.rhoNeck?.length === RHO_BINS ? g.derived.rhoNeck : new Float32Array(RHO_BINS).fill(1);
    this.rhoM = g.derived && g.derived.rhoMouth?.length === RHO_BINS ? g.derived.rhoMouth : new Float32Array(RHO_BINS).fill(1);
    this.refreshPalette();
    if (!this.gl.isContextLost()) this.upload(g);
  }

  private uploadVector(src: HTMLCanvasElement): void {
    const gl = this.gl;
    if (this.tex) gl.deleteTexture(this.tex);
    const tex = gl.createTexture();
    if (!tex) throw new Error('WebGL: could not allocate the vector texture.');
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.tex = tex;
  }

  /** The vector image is copied into a private 2D canvas (so it is always premultiplied and owned by us). */
  setVector(v: ImageBitmap | HTMLCanvasElement): void {
    const c = document.createElement('canvas');
    c.width = Math.max(1, v.width);
    c.height = Math.max(1, v.height);
    const x = c.getContext('2d');
    if (x) x.drawImage(v, 0, 0);
    this.vectorSrc = c;
    if (!this.gl.isContextLost()) this.uploadVector(c);
  }

  /* ------------------------------------------------------------ params */
  setParams(p: Params): void {
    this.p = p;
    this.lightPreview = p.look.background === 'light';
    this.transparent = this.lightPreview;
    this.refreshPalette();
  }

  private refreshPalette(): void {
    const p = this.p;
    if (!p) return;
    const d = this.derived;
    const art = p.colors.mode === 'artwork' && d;
    hexTo(art ? d.colors.a : p.colors.a, this.pal, 0, 0xa56eff);
    hexTo(art ? d.colors.b : p.colors.b, this.pal, 3, 0x0043ce);
    hexTo(art ? d.colors.core : p.colors.core, this.pal, 6, 0xf4f4f4);
  }

  /* ------------------------------------------------------------ frame */
  /**
   * True when the frame at loop time `tIn` is pixel-identical to every other frame in the same state
   * (flat vector icon held on screen: no particles, no grain). The player skips redundant draws then.
   */
  isStatic(tIn: number): boolean {
    const p = this.p;
    return !!p && this.tex !== null && panAt(tIn, p.motion) >= 1;
  }

  /**
   * Render loop time `tIn` at quality `q` (fraction of the allocated particles). Returns particles drawn.
   * No allocations.
   */
  draw(tIn: number, q: number): number {
    const gl = this.gl;
    const p = this.p;
    if (!p || gl.isContextLost()) return 0;
    const pr = this.progs;
    const res = this.res;
    const m = p.motion;
    const P = loopDuration(m);
    const t = ((tIn % P) + P) % P;
    const ph = (TAU * t) / P;
    const pan = panAt(t, m);
    const vec = smooth(clamp((pan - 0.85) / 0.15));
    const partAlpha = 1 - vec;

    const n = this.hasGeometry ? Math.max(1, Math.min(this.count, Math.floor(this.count * clamp(q, 0.01, 1)))) : 0;
    const doParticles = n > 0 && partAlpha > 0.001;
    const doVector = vec > 0.001 && this.tex !== null;

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);

    /* 1. particle accumulation */
    if (doParticles) {
      const cam = p.camera, st = p.stack, fu = p.funnel, lk = p.look;
      const d = this.derived;
      const S = 238 * (res / 1080) * cam.scale;
      const theta = (cam.azimuth + cam.spin * Math.sin(ph)) * (1 - pan);
      const phi = cam.sideElev + (cam.topElev - cam.sideElev) * pan + cam.sway * Math.sin(ph + 1) * (1 - pan);
      const roll = cam.roll * (1 - pan);
      const G = st.gap * (1 + st.breathe * Math.sin(ph));
      const fr = Math.floor(t * 30 + 1e-6);
      const qa = n / this.count;
      const density = clamp((res / 1080) * (res / 1080), 0.6, 2.0);
      const u = pr.particle.u;

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.acc.fbo);
      gl.viewport(0, 0, res, res);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(pr.particle.prog);
      gl.uniform1f(u.u_res, res);
      gl.uniform1f(u.u_S, S);
      gl.uniform1f(u.u_ph, ph);
      gl.uniform1f(u.u_tp, t / P);
      gl.uniform1f(u.u_pan, pan);
      gl.uniform2f(u.u_rot, Math.cos(theta), Math.sin(theta));
      gl.uniform2f(u.u_tilt, Math.cos(phi), Math.sin(phi));
      gl.uniform2f(u.u_roll, Math.cos(roll), Math.sin(roll));
      gl.uniform1f(u.u_G, G);
      gl.uniform1f(u.u_D, cam.distance);
      gl.uniform1f(u.u_grain, lk.grain * (res / 1080));
      gl.uniform1f(u.u_gs, (1.3 * 255 * lk.brightness * density) / qa);
      gl.uniform1f(u.u_stagger, m.stagger);
      gl.uniform1i(u.u_fr, fr);
      gl.uniform1f(u.u_half, d ? d.half : 4);
      gl.uniform1f(u.u_capScale, st.capScale);
      gl.uniform1f(u.u_neck, (d ? d.neck : 0.312) * st.neck);
      gl.uniform1f(u.u_mouth, (d ? d.mouth : 0.86) * st.mouth);
      if (p.shape !== this.profShape || st.exponent !== this.profExp) {
        this.profLut = buildProfileLut(p.shape, st.exponent);
        this.profShape = p.shape;
        this.profExp = st.exponent;
      }
      gl.uniform1fv(u.u_prof, this.profLut);
      gl.uniform1fv(u.u_rhoN, this.rhoN);
      gl.uniform1fv(u.u_rhoM, this.rhoM);
      gl.uniform1f(u.u_cross, p.shape.crossSection);
      gl.uniform2f(u.u_cc, d ? d.coreCentre[0] : 0, d ? d.coreCentre[1] : 0);
      gl.uniform1f(u.u_flow, fu.flow);
      gl.uniform1f(u.u_twist, fu.twist);
      gl.uniform1f(u.u_conn, fu.mode === 'tunnel' ? 1 : fu.mode === 'filaments' ? 2 : 0);
      gl.uniform1f(u.u_bend, clamp(fu.bend ?? 0, 0, 1));
      gl.uniform1f(u.u_funnelOn, fu.enabled ? 1 : 0);
      gl.uniform1f(u.u_funnelGain, fu.gain);
      const c = this.pal;
      gl.uniform3f(u.u_pa, c[0], c[1], c[2]);
      gl.uniform3f(u.u_pb, c[3], c[4], c[5]);
      gl.uniform3f(u.u_pcore, c[6], c[7], c[8]);
      gl.bindVertexArray(this.vao);
      gl.drawArrays(gl.POINTS, 0, n);
      gl.bindVertexArray(null);
    }

    /* 2. composite: bg → vector → resolved particles */
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.comp.fbo);
    gl.viewport(0, 0, res, res);
    gl.clearColor(0, 0, 0, this.transparent ? 0 : 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    if (doVector) {
      const S = 238 * (res / 1080) * p.camera.scale;
      gl.useProgram(pr.quad.prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.uniform1i(pr.quad.u.u_tex, 0);
      gl.uniform1f(pr.quad.u.u_res, res);
      gl.uniform1f(pr.quad.u.u_S, S);
      gl.uniform1f(pr.quad.u.u_vec, vec);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    if (doParticles) {
      gl.useProgram(pr.resolve.prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.acc.tex);
      gl.uniform1i(pr.resolve.u.u_acc, 0);
      gl.uniform1f(pr.resolve.u.u_alpha, partAlpha);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.BLEND);

    /* 3. bloom */
    const bs = p.look.bloom;
    if (bs > 0 && this.bloom) this.bloom.run(pr, this.comp);

    /* 4. to the canvas */
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, res, res);
    gl.useProgram(pr.final.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.comp.tex);
    gl.uniform1i(pr.final.u.u_comp, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.bloom ? this.bloom.result.tex : this.comp.tex);
    gl.uniform1i(pr.final.u.u_bloom, 1);
    gl.uniform2f(pr.final.u.u_size, res, res);
    gl.uniform1f(pr.final.u.u_strength, bs > 0 ? bs : 0);
    gl.uniform1f(pr.final.u.u_transparent, this.transparent ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);

    return doParticles ? n : 0;
  }
}
