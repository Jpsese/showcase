export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElementInfo {
  box: Box;
  tag: string;
  type: string | null;
  role: string | null;
  label: string | null;
  text: string | null;
  password: boolean;
}

export interface RecordedEvent {
  type: 'page' | 'page-close' | 'action' | 'assert' | 'navigate' | 'step' | 'failure' | 'warning';
  id?: string;
  page?: number | null;
  t?: number;
  t0?: number;
  t1?: number;
  ok?: boolean;
  action?: string;
  locator?: string;
  element?: ElementInfo | null;
  box?: Box | null;
  value?: string | null;
  expression?: string;
  isNot?: boolean;
  expected?: string | null;
  url?: string | null;
  resolvedUrl?: string | null;
  viewport?: { width: number; height: number } | null;
  error?: string;
  aria?: string | null;
  stepId?: string;
  description?: string | null;
  recorder?: 'screencast' | 'video';
  video?: string | null;
  dpr?: number;
  message?: string;
}

export type Importance = 'high' | 'normal' | 'low';

/** A group of interaction events that share one caption. */
export interface Beat {
  eventIds: string[];
  caption: string;
  importance: Importance;
}

export interface Caption {
  id: string;
  start: number;
  end: number;
  text: string;
}

export interface Zoom {
  id: string;
  /** Seconds when the zoom-in transition begins. */
  start: number;
  /** Seconds when the zoom-out (or pan to the next zoom) begins. */
  end: number;
  scale: number;
  /** Camera center in CSS pixels of the recorded viewport. */
  center: { x: number; y: number };
  transition: number;
  eventIds: string[];
}

export interface Timeline {
  version: 1;
  demoId: string;
  runId: string;
  title: string;
  source:
    | { kind: 'frames'; framesDir: string; startWallMs: number; contentStartWallMs: number }
    | { kind: 'video'; file: string; offsetSeconds: number; holdSeconds: number };
  /** CSS viewport the events' coordinates refer to. */
  viewport: { width: number; height: number };
  duration: number;
  output: { fps: number; maxWidth: number };
  intro: { text: string; duration: number } | null;
  captions: Caption[];
  zooms: Zoom[];
  /** Event timestamps relative to the timeline start, kept for reference while editing. */
  events: { id: string; kind: string; label: string; start: number; end: number; ok: boolean }[];
}
