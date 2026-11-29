import type { Programs } from './programs';
import { createTarget, deleteTarget, type Target } from './targets';

const LEVELS = 5;
const UP_WEIGHT = 0.9;

/**
 * Half-res, 5-level dual-filter bloom (RGBA8 levels: saturating adds reproduce the CPU canvas clamp). Level 0 = squared bright-pass of the composite at res/2,
 * levels 1..4 are progressive down-samples, then each smaller level is added (×0.9) into the next larger one.
 * The result is `levels[0]`.
 */
export class Bloom {
  readonly levels: Target[] = [];

  constructor(private gl: WebGL2RenderingContext, res: number) {
    try {
      for (let l = 1; l <= LEVELS; l++) {
        const s = Math.max(2, res >> l);
        this.levels.push(createTarget(gl, s, s, false));
      }
    } catch (e) {
      this.dispose();
      throw e;
    }
  }

  get result(): Target { return this.levels[0]; }

  dispose(): void {
    for (const t of this.levels) deleteTarget(this.gl, t);
    this.levels.length = 0;
  }

  run(p: Programs, comp: Target): void {
    const gl = this.gl;
    const L = this.levels;
    gl.disable(gl.BLEND);

    // bright-pass (half res, squared)
    let dst = L[0];
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.useProgram(p.bright.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, comp.tex);
    gl.uniform1i(p.bright.u.u_src, 0);
    gl.uniform2f(p.bright.u.u_dst, dst.w, dst.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // down
    gl.useProgram(p.down.prog);
    gl.uniform1i(p.down.u.u_src, 0);
    for (let l = 1; l < LEVELS; l++) {
      const src = L[l - 1];
      dst = L[l];
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
      gl.viewport(0, 0, dst.w, dst.h);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.uniform2f(p.down.u.u_dst, dst.w, dst.h);
      gl.uniform2f(p.down.u.u_texel, 1 / src.w, 1 / src.h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // up (additive)
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(p.up.prog);
    gl.uniform1i(p.up.u.u_src, 0);
    gl.uniform1f(p.up.u.u_w, UP_WEIGHT);
    for (let l = LEVELS - 1; l >= 1; l--) {
      const src = L[l];
      dst = L[l - 1];
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
      gl.viewport(0, 0, dst.w, dst.h);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.uniform2f(p.up.u.u_dst, dst.w, dst.h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.BLEND);
  }
}
