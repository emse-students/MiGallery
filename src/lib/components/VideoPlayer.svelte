<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { browser } from '$app/env';
  import { CircleAlert, Maximize, Minimize, Pause, Play, Volume2, VolumeX } from '@lucide/svelte';
  import Spinner from './Spinner.svelte';
  import { m } from '#lib/paraglide/messages.js';
  import {
    DEFAULT_SOUND,
    SOUND_STORAGE_KEY,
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
    type BufferedSpan,
    type SoundPreference,
  } from '#lib/video-player.ts';
  import type { Size } from '#lib/viewer-gestures.ts';

  /**
   * THE VIEWER'S VIDEO PLAYER (docs/wiki/viewer.md#the-video-player).
   *
   * WHY NOT `controls`: the native bar is the browser's - a different one on Android, iOS and the
   * desktop, impossible to theme, sitting on the picture, and its scrubber fought the viewer's
   * swipe. This draws one bar for every engine: a scrubber showing what is buffered, play/pause,
   * elapsed / duration, the sound (and a volume slider where there is a mouse), full screen.
   *
   * THE BARS ARE THE VIEWER'S: `chromeHidden` is the viewer's immersive flag, so the top bar, the
   * bottom bar and these controls appear and fade TOGETHER. Playback hides them after
   * `VIDEO.CONTROLS_FADE_MS` without a mouse move, a key or a tap; a pause or an ended video
   * brings them back.
   *
   * IT OPENS PLAYING, on the photo's preview until the first frame is decoded. A browser that
   * refuses sound without a gesture gets a muted play (the speaker gives the sound back); one that
   * refuses autoplay altogether gets the play button (`autoplayVerdict`).
   *
   * THE PICTURE IS ZOOMABLE: the viewer hands its transform as `mediaStyle`, which the `<video>`
   * and the poster apply to themselves; the controls are siblings, so a zoom never moves them.
   * They carry `data-video-controls`, which the viewer's touch handling leaves alone: a drag on
   * the scrubber is a seek, never a swipe to the next photo.
   */
  interface Props {
    /** Where the position is remembered (`rememberPosition`). */
    assetId: string;
    src: string;
    /** The photo's preview of the video, shown until its first frame is decoded. */
    poster: string;
    /** The viewer's zoom transform, applied to the picture only. */
    mediaStyle?: string;
    /** A finger or the mouse drives the picture: it follows 1:1, no easing. */
    noTransition?: boolean;
    /** The viewer's immersive flag: the controls follow it, and playback sets it. */
    chromeHidden: boolean;
    /** The viewer's mouse pan and double-click zoom, on the picture. */
    onMediaMouseDown?: (e: MouseEvent) => void;
    onMediaDoubleClick?: (e: MouseEvent) => void;
  }

  let {
    assetId,
    src,
    poster,
    mediaStyle = '',
    noTransition = false,
    chromeHidden = $bindable(),
    onMediaMouseDown,
    onMediaDoubleClick,
  }: Props = $props();

  type WebkitVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

  let root = $state<HTMLDivElement | null>(null);
  let video = $state<HTMLVideoElement | null>(null);
  let scrubber = $state<HTMLDivElement | null>(null);

  let playing = $state(false);
  /** A finger held on the picture paused it; lifting it resumes. */
  let holding = $state(false);
  /** The first frame is in the element: the poster gives way to it. */
  let firstFrame = $state(false);
  let buffering = $state(false);
  let failed = $state(false);
  let currentTime = $state(0);
  let duration = $state(0);
  let spans = $state<BufferedSpan[]>([]);
  let muted = $state(false);
  let volume = $state(1);
  let scrubbing = $state(false);
  let scrubWasPlaying = false;
  let fullscreen = $state(false);
  let canFullscreen = $state(false);
  /** The pointer is over the controls: they stay while it is. */
  let overControls = $state(false);
  /** Bumped by every sign of a reader (mouse move, key): re-arms the fade. */
  let activity = $state(0);
  /** The last press on the picture, to tell a mouse click from a pan or a touch. */
  let press: { x: number; y: number; type: string } | null = null;

  let sound: SoundPreference = { ...DEFAULT_SOUND };
  let progress = $derived(duration > 0 ? Math.min(1, currentTime / duration) : 0);
  let showSpinner = $derived(!failed && (buffering || (playing && !firstFrame)));

  // Playback hides the bars once the reader stops moving; any sign of them re-arms the wait.
  $effect(() => {
    if (!playing || chromeHidden || scrubbing || overControls || holding) return;
    const armedAt = activity;
    const timer = setTimeout(() => {
      console.debug(`Video player: bars hidden after ${VIDEO.CONTROLS_FADE_MS} ms (#${armedAt})`);
      chromeHidden = true;
    }, VIDEO.CONTROLS_FADE_MS);
    return () => clearTimeout(timer);
  });

  /** Brings the bars back and restarts their fade. */
  function wake() {
    chromeHidden = false;
    activity++;
  }

  /** Plays, and reads a refusal by its type (`autoplayVerdict`). */
  async function attemptPlay(reason: string) {
    const el = video;
    if (!el) return;
    try {
      await el.play();
    } catch (e) {
      const name = e instanceof Error ? e.name : 'Error';
      const verdict = autoplayVerdict(name, el.muted);
      if (verdict === 'retry-muted') {
        console.info(`Video player: play with sound refused (${reason}, ${name}) - playing muted`);
        el.muted = true;
        await attemptPlay(`${reason}, muted`);
      } else if (verdict === 'show-play') {
        console.info(`Video player: autoplay refused (${reason}, ${name}) - the play button waits`);
        chromeHidden = false;
      } else if (verdict === 'unplayable') {
        console.error(`Video player: ${assetId} cannot be played (${reason})`, e);
        failed = true;
      } else {
        console.debug(`Video player: play superseded (${reason}, ${name})`);
      }
    }
  }

  function togglePlay() {
    if (!video) return;
    wake();
    if (video.paused || video.ended) void attemptPlay('play button');
    else video.pause();
  }

  function seek(time: number) {
    if (!video) return;
    video.currentTime = time;
    currentTime = time;
  }

  function savePreference() {
    if (!video) return;
    sound = { muted: video.muted, volume: video.volume };
    try {
      localStorage.setItem(SOUND_STORAGE_KEY, JSON.stringify(sound));
    } catch (e) {
      console.warn('Video player: the sound preference could not be stored', e);
    }
  }

  function toggleMute() {
    if (!video) return;
    wake();
    video.muted = !video.muted;
    if (!video.muted && video.volume === 0) video.volume = 1;
    savePreference();
  }

  function onVolumeInput(e: Event) {
    if (!video) return;
    const next = Number((e.currentTarget as HTMLInputElement).value);
    video.muted = next === 0;
    if (next > 0) video.volume = next;
    savePreference();
  }

  async function toggleFullscreen() {
    if (!video) return;
    wake();
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (document.fullscreenEnabled && root) await root.requestFullscreen();
      // An iPhone has no element full screen, only the system player's.
      else (video as WebkitVideo).webkitEnterFullscreen?.();
    } catch (e) {
      console.warn('Video player: full screen refused', e);
    }
  }

  function onFullscreenChange() {
    fullscreen = root !== null && document.fullscreenElement === root;
  }

  /**
   * The viewer's keys reach the player first (`videoKeyAction`); a key it does not name, or one a
   * focused field or button owns, goes back to the viewer.
   */
  export function handleKey(e: KeyboardEvent): boolean {
    if (!video || e.ctrlKey || e.metaKey || e.altKey) return false;
    const action = videoKeyAction(e.key);
    if (!action) return false;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('input')) return false;
    if (e.key === ' ' && target?.closest('button')) return false;
    e.preventDefault();
    wake();
    switch (action.kind) {
      case 'toggle-play':
        togglePlay();
        break;
      case 'seek-by':
        seek(seekTarget(video.currentTime, action.seconds, video.duration));
        break;
      case 'seek-to':
        if (Number.isFinite(video.duration)) seek(action.fraction * video.duration);
        break;
      case 'toggle-mute':
        toggleMute();
        break;
      case 'toggle-fullscreen':
        if (canFullscreen) void toggleFullscreen();
        break;
    }
    return true;
  }

  /** A finger held on the picture: paused while it stays. */
  export function holdStart() {
    if (!video || video.paused) return;
    console.debug('Video player: paused while held');
    holding = true;
    video.pause();
  }

  export function holdEnd() {
    if (!holding) return;
    holding = false;
    void attemptPlay('hold released');
  }

  /** The video's own pixels, for the viewer's zoom maths; null until its metadata is in. */
  export function naturalSize(): Size | null {
    return video && video.videoWidth > 0
      ? { width: video.videoWidth, height: video.videoHeight }
      : null;
  }

  // -- The scrubber --
  function scrubTo(clientX: number) {
    if (!scrubber || !(duration > 0)) return;
    const rect = scrubber.getBoundingClientRect();
    seek(scrubFraction(clientX, rect.left, rect.width) * duration);
  }

  function scrubStart(e: PointerEvent) {
    if (!video || !scrubber || !(duration > 0)) return;
    e.preventDefault();
    scrubber.setPointerCapture(e.pointerId);
    scrubWasPlaying = !video.paused;
    scrubbing = true;
    if (scrubWasPlaying) video.pause();
    scrubTo(e.clientX);
  }

  function scrubMove(e: PointerEvent) {
    if (scrubbing) scrubTo(e.clientX);
  }

  function scrubEnd() {
    if (!scrubbing) return;
    scrubbing = false;
    wake();
    if (scrubWasPlaying) void attemptPlay('scrub released');
  }

  // -- The picture --
  function onRootPointerMove(e: PointerEvent) {
    if (e.pointerType !== 'mouse') return;
    overControls = e.target instanceof Element && !!e.target.closest('[data-video-controls]');
    wake();
  }

  function onVideoPointerDown(e: PointerEvent) {
    press = { x: e.clientX, y: e.clientY, type: e.pointerType };
  }

  /** A mouse click plays and pauses; a touch is the viewer's tap, a drag the viewer's pan. */
  function onVideoClick(e: MouseEvent) {
    const p = press;
    press = null;
    if (!p || p.type !== 'mouse') return;
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 5) return;
    togglePlay();
  }

  // -- The element's events --
  function refreshBuffered() {
    if (video) spans = bufferedSpans(video.buffered, video.duration);
  }

  function onLoadedMetadata() {
    if (!video) return;
    duration = video.duration;
    const at = resumeAt(savedPosition(assetId), video.duration);
    if (at > 0) {
      console.debug(`Video player: ${assetId} resumes at ${at.toFixed(1)} s`);
      seek(at);
    }
    void attemptPlay('opened');
  }

  function onPause() {
    playing = false;
    if (video) rememberPosition(assetId, video.currentTime, video.duration);
    // A held or scrubbed pause is for watching the frame: the bars stay as they are.
    if (!holding && !scrubbing) chromeHidden = false;
  }

  function onEnded() {
    playing = false;
    rememberPosition(assetId, 0, duration);
    chromeHidden = false;
  }

  function onVolumeChange() {
    if (!video) return;
    muted = video.muted;
    volume = video.volume;
  }

  function onError() {
    const err = video?.error;
    console.error(`Video player: ${assetId} failed (code ${err?.code}: ${err?.message || 'none'})`);
    failed = true;
    buffering = false;
  }

  onMount(() => {
    if (browser) sound = parseSoundPreference(localStorage.getItem(SOUND_STORAGE_KEY));
    if (video) {
      video.volume = sound.volume;
      video.muted = sound.muted;
      canFullscreen =
        document.fullscreenEnabled ||
        typeof (video as WebkitVideo).webkitEnterFullscreen === 'function';
    }
    document.addEventListener('fullscreenchange', onFullscreenChange);
  });

  onDestroy(() => {
    if (!browser) return;
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    if (root && document.fullscreenElement === root) {
      document.exitFullscreen().catch((e) => console.debug('Video player: exit full screen', e));
    }
    if (video) {
      rememberPosition(assetId, video.currentTime, video.duration);
      // Dropping the source aborts the download of a video nobody watches any more.
      video.removeAttribute('src');
      video.load();
    }
  });
