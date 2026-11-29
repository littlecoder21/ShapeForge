import { createContext, useContext } from 'react';
import type { StudioStore } from '../engine/store';

export interface StudioCtxValue { store: StudioStore; announce: (message: string) => void }

export const StudioCtx = createContext<StudioCtxValue | null>(null);

export function useStudio(): StudioCtxValue {
  const context = useContext(StudioCtx);
  if (!context) throw new Error('Gradient Studio controls must be rendered inside Gradient Studio.');
  return context;
}
