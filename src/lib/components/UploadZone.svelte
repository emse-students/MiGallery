<script lang="ts">
  import {
    CircleCheckBig,
    CircleX,
    CircleAlert,
    Check,
    X,
    TriangleAlert,
    RefreshCw,
    Upload,
    WifiOff,
    Clock,
  } from '@lucide/svelte';
  import Spinner from './Spinner.svelte';
  import { portal } from '#lib/portal.ts';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import { formatFileSize } from '#lib/viewer-info.ts';

  interface FileResult {
    file: File;
    isDuplicate: boolean;
    assetId?: string;
    error?: string;
  }

  interface Props {
    onUpload: (
      files: File[],
      onProgress?: (current: number, total: number) => void,
      onFileResult?: (result: FileResult) => void,
      onFileStart?: (file: File) => void
    ) => Promise<Array<{ file: File; isDuplicate: boolean; assetId?: string }>>;
    accept?: string;
    multiple?: boolean;
    disabled?: boolean;
    /**
     * `zone` renders the classic clickable drop box in the page flow. `page` renders NOTHING
     * while idle (an album's first screen is photos, audit #2 / decision D2): the host opens the
     * file picker through `openPicker()`, a drop overlay covers the window only while files are
     * dragged over it on a pointer device, and the progress panel appears once files are queued.
     */
    variant?: 'zone' | 'page';
  }

  interface UploadFileStatus {
    file: File;
    status: 'pending' | 'uploading' | 'success' | 'error' | 'duplicate';
    error?: string;
    progress: number;
  }

  let {
    onUpload,
    accept = 'image/*,video/*',
    multiple = true,
    disabled = false,
    variant = 'zone',
  }: Props = $props();

  let isDragging = $state(false);
  let isUploading = $state(false);
  let fileStatuses = $state<UploadFileStatus[]>([]);
  let fileInputRef = $state<HTMLInputElement | null>(null);
  let globalProgress = $state(0); // Global upload percentage
  let uploadedCount = $state(0);
  let duplicateCountPersist = $state(0); // Total duplicates (persistent)
  let errorCountPersist = $state(0); // Total errors (persistent)
  let isOffline = $state(false);

  $effect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    isOffline = navigator.onLine === false;
    const onOnline = () => (isOffline = false);
    const onOffline = () => (isOffline = true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  });

  function handleDragOver(e: DragEvent) {
    try {
      e.preventDefault();
      e.stopPropagation();
      if (!disabled) {
        isDragging = true;
      }
    } catch (err: unknown) {
      console.error('Error in handleDragOver:', err);
    }
  }

  function handleDragLeave(e: DragEvent) {
    try {
      e.preventDefault();
      e.stopPropagation();
      isDragging = false;
    } catch (err: unknown) {
      console.error('Error in handleDragLeave:', err);
    }
  }

  /**
   * The media files carried by a drop, folders walked recursively. The entries are taken from
   * `items` synchronously - the list is emptied once the event handler returns - then awaited.
   */
  async function collectDroppedFiles(dataTransfer: DataTransfer | null): Promise<File[]> {
    const items = dataTransfer?.items;
    if (!items) return [];
    const files: File[] = [];
    const promises: Promise<void>[] = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].kind !== 'file') continue;
      const entry = items[i].webkitGetAsEntry();
      if (entry) promises.push(processEntry(entry as unknown as FileSystemEntry, files));
    }
    await Promise.all(promises);
    return files;
  }

  async function handleDrop(e: DragEvent) {
    try {
      e.preventDefault();
      e.stopPropagation();
      const pending = collectDroppedFiles(e.dataTransfer);
      isDragging = false;
      if (disabled) return;
      enqueue(await pending);
    } catch (err: unknown) {
      console.error('Error in handleDrop:', err);
      isDragging = false;
    }
  }

  /** True when a drag carries files (text or an image dragged from the page does not). */
  function isFileDrag(e: DragEvent): boolean {
    return Array.from(e.dataTransfer?.types ?? []).includes('Files');
  }

  // `page` variant: the whole window is the drop target, on a pointer device only - a touch
  // screen never drags files in, so it never arms the overlay. `dragenter` / `dragleave` fire
  // for every child crossed, hence a depth counter rather than a boolean.
  $effect(() => {
    if (variant !== 'page' || disabled) return;
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
      console.debug('[UploadZone] no fine pointer: the window drop overlay is not armed');
      return;
    }
    let depth = 0;
    const onEnter = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      depth++;
      isDragging = true;
    };
    const onOver = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onLeave = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) isDragging = false;
    };
    const onDrop = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      depth = 0;
      console.debug('[UploadZone] files dropped on the window');
      void handleDrop(e);
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
    };
  });

  interface FileSystemEntry {
    isFile: boolean;
    isDirectory: boolean;
    file: (callback: (file: File) => void) => void;
    createReader: () => FileSystemDirectoryReader;
  }

  interface FileSystemDirectoryReader {
    readEntries: (callback: (entries: FileSystemEntry[]) => void) => void;
  }

  async function processEntry(entry: FileSystemEntry, files: File[]): Promise<void> {
    if (entry.isFile) {
      return new Promise((resolve) => {
        entry.file((file: File) => {
          if (file.type.startsWith('image/') || file.type.startsWith('video/')) {
            files.push(file);
          }
          resolve();
        });
      });
    } else if (entry.isDirectory) {
      const dirReader = entry.createReader();
      return new Promise((resolve) => {
        dirReader.readEntries(async (entries: FileSystemEntry[]) => {
          for (const entry of entries) {
            await processEntry(entry, files);
          }
          resolve();
        });
      });
    }
  }

  function handleFileSelect(e: Event) {
    const input = e.target as HTMLInputElement;
    const files = Array.from(input.files || []);

    enqueue(files);

    input.value = '';
  }

  function fileKey(f: File): string {
    return `${f.name}-${f.size}-${f.lastModified}`;
  }

  // Files awaiting a batch. Appended to while an upload is already running so a
  // drop/selection made mid-upload is enqueued instead of dropped. Not reactive:
  // the UI reads fileStatuses; this is only the drain queue.
  let pendingFiles: File[] = [];

  function enqueue(incoming: File[]) {
    if (disabled || incoming.length === 0) return;

    // Skip files already tracked: avoids duplicate #each keys and re-uploads
    // of items still shown from the current batch.
    const known = new Set(fileStatuses.map((s) => fileKey(s.file)));
    const fresh = incoming.filter((f) => !known.has(fileKey(f)));
    if (fresh.length === 0) return;

    fileStatuses = [
      ...fileStatuses,
      ...fresh.map((file) => ({ file, status: 'pending' as const, progress: 0 })),
    ];
    pendingFiles.push(...fresh);

    if (!isUploading) {
      drainQueue();
    }
  }

  async function drainQueue() {
    isUploading = true;
    try {
      // Files enqueued during a batch are picked up on the next iteration.
      while (pendingFiles.length > 0) {
        const batch = pendingFiles;
        pendingFiles = [];
        await runBatch(batch);
      }
    } finally {
      isUploading = false;
      globalProgress = 0;

      setTimeout(() => {
        const hasErrors = fileStatuses.some((s) => s.status === 'error');
        if (!hasErrors) {
          fileStatuses = [];
        }
      }, 3000);
    }
  }

  async function runBatch(files: File[]) {
    try {
      const onProgressCallback = (current: number, total: number) => {
        globalProgress = Math.round((current / total) * 100);
      };

      const onFileStartCallback = (file: File) => {
        const idx = fileStatuses.findIndex((s) => s.file === file);
        if (idx >= 0) {
          fileStatuses[idx].status = 'uploading';
          fileStatuses = [...fileStatuses];
        }
      };

      const onFileResultCallback = (result: FileResult) => {
        const statusIndex = fileStatuses.findIndex((s) => s.file === result.file);
        if (statusIndex >= 0) {
          if (result.error) {
            // A per-file failure reported by handleAlbumUpload: this file's own
            // retries were exhausted, but the batch kept going for the rest.
            // Left visible (no auto-clear) so "Retry failed" still finds it.
            fileStatuses[statusIndex].status = 'error';
            fileStatuses[statusIndex].error = result.error;
            errorCountPersist = errorCountPersist + 1;
          } else if (result.isDuplicate) {
            fileStatuses[statusIndex].status = 'duplicate';
            fileStatuses[statusIndex].error = m.uz_duplicate();
            duplicateCountPersist = duplicateCountPersist + 1;
            setTimeout(() => {
              fileStatuses = fileStatuses.filter((s) => s.file !== result.file);
            }, 3000);
          } else {
            fileStatuses[statusIndex].status = 'success';
            fileStatuses[statusIndex].progress = 100;
            uploadedCount = uploadedCount + 1;
            setTimeout(() => {
              fileStatuses = fileStatuses.filter((s) => s.file !== result.file);
            }, 1000);
          }
          fileStatuses = [...fileStatuses];
        }
      };

      const results = await onUpload(
        files,
        onProgressCallback,
        onFileResultCallback,
        onFileStartCallback
      );

      const uploadResults = Array.isArray(results) ? results : [];

      // Fallback for onUpload implementations that return results without
      // firing onFileResult per file. Skip files the callback already
      // finalized, otherwise duplicates get counted twice.
      for (const result of uploadResults) {
        if (result.isDuplicate) {
          const statusIndex = fileStatuses.findIndex((s) => s.file === result.file);
          if (
            statusIndex >= 0 &&
            fileStatuses[statusIndex].status !== 'duplicate' &&
            fileStatuses[statusIndex].status !== 'success'
          ) {
            fileStatuses[statusIndex].status = 'duplicate';
            fileStatuses[statusIndex].error = m.uz_duplicate();
            duplicateCountPersist = duplicateCountPersist + 1;

            setTimeout(() => {
              fileStatuses = fileStatuses.filter((s) => s.file !== result.file);
            }, 3000);
          }
        }
      }
    } catch (e: unknown) {
      console.error('Upload error:', e);
      // Only fail files from THIS batch; queued-but-unstarted files stay pending.
      const batch = new Set(files.map(fileKey));
      for (let i = 0; i < fileStatuses.length; i++) {
        if (
          batch.has(fileKey(fileStatuses[i].file)) &&
          (fileStatuses[i].status === 'uploading' || fileStatuses[i].status === 'pending')
        ) {
          fileStatuses[i].status = 'error';
          fileStatuses[i].error = (e as Error).message;
          errorCountPersist = errorCountPersist + 1;
        }
      }
    }
  }

  function retryUpload(failedFiles: File[]) {
    if (isUploading || failedFiles.length === 0) return;
    fileStatuses = fileStatuses.map((s) =>
      failedFiles.includes(s.file) ? { ...s, status: 'pending' as const, error: undefined } : s
    );
    pendingFiles.push(...failedFiles);
    drainQueue();
  }

  function clearStatuses() {
    fileStatuses = [];
  }

  function openFileSelector() {
    if (!disabled) {
      fileInputRef?.click();
    }
  }

  /** Opens the system file picker; the album page's "+" action calls it (decision D2). */
  export function openPicker() {
    console.debug('[UploadZone] file picker opened by the host');
    openFileSelector();
  }

  const successCount = $derived(uploadedCount);
  const failedFiles = $derived(fileStatuses.filter((s) => s.status === 'error').map((s) => s.file));
  const pendingCount = $derived(fileStatuses.filter((s) => s.status === 'pending').length);
