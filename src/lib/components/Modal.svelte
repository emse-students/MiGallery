<script lang="ts">
  import { onMount, type Snippet, type Component } from 'svelte';
  import { m } from '#lib/paraglide/messages.js';
  import {
    Info,
    CircleCheckBig,
    CircleX,
    TriangleAlert,
    CircleQuestionMark,
    X,
    UserX,
    Camera,
  } from '@lucide/svelte';

  interface Props {
    show: boolean;
    title?: string;
    icon?: string;
    type?: 'info' | 'success' | 'error' | 'warning' | 'confirm';
    confirmText?: string;
    cancelText?: string;
    onConfirm?: () => void | Promise<void>;
    onCancel?: () => void;
    children?: Snippet;
    wide?: boolean;
    confirmDisabled?: boolean;
    /** The confirm button of a destructive action (a purge, a removal) wears the danger colour. */
    confirmDanger?: boolean;
    showCloseButton?: boolean;
    showActions?: boolean;
  }

  let {
    show = $bindable(false),
    title = '',
    icon = '',
    type = 'info',
    confirmText = m.common_ok(),
    cancelText = m.common_cancel(),
    onConfirm,
    onCancel,
    children,
    wide = false,
    confirmDisabled = false,
    confirmDanger = false,
    showCloseButton = false,
    showActions = true,
  }: Props = $props();

  let dialogElement: HTMLDialogElement;
  let isProcessing = $state(false);

  // Map string names to Lucide components
  const icons: Record<string, any> = {
    info: Info,
    'check-circle': CircleCheckBig,
    'x-circle': CircleX,
    'alert-triangle': TriangleAlert,
    'help-circle': CircleQuestionMark,
    'user-x': UserX,
    camera: Camera,
    x: X,
  };

  $effect(() => {
    if (!dialogElement) return;

    if (show && !dialogElement.open) {
      dialogElement.showModal();
    } else if (!show && dialogElement.open) {
      dialogElement.close();
    }
  });

  function handleKeydown(e: KeyboardEvent) {
    const active = document.activeElement as HTMLElement | null;

    if (e.key === 'Enter' && !isProcessing) {
      const tag = active?.tagName?.toUpperCase() || '';
      const isEditable = active?.isContentEditable;
      const ignoreEnter = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || isEditable;
      if (!ignoreEnter && typeof onConfirm === 'function') {
        e.preventDefault();
        void handleConfirm();
        return;
      }
    }

    if (e.key === 'Escape' && !isProcessing) {
      handleCancel();
    }
  }

  async function handleConfirm() {
    if (isProcessing) return;

    try {
      isProcessing = true;
      if (onConfirm) {
        await onConfirm();
      }
      show = false;
    } catch (error: unknown) {
      console.error('Error in onConfirm:', error);
    } finally {
      isProcessing = false;
    }
  }

  function handleCancel() {
    if (isProcessing) return;

    if (onCancel) {
      onCancel();
    }
    show = false;
  }

  // A click whose press started inside the modal (a text selection dragged out,
  // for instance) still reports the dialog as its target: that is the common
  // ancestor of press and release. Only a press AND a release on the backdrop close.
  let pressedOnBackdrop = false;

  function handleBackdropPointerDown(e: PointerEvent) {
    pressedOnBackdrop = e.target === dialogElement;
  }

  function handleBackdropPointerUp(e: PointerEvent) {
    if (e.target !== dialogElement) {
      pressedOnBackdrop = false;
    }
  }

  function handleBackdropClick(e: MouseEvent) {
    const fromBackdrop = pressedOnBackdrop;
    pressedOnBackdrop = false;

    if (fromBackdrop && e.target === dialogElement && !isProcessing) {
      handleCancel();
    }
  }

  const typeConfig = $derived(
    {
      info: { icon: 'info', color: 'text-blue-500' },
      success: { icon: 'check-circle', color: 'text-green-500' },
      error: { icon: 'x-circle', color: 'text-red-500' },
      warning: { icon: 'alert-triangle', color: 'text-yellow-500' },
      confirm: { icon: 'help-circle', color: 'text-blue-500' },
    }[type]
  );

  const iconName = $derived(icon || typeConfig.icon);
  const IconComponent = $derived(icons[iconName]);
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog
  bind:this={dialogElement}
  class="modal-dialog"
  onkeydown={handleKeydown}
  onpointerdown={handleBackdropPointerDown}
  onpointerup={handleBackdropPointerUp}
  onclick={handleBackdropClick}
