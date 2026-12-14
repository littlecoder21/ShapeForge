import { clamp, DEG, fract, valueNoise } from './math';
import type { AnimConfig, AnimTrack, HalftoneLayer } from './types';

/* ═══════════ Animation ═══════════
 * Animation is a pure function of time: `resolveAnimation(layer, t)` returns the layer as it looks at time t, plus a few
 * values that are not part of the layer's configuration (source scroll, hue shift, dot-size gain). When animation is
 * disabled the layer is returned untouched, so static output is byte-identical to a layer that has no animation at all.
 */

export interface AnimExtras { scrollX: number; scrollY: number; hue: number; dotScale: number }

const ease = (e: AnimConfig['easing'], t: number) => e === 'ease-in' ? t * t : e === 'ease-out' ? 1 - (1 - t) * (1 - t) : e === 'ease-in-out' ? t * t * (3 - 2 * t) : t;
const tri = (t: number) => { const f = fract(t); return f < 0.5 ? f * 2 : 2 - f * 2; };
const UNBOUNDED = new Set(['rotation', 'wave', 'noise', 'spiral', 'hue', 'warpPhase']);

function keyValue(track: AnimTrack, p: number): number {
  const k = track.keys;
  if (p <= k[0].t) return k[0].v;
  for (let i = 0; i < k.length - 1; i++) if (p <= k[i + 1].t) { const span = k[i + 1].t - k[i].t || 1; return k[i].v + (k[i + 1].v - k[i].v) * ((p - k[i].t) / span); }
  return k[k.length - 1].v;
}

/** the track's waveform value for this mode at progress p (0…1 within the active window) */
export function trackWave(anim: AnimConfig, track: AnimTrack, p: number, index: number, inkLag = 0): number {
  const tau = p * track.frequency + track.phase / 360 + (track.sync ? 0 : inkLag) + (anim.mode === 'wave' ? index * 0.25 : 0);
  switch (anim.mode) {
    case 'continuous': return UNBOUNDED.has(track.target) ? tau : fract(tau) * 2 - 1;
    case 'directional': return tau;
    case 'oscillate': case 'wave': return Math.sin(Math.PI * 2 * tau);
    case 'ping-pong': return tri(tau) * 2 - 1;
    case 'loop': return fract(tau) * 2 - 1;
    case 'drift': return valueNoise(tau * 2.2 + index * 17.3, index * 3.1, 11) * 2 - 1;
    case 'random': return valueNoise(tau * 7 + index * 5.7, 2.5 + index, 29) * 2 - 1;
    case 'keyframes': return keyValue(track, anim.loop ? fract(tau) : clamp(tau));
  }
}

export function animationProgress(anim: AnimConfig, time: number): number {
  const cyc = (time * anim.speed) / Math.max(0.01, anim.duration);
  const p = anim.loop ? fract(cyc) : clamp(cyc);
  return ease(anim.easing, clamp((p - anim.start) / Math.max(0.01, anim.end - anim.start)));
}

export function resolveAnimation(layer: HalftoneLayer, time: number): { layer: HalftoneLayer; extras: AnimExtras } {
  const extras: AnimExtras = { scrollX: 0, scrollY: 0, hue: 0, dotScale: 1 };
  const anim = layer.animation;
  if (!anim.enabled || !anim.tracks.some(t => t.enabled)) return { layer, extras };
  const p = animationProgress(anim, time);
  const L: HalftoneLayer = { ...layer, pattern: { ...layer.pattern }, mapping: { ...layer.mapping, size: { ...layer.mapping.size } }, shape: { ...layer.shape, morph: { ...layer.shape.morph } }, fields: layer.fields.map(f => ({ ...f })), color: { ...layer.color, inks: layer.color.inks.map(i => ({ ...i })) }, warp: { ...layer.warp, items: layer.warp.items.map(w => ({ ...w })) } };
  anim.tracks.forEach((track, idx) => {
    if (!track.enabled) return;
    const w = trackWave(anim, track, p, idx), a = track.amplitude, d = track.direction * DEG, f = 1 + (a / 100) * w;
    switch (track.target) {
      case 'rotation': L.pattern.rotation += a * w; break;
      case 'size': extras.dotScale = clamp(extras.dotScale * Math.exp((a / 100) * w), 0.05, 4); break;
      case 'spacing': L.pattern.spacingX *= Math.max(0.1, f); L.pattern.spacingY *= Math.max(0.1, f); break;
      case 'wave': L.pattern.phase += a * w; L.mapping.size.phase += a * w; break;
      case 'fieldPosition': L.fields.forEach(fl => { fl.x += a * w * Math.cos(d); fl.y += a * w * Math.sin(d); }); break;
      case 'fieldStrength': L.fields.forEach(fl => { fl.strength *= f; }); break;
      case 'noise': extras.scrollX += a * w * Math.cos(d); extras.scrollY += a * w * Math.sin(d); break;
      case 'spiral': L.pattern.twist += (a / 100) * w; if (L.pattern.type === 'spiral' || L.pattern.type === 'double-spiral') L.pattern.rotation += a * w; break;
      case 'morph': L.shape.morph.enabled = true; L.shape.morph.amount = clamp(L.shape.morph.amount + (a / 100) * w); break;
      case 'hue': extras.hue += a * w; break;
      case 'inkOffset': L.color.inks.forEach(ink => { ink.offsetX += a * w * Math.cos(d); ink.offsetY += a * w * Math.sin(d); }); break;
      case 'registration': L.color.inks.forEach((ink, i) => { const lag = track.sync ? 0 : i / Math.max(1, L.color.inks.length), ang = d + (i * Math.PI * 2) / Math.max(2, L.color.inks.length); ink.regX += a * trackWave(anim, track, p, idx, lag) * Math.cos(ang); ink.regY += a * trackWave(anim, track, p, idx, lag) * Math.sin(ang); }); break;
      case 'distortion': L.pattern.jitter = Math.max(0, L.pattern.jitter + (a / 100) * w); break;
      case 'density': L.pattern.density = clamp(L.pattern.density + (a / 100) * w); break;
      case 'warpPhase': L.warp.items.forEach(wi => { wi.phase += a * w; }); break;
      case 'warpStrength': L.warp.items.forEach(wi => { wi.strength = Math.max(-3, Math.min(3, wi.strength * f)); }); break;
    }
  });
  return { layer: L, extras };
}