</script>

{#snippet summaryPanel()}
  <div class="upload-summary">
    {#if isUploading}
      {#if isOffline}
        <div class="summary-item offline">
          <WifiOff size={24} />
          <span>{m.uz_connection_lost()}</span>
        </div>
      {:else}
        <div class="summary-item uploading">
          <Spinner size={24} />
          <span>{m.uz_uploading()}</span>
        </div>
      {/if}
      <div class="progress-bar global">
        <div class="progress-fill" style="width: {globalProgress}%"></div>
      </div>
      <p class="progress-text">{globalProgress}%</p>
      {#if pendingCount > 0}
        <div class="summary-item pending">
          <Clock size={20} />
          <span>{m.uz_pending_count({ count: pendingCount })}</span>
        </div>
      {/if}
    {/if}
    {#if successCount > 0}
      <div class="summary-item success">
        <CircleCheckBig size={24} />
        <span>{m.uz_uploaded_count({ count: successCount })}</span>
      </div>
    {/if}
    {#if errorCountPersist > 0}
      <div class="summary-item error">
        <CircleX size={24} />
        <span>{m.uz_error_count({ count: errorCountPersist })}</span>
      </div>
    {/if}
    {#if duplicateCountPersist > 0}
      <div class="summary-item duplicate">
        <CircleAlert size={24} />
        <span>{m.uz_duplicate_count({ count: duplicateCountPersist })}</span>
      </div>
    {/if}

    <div class="file-list">
      {#each fileStatuses as item (item.file.name + '-' + item.file.size + '-' + item.file.lastModified)}
        <div class="file-item {item.status}">
          <div class="file-header">
            <div class="file-info">
              <span class="file-name">{item.file.name}</span>
              <span class="file-size">({formatFileSize(item.file.size, getLocale())})</span>
            </div>
            <div class="file-status">
              {#if item.status === 'success'}
                <Check size={16} />
              {:else if item.status === 'error'}
                <X size={16} />
              {:else if item.status === 'duplicate'}
                <TriangleAlert size={16} />
              {:else if item.status === 'uploading'}
                <Spinner size={16} />
              {:else if item.status === 'pending'}
                <Clock size={16} />
              {/if}
            </div>
          </div>
          {#if item.error}
            <p class="error-message">{item.error}</p>
          {/if}
        </div>
      {/each}
    </div>

    {#if errorCountPersist > 0}
      <button
        type="button"
        class="btn primary"
        disabled={isUploading}
        onclick={(e) => {
          e.stopPropagation();
          retryUpload(failedFiles);
        }}
      >
        <RefreshCw size={16} />
        {m.uz_retry_failed()}
      </button>
    {/if}

    {#if !isUploading}
      <button
        type="button"
        class="btn"
        onclick={(e) => {
          e.stopPropagation();
          clearStatuses();
        }}
      >
        {m.common_close()}
      </button>
    {/if}
  </div>
{/snippet}

{#if variant === 'page'}
  <input
    bind:this={fileInputRef}
    type="file"
    {accept}
    {multiple}
    onchange={handleFileSelect}
    style="display: none;"
    webkitdirectory={false}
  />

  {#if isDragging}
    <div class="drop-overlay" aria-hidden="true" use:portal>
      <div class="drop-card">
        <div class="drop-label">
          <Upload size={28} />
          <p>{m.uz_drop_active()}</p>
        </div>
      </div>
    </div>
  {/if}

  {#if fileStatuses.length > 0}
    <div class="upload-panel">
      {@render summaryPanel()}
    </div>
  {/if}
{:else}
  <div
    class="upload-zone {isDragging ? 'dragging' : ''} {isUploading ? 'uploading' : ''} {disabled
      ? 'disabled'
      : ''}"
    ondragover={handleDragOver}
    ondragleave={handleDragLeave}
    ondrop={handleDrop}
    role="button"
    tabindex={disabled ? -1 : 0}
    onclick={openFileSelector}
    onkeydown={(e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openFileSelector();
      }
    }}
  >
    <input
      bind:this={fileInputRef}
      type="file"
      {accept}
      {multiple}
      onchange={handleFileSelect}
      style="display: none;"
      webkitdirectory={false}
    />

    <div class="upload-content">
      {#if fileStatuses.length > 0}
        {@render summaryPanel()}
      {:else}
        <div class="upload-icon">
          <Upload size={48} />
        </div>
        <p class="upload-text">
          {#if isDragging}
            {m.uz_drop_active()}
          {:else}
            {m.uz_drop_idle()}
          {/if}
        </p>
        <p class="upload-subtext">{m.uz_or_click()}</p>
        <p class="upload-hint">{m.uz_accepted()}</p>
      {/if}
    </div>
  </div>
{/if}

<style>
  /* `page` variant: the full-window drop target, shown only while files are dragged over it.
     Translucent over a blurred page, like the dialogs (`Modal.svelte`): the album stays visible
     behind it, so the drop reads as "into this page" rather than a screen swap. */
  .drop-overlay {
    position: fixed;
    inset: 0;
    z-index: 2000;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1.5rem;
    background: color-mix(in srgb, var(--bg-primary) 45%, transparent);
    -webkit-backdrop-filter: blur(12px) saturate(1.2);
    backdrop-filter: blur(12px) saturate(1.2);
    pointer-events: none;
    animation: drop-fade 0.18s ease-out;
  }

  .drop-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 100%;
    height: 100%;
    justify-content: center;
    border: 2px dashed color-mix(in srgb, var(--accent) 70%, transparent);
    border-radius: var(--radius-lg);
    background: color-mix(in srgb, var(--accent) 8%, transparent);
    color: var(--accent);
    font-size: 1.125rem;
    font-weight: 600;
    animation: drop-in 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);
  }

  /* The label sits on an opaque pill: over a blurred photo grid, bare text has no contrast. */
  .drop-label {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
    padding: 1.25rem 1.75rem;
    border-radius: var(--radius-lg);
    background: var(--bg-elevated);
    border: 1px solid var(--border);
  }

  .drop-label :global(svg) {
    animation: drop-float 1.6s ease-in-out 0.22s infinite;
  }

  .drop-label p {
    margin: 0;
    color: var(--text-primary);
  }

  @keyframes drop-fade {
    from {
      opacity: 0;
    }
  }

  @keyframes drop-in {
    from {
      opacity: 0;
      transform: scale(0.97);
    }
  }

  @keyframes drop-float {
    50% {
      transform: translateY(-6px);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .drop-overlay,
    .drop-card,
    .drop-label :global(svg) {
      animation: none;
    }
  }

  /* `page` variant: the progress panel, in the flow only once files are queued. */
  .upload-panel {
    margin-bottom: 1.5rem;
    padding: 1rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-elevated);
    color: var(--text-primary);
  }

  .upload-zone {
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    padding: 2.25rem 1.5rem;
    text-align: center;
    cursor: pointer;
    transition: all 0.22s ease;
    background: var(--bg-secondary);
    min-height: 180px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--text-primary);
  }

  .upload-zone:hover:not(.disabled):not(.uploading) {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 6%, var(--bg-elevated));
  }

  .upload-zone.dragging {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, var(--bg-elevated));
    transform: scale(1.02);
  }

  .upload-zone.uploading {
    /* Still interactive: dropping/clicking mid-upload enqueues more files. */
    cursor: copy;
    border-color: var(--success);
    background: color-mix(in srgb, var(--success) 6%, var(--bg-secondary));
  }

  .upload-zone.disabled {
    cursor: not-allowed;
    opacity: 0.5;
    border-color: var(--border);
  }

  .upload-content {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.75rem;
    width: 100%;
  }

  .upload-icon {
    color: var(--text-secondary);
    transition: color 0.3s ease;
  }

  .upload-zone:hover:not(.disabled):not(.uploading) .upload-icon {
    color: var(--accent);
    opacity: 0.8;
  }

  .upload-zone.dragging .upload-icon {
    color: var(--accent);
    opacity: 1;
  }

  .upload-text {
    font-size: 1.125rem;
    font-weight: 500;
    color: var(--text-primary);
    margin: 0;
  }

  .upload-subtext {
    font-size: 0.9375rem;
    color: var(--text-secondary);
    margin: 0;
  }

  .upload-hint {
    font-size: 0.875rem;
    color: var(--text-muted);
    margin: 0;
  }

  .upload-summary {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 1rem;
    align-items: center;
  }

  .summary-item {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.75rem 1rem;
    border-radius: var(--radius-xs);
    font-weight: 500;
  }

  .summary-item.success {
    background: color-mix(in srgb, var(--success) 10%, transparent);
    color: var(--success);
  }

  .summary-item.error {
    background: color-mix(in srgb, var(--error) 10%, transparent);
    color: var(--error);
  }

  .summary-item.duplicate {
    background: color-mix(in srgb, var(--warning) 10%, transparent);
    color: var(--warning);
  }

  .summary-item.offline {
    background: color-mix(in srgb, var(--warning) 12%, transparent);
    color: var(--warning);
  }

  .summary-item.pending {
    background: color-mix(in srgb, var(--accent) 8%, transparent);
    color: var(--text-secondary);
  }

  .file-list {
    width: 100%;
    max-height: 400px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .file-item {
    padding: 1rem;
    border-radius: var(--radius-xs);
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
  }

  .file-item.success {
    border-color: color-mix(in srgb, var(--success) 30%, transparent);
    background: color-mix(in srgb, var(--success) 5%, transparent);
  }

  .file-item.error {
    border-color: color-mix(in srgb, var(--error) 30%, transparent);
    background: color-mix(in srgb, var(--error) 5%, transparent);
  }

  .file-item.duplicate {
    border-color: color-mix(in srgb, var(--warning) 30%, transparent);
    background: color-mix(in srgb, var(--warning) 5%, transparent);
  }

  .file-item.uploading {
    border-color: color-mix(in srgb, var(--accent) 40%, transparent);
    background: color-mix(in srgb, var(--accent) 6%, transparent);
  }

  .file-item.pending {
    opacity: 0.6;
  }

  .file-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 0.5rem;
  }

  .file-info {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.25rem;
  }

  .file-name {
    font-weight: 500;
    color: var(--text-primary);
    word-break: break-all;
  }

  .file-size {
    font-size: 0.875rem;
    color: var(--text-secondary);
  }

  .file-status {
    display: flex;
    align-items: center;
  }

  .progress-bar {
    width: 100%;
    height: 6px;
    background: var(--bg-quaternary);
    border-radius: 3px;
    overflow: hidden;
    margin-bottom: 0.5rem;
  }

  .progress-fill {
    height: 100%;
    background: var(--accent);
    transition: width 0.3s ease;
  }

  .progress-text {
    font-size: 0.75rem;
    color: var(--text-secondary);
    margin: 0;
  }

  .error-message {
    font-size: 0.875rem;
    color: var(--error);
    margin: 0;
  }
</style>
