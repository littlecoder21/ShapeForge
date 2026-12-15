/*
 * Chooses the font file for a bundled family. Italic is a separate file for Inter, Open Sans and Roboto,
 * so toggling italic must load that file for the outlines to change (the old code always loaded the upright one).
 */
export interface BundledFont { family: string; file: string; style?: 'italic' }

export function pickBundledFont<T extends BundledFont>(fonts: readonly T[], family: string, italic: boolean): { font: T; italicApplied: boolean } | null {
  const upright = fonts.find(item => item.family === family && !item.style);
  if (!upright) return null;
  if (italic) {
    const slanted = fonts.find(item => item.family === family && item.style === 'italic');
    if (slanted) return { font: slanted, italicApplied: true };
  }
  return { font: upright, italicApplied: false };
}

export const hasBundledItalic = (fonts: readonly BundledFont[], family: string) => fonts.some(item => item.family === family && item.style === 'italic');
