import { useEffect, useMemo, useRef, useState } from 'react';
import type { Font } from 'opentype.js';
import { ArrowDown, ArrowUp, Brush, Clipboard, Copy, Download, Eye, EyeOff, Link2, Lock, Pause, Play, Plus, RotateCcw, Scissors, Trash2, Unlock } from 'lucide-react';
import { Section, Seg, Switch, ValueControl } from '../../shared/controls';
import { useMedia } from '../../shared/useMedia';
import type { BrushSettings, CustomGlyph, DrawMode, HandwritingOptions, OutlineOptions, ShapeModel, TextGlyphShape, TextShapeData, TextStrokePath, TimelineSettings } from '../../lib/shape/geometry';
import { createVectorGlyphs } from './textSvgGeometry';
import { buildDrawingMarkup, resolveStrokeD, svgDocument, htmlPlayer } from '../text/drawingMarkup';
import { EASINGS } from '../text/easing';
import { pickBundledFont, hasBundledItalic } from '../text/fontFiles';
import { normalizeBrush } from '../text/freehand';
import { HANDWRITING_STYLES, layoutCells, normalizeHandwriting, recordGlyph } from '../text/handwriting';
import { DEFAULT_OUTLINE, normalizeOutline } from '../text/outlineStrokes';
import { bakeStroke, buildStrokes, duplicateStroke, freezeStrokes, joinStrokes, splitStroke, validatePath, type StrokeSource } from '../text/strokeBuilder';
import { markersMarkup } from '../text/strokeMarkers';
import DraftNumber from '../../shared/DraftNumber';
import { textExtent } from '../text/decorate';
import { buildSchedule, DEFAULT_TIMELINE, normalizeTimeline } from '../text/strokeTimeline';
import { buildTextData, drawingStyleOf, typographyOf, type TextBuildInput } from '../text/textContent';

const FONT_OPTIONS = [
  'Arial', 'Georgia', 'Verdana', 'Times New Roman', 'Trebuchet MS', 'Courier New',
  'Impact', 'Comic Sans MS', 'system-ui', 'serif', 'sans-serif', 'monospace', 'cursive',
];
const BUNDLED_FONT_FILES = import.meta.glob<string>('../../lib/fonts/**/*.ttf', { eager: true, query: '?url', import: 'default' });
const BUILT_IN_FONTS = [
  { family: 'Caveat', file: 'caveat/Caveat-VariableFont_wght.ttf' },
  { family: 'Dancing Script', file: 'dancing_script/DancingScript-VariableFont_wght.ttf' },
  { family: 'Great Vibes', file: 'great_vibes/GreatVibes-Regular.ttf' },
  { family: 'Inter', file: 'inter/Inter-VariableFont_opsz,wght.ttf' },
  { family: 'Inter', file: 'inter/Inter-Italic-VariableFont_opsz,wght.ttf', style: 'italic' as const },
  { family: 'Lobster', file: 'lobster/Lobster-Regular.ttf' },
  { family: 'Open Sans', file: 'open_sans/OpenSans-VariableFont_wdth,wght.ttf' },
  { family: 'Open Sans', file: 'open_sans/OpenSans-Italic-VariableFont_wdth,wght.ttf', style: 'italic' as const },
  { family: 'Pacifico', file: 'pacifico/Pacifico-Regular.ttf' },
  { family: 'Permanent Marker', file: 'permanent_marker/PermanentMarker-Regular.ttf' },
  { family: 'Roboto', file: 'roboto/Roboto-VariableFont_wdth,wght.ttf' },
  { family: 'Roboto', file: 'roboto/Roboto-Italic-VariableFont_wdth,wght.ttf', style: 'italic' as const },
  { family: 'Sacramento', file: 'sarcamento/Sacramento-Regular.ttf' },
];

const DEFAULT_SHAPE: TextGlyphShape = { x: 0, y: 0, rotation: 0, scaleX: 100, scaleY: 100 };
const OUTLINE_LABELS = {
  contours: [['all', 'All contours'], ['outer', 'Outer only'], ['inner', 'Inner (holes) only']],
  direction: [['font', 'As designed'], ['clockwise', 'Clockwise'], ['counterclockwise', 'Counter-clockwise']],
  order: [['glyph', 'Letter by letter'], ['outer-first', 'All outlines, then holes'], ['inner-first', 'Holes first'], ['reverse', 'Last letter first']],
  start: [['font', 'As designed'], ['top', 'Top'], ['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right'], ['top-left', 'Top left'], ['top-right', 'Top right'], ['bottom-left', 'Bottom left'], ['bottom-right', 'Bottom right']],
} as const;

/** Projects saved before drawing modes existed keep every saved stroke as a custom stroke so nothing changes visually. */
function initialDrawing(data?: TextShapeData) {
  const legacy = !!data && !data.drawMode && !!data.strokePaths?.length;
  const drawMode: DrawMode = data?.drawMode ?? (legacy ? 'custom' : data?.vectorGlyphs?.length ? 'outline' : 'handwriting');
  return {
    drawMode,
    outline: normalizeOutline(data?.outline),
    handwriting: normalizeHandwriting(data?.handwriting),
    timeline: normalizeTimeline(data?.timeline),
    strokeEdits: data?.strokeEdits ?? {},
    strokeOrder: data?.strokeOrder ?? [],
    removedStrokes: data?.removedStrokes ?? [],
    customStrokes: legacy ? data!.strokePaths! : data?.customStrokes ?? [],
    customGlyphs: data?.customGlyphs ?? {},
    brush: normalizeBrush(data?.brush),
    underlay: legacy ? false : data?.underlay ?? true,
  };
}

/** Two text objects with identical content (cheap identity check first). */
const sameText = (a: TextShapeData, b: TextShapeData) => a === b || JSON.stringify(a) === JSON.stringify(b);