>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="modal-content {wide ? 'modal-content-wide' : ''}"
    role="group"
    tabindex="-1"
    onclick={(e) => e.stopPropagation()}
    onkeydown={(e) => e.stopPropagation()}
  >
    {#if title || IconComponent}
      <div class="modal-header">
        <h2 class="modal-title">
          {#if IconComponent}
            <IconComponent size={24} class={typeConfig.color} />
          {/if}
          {title}
        </h2>
        {#if showCloseButton}
          <button class="close-btn" onclick={handleCancel} aria-label={m.common_close()}>
            <X size={20} />
          </button>
        {/if}
      </div>
    {/if}

    <div class="modal-body">
      {#if children}
        {@render children()}
      {/if}
    </div>

    {#if showActions}
      <div class="modal-actions">
        {#if type === 'confirm'}
          <button type="button" onclick={handleCancel} disabled={isProcessing} class="btn">
            {cancelText}
          </button>
          <button
            type="button"
            onclick={handleConfirm}
            disabled={isProcessing || confirmDisabled}
            class={confirmDanger ? 'btn danger solid' : 'btn primary'}
          >
            {isProcessing ? m.common_processing() : confirmText}
          </button>
        {:else}
          <button
            type="button"
            onclick={handleConfirm}
            disabled={isProcessing || confirmDisabled}
            class={confirmDanger ? 'btn danger solid' : 'btn primary'}
          >
            {isProcessing ? m.common_processing() : confirmText}
          </button>
        {/if}
      </div>
    {/if}
  </div>
</dialog>

<style>
  .modal-dialog {
    border: none;
    border-radius: 0.75rem;
    padding: 0;
    background: transparent;
    max-width: 90vw;
    max-height: 90vh;
    /* The VISIBLE viewport on a phone: 90vh counts the hidden address bar, which pushed the
       actions below the screen while the body scrolled under them. */
    max-height: 90dvh;
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    margin: 0;
    z-index: 10050;
  }

  /* The page behind is dimmed AND blurred, so nothing behind the dialog competes with it. */
  .modal-dialog::backdrop {
    background: rgba(0, 0, 0, 0.55);
    -webkit-backdrop-filter: blur(8px);
    backdrop-filter: blur(8px);
  }

  .modal-content {
    /* Opaque: a dialog floats over content, and without a blur a translucent
       panel lets that content show through its text. */
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: 0.9rem;
    padding: 1.5rem;
    min-width: 400px;
    max-width: 600px;
    box-shadow: var(--shadow-lg);
    transition:
      background-color 0.3s ease,
      border-color 0.3s ease,
      transform 0.2s ease;
    display: flex;
    flex-direction: column;
    max-height: 90vh;
    /* The VISIBLE viewport on a phone: 90vh counts the hidden address bar, which pushed the
       actions below the screen while the body scrolled under them. */
    max-height: 90dvh;
  }

  /* No per-theme override: one used to set a 78%-opaque background in the dark theme, which let
     the album show through "Modifier l'album" - exactly what the comment above rules out. */

  .modal-content {
    animation: modal-in 0.18s ease-out;
  }
  @keyframes modal-in {
    from {
      opacity: 0;
      transform: scale(0.97);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .modal-content {
      animation: none;
    }
  }

  .modal-content-wide {
    min-width: 600px;
    max-width: 800px;
  }

  .modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 1rem;
    flex-shrink: 0;
  }

  .modal-title {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    font-size: 1.25rem;
    font-weight: 600;
    margin: 0;
    color: var(--text-primary);
  }

  .close-btn {
    background: transparent;
    border: none;
    color: var(--text-secondary);
    cursor: pointer;
    padding: 0.25rem;
    border-radius: 6px;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: all 0.2s;
  }

  .close-btn:hover {
    background: var(--bg-tertiary);
    color: var(--text-primary);
  }

  /* The scroll area reaches the dialog's edge (negative margin, same padding back), so its
     scrollbar runs along the border instead of over the fields and dropdowns inside. */
  .modal-body {
    margin: 0 -1.5rem 1.5rem;
    padding: 0.25rem 1.5rem;
    color: var(--text-secondary);
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-gutter: stable;
    flex: 1;
    min-height: 0;
  }

  .modal-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.75rem;
    flex-shrink: 0;
  }

  /* A full touch target for the dialog's answers (the global .btn is 30px tall). */
  .modal-actions .btn {
    min-height: 2.75rem;
  }

  @media (max-width: 640px) {
    .modal-content,
    .modal-content-wide {
      min-width: auto;
      width: 90vw;
    }
  }
</style>
