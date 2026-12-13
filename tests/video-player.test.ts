/**
 * The video player's pure logic (`src/lib/video-player.ts`).
 *
 * What this pins is what a device test cannot read repeatably: the time labels, which key does
 * what (and which ones go back to the viewer), the buffered spans the scrubber draws, what an
 * autoplay refusal leads to, where a video resumes, and that a corrupt stored preference is the
 * default rather than a throw.
 */

import { describe, it, expect } from 'vitest';
import {
  DEFAULT_SOUND,
  VIDEO,
  autoplayVerdict,
  bufferedSpans,
  formatVideoTime,
  parseSoundPreference,
  rememberPosition,
  resumeAt,
  savedPosition,
  scrubFraction,
  seekTarget,
  videoKeyAction,
} from '#lib/video-player.ts';

const ranges = (...pairs: [number, number][]) => ({
  length: pairs.length,
  start: (i: number) => pairs[i][0],
  end: (i: number) => pairs[i][1],
});

describe('formatVideoTime', () => {
  it('reads minutes and seconds, then hours', () => {
    expect(formatVideoTime(0)).toBe('0:00');
    expect(formatVideoTime(75.9)).toBe('1:15');
    expect(formatVideoTime(3725)).toBe('1:02:05');
  });

  it('reads an unknown length as zero', () => {
    expect(formatVideoTime(Number.NaN)).toBe('0:00');
    expect(formatVideoTime(Number.POSITIVE_INFINITY)).toBe('0:00');
    expect(formatVideoTime(-3)).toBe('0:00');
  });
});

describe('videoKeyAction', () => {
  it('maps the player keys', () => {
    expect(videoKeyAction(' ')).toEqual({ kind: 'toggle-play' });
    expect(videoKeyAction('k')).toEqual({ kind: 'toggle-play' });
    expect(videoKeyAction('ArrowLeft')).toEqual({ kind: 'seek-by', seconds: -VIDEO.SEEK_STEP_S });
    expect(videoKeyAction('ArrowRight')).toEqual({ kind: 'seek-by', seconds: VIDEO.SEEK_STEP_S });
    expect(videoKeyAction('Home')).toEqual({ kind: 'seek-to', fraction: 0 });
    expect(videoKeyAction('End')).toEqual({ kind: 'seek-to', fraction: 1 });
    expect(videoKeyAction('M')).toEqual({ kind: 'toggle-mute' });
    expect(videoKeyAction('f')).toEqual({ kind: 'toggle-fullscreen' });
  });

  it('leaves the viewer its keys: Escape, Page Up / Down and the zoom', () => {
    for (const key of ['Escape', 'PageUp', 'PageDown', '+', '-', '0', 'Delete']) {
      expect(videoKeyAction(key)).toBeNull();
    }
  });
});

describe('bufferedSpans', () => {
  it('turns ranges into fractions of the duration', () => {
    expect(bufferedSpans(ranges([0, 10], [20, 40]), 40)).toEqual([
      { start: 0, end: 0.25 },
      { start: 0.5, end: 1 },
    ]);
  });

  it('draws nothing while the length is unknown, and clamps a range past it', () => {
    expect(bufferedSpans(ranges([0, 10]), Number.NaN)).toEqual([]);
    expect(bufferedSpans(ranges([0, 10]), 0)).toEqual([]);
    expect(bufferedSpans(ranges([5, 50]), 10)).toEqual([{ start: 0.5, end: 1 }]);
  });
});

describe('scrubFraction and seekTarget', () => {
  it('reads the pointer along the rail, clamped to it', () => {
    expect(scrubFraction(150, 100, 200)).toBe(0.25);
    expect(scrubFraction(50, 100, 200)).toBe(0);
    expect(scrubFraction(400, 100, 200)).toBe(1);
    expect(scrubFraction(150, 100, 0)).toBe(0);
  });

  it('keeps a step inside the video', () => {
    expect(seekTarget(10, 5, 60)).toBe(15);
    expect(seekTarget(2, -5, 60)).toBe(0);
    expect(seekTarget(58, 5, 60)).toBe(60);
  });
});

describe('autoplayVerdict', () => {
  it('plays muted when only the sound was refused', () => {
    expect(autoplayVerdict('NotAllowedError', false)).toBe('retry-muted');
  });

  it('waits for the play button when even a muted play was refused', () => {
    expect(autoplayVerdict('NotAllowedError', true)).toBe('show-play');
  });

  it('reads an AbortError as superseded, anything else as unplayable', () => {
    expect(autoplayVerdict('AbortError', false)).toBe('superseded');
    expect(autoplayVerdict('NotSupportedError', true)).toBe('unplayable');
  });
});

describe('resume', () => {
  it('resumes away from both ends only', () => {
    expect(resumeAt(undefined, 60)).toBe(0);
    expect(resumeAt(VIDEO.RESUME_MIN_S - 1, 60)).toBe(0);
    expect(resumeAt(30, 60)).toBe(30);
    expect(resumeAt(60 - VIDEO.RESUME_TAIL_S + 1, 60)).toBe(0);
    expect(resumeAt(30, Number.NaN)).toBe(0);
  });

  it('remembers a position, and forgets it at an end', () => {
    rememberPosition('a', 30, 60);
    expect(savedPosition('a')).toBe(30);
    rememberPosition('a', 0, 60);
    expect(savedPosition('a')).toBeUndefined();
  });
});

describe('parseSoundPreference', () => {
  it('reads a stored preference', () => {
    expect(parseSoundPreference('{"muted":true,"volume":0.4}')).toEqual({
      muted: true,
      volume: 0.4,
    });
  });

  it('falls back to the default on anything unreadable', () => {
    expect(parseSoundPreference(null)).toEqual(DEFAULT_SOUND);
    expect(parseSoundPreference('not json')).toEqual(DEFAULT_SOUND);
    expect(parseSoundPreference('{"muted":"yes","volume":7}')).toEqual({
      muted: DEFAULT_SOUND.muted,
      volume: 1,
    });
  });
});