const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e3).toString(36)}`;

function saveFile(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

export default function TextSvgPanel({ announce, selectedShape, onAddText, onLiveText, onLiveEnd, onAddGlyphShapes, onStartDraw, onMarkers }: {
  announce: (message: string) => void;
  selectedShape: ShapeModel;
  onAddText: (text: TextShapeData) => void;
  /** every change while text is on the artboard: updates it live (many calls, one undo step once `onLiveEnd` fires) */
  onLiveText: (text: TextShapeData) => void;
  onLiveEnd: () => void;
  onAddGlyphShapes: (text: TextShapeData) => void;
  /** hands drawing over to the artboard's Draw tool (drawings stay on the page) */
  onStartDraw: () => void;
  /** stroke-order numbers (start circle · end square) drawn on the artboard text, or null */
  /** stroke-order numbers for the artboard (+ the handlers that let the numbers be tapped and dragged there) */
  onMarkers: (markup: string | null, api?: { select: (id: string) => void; reorder: (id: string, targetId: string) => void }) => void;
}) {
  const saved = selectedShape.text;
  const start = initialDrawing(saved);
  const [text, setText] = useState(saved?.value ?? 'ShapeForge');
  const [font, setFont] = useState(saved?.font ?? 'cursive');
  const [fontSize, setFontSize] = useState(saved?.fontSize ?? 96);
  const [weight, setWeight] = useState(saved?.weight ?? '600');
  const [italic, setItalic] = useState(saved?.italic ?? false);
  const [fill, setFill] = useState(saved?.fill ?? '#69dfb5');
  const [drawColor, setDrawColor] = useState(saved?.stroke ?? '#69dfb5');
  const [drawWidth, setDrawWidth] = useState(saved?.strokeWidth ?? 3);
  const [draw, setDraw] = useState(saved?.draw ?? false);
  const [animationPlaying, setAnimationPlaying] = useState(saved?.animationPlaying ?? true);
  const [mobilePanel, setMobilePanel] = useState<'text' | 'animation' | 'export'>('text');
  const isMobile = useMedia('(max-width: 640px)');
  const [duration, setDuration] = useState(saved?.duration ?? 3);
  const [letterSpacing, setLetterSpacing] = useState(saved?.letterSpacing ?? 0);
  const [lineSpacing, setLineSpacing] = useState(saved?.lineSpacing ?? 130);
  const [selectedGlyph, setSelectedGlyph] = useState(0);
  const [glyphShapes, setGlyphShapes] = useState<TextGlyphShape[]>(saved?.glyphShapes ?? []);
  const [drawMode, setDrawMode] = useState<DrawMode>(start.drawMode);
  const [outline, setOutline] = useState<OutlineOptions>(start.outline);
  const [handwriting, setHandwriting] = useState<HandwritingOptions>(start.handwriting);
  const [timeline, setTimeline] = useState<TimelineSettings>(start.timeline);
  const [strokeEdits, setStrokeEdits] = useState<Record<string, Partial<TextStrokePath>>>(start.strokeEdits);
  const [strokeOrder, setStrokeOrder] = useState<string[]>(start.strokeOrder);
  const [removedStrokes, setRemovedStrokes] = useState<string[]>(start.removedStrokes);
  const [customStrokes, setCustomStrokes] = useState<TextStrokePath[]>(start.customStrokes);
  const [customGlyphs, setCustomGlyphs] = useState<Record<string, CustomGlyph>>(start.customGlyphs);
  const [brush, setBrush] = useState<BrushSettings>(start.brush);
  const [underlay, setUnderlay] = useState(start.underlay);
  const [selectedStroke, setSelectedStroke] = useState<string | null>(null);
  const [showMarkers, setShowMarkers] = useState(true);
  const [previewTime, setPreviewTime] = useState<number | null>(null);
  const [replayKey, setReplayKey] = useState(0);
  const [splitAt, setSplitAt] = useState(50);
  const [pathDrafts, setPathDrafts] = useState<Record<string, string>>({});
  const [pathError, setPathError] = useState('');
  const textOnBoard = selectedShape.text;
  const lastText = useRef<TextShapeData | undefined>(textOnBoard);
  const armedUntil = useRef(0);
  const pushFrame = useRef(0);
  const idleTimer = useRef(0);
  const [adoptVersion, setAdoptVersion] = useState(0);
  const liveRef = useRef({ onLiveText, onLiveEnd, onMarkers });
  liveRef.current = { onLiveText, onLiveEnd, onMarkers };
  /** a user edit inside this panel: from now (a moment) on, changes are pushed to the artboard */
  const arm = () => { armedUntil.current = performance.now() + 2500; };
  const [loadedFont, setLoadedFont] = useState<Font | null>(null);
  const [bundledFamily, setBundledFamily] = useState<string | null>(null);
  const selectedId = selectedShape.id;

  /** load every control from a text object (selecting a shape, or undo / redo changing it from outside) */
  const adopt = (data: TextShapeData | undefined) => {
    const next = initialDrawing(data);
    setText(data?.value ?? 'ShapeForge');
    setFont(data?.font ?? 'cursive');
    setFontSize(data?.fontSize ?? 96);
    setWeight(data?.weight ?? '600');
    setItalic(data?.italic ?? false);
    setFill(data?.fill ?? '#69dfb5');
    setDrawColor(data?.stroke ?? '#69dfb5');
    setDrawWidth(data?.strokeWidth ?? 3);
    setDraw(data?.draw ?? false);
    setAnimationPlaying(data?.animationPlaying ?? true);
    setDuration(data?.duration ?? 3);
    setLetterSpacing(data?.letterSpacing ?? 0);
    setLineSpacing(data?.lineSpacing ?? 130);
    setGlyphShapes(data?.glyphShapes ?? []);
    setDrawMode(next.drawMode); setOutline(next.outline); setHandwriting(next.handwriting); setTimeline(next.timeline);
    setStrokeEdits(next.strokeEdits); setStrokeOrder(next.strokeOrder); setRemovedStrokes(next.removedStrokes); setCustomStrokes(next.customStrokes);
    setCustomGlyphs(next.customGlyphs); setBrush(next.brush); setUnderlay(next.underlay);
    setSelectedStroke(null);
    setPreviewTime(null);
    setPathDrafts({});
    setPathError('');
    setLoadedFont(null);
    setBundledFamily(null);
    setSelectedGlyph(0);
    setAdoptVersion(version => version + 1);
  };
  useEffect(() => {
    lastText.current = selectedShape.text;
    adopt(selectedShape.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);
  // undo / redo (or anything else) replaced the text on the artboard: follow it
  useEffect(() => {
    const onBoard = selectedShape.text;
    if (!onBoard || onBoard === lastText.current) return;
    lastText.current = onBoard;
    adopt(onBoard);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedShape.text]);

  useEffect(() => () => {
    cancelAnimationFrame(pushFrame.current);
    if (idleTimer.current) { window.clearTimeout(idleTimer.current); liveRef.current.onLiveEnd(); }
    liveRef.current.onMarkers(null);
  }, []);

  const advances = useMemo(() => {
    const context = document.createElement('canvas').getContext('2d');
    if (context) context.font = `${italic ? 'italic ' : ''}${weight} ${fontSize}px ${font}`;
    return [...text].map(char => char === '\n' || char === '\r' ? 0 : (loadedFont
      ? loadedFont.getAdvanceWidth(char, fontSize) + letterSpacing
      : context?.measureText(char).width ?? fontSize * (/\s/.test(char) ? 0.33 : 0.6)) + (loadedFont ? 0 : letterSpacing));
  }, [text, font, fontSize, weight, italic, letterSpacing, loadedFont]);
  const chars = [...text].flatMap((char, index) => char === '\n' || char === '\r' ? [] : [{ char, index }]);
  const activeGlyph = glyphShapes[selectedGlyph] ?? DEFAULT_SHAPE;
  const updateGlyph = (patch: Partial<TextGlyphShape>) => setGlyphShapes(current => {
    const next = [...current];
    for (let i = 0; i <= selectedGlyph; i++) next[i] = next[i] ?? { ...DEFAULT_SHAPE };
    next[selectedGlyph] = { ...next[selectedGlyph], ...patch };
    return next;
  });
  const savedRef = useRef(textOnBoard);
  savedRef.current = textOnBoard;
  const vectorGlyphs = useMemo(() => {
    if (loadedFont) return createVectorGlyphs(loadedFont, text, fontSize, letterSpacing, lineSpacing, glyphShapes);
    const stored = savedRef.current;
    return stored?.value === text && stored.font === font ? stored.vectorGlyphs ?? [] : [];
    // `savedRef` keeps the panel's own live pushes from retriggering this; adoptVersion covers outside changes (undo / redo)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedFont, text, fontSize, letterSpacing, lineSpacing, glyphShapes, font, adoptVersion]);

  const source = useMemo<StrokeSource>(() => ({
    mode: drawMode, text, fontSize, lineSpacing, advances, glyphShapes, vectorGlyphs, outline, handwriting, customGlyphs, totalSeconds: duration,
    strokeEdits, strokeOrder, removedStrokes, customStrokes,
  }), [drawMode, text, fontSize, lineSpacing, advances, glyphShapes, vectorGlyphs, outline, handwriting, customGlyphs, duration, strokeEdits, strokeOrder, removedStrokes, customStrokes]);
  const build = useMemo(() => buildStrokes(source), [source]);
  const strokes = build.strokes;

  const input = useMemo<TextBuildInput>(() => ({
    value: text, font, fontSize, weight, italic, fill, stroke: drawColor, strokeWidth: drawWidth, draw, animationPlaying, duration, letterSpacing, lineSpacing,
    glyphShapes, advances, vectorGlyphs, strokes, drawMode, outline, handwriting, timeline, strokeEdits, strokeOrder, removedStrokes, customStrokes, customGlyphs, brush, underlay,
  }), [text, font, fontSize, weight, italic, fill, drawColor, drawWidth, draw, animationPlaying, duration, letterSpacing, lineSpacing, glyphShapes, advances, vectorGlyphs, strokes, drawMode, outline, handwriting, timeline, strokeEdits, strokeOrder, removedStrokes, customStrokes, customGlyphs, brush, underlay]);
  const data = useMemo(() => buildTextData(input), [input]);
  const schedule = useMemo(() => buildSchedule(strokes.filter(item => item.visible !== false && resolveStrokeD(item)), timeline), [strokes, timeline]);
  const scrubMax = Math.max(0.1, Number(schedule.total.toFixed(2)));
  const previewContent = useMemo(() => {
    const body = previewTime === null ? data.content : buildTextData({ ...input, animationPlaying: true, time: previewTime }).content;
    const markers = draw && showMarkers && strokes.length ? markersMarkup(strokes, selectedStroke) : '';
    return `${body}${markers}`;
  }, [data.content, previewTime, input, draw, showMarkers, strokes, selectedStroke]);
  const extent = textExtent(data);
  const svgOpen = `<svg xmlns="http://www.w3.org/2000/svg" width="${extent.w}" height="${extent.h}" viewBox="${extent.x} ${extent.y} ${extent.w} ${extent.h}">`;
  const svg = `${svgOpen}${data.content}</svg>`;
  const previewSvg = `${svgOpen}${previewContent}</svg>`;

  /* ───────────── live sync: every edit lands on the artboard (one undo step per burst of edits) ───────────── */
  useEffect(() => {
    if (!textOnBoard || performance.now() > armedUntil.current || sameText(textOnBoard, data)) return;
    cancelAnimationFrame(pushFrame.current);
    pushFrame.current = requestAnimationFrame(() => {
      lastText.current = data;
      liveRef.current.onLiveText(data);
      window.clearTimeout(idleTimer.current);
      idleTimer.current = window.setTimeout(() => { idleTimer.current = 0; liveRef.current.onLiveEnd(); }, 700);
    });
    return () => cancelAnimationFrame(pushFrame.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  const frameScale = useMemo(() => {
    if (textOnBoard && selectedShape.points.length >= 4 && textOnBoard.width) {
      const [origin, topRight] = selectedShape.points;
      return Math.hypot(topRight.x - origin.x, topRight.y - origin.y) / textOnBoard.width || 1;
    }
    return Math.min(1, 880 / data.width, 480 / data.height) || 1;
  }, [textOnBoard, selectedShape.points, data.width, data.height]);
  const reorderRef = useRef<(id: string, targetId: string) => void>(() => undefined);
  const markerApi = useMemo(() => ({
    select: (id: string) => setSelectedStroke(current => current === id ? null : id),
    reorder: (id: string, targetId: string) => reorderRef.current(id, targetId),
  }), []);
  // stroke-order numbers (1, 2, 3 … start circle, end square) shown on the artboard text itself
  useEffect(() => {
    liveRef.current.onMarkers(textOnBoard && draw && showMarkers && strokes.length ? markersMarkup(strokes, selectedStroke, 1.5 / frameScale, true) : null, markerApi);
  }, [textOnBoard, draw, showMarkers, strokes, selectedStroke, frameScale, markerApi]);

  /* ───────────── fonts ───────────── */
  const loadBundledFont = async (family: string, options: { italic: boolean; keepWork?: boolean; silent?: boolean }) => {
    const pick = pickBundledFont(BUILT_IN_FONTS, family, options.italic);
    if (!pick) return false;
    const asset = BUNDLED_FONT_FILES[`../../lib/fonts/${pick.font.file}`];
    if (!asset) {
      announce(`Could not find the bundled ${family} font file.`);
      return true;
    }
    try {
      const opentype = await import('opentype.js');
      const parsed = opentype.parse(await (await fetch(asset)).arrayBuffer());
      arm();
      setLoadedFont(parsed);
      setFont(family);
      setBundledFamily(family);
      if (!options.keepWork) {
        setGlyphShapes([]);
        setStrokeEdits({}); setStrokeOrder([]); setRemovedStrokes([]);
        setDrawMode('outline');
        setDraw(true);
      }
      if (!options.silent) announce(`Loaded ${family}${pick.italicApplied ? ' italic' : ''}; glyphs are now editable SVG paths`);
      else if (options.italic && !pick.italicApplied) announce(`${family} has no italic file, so its outlines stay upright.`);
    } catch (error) {
      console.error(`Could not load the bundled ${family} font`, error);
      announce(`Could not load the bundled ${family} font.`);
    }
    return true;
  };
  // italic is a separate font file: toggling it must regenerate the outlines from that file
  useEffect(() => {
    if (bundledFamily) void loadBundledFont(bundledFamily, { italic, keepWork: true, silent: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [italic]);
  const importFont = async (file?: File) => {
    if (!file) return;
    try {
      const opentype = await import('opentype.js');
      const parsed = opentype.parse(await file.arrayBuffer());
      arm();
      setLoadedFont(parsed);
      setBundledFamily(null);
      setFont(parsed.getEnglishName('family') || file.name.replace(/\.[^.]+$/, ''));
      setGlyphShapes([]);
      setStrokeEdits({}); setStrokeOrder([]); setRemovedStrokes([]);
      setDrawMode('outline');
      setDraw(true);
      announce(`Loaded ${parsed.getEnglishName('family') || file.name}; glyphs are now editable SVG paths`);
    } catch (error) {
      console.error('Could not parse the selected font', error);
      announce('Could not read that font. Choose a valid TTF, OTF, WOFF, or WOFF2 file.');
    }
  };
  const handleFontChange = (value: string) => {
    if (BUILT_IN_FONTS.some(item => item.family === value && !item.style)) {
      void loadBundledFont(value, { italic });
      return;
    }
    setLoadedFont(null);
    setBundledFamily(null);
    setFont(value);
  };

  /* ───────────── stroke editing ───────────── */
  const isCustom = (id: string) => customStrokes.some(item => item.id === id);
  const strokeById = (id: string) => strokes.find(item => item.id === id);
  const updateStroke = (id: string, patch: Partial<TextStrokePath>) => {
    const current = strokeById(id);
    if (!current) return;
    if (current.locked && !('locked' in patch) && !('visible' in patch)) return;
    if (isCustom(id)) setCustomStrokes(list => list.map(item => item.id === id ? { ...item, ...patch } : item));
    else setStrokeEdits(edits => ({ ...edits, [id]: { ...edits[id], ...patch } }));
  };
  const removeStroke = (id: string) => {
    const current = strokeById(id);
    if (!current || current.locked) return;
    if (isCustom(id)) setCustomStrokes(list => list.filter(item => item.id !== id));
    else setRemovedStrokes(list => list.includes(id) ? list : [...list, id]);
    setStrokeOrder(order => order.filter(item => item !== id));
    if (selectedStroke === id) setSelectedStroke(null);
  };
  const moveStroke = (id: string, offset: -1 | 1) => {
    const ids = strokes.map(item => item.id);
    const from = ids.indexOf(id), to = from + offset;
    if (from < 0 || to < 0 || to >= ids.length || strokeById(id)?.locked) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    setStrokeOrder(ids);
  };
  /** Give a stroke a new number: it takes that place in the draw order and the others shift. */
  const setStrokeNumber = (id: string, number: number) => {
    const ids = strokes.map(item => item.id);
    const from = ids.indexOf(id), to = Math.max(0, Math.min(ids.length - 1, Math.round(number) - 1));
    if (from < 0 || from === to || strokeById(id)?.locked) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    arm();
    setStrokeOrder(ids);
    setSelectedStroke(id);
  };
  reorderRef.current = (id, targetId) => {
    const target = strokes.findIndex(item => item.id === targetId);
    if (target >= 0) setStrokeNumber(id, target + 1);
  };
  /** Replace some strokes by new custom ones, keeping the new ones where the first replaced stroke was. */
  const replaceStrokes = (removeIds: string[], add: TextStrokePath[], anchor: string) => {
    const ids = strokes.map(item => item.id);
    const nextOrder: string[] = [];
    for (const id of ids) {
      if (id === anchor) nextOrder.push(...add.map(item => item.id));
      if (!removeIds.includes(id)) nextOrder.push(id);
    }
    setCustomStrokes(list => [...list.filter(item => !removeIds.includes(item.id)), ...add]);
    setRemovedStrokes(list => [...list, ...removeIds.filter(id => !isCustom(id) && !list.includes(id))]);
    setStrokeOrder(nextOrder);
  };
  const duplicate = (id: string) => {
    const current = strokeById(id);
    if (!current) return;
    const copy = duplicateStroke(bakeStroke(current));
    const ids = strokes.map(item => item.id);
    ids.splice(ids.indexOf(id) + 1, 0, copy.id);
    setCustomStrokes(list => [...list, copy]);
    setStrokeOrder(ids);
    setSelectedStroke(copy.id);
  };
  const split = (id: string) => {
    const current = strokeById(id);
    if (!current || current.locked) return;
    const parts = splitStroke(bakeStroke(current), splitAt / 100);
    if (!parts) { setPathError('This stroke cannot be split (it needs a single, longer path).'); return; }
    replaceStrokes([id], parts, id);
    setSelectedStroke(parts[0].id);
    setPathError('');
  };
  const joinWithPrevious = (id: string) => {
    const index = strokes.findIndex(item => item.id === id);
    const current = strokes[index], previous = strokes[index - 1];
    if (!current || !previous || current.locked || previous.locked) return;
    const joined = joinStrokes(bakeStroke(previous), bakeStroke(current));
    if (!joined) { setPathError('Could not join these SVG paths.'); return; }
    replaceStrokes([previous.id, id], [joined], previous.id);
    setSelectedStroke(joined.id);
    setPathError('');
  };
  const commitPathDraft = (id: string) => {
    const draft = pathDrafts[id];
    if (draft === undefined) return;
    const problem = validatePath(draft);
    if (problem) { setPathError(`Invalid SVG path data: ${problem}.`); return; }
    updateStroke(id, { d: draft, fillD: undefined, transform: undefined });
    setPathDrafts(current => { const next = { ...current }; delete next[id]; return next; });
    setPathError('');
  };
  const addDecoration = () => {
    const item: TextStrokePath = {
      id: newId('decoration'), name: `Decoration ${customStrokes.length + 1}`, d: 'M 32 32 C 48 8 64 8 80 32', reverse: false, startPercent: 0,
      duration: 0.6, pauseAfter: 0, overlapNext: 0, closed: false, kind: 'custom',
    };
    setCustomStrokes(list => [...list, item]);
    setSelectedStroke(item.id);
    setDraw(true);
  };
  const freezeAll = () => {
    const frozen = freezeStrokes(strokes.map(bakeStroke));
    setCustomStrokes(frozen);
    setStrokeEdits({}); setRemovedStrokes([]); setStrokeOrder(frozen.map(item => item.id));
    setDrawMode('custom');
    setUnderlay(false);
    announce(`Converted ${frozen.length} strokes to custom strokes; text edits no longer regenerate them`);
  };
  const resetEdits = () => {
    setStrokeEdits({}); setStrokeOrder([]); setRemovedStrokes([]);
    announce('Stroke edits reset; generated strokes restored');
  };
  const cell = layoutCells(text, fontSize, lineSpacing, advances).find(item => item.index === selectedGlyph);
  const saveGlyph = () => {
    if (!cell || !customStrokes.length) return;
    const glyph = recordGlyph(customStrokes.map(item => bakeStroke(item).d), cell, fontSize);
    if (!glyph) { setPathError('Could not turn those strokes into a handwriting character.'); return; }
    setCustomGlyphs(current => ({ ...current, [cell.char]: glyph }));
    setCustomStrokes([]);
    setDrawMode('handwriting');
    announce(`Saved your handwriting for “${cell.char}”`);
  };

  /* ───────────── artboard and exports ───────────── */
  const editGlyphShapes = () => {
    if (!data.vectorGlyphs?.length) return;
    onAddGlyphShapes(data);
    announce(`Added ${data.vectorGlyphs.length} editable character shapes to the artboard`);
  };
  const copySvg = async () => {
    try {
      await navigator.clipboard.writeText(svg);
      announce('SVG copied to clipboard');
    } catch {
      announce('Clipboard unavailable in this browser');
    }
  };
  const exportFrame = { width: data.width, height: data.height };
  const downloadSvg = () => { saveFile('shapeforge-text.svg', svg, 'image/svg+xml;charset=utf-8'); announce('Text SVG downloaded'); };
  const downloadStaticSvg = () => {
    const still = draw ? buildDrawingMarkup({ strokes, timeline, style: drawingStyleOf(input), playing: false }) : null;
    const doc = still ? svgDocument(exportFrame, typographyOf(input), still) : svg;
    saveFile('shapeforge-text-static.svg', doc, 'image/svg+xml;charset=utf-8');
    announce('Static SVG downloaded — every stroke fully drawn, no animation');
  };
  const downloadPlayer = () => {
    const still = buildDrawingMarkup({ strokes, timeline, style: drawingStyleOf(input), playing: false });
    saveFile('shapeforge-text-animation.html', htmlPlayer(exportFrame, typographyOf(input), still, timeline.loop), 'text/html;charset=utf-8');
    announce('Animation player downloaded (HTML, CSS and JavaScript in one file)');
  };
  const downloadJson = () => {
    saveFile('shapeforge-text.json', JSON.stringify({ shapeforgeText: 1, text: data }, null, 2), 'application/json');
    announce('Editable ShapeForge JSON downloaded');
  };
  const applyToArtboard = () => {
    onAddText(data);
    announce('Text added to the artboard — it now updates live as you edit');
  };
  const toggleAnimation = () => {
    const nextPlaying = !animationPlaying;
    setAnimationPlaying(nextPlaying);
    setPreviewTime(null);
    if (nextPlaying) setReplayKey(key => key + 1);
  };
  const replay = () => {
    setPreviewTime(null);
    setAnimationPlaying(true);
    setReplayKey(key => key + 1);
  };
  const updateTimeline = (patch: Partial<TimelineSettings>) => setTimeline(current => normalizeTimeline({ ...current, ...patch }));

  const preview = <div className="text-svg-preview" data-testid="text-svg-preview">
    <div key={replayKey} dangerouslySetInnerHTML={{ __html: previewSvg }} />
  </div>;
  const fillEditable = !draw || (drawMode === 'custom' && underlay);
  const selected = selectedStroke ? strokeById(selectedStroke) : undefined;
  const selectedIndex = selected ? strokes.findIndex(item => item.id === selected.id) : -1;
  const customCharStrokes = customStrokes.length;
  const startArtboardDraw = () => { announce('Draw anywhere on the artboard — drawings stay on the page next to your text'); onStartDraw(); };

  const renderStroke = (path: TextStrokePath, index: number) => {
    const open = selectedStroke === path.id;
    const locked = !!path.locked;
    return <div className={`text-svg-stroke${open ? ' selected' : ''}${locked ? ' locked' : ''}${path.visible === false ? ' hidden-stroke' : ''}`} key={path.id} data-testid="text-svg-stroke">
      <div className="text-svg-stroke-head rich">
        <button type="button" className="text-svg-stroke-pick" aria-expanded={open} onClick={() => setSelectedStroke(open ? null : path.id)}>
          <b>{index + 1}</b><span>{path.name}</span>{path.kind && <em>{path.kind === 'handwriting' ? 'pen' : path.kind}</em>}
        </button>
        <button type="button" className="icon-btn" aria-label={`${path.visible === false ? 'Show' : 'Hide'} stroke ${index + 1}`} aria-pressed={path.visible === false} onClick={() => updateStroke(path.id, { visible: path.visible === false })}>{path.visible === false ? <EyeOff /> : <Eye />}</button>
        <button type="button" className="icon-btn" aria-label={`${locked ? 'Unlock' : 'Lock'} stroke ${index + 1}`} aria-pressed={locked} onClick={() => updateStroke(path.id, { locked: !locked })}>{locked ? <Lock /> : <Unlock />}</button>
        <button type="button" className="icon-btn" aria-label={`Move stroke ${index + 1} up`} disabled={index === 0 || locked} onClick={() => moveStroke(path.id, -1)}><ArrowUp /></button>
        <button type="button" className="icon-btn" aria-label={`Move stroke ${index + 1} down`} disabled={index === strokes.length - 1 || locked} onClick={() => moveStroke(path.id, 1)}><ArrowDown /></button>
        <button type="button" className="icon-btn danger" aria-label={`Delete stroke ${index + 1}`} disabled={locked} onClick={() => removeStroke(path.id)}><Trash2 /></button>
      </div>
      {open && <fieldset className="text-svg-stroke-body" disabled={locked}>
        <label className="stroke-number-field"><span>Number in draw order</span>
          <DraftNumber className="generate-select" integer min={1} max={strokes.length} value={index + 1} label={`Stroke ${index + 1} number`} testId={`text-svg-stroke-number-${index}`} onCommit={value => setStrokeNumber(path.id, value)} /></label>
        <input className="generate-select" aria-label={`Stroke ${index + 1} name`} value={path.name} onChange={event => updateStroke(path.id, { name: event.target.value })} />
        <div className="field-row">
          <Switch label="Reverse direction" checked={path.reverse} onChange={reverse => updateStroke(path.id, { reverse })} testId={`text-svg-stroke-reverse-${index}`} />
          <Switch label="Closed path" checked={path.closed} onChange={closed => updateStroke(path.id, { closed })} testId={`text-svg-stroke-closed-${index}`} />
        </div>
        <ValueControl label="Start point" value={path.startPercent} min={0} max={99} step={1} unit="%" onChange={startPercent => updateStroke(path.id, { startPercent })} testId={`text-svg-stroke-start-${index}`} />
        <label className="field-label" htmlFor={`text-svg-easing-${index}`}>Easing</label>
        <select id={`text-svg-easing-${index}`} className="generate-select" value={path.easing ?? 'linear'} onChange={event => updateStroke(path.id, { easing: event.target.value })} data-testid={`text-svg-stroke-easing-${index}`}>
          {EASINGS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
        <div className="field-row text-svg-stroke-timing">
          <ValueControl label="Duration" value={path.duration} min={0.05} max={12} step={0.05} unit="s" onChange={strokeDuration => updateStroke(path.id, { duration: strokeDuration })} testId={`text-svg-stroke-duration-${index}`} />
          <ValueControl label="Delay" value={path.delay ?? 0} min={0} max={10} step={0.05} unit="s" onChange={delay => updateStroke(path.id, { delay })} testId={`text-svg-stroke-delay-${index}`} />
        </div>
        <div className="field-row text-svg-stroke-timing">
          <ValueControl label="Pause after" value={path.pauseAfter} min={0} max={5} step={0.05} unit="s" onChange={pauseAfter => updateStroke(path.id, { pauseAfter })} testId={`text-svg-stroke-pause-${index}`} />
          <ValueControl label="Overlap next" value={path.overlapNext} min={0} max={2} step={0.05} unit="s" onChange={overlapNext => updateStroke(path.id, { overlapNext })} testId={`text-svg-stroke-overlap-${index}`} />
        </div>
        <div className="field-row">
          <label className="field-label">Colour
            <input className="text-svg-color" type="color" value={path.color ?? drawColor} onChange={event => updateStroke(path.id, { color: event.target.value })} aria-label={`Stroke ${index + 1} colour`} />
          </label>
          <ValueControl label="Width" value={path.width ?? drawWidth} min={0.5} max={40} step={0.5} unit="px" onChange={width => updateStroke(path.id, { width })} testId={`text-svg-stroke-width-${index}`} />
        </div>
        <label className="field-label" htmlFor={`text-svg-path-${index}`}>SVG path data</label>
        <textarea id={`text-svg-path-${index}`} className="boundary-input" rows={3} value={pathDrafts[path.id] ?? path.d} onChange={event => setPathDrafts(current => ({ ...current, [path.id]: event.target.value }))} onBlur={() => commitPathDraft(path.id)} aria-label={`Stroke ${index + 1} SVG path`} data-testid="text-svg-stroke-path" spellCheck={false} />
        <div className="field-row">
          <button type="button" className="btn" onClick={() => duplicate(path.id)}><Copy />Duplicate</button>
          {index > 0 && <button type="button" className="btn" onClick={() => joinWithPrevious(path.id)} data-testid={`text-svg-stroke-join-${index}`}><Link2 />Connect to previous</button>}
        </div>
        <ValueControl label="Split position" value={splitAt} min={5} max={95} step={1} unit="%" onChange={setSplitAt} testId={`text-svg-stroke-split-at-${index}`} />
        <button type="button" className="btn" onClick={() => split(path.id)} data-testid={`text-svg-stroke-split-${index}`}><Scissors />Split stroke here</button>
      </fieldset>}
    </div>;
  };

  return <div className="text-svg-panel" data-testid="text-svg-panel" data-mobile-panel={mobilePanel} onChangeCapture={arm} onInputCapture={arm} onClickCapture={arm} onKeyDownCapture={arm}>
    <h2 className="properties-title">Text to SVG</h2>
    <p className="hint" style={{ marginTop: -8 }}>Everything you change here appears on the artboard instantly. Keep live typography, or import a font to create real editable glyph outlines, animate outlines or handwriting strokes, and convert glyphs into ordinary ShapeForge paths.</p>
    <nav className="text-svg-mobile-tabs" role="tablist" aria-label="Text SVG sections">
      {([
        ['text', 'Text'],
        ['animation', 'Draw & animate'],
        ['export', 'Export'],
      ] as const).map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={mobilePanel === id} className={mobilePanel === id ? 'active' : ''} onClick={() => setMobilePanel(id)}>{label}</button>)}
    </nav>
    <div className="text-svg-mobile-group" data-mobile-group="text">
    <Section title={textOnBoard ? 'Live on artboard' : 'Preview'}>
      {(!isMobile || !textOnBoard) && preview}
      {textOnBoard && <p className="hint tsv-live" data-testid="text-svg-live"><i aria-hidden="true" />Live — text, spacing, colours and characters update on the artboard as you edit.</p>}
      {draw && strokes.length > 0 && <Switch label="Show stroke order markers on the artboard" checked={showMarkers} onChange={setShowMarkers} testId="text-svg-markers" />}
      {!textOnBoard && <button type="button" className="btn primary wide" onClick={applyToArtboard} data-testid="text-svg-add-to-artboard"><Plus />Add text to artboard</button>}
      <button type="button" className="btn wide" onClick={startArtboardDraw} data-testid="text-svg-draw-here"><Brush />Draw on the artboard</button>
      <button type="button" className="btn wide" disabled={!data.vectorGlyphs?.length} onClick={editGlyphShapes} data-testid="text-svg-edit-glyphs">Convert characters to editable artboard paths</button>
      {(data.vectorGlyphs?.length ?? 0) > 0 && <p className="hint">Each converted character becomes a separate editable path object. Select it on the artboard to move nodes or handles.</p>}
    </Section>
    <Section title="Typography" open>
      <label className="field-label" htmlFor="text-svg-content">Text</label>
      <textarea id="text-svg-content" className="boundary-input" value={text} onChange={event => setText(event.target.value)} maxLength={300} rows={4} data-testid="text-svg-content" />
      <label className="field-label" htmlFor="text-svg-font">Font family</label>
      <input id="text-svg-font" className="generate-select" list="text-svg-font-options" value={font} onChange={event => handleFontChange(event.target.value)} data-testid="text-svg-font" />
      <datalist id="text-svg-font-options">
        <option value="" label="Built-in fonts" />
        {[...new Set(BUILT_IN_FONTS.map(option => option.family))].map(option => <option key={option} value={option} />)}
        {FONT_OPTIONS.map(option => <option key={option} value={option} />)}
      </datalist>
      <label className="field-label" htmlFor="text-svg-font-file">Font file for vector outlines</label>
      <input id="text-svg-font-file" className="generate-select" type="file" accept=".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2" onChange={event => { void importFont(event.target.files?.[0]); event.currentTarget.value = ''; }} data-testid="text-svg-font-file" />
      <p className="hint">{loadedFont ? `Vector outlines loaded: ${loadedFont.getEnglishName('family')}` : vectorGlyphs.length ? `${vectorGlyphs.length} saved vector glyphs available` : 'Import a TTF/OTF/WOFF font to extract real SVG glyph paths. Live system-font text remains available without conversion.'}</p>
      <div className="field-row">
        <label className="field-label text-svg-weight" htmlFor="text-svg-weight">Weight
          <select id="text-svg-weight" className="generate-select" value={weight} onChange={event => setWeight(event.target.value)} data-testid="text-svg-weight">
            <option value="400">Regular</option><option value="600">Semibold</option><option value="700">Bold</option><option value="900">Black</option>
          </select>
        </label>
        <label className="field-label text-svg-weight" htmlFor="text-svg-size">Size
          <input id="text-svg-size" className="generate-select" type="number" min={12} max={320} value={fontSize} onChange={event => setFontSize(Math.max(12, Math.min(320, Number(event.target.value) || 12)))} data-testid="text-svg-size" />
        </label>
      </div>
      {loadedFont && <p className="hint">Weight changes live text. Vector outlines come from the loaded font file{bundledFamily && hasBundledItalic(BUILT_IN_FONTS, bundledFamily) ? ' (the Italic switch swaps to its italic file)' : bundledFamily ? ' (this family has no italic file)' : ''}.</p>}
      <Switch label="Italic" checked={italic} onChange={setItalic} testId="text-svg-italic" />
      <ValueControl label="Letter spacing" value={letterSpacing} min={-10} max={40} unit="px" onChange={setLetterSpacing} testId="text-svg-letter-spacing" />
      <ValueControl label="Line spacing" value={lineSpacing} min={80} max={240} unit="%" onChange={setLineSpacing} testId="text-svg-line-spacing" />
      <label className="field-label" htmlFor="text-svg-fill">Fill color</label>
      <input id="text-svg-fill" className="text-svg-color" type="color" value={fill} disabled={!fillEditable} onChange={event => setFill(event.target.value)} data-testid="text-svg-fill" />
    </Section>
    <Section title="Characters" open={!isMobile}>
      <p className="hint">Choose a character and adjust its position, rotation, and proportions independently. Handwriting strokes follow these changes.</p>
      <label className="field-label" htmlFor="text-svg-glyph">Character</label>
      <select id="text-svg-glyph" className="generate-select" value={selectedGlyph} onChange={event => setSelectedGlyph(Number(event.target.value))} data-testid="text-svg-glyph">
        {chars.map(({ char, index }, ordinal) => <option key={`${index}-${char}`} value={index}>{ordinal + 1}: {char === ' ' ? 'Space' : char}</option>)}
      </select>
      {chars.length > 0 && <>
        <ValueControl label="Horizontal offset" value={activeGlyph.x} min={-160} max={160} unit="px" onChange={x => updateGlyph({ x })} testId="text-svg-glyph-x" />
        <ValueControl label="Baseline offset" value={activeGlyph.y} min={-160} max={160} unit="px" onChange={y => updateGlyph({ y })} testId="text-svg-glyph-y" />
        <ValueControl label="Rotation" value={activeGlyph.rotation} min={-180} max={180} unit="°" onChange={rotation => updateGlyph({ rotation })} testId="text-svg-glyph-rotation" />
        <ValueControl label="Horizontal scale" value={activeGlyph.scaleX} min={25} max={200} unit="%" onChange={scaleX => updateGlyph({ scaleX })} testId="text-svg-glyph-scale-x" />
        <ValueControl label="Vertical scale" value={activeGlyph.scaleY} min={25} max={200} unit="%" onChange={scaleY => updateGlyph({ scaleY })} testId="text-svg-glyph-scale-y" />
      </>}
    </Section>
    </div>
    <div className="text-svg-mobile-group" data-mobile-group="export">
    <Section title="Export">
      <div className="field-row">
        <button type="button" className="btn" onClick={copySvg} data-testid="text-svg-copy"><Clipboard />Copy SVG</button>
        <button type="button" className="btn primary" onClick={downloadSvg} data-testid="text-svg-download"><Download />Download SVG</button>
      </div>
      <button type="button" className="btn wide" onClick={downloadStaticSvg} data-testid="text-svg-download-static"><Download />Static SVG (finished drawing)</button>
      <button type="button" className="btn wide" disabled={!draw || !strokes.length} onClick={downloadPlayer} data-testid="text-svg-download-player"><Download />Animation player (HTML + CSS + JS)</button>
      <button type="button" className="btn wide" onClick={downloadJson} data-testid="text-svg-download-json"><Download />Editable ShapeForge JSON</button>
      <p className="hint">Animated SVG uses plain CSS and needs no ShapeForge code; browsers that reduce motion show the finished drawing. The HTML player adds play, scrub, loop and speed.</p>
      <label className="field-label" htmlFor="text-svg-output">SVG markup</label>
      <textarea id="text-svg-output" className="boundary-input text-svg-output" value={svg} readOnly rows={8} spellCheck={false} data-testid="text-svg-output" />
    </Section>
    </div>
    <div className="text-svg-mobile-group" data-mobile-group="animation">
    <Section title="Draw & animate" open>
      <Switch label="Animate real SVG strokes" checked={draw} onChange={enabled => { setDraw(enabled); if (!enabled) setAnimationPlaying(false); else setAnimationPlaying(true); }} testId="text-svg-draw" />
      {draw && <>
        <Seg<DrawMode> value={drawMode} label="Draw mode" testId="text-svg-mode" onChange={setDrawMode} options={[
          { id: 'outline', label: 'Outline' }, { id: 'handwriting', label: 'Handwriting' }, { id: 'custom', label: 'Custom' },
        ]} />
        {drawMode === 'outline' && <>
          <p className="hint">Draws the real contours of the loaded font — outer shapes first, then the holes.</p>
          {!vectorGlyphs.length && <p className="boundary-note">Pick a built-in font or import a font file to get outlines. Live system-font text has no vector contours.</p>}
          {([['contours', 'Contours'], ['direction', 'Direction'], ['order', 'Drawing order'], ['start', 'Start position']] as const).map(([key, label]) => <label key={key} className="field-label">{label}
            <select className="generate-select" value={outline[key]} data-testid={`text-svg-outline-${key}`} onChange={event => setOutline(current => normalizeOutline({ ...current, [key]: event.target.value }))}>
              {OUTLINE_LABELS[key].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>)}
          {JSON.stringify(outline) !== JSON.stringify(DEFAULT_OUTLINE) && <button type="button" className="btn" onClick={() => setOutline(DEFAULT_OUTLINE)}><RotateCcw />Reset outline options</button>}
        </>}
        {drawMode === 'handwriting' && <>
          <p className="hint">Real pen strokes in writing order, with their own lowercase, number and punctuation shapes. Dots and crossbars come last, like a hand would write them.</p>
          <label className="field-label">Handwriting style
            <select className="generate-select" value={handwriting.style} data-testid="text-svg-handwriting-style" onChange={event => setHandwriting(normalizeHandwriting({ style: event.target.value as HandwritingOptions['style'] }))}>
              {HANDWRITING_STYLES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          {build.missing.length > 0 && <p className="boundary-note" data-testid="text-svg-missing">No handwriting set for “{build.missing.join(' ')}”. Draw it over the text with Custom strokes and save it as your handwriting, or use Outline mode with a font that has it.</p>}
          {cell && !/\s/.test(cell.char) && <div className="field-row">
            <button type="button" className="btn" disabled={!customCharStrokes} onClick={saveGlyph} data-testid="text-svg-save-glyph">Save my strokes as “{cell.char}”</button>
            {customGlyphs[cell.char] && <button type="button" className="btn" onClick={() => setCustomGlyphs(current => { const next = { ...current }; delete next[cell.char]; return next; })}><RotateCcw />Use built-in “{cell.char}”</button>}
          </div>}
        </>}
        {drawMode === 'custom' && <>
          <p className="hint">Add your own SVG paths to the stroke list below. Freehand drawings made with the Draw tool are separate page shapes (see Layers).</p>
          <Switch label="Keep filled text under the strokes" checked={underlay} onChange={setUnderlay} testId="text-svg-underlay" />
        </>}
        <div className="field-row">
          <button type="button" className="btn primary" onClick={startArtboardDraw} data-testid="text-svg-draw-stroke"><Brush />Draw on artboard</button>
          <button type="button" className="btn" onClick={addDecoration} data-testid="text-svg-add-stroke"><Plus />Add SVG path</button>
        </div>
        <p className="hint">Draw on artboard opens the Draw tool: draw with your finger or pen right next to your text, hold still to snap lines and circles, and everything stays on the page. Brush colour and width are in the Draw tab.</p>
        <label className="field-label" htmlFor="text-svg-draw-color">Stroke color</label>
        <input id="text-svg-draw-color" className="text-svg-color" type="color" value={drawColor} onChange={event => setDrawColor(event.target.value)} data-testid="text-svg-draw-color" />
        <ValueControl label="Stroke width" value={drawWidth} min={1} max={12} step={0.5} unit="px" onChange={setDrawWidth} testId="text-svg-draw-width" />
      </>}
    </Section>
    {draw && <Section title="Stroke editor" open={!isMobile}>
      <p className="hint">Strokes draw top to bottom. Select one to edit its timing, easing, style and geometry; hidden strokes take no time, locked strokes cannot change.</p>
      <div className="field-row">
        <button type="button" className="btn" disabled={!strokes.length} onClick={freezeAll} data-testid="text-svg-freeze"><Lock />Convert all to custom strokes</button>
        <button type="button" className="btn" disabled={!Object.keys(strokeEdits).length && !strokeOrder.length && !removedStrokes.length} onClick={resetEdits} data-testid="text-svg-reset-edits"><RotateCcw />Reset edits{removedStrokes.length ? ` (${removedStrokes.length} deleted)` : ''}</button>
      </div>
      <div className="text-svg-strokes" data-testid="text-svg-stroke-list">
        {strokes.map(renderStroke)}
      </div>
      {!strokes.length && <p className="boundary-note">No strokes yet. Choose Handwriting or Outline, or draw a stroke on the artboard.</p>}
      {build.skippedGlyphs > 0 && <p className="boundary-note">{build.skippedGlyphs} character(s) had no usable outline and were skipped.</p>}
      {pathError && <p className="boundary-error" role="alert">{pathError}</p>}
      {selected && selectedIndex >= 0 && <p className="hint">Selected: stroke {selectedIndex + 1} of {strokes.length}.</p>}
    </Section>}
    {draw && <Section title="Animation" open={!isMobile}>
      <div className="field-row">
        <button type="button" className="btn" onClick={toggleAnimation} disabled={!strokes.length} data-testid="text-svg-animation-toggle">{animationPlaying ? <Pause /> : <Play />}{animationPlaying ? 'Stop animation' : 'Play animation'}</button>
        <button type="button" className="btn" onClick={replay} disabled={!strokes.length} data-testid="text-svg-animation-replay"><RotateCcw />Replay</button>
      </div>
      <ValueControl label="Scrub" value={previewTime ?? scrubMax} min={0} max={scrubMax} step={0.01} unit="s" onChange={setPreviewTime} testId="text-svg-scrub" />
      {previewTime !== null && <button type="button" className="btn" onClick={() => setPreviewTime(null)} data-testid="text-svg-scrub-live">Back to live preview</button>}
      <Seg<TimelineSettings['mode']> value={timeline.mode} label="Stroke timing" testId="text-svg-timeline-mode" onChange={mode => updateTimeline({ mode })} options={[
        { id: 'sequential', label: 'One by one' }, { id: 'stagger', label: 'Staggered' }, { id: 'simultaneous', label: 'Together' },
      ]} />
      <ValueControl label="Animation speed" value={timeline.speed} min={0.25} max={4} step={0.05} unit="×" def={DEFAULT_TIMELINE.speed} onChange={speed => updateTimeline({ speed })} testId="text-svg-speed" />
      {timeline.mode === 'stagger' && <ValueControl label="Stagger between strokes" value={timeline.stagger} min={0} max={1} step={0.01} unit="s" onChange={stagger => updateTimeline({ stagger })} testId="text-svg-stagger" />}
      <ValueControl label="Default total draw duration" value={duration} min={0.1} max={12} step={0.1} unit="s" onChange={setDuration} testId="text-svg-duration" />
      <Switch label="Loop" checked={timeline.loop} onChange={loop => updateTimeline({ loop })} testId="text-svg-loop" />
      {timeline.loop && <ValueControl label="Pause before repeat" value={timeline.loopPause} min={0} max={5} step={0.1} unit="s" onChange={loopPause => updateTimeline({ loopPause })} testId="text-svg-loop-pause" />}
      <p className="hint">Total {schedule.total.toFixed(2)}s{timeline.loop ? ` · repeats every ${schedule.cycle.toFixed(2)}s` : ''}. Timing is computed from time, not frames, so it plays the same at any frame rate.</p>
    </Section>}
    </div>
  </div>;
}
