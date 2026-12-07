import type { ShaderStop } from '../interactive/types';
import type { NetMesh } from './types';

/* How the shader sees a grid mesh.
 * The picture itself reaches the shader as a texture (see netSource.ts); this file gives it the matching *palette* too, because many shader
 * features are palette driven (rim light, chromatic split, glitch, interaction highlights, trail colours, layer mixing, the colours the
 * interaction rules pick from). A grid-mesh layer is a placeholder linear layer, so without this it would hand the shader the placeholder's
 * two stops and every one of those features would tint the mesh with colours that are not in it. */

const HEX = /^#[0-9a-f]{6}$/i;
const SHADER_STOPS = 8;

const luminance = (hex: string): number => {
  const n = parseInt(hex.slice(1), 16);
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
};

/** Up to eight stops made of the mesh's own node colours, ordered dark → light so the ramp is smooth, spread evenly over 0…1. */
export function netPaletteStops(net: NetMesh): ShaderStop[] {
  const seen = new Map<string, number>();
  for (const node of Object.values(net.nodes)) {
    const color = HEX.test(node.color) ? node.color.toLowerCase() : null;
    if (color) seen.set(color, Math.max(seen.get(color) ?? 0, Number.isFinite(node.alpha) ? node.alpha : 1));
  }
  if (net.base && HEX.test(net.base) && !seen.size) seen.set(net.base.toLowerCase(), 1);
  const colors = [...seen.keys()].sort((a, b) => luminance(a) - luminance(b));
  if (!colors.length) return [];
  const picked = colors.length <= SHADER_STOPS
    ? colors
    : Array.from({ length: SHADER_STOPS }, (_, i) => colors[Math.round((i * (colors.length - 1)) / (SHADER_STOPS - 1))]);
  if (picked.length === 1) return [{ color: picked[0], position: 0, alpha: seen.get(picked[0]) ?? 1 }, { color: picked[0], position: 1, alpha: seen.get(picked[0]) ?? 1 }];
  return picked.map((color, i) => ({ color, position: i / (picked.length - 1), alpha: seen.get(color) ?? 1 }));
}

/** The rectangle of the net canvas inside its layer, as [offsetX, offsetY, scaleX, scaleY] in the layer's UV space. A layer with a blur is
 *  larger than the artwork (`bleed` on every side); the net canvas stays exactly artwork sized and centred. */
export function netSourceRect(bleed: number): [number, number, number, number] {
  const share = 1 / (1 + 2 * Math.max(0, bleed));
  const offset = Math.max(0, bleed) * share;
  return [offset, offset, share, share];
}
