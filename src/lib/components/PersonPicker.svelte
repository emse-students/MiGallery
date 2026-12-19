<script lang="ts">
  /**
   * THE ONE WAY TO PICK A PERSON: a field you type into, a list of at most eight matches under it
   * (from two characters), each with an avatar, the name and a grey line "promo · formation ·
   * campus". Replaces the album editors' chip search and the sharing card's profile picker, and the
   * per-association `<select>` of every account the admin page used to render.
   *
   * - `mode="single"`: picking calls `onPick(person)`; the field keeps the name (the parent may bind
   *   `query`) and typing again calls `onType` so the parent drops the previous pick.
   * - `mode="multi"`: picking adds to `selectedIds` through `onChange`, the field clears, and the
   *   chosen people show as removable chips.
   * - Source: pass `users` (a roster the page already loaded, searched in memory) OR nothing, and the
   *   picker asks `/api/admin/users/search` (debounced, stale answers dropped). `notInAssociation`
   *   hides an association's members server-side.
   *
   * Keyboard is the WAI-ARIA combobox pattern: the input is the `combobox`, the list a `listbox`,
   * arrows move the active option (`aria-activedescendant`, focus stays in the input), Enter picks,
   * Escape and Tab close. A press on the list does not blur the input, so picking never races a close.
   *
   * The list is portalled to `<body>` with fixed coordinates (a card that clips its children would
   * cut it, see `placePopover`); inside a native `<dialog>` the top layer hides anything moved to
   * `<body>`, so a picker in a dialog passes `portalled={false}` and the list sits under the field.
   */
  import { tick, onDestroy } from 'svelte';
  import { SvelteMap, SvelteURLSearchParams } from 'svelte/reactivity';
  import { Search, X } from '@lucide/svelte';
  import Avatar from './Avatar.svelte';
  import Spinner from './Spinner.svelte';
  import { portal } from '#lib/portal.ts';
  import { placePopover } from '#lib/popover-position.ts';
  import { nextMenuIndex } from '#lib/overflow-menu.ts';
  import {
    PERSON_SEARCH_LIMIT,
    PERSON_SEARCH_MIN,
    isSearchable,
    personLabel,
    personMeta,
    searchPeopleLocal,
    type PersonOption,
  } from '#lib/person-search.ts';
  import { m } from '#lib/paraglide/messages.js';

  interface Props {
    mode: 'single' | 'multi';
    placeholder: string;
    /** Visible label above the field (optional: the placeholder is always the accessible name). */
    label?: string;
    inputId?: string;
    /** A roster the page already holds; omit it to search on the server. */
    users?: PersonOption[];
    /** Server source: hide the members of this association. */
    notInAssociation?: string | null;
    /** Server source: the search route (the platform admin's and managers' one by default). */
    endpoint?: string;
    /** People that never show in the list (already chosen, already members). */
    exclude?: string[];
    /** Multi: the chosen ids and the change handler. */
    selectedIds?: string[];
    onChange?: (ids: string[]) => void;
    /** Single: the pick handler. */
    onPick?: (person: PersonOption) => void;
    /** Single: the field's text, bindable so a parent can show or clear the picked name. */
    query?: string;
    /** Typing; a single-mode parent drops any previously picked person here. */
    onType?: () => void;
    onOpen?: () => void;
    disabled?: boolean;
    /** The roster is still loading: the list shows a spinner. */
    loading?: boolean;
    /** Options are shown but cannot be picked (a change is being saved). */
    optionsDisabled?: boolean;
    portalled?: boolean;
  }

  let {
    mode,
    placeholder,
    label,
    inputId,
    users,
    notInAssociation = null,
    endpoint = '/api/admin/users/search',
    exclude = [],
    selectedIds = [],
    onChange,
    onPick,
    query = $bindable(''),
    onType,
    onOpen,
    disabled = false,
    loading = false,
    optionsDisabled = false,
    portalled = true,
  }: Props = $props();

  /** The list's own cap; below it the viewport decides (`placePopover`). */
  const LIST_MAX_HEIGHT = 320;
  /** Typing pause before a server search: one request per burst, not per key. */
  const DEBOUNCE_MS = 200;
  const uid = Math.random().toString(36).slice(2, 10);
  const fieldId = $derived(inputId ?? `person-picker-${uid}`);
  const listId = $derived(`${fieldId}-list`);

  let open = $state(false);
  let active = $state(-1);
  let inputElement = $state<HTMLInputElement | null>(null);
  let listElement = $state<HTMLDivElement | null>(null);
  let box = $state({ top: 0, left: 0, width: 0, maxHeight: LIST_MAX_HEIGHT });
  let remote = $state<PersonOption[]>([]);
  let searching = $state(false);
  let failed = $state(false);
  /** People seen so far (roster, server answers, picks): the chips of a server-fed picker. */
  const known = new SvelteMap<string, PersonOption>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  /** The query of the answer in `remote`: an answer for older text is never shown. */
  let answered = $state('');

  const hidden = $derived([...exclude, ...(mode === 'multi' ? selectedIds : [])]);
  const options = $derived<PersonOption[]>(
    users
      ? searchPeopleLocal(users, query, hidden)
      : answered === query.trim()
        ? remote.filter((p) => !hidden.includes(p.id_user)).slice(0, PERSON_SEARCH_LIMIT)
        : []
  );
  const searchable = $derived(isSearchable(query));
  const waiting = $derived(
    loading || (!users && searchable && (searching || answered !== query.trim()) && !failed)
  );
  const shown = $derived(open && (query.trim().length > 0 || loading));
  const chips = $derived(
    mode === 'multi'
      ? selectedIds.map(
          (id) => known.get(id) ?? users?.find((u) => u.id_user === id) ?? { id_user: id, name: id }
        )
      : []
  );

  $effect(() => {
    for (const u of users ?? []) known.set(u.id_user, u);
  });

  /** `portal`, switched off for a picker inside a native dialog. */
  function maybePortal(node: HTMLElement, on: boolean) {
    return on ? portal(node) : undefined;
  }

  /** Ask the server for `text` after the typing pause; an older request is cancelled. */
  function schedule(text: string) {
    clearTimeout(timer);
    controller?.abort();
    failed = false;
    if (users || !isSearchable(text)) {
      searching = false;
      remote = [];
      answered = '';
      return;
    }
    searching = true;
    timer = setTimeout(() => void fetchRemote(text.trim()), DEBOUNCE_MS);
  }

  async function fetchRemote(text: string) {
    controller = new AbortController();
    const params = new SvelteURLSearchParams({ q: text, limit: String(PERSON_SEARCH_LIMIT) });
    if (hidden.length > 0) params.set('exclude', hidden.join(','));
    if (notInAssociation) params.set('notInAssociation', notInAssociation);
    console.debug('[person-picker] searching', { length: text.length });
    try {
      const res = await fetch(`${endpoint}?${params}`, { signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { users?: PersonOption[] };
      remote = body.users ?? [];
      for (const u of remote) known.set(u.id_user, u);
      answered = text;
      searching = false;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      console.warn('[person-picker] search failed', (e as Error).message);
      failed = true;
      searching = false;
      remote = [];
    }
  }

  function place() {
    if (!portalled || !inputElement) return;
    const rect = inputElement.getBoundingClientRect();
    const natural = Math.min(LIST_MAX_HEIGHT, listElement?.scrollHeight ?? LIST_MAX_HEIGHT);
    const p = placePopover(rect, natural, window.innerHeight);
    box = {
      top: p.top,
      left: rect.left,
      width: rect.width,
      maxHeight: Math.min(LIST_MAX_HEIGHT, p.maxHeight),
    };
  }

  async function show() {
    open = true;
    onOpen?.();
    place();
    await tick();
    place();
  }

  function close() {
    open = false;
    active = -1;
  }

  function pick(person: PersonOption) {
    if (optionsDisabled) return;
    console.debug(`[person-picker] picked ${person.id_user}`);
    known.set(person.id_user, person);
    if (mode === 'multi') {
      if (!selectedIds.includes(person.id_user)) onChange?.([...selectedIds, person.id_user]);
      query = '';
      schedule('');
    } else {
      query = personLabel(person);
      onPick?.(person);
    }
    close();
  }

  function removeChip(id: string) {
    console.debug(`[person-picker] removed ${id}`);
    onChange?.(selectedIds.filter((x) => x !== id));
  }

  async function moveActive(delta: 1 | -1) {
    if (options.length === 0) return;
    if (!shown) await show();
    active = nextMenuIndex(
      active < 0 && delta === -1 ? options.length : active,
      delta,
      options.map(() => optionsDisabled)
    );
    await tick();
    listElement?.querySelector(`#${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      void moveActive(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter' && shown && active >= 0 && options[active]) {
      // Picking is not a form submission (a wizard's form would go to its next step).
      e.preventDefault();
      pick(options[active]);
    } else if (e.key === 'Escape' && shown) {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') {
      close();
    }
  }

  // A fixed list follows the field when the page scrolls or resizes and re-measures when the
  // options change. Its own scroll is ignored.
  $effect(() => {
    if (!shown || !portalled) return;
    void options.length;
    void tick().then(place);
    const onScroll = (e: Event) => {
      if (listElement && e.target instanceof Node && listElement.contains(e.target)) return;
      place();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', place);
    };
  });

  onDestroy(() => {
    clearTimeout(timer);
    controller?.abort();
  });
</script>

<div class="person-picker">
  {#if label}<label for={fieldId} class="picker-label">{label}</label>{/if}
  <div class="field">
    <Search size={16} aria-hidden="true" />
    <input
      bind:this={inputElement}
      bind:value={query}
      id={fieldId}
      type="text"
      role="combobox"
      aria-autocomplete="list"
      aria-expanded={shown}
      aria-controls={shown ? listId : undefined}
      aria-activedescendant={shown && active >= 0 ? `${listId}-${active}` : undefined}
      autocomplete="off"
      {placeholder}
      aria-label={label ?? placeholder}
      {disabled}
      oninput={() => {
        active = -1;
        onType?.();
        schedule(query);
        void show();
      }}
      onfocus={() => void show()}
      onblur={close}
      onkeydown={handleKeydown}
    />
  </div>

  {#if shown}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      use:maybePortal={portalled}
      bind:this={listElement}
      id={listId}
      class="person-list"
      class:inline={!portalled}
      role="listbox"
      tabindex="-1"
      aria-label={label ?? placeholder}
      style={portalled
        ? `top: ${box.top}px; left: ${box.left}px; width: ${box.width}px; max-height: ${box.maxHeight}px;`
        : `max-height: ${LIST_MAX_HEIGHT}px;`}
      onmousedown={(e) => e.preventDefault()}
    >
      {#if waiting}
        <div class="list-note"><Spinner size={16} /> {m.common_loading()}</div>
      {:else if !searchable}
        <div class="list-note">{m.person_picker_hint({ min: PERSON_SEARCH_MIN })}</div>
      {:else if failed}
        <div class="list-note">{m.person_picker_error()}</div>
      {:else if options.length === 0}
        <div class="list-note">{m.person_picker_none()}</div>
      {:else}
        {#each options as person, i (person.id_user)}
          <button
            type="button"
            id="{listId}-{i}"
            role="option"
            aria-selected={i === active}
            tabindex="-1"
            class="person-option"
            class:active={i === active}
            disabled={optionsDisabled}
            onclick={() => pick(person)}
            onpointermove={() => (active = i)}
          >
            <Avatar
              userId={person.id_user}
              firstName={person.first_name}
              lastName={person.last_name}
              name={person.name}
              size={32}
            />
            <span class="option-text">
              <span class="option-name">{personLabel(person)}</span>
              {#if personMeta(person)}<span class="option-meta">{personMeta(person)}</span>{/if}
            </span>
          </button>
        {/each}
      {/if}
    </div>
  {/if}

  {#if chips.length > 0}
    <div class="chip-row">
      {#each chips as person (person.id_user)}
        <button
          type="button"
          class="person-chip"
          aria-label={m.person_picker_remove({ name: personLabel(person) })}
          onclick={() => removeChip(person.id_user)}
          {disabled}
        >
          <span>{personLabel(person)}</span>
          <X size={14} aria-hidden="true" />
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .person-picker {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
    min-width: 0;
  }
  .picker-label {
    color: var(--text-primary);
    font-weight: 600;
    font-size: var(--text-sm, 0.875rem);
  }
  .field {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0 0.75rem;
    min-height: 2.75rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    color: var(--text-secondary);
  }
  .field:focus-within {
    border-color: var(--accent);
  }
  /* The bare input inside the framed field; global input styles of the host page are overridden. */
  .field input {
    flex: 1;
    min-width: 0;
    padding: 0.65rem 0;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--text-primary);
    font-size: 0.95rem;
  }
  /* Portalled under <body>: styled here, not by the page. Above the bars (1000), under dialogs. */
  .person-list {
    position: fixed;
    z-index: 1200;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 0.25rem 0;
    background: var(--bg-elevated);
    border: 1px solid var(--border);
    border-radius: var(--radius-xs);
    box-shadow: var(--shadow);
  }
  .person-list.inline {
    position: absolute;
    top: 100%;
    left: 0;
    right: 0;
    margin-top: 0.25rem;
  }
  .list-note {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    padding: 1rem;
    color: var(--text-secondary);
    font-size: 0.9rem;
  }
  /* Stated in full: app.css fills every bare button (`button:not(.topbar button)`). */
  .person-option {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 0.75rem;
    width: 100%;
    padding: 0.5rem 0.9rem;
    border: none;
    border-radius: 0;
    background: none;
    color: var(--text-primary);
    font-size: 0.95rem;
    line-height: 1.3;
    text-align: left;
    cursor: pointer;
  }
  .person-option.active:not(:disabled) {
    background: var(--bg-tertiary);
  }
  .person-option:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
  .option-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .option-name {
    font-weight: 500;
  }
  .option-meta {
    font-size: 0.85rem;
    color: var(--text-secondary);
  }
  .chip-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem;
  }
  .person-chip {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.5rem 0.75rem;
    min-height: 2.25rem;
    border-radius: 999px;
    border: 1px solid color-mix(in oklab, var(--accent) 50%, var(--border));
    background: color-mix(in oklab, var(--accent) 20%, var(--bg-secondary));
    color: var(--text-primary);
    font-size: 0.82rem;
    cursor: pointer;
  }
</style>
