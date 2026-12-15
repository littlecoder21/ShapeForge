import type { TextStrokePath, TimelineSettings } from '../../lib/shape/geometry';
import { ease } from './easing';

/* Frame-rate independent stroke timeline: every value is a pure function of time. */

export const DEFAULT_TIMELINE: TimelineSettings = { mode: 'sequential', speed: 1, stagger: 0.08, loop: false, loopPause: 0.6 };

export const MIN_STROKE_SECONDS = 0.02;

const clamp = (value: number, min: number, max: number, fallback: number) => Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

export function normalizeTimeline(input?: Partial<TimelineSettings> | null): TimelineSettings {
  const mode = input?.mode === 'simultaneous' || input?.mode === 'stagger' ? input.mode : 'sequential';
  return {
    mode,
    speed: clamp(input?.speed ?? 1, 0.1, 8, 1),
    stagger: clamp(input?.stagger ?? DEFAULT_TIMELINE.stagger, 0, 5, DEFAULT_TIMELINE.stagger),
    loop: !!input?.loop,
    loopPause: clamp(input?.loopPause ?? DEFAULT_TIMELINE.loopPause, 0, 10, DEFAULT_TIMELINE.loopPause),
  };
}

export type TimingInput = Pick<TextStrokePath, 'id' | 'duration' | 'pauseAfter' | 'overlapNext' | 'easing' | 'delay' | 'visible'>;

export interface ScheduleItem { id: string; index: number; start: number; end: number; easing: string }
export interface Schedule {
  items: ScheduleItem[];
  /** seconds until the last stroke finishes */
  total: number;
  /** total plus the loop pause (equals total when not looping) */
  cycle: number;
}

/** Visible strokes only; hidden strokes take no time and draw nothing. */
export function buildSchedule(strokes: readonly TimingInput[], settings?: Partial<TimelineSettings> | null): Schedule {
  const timeline = normalizeTimeline(settings);
  const speed = timeline.speed;
  const items: ScheduleItem[] = [];
  let cursor = 0, total = 0;
  strokes.forEach((stroke, index) => {
    if (stroke.visible === false) return;
    const duration = Math.max(MIN_STROKE_SECONDS, stroke.duration || 0) / speed;
    const delay = Math.max(0, stroke.delay ?? 0) / speed;
    const pause = Math.max(0, stroke.pauseAfter || 0) / speed;
    const overlap = Math.min(Math.max(0, stroke.overlapNext || 0) / speed, duration);
    let start: number;
    if (timeline.mode === 'simultaneous') start = delay;
    else if (timeline.mode === 'stagger') start = items.length * timeline.stagger / speed + delay;
    else { start = cursor + delay; cursor = start + duration + pause - overlap; }
    const end = start + duration;
    total = Math.max(total, end);
    items.push({ id: stroke.id, index, start, end, easing: stroke.easing ?? 'linear' });
  });
  return { items, total, cycle: total + (timeline.loop ? timeline.loopPause : 0) };
}

/** Eased progress (0..1) of one stroke at `time` seconds. */
export function strokeProgress(item: ScheduleItem, time: number): number {
  if (time <= item.start) return 0;
  if (time >= item.end) return 1;
  return ease(item.easing, (time - item.start) / (item.end - item.start));
}

/** Map a running clock to a position inside the animation (wraps when looping, clamps otherwise). */
export function wrapTime(schedule: Schedule, time: number, loop: boolean): number {
  if (!(schedule.cycle > 0)) return 0;
  if (loop) return ((time % schedule.cycle) + schedule.cycle) % schedule.cycle;
  return Math.min(Math.max(0, time), schedule.total);
}

export function progressAt(schedule: Schedule, time: number, loop = false): Map<string, number> {
  const t = wrapTime(schedule, time, loop);
  return new Map(schedule.items.map(item => [item.id, strokeProgress(item, t)]));
}
