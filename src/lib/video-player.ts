/**
 * The video player's pure logic (`src/lib/components/VideoPlayer.svelte`): time labels, the keys,
 * the buffered spans the scrubber draws, what an autoplay refusal means, where a video resumes and
 * the sound preference. No DOM here beyond the shapes it reads, so `tests/video-player.test.ts`
 * pins all of it in node. See docs/wiki/viewer.md#the-video-player.
 */

/** Every tunable of the player, in one place. Durations ms, positions s. */
export const VIDEO = {
  /** Playback without a mouse move, a key or a tap hides the bars after this long. */
  CONTROLS_FADE_MS: 3000,
  /** What one arrow key moves the playback by. */
  SEEK_STEP_S: 5,
  /** A position this close to the start is not worth resuming. */
  RESUME_MIN_S: 3,
  /** A position this close to the end is a finished video: it starts over. */
  RESUME_TAIL_S: 3,
} as const;

/** `75` -> `1:15`, `3725` -> `1:02:05`. A length the element does not know yet reads `0:00`. */
export function formatVideoTime(seconds: number): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** What a key does to the video on screen. */
export type VideoKeyAction =
  | { kind: 'toggle-play' }
  | { kind: 'seek-by'; seconds: number }
  | { kind: 'seek-to'; fraction: number }
  | { kind: 'toggle-mute' }
  | { kind: 'toggle-fullscreen' };

/**
 * The player's keys, the YouTube set: Space / K play and pause, the arrows step by
 * {@link VIDEO.SEEK_STEP_S}, Home / End go to either end, M mutes, F goes full screen. A key it
 * does not name is the viewer's (`null`): Escape, Page Up / Page Down to change media, the zoom.
 */
export function videoKeyAction(key: string): VideoKeyAction | null {
  switch (key) {
    case ' ':
    case 'k':
    case 'K':
      return { kind: 'toggle-play' };
    case 'ArrowLeft':
      return { kind: 'seek-by', seconds: -VIDEO.SEEK_STEP_S };
    case 'ArrowRight':
      return { kind: 'seek-by', seconds: VIDEO.SEEK_STEP_S };
    case 'Home':
      return { kind: 'seek-to', fraction: 0 };
    case 'End':
      return { kind: 'seek-to', fraction: 1 };
    case 'm':
    case 'M':
      return { kind: 'toggle-mute' };
    case 'f':
    case 'F':
      return { kind: 'toggle-fullscreen' };
    default:
      return null;
  }
}

/** The part of `TimeRanges` the scrubber reads. */
export interface TimeRangesLike {
  readonly length: number;
  start(index: number): number;
  end(index: number): number;
}

/** A buffered stretch, as fractions of the duration, ready to draw. */
export interface BufferedSpan {
  start: number;
  end: number;
}

/** The element's buffered ranges as fractions of `duration`; nothing while the length is unknown. */
export function bufferedSpans(ranges: TimeRangesLike, duration: number): BufferedSpan[] {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const spans: BufferedSpan[] = [];
  for (let i = 0; i < ranges.length; i++) {
    const start = clamp01(ranges.start(i) / duration);
    const end = clamp01(ranges.end(i) / duration);
    if (end > start) spans.push({ start, end });
  }
  return spans;
}

/** Where on the scrubber a pointer is, as a fraction of its width (clamped). */
export function scrubFraction(clientX: number, left: number, width: number): number {
  return width > 0 ? clamp01((clientX - left) / width) : 0;
}

/** The time a seek by `delta` lands on, kept inside the video. */
export function seekTarget(current: number, delta: number, duration: number): number {
  const end = Number.isFinite(duration) && duration > 0 ? duration : Math.max(0, current + delta);
  return Math.min(end, Math.max(0, current + delta));
}

/**
 * What to do when `play()` rejects, by the error's NAME (a type, never its message):
 * - `NotAllowedError` with sound on: the browser refused sound without a gesture - play muted,
 *   the speaker gives the sound back;
 * - `NotAllowedError` already muted: autoplay is off altogether - show the play button;
 * - `AbortError`: a pause or a new source superseded the request - nothing failed;
 * - anything else (`NotSupportedError`): the file cannot be played - the error overlay.
 */
export type AutoplayVerdict = 'retry-muted' | 'show-play' | 'superseded' | 'unplayable';

export function autoplayVerdict(errorName: string, muted: boolean): AutoplayVerdict {
  if (errorName === 'NotAllowedError') return muted ? 'show-play' : 'retry-muted';
  if (errorName === 'AbortError') return 'superseded';
  return 'unplayable';
}

/**
 * The position worth resuming at: a saved one inside the video, away from both ends, or the
 * start. Clamped against the real duration, which the saved position predates.
 */
export function resumeAt(saved: number | undefined, duration: number): number {
  if (saved === undefined || !Number.isFinite(duration)) return 0;
  if (saved < VIDEO.RESUME_MIN_S || saved > duration - VIDEO.RESUME_TAIL_S) return 0;
  return saved;
}

/**
 * Where each video was left, for the rest of the page's life: reopening one, or swiping back to
 * it, carries on where it stopped (Google Photos). Memory only - a reload starts over.
 */
const positions = new Map<string, number>();

/** Notes where `id` stopped; a position at either end clears it. */
export function rememberPosition(id: string, time: number, duration: number): void {
  if (resumeAt(time, duration) > 0) positions.set(id, time);
  else positions.delete(id);
}

/** Where `id` was left, if anywhere. */
export function savedPosition(id: string): number | undefined {
  return positions.get(id);
}

/** The sound the reader chose, kept from one video to the next and across visits. */
export interface SoundPreference {
  muted: boolean;
  /** 0..1 */
  volume: number;
}

export const SOUND_STORAGE_KEY = 'migallery.video.sound';
export const DEFAULT_SOUND: SoundPreference = { muted: false, volume: 1 };

/** Reads a stored preference; anything unreadable is the default, never a throw. */
export function parseSoundPreference(raw: string | null): SoundPreference {
  if (!raw) return { ...DEFAULT_SOUND };
  try {
    const value = JSON.parse(raw) as Partial<SoundPreference>;
    return {
      muted: typeof value.muted === 'boolean' ? value.muted : DEFAULT_SOUND.muted,
      volume:
        typeof value.volume === 'number' && Number.isFinite(value.volume)
          ? clamp01(value.volume)
          : DEFAULT_SOUND.volume,
    };
  } catch (e) {
    console.warn('Video player: unreadable sound preference, using the default', e);
    return { ...DEFAULT_SOUND };
  }
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