</script>

<div
  class="player"
  class:fullscreen
  bind:this={root}
  role="group"
  aria-label={m.pm_video_player()}
  onpointermove={onRootPointerMove}
  onpointerleave={() => (overControls = false)}
>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
  <video
    bind:this={video}
    {src}
    class="picture"
    class:no-transition={noTransition}
    style={mediaStyle}
    playsinline
    preload="auto"
    onplay={() => (playing = true)}
    onpause={onPause}
    onended={onEnded}
    onloadedmetadata={onLoadedMetadata}
    ondurationchange={() => (duration = video?.duration ?? 0)}
    onloadeddata={() => (firstFrame = true)}
    onwaiting={() => (buffering = true)}
    onplaying={() => (buffering = false)}
    oncanplay={() => (buffering = false)}
    onseeked={() => (buffering = false)}
    ontimeupdate={() => {
      if (!scrubbing && video) currentTime = video.currentTime;
      refreshBuffered();
    }}
    onprogress={refreshBuffered}
    onvolumechange={onVolumeChange}
    onerror={onError}
    onpointerdown={onVideoPointerDown}
    onclick={onVideoClick}
    onmousedown={onMediaMouseDown}
    ondblclick={onMediaDoubleClick}
  >
    <track kind="captions" />
  </video>

  {#if !firstFrame}
    <img
      src={poster}
      alt=""
      aria-hidden="true"
      class="picture poster"
      class:no-transition={noTransition}
      style={mediaStyle}
      draggable="false"
    />
  {/if}

  {#if showSpinner}
    <div class="centre spinner">
      <Spinner size={40} ariaLabel={m.pm_video_loading()} />
    </div>
  {:else if failed}
    <div class="centre error" role="alert">
      <CircleAlert size={32} />
      <p>{m.pm_video_error()}</p>
    </div>
  {:else if !playing && !holding && !scrubbing && !chromeHidden}
    <button
      type="button"
      class="centre big-play"
      data-video-controls
      onclick={togglePlay}
      title={m.pm_video_play()}
      aria-label={m.pm_video_play()}
    >
      <Play size={36} fill="currentColor" />
    </button>
  {/if}

  <div class="controls" class:hidden={chromeHidden} inert={chromeHidden} data-video-controls>
    <div
      bind:this={scrubber}
      class="scrubber"
      class:scrubbing
      role="slider"
      tabindex="0"
      aria-label={m.pm_video_seek()}
      aria-valuemin={0}
      aria-valuemax={Math.floor(duration)}
      aria-valuenow={Math.floor(currentTime)}
      aria-valuetext={m.pm_video_time({
        current: formatVideoTime(currentTime),
        duration: formatVideoTime(duration),
      })}
      onpointerdown={scrubStart}
      onpointermove={scrubMove}
      onpointerup={scrubEnd}
      onpointercancel={scrubEnd}
    >
      <div class="rail">
        {#each spans as span, i (i)}
          <div
            class="buffered"
            style="left: {span.start * 100}%; width: {(span.end - span.start) * 100}%;"
          ></div>
        {/each}
        <div class="played" style="width: {progress * 100}%;"></div>
      </div>
      <div class="thumb" style="left: {progress * 100}%;"></div>
      {#if scrubbing}
        <div class="bubble" style="left: {progress * 100}%;">{formatVideoTime(currentTime)}</div>
      {/if}
    </div>

    <div class="row">
      <button
        type="button"
        class="control"
        onclick={togglePlay}
        title={playing ? m.pm_video_pause() : m.pm_video_play()}
        aria-label={playing ? m.pm_video_pause() : m.pm_video_play()}
      >
        {#if playing}
          <Pause size={22} fill="currentColor" />
        {:else}
          <Play size={22} fill="currentColor" />
        {/if}
      </button>
      <span class="time" aria-hidden="true">
        {formatVideoTime(currentTime)} / {formatVideoTime(duration)}
      </span>
      <span class="spacer"></span>
      <button
        type="button"
        class="control"
        onclick={toggleMute}
        title={muted ? m.pm_video_unmute() : m.pm_video_mute()}
        aria-label={muted ? m.pm_video_unmute() : m.pm_video_mute()}
        aria-pressed={muted}
      >
        {#if muted || volume === 0}
          <VolumeX size={22} />
        {:else}
          <Volume2 size={22} />
        {/if}
      </button>
      <input
        type="range"
        class="volume"
        min="0"
        max="1"
        step="0.05"
        value={muted ? 0 : volume}
        oninput={onVolumeInput}
        aria-label={m.pm_video_volume()}
      />
      {#if canFullscreen}
        <button
          type="button"
          class="control"
          onclick={toggleFullscreen}
          title={fullscreen ? m.pm_video_exit_fullscreen() : m.pm_video_fullscreen()}
          aria-label={fullscreen ? m.pm_video_exit_fullscreen() : m.pm_video_fullscreen()}
        >
          {#if fullscreen}
            <Minimize size={22} />
          {:else}
            <Maximize size={22} />
          {/if}
        </button>
      {/if}
    </div>
  </div>
</div>

<style>
  .player {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    color: white;
  }
  .player.fullscreen {
    background: black;
  }

  .picture {
    width: 100%;
    height: 100%;
    object-fit: contain;
    transform-origin: center center;
    transition: transform 160ms cubic-bezier(0.2, 0, 0, 1);
  }
  .poster {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  /* Only while a finger or the mouse drives it (see `.media.no-transition` in PhotoModal). */
  .picture.no-transition {
    transition: none;
    will-change: transform;
  }

  .centre {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
  }
  /* A load shorter than the delay never shows a spinner at all. */
  .spinner {
    pointer-events: none;
    animation: appear 0.2s ease 0.4s both;
  }
  @keyframes appear {
    from {
      opacity: 0;
    }
  }
  .error {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
    padding: 1rem 1.25rem;
    border-radius: var(--radius-sm);
    background: rgb(0 0 0 / 0.6);
    text-align: center;
  }
  .error p {
    margin: 0;
    font-size: 0.9375rem;
  }
  .big-play {
    width: 4.5rem;
    height: 4.5rem;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: rgb(0 0 0 / 0.5);
    color: white;
    cursor: pointer;
    opacity: calc(1 - var(--dismiss, 0));
  }
  .big-play:hover {
    background: rgb(0 0 0 / 0.7);
  }

  /* The bars' look: flat translucent black, no blur, no gradient (the viewer's flat rule). */
  .controls {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 5;
    padding: 0 0.5rem 0.25rem;
    background: rgb(0 0 0 / 0.4);
    opacity: calc(1 - var(--dismiss, 0));
    transition: opacity 0.2s ease;
  }
  .controls.hidden {
    opacity: 0;
    pointer-events: none;
  }
  .fullscreen .controls {
    padding-bottom: max(0.25rem, env(safe-area-inset-bottom));
  }

  /* A 28 px tall target around a 4 px rail: easy to catch with a thumb. */
  .scrubber {
    position: relative;
    height: 1.75rem;
    display: flex;
    align-items: center;
    cursor: pointer;
    touch-action: none;
  }
  .rail {
    position: relative;
    width: 100%;
    height: 4px;
    border-radius: 2px;
    overflow: hidden;
    background: rgb(255 255 255 / 0.25);
    transition: height 0.15s ease;
  }
  .scrubbing .rail,
  .scrubber:hover .rail {
    height: 6px;
  }
  .buffered {
    position: absolute;
    top: 0;
    bottom: 0;
    background: rgb(255 255 255 / 0.4);
  }
  .played {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    background: var(--accent);
  }
  .thumb {
    position: absolute;
    top: 50%;
    width: 0.875rem;
    height: 0.875rem;
    border-radius: 50%;
    background: white;
    transform: translate(-50%, -50%);
    pointer-events: none;
  }
  .bubble {
    position: absolute;
    bottom: 100%;
    padding: 0.125rem 0.5rem;
    border-radius: var(--radius-sm);
    background: rgb(0 0 0 / 0.75);
    font-size: 0.8125rem;
    font-variant-numeric: tabular-nums;
    transform: translateX(-50%);
    pointer-events: none;
  }
  .scrubber:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }
  .spacer {
    flex: 1;
  }
  .control {
    width: 2.75rem;
    height: 2.75rem;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: inherit;
    cursor: pointer;
    transition: background-color 0.15s ease;
  }
  .control:hover {
    background: rgb(255 255 255 / 0.1);
  }
  .time {
    font-size: 0.8125rem;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  /* The slider is for a mouse; a phone has its volume keys. */
  .volume {
    display: none;
    width: 6rem;
    accent-color: white;
  }
  @media (hover: hover) and (pointer: fine) {
    .volume {
      display: block;
    }
  }
</style>
