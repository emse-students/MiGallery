<script lang="ts" module>
  export interface UserOption {
    id_user: string;
    name: string;
    first_name?: string | null;
    last_name?: string | null;
    formation?: string | null;
    promo?: number | null;
  }
</script>

<script lang="ts">
  /**
   * Pick named members: a search field with an accessible suggestion list (the WAI-ARIA combobox
   * pattern: the input is the `combobox`, the list a `listbox`, arrows move the active option while
   * focus stays in the input, Enter picks, Escape closes) and the picked members as removable
   * chips. Shared by the album editor and the creation wizard. The list is NOT portalled (the
   * dialog's top layer would hide anything moved to `<body>`).
   */
  import { Search, X, Plus } from '@lucide/svelte';
  import { m } from '#lib/paraglide/messages.js';
  import { fuzzySearch } from '#lib/fuzzy.ts';
  import { nextMenuIndex } from '#lib/overflow-menu.ts';

  interface Props {
    users: UserOption[];
    selectedIds: string[];
    onChange: (ids: string[]) => void;
    disabled?: boolean;
    inputId: string;
  }

  let { users, selectedIds, onChange, disabled = false, inputId }: Props = $props();

  let query = $state('');
  let open = $state(false);
  let active = $state(-1);
  const listId = $derived(`${inputId}-list`);

  function userLabel(user: UserOption): string {
    const fullName = user.name?.trim();
    if (fullName) return fullName;
    return [user.first_name, user.last_name].filter(Boolean).join(' ').trim() || user.id_user;
  }

  const selectedUsers = $derived(
    selectedIds.map((id) => users.find((u) => u.id_user === id)).filter((u): u is UserOption => !!u)
  );

  // Scored and sorted, then truncated: truncating an unordered filter throws the best match away.
  const suggestions = $derived.by(() => {
    if (!query.trim()) return [];
    const candidates = users.filter((u) => !selectedIds.includes(u.id_user));
    return fuzzySearch(
      candidates,
      query,
      (u) => `${u.id_user} ${u.name || ''} ${u.first_name || ''} ${u.last_name || ''}`
    ).slice(0, 8);
  });

  const expanded = $derived(open && suggestions.length > 0);

  function pick(user: UserOption) {
    if (!selectedIds.includes(user.id_user)) {
      onChange([...selectedIds, user.id_user]);
    }
    query = '';
    active = -1;
    open = false;
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (suggestions.length === 0) return;
      e.preventDefault();
      open = true;
      active = nextMenuIndex(
        active,
        e.key === 'ArrowDown' ? 1 : -1,
        suggestions.map(() => false)
      );
    } else if (e.key === 'Enter' && expanded && active >= 0) {
      // Picking is not a form submission: the wizard's form would go to the next step.
      e.preventDefault();
      pick(suggestions[active]);
    } else if (e.key === 'Escape' && expanded) {
      e.preventDefault();
      e.stopPropagation();
      open = false;
      active = -1;
    }
  }
</script>

<div class="user-search">
  <label for={inputId} class="share-title">{m.am_users_label()}</label>
  <div class="search-box">
    <Search size={16} aria-hidden="true" />
    <input
      id={inputId}
      type="text"
      role="combobox"
      aria-expanded={expanded}
      aria-controls={listId}
      aria-autocomplete="list"
      aria-activedescendant={expanded && active >= 0 ? `${inputId}-opt-${active}` : undefined}
      autocomplete="off"
      bind:value={query}
      oninput={() => {
        open = true;
        active = -1;
      }}
      onfocus={() => (open = true)}
      onblur={() => (open = false)}
      onkeydown={onKeydown}
      placeholder={m.am_user_search_placeholder()}
      {disabled}
    />
  </div>

  <!-- mousedown is cancelled so picking never blurs the input first (which would close the list) -->
  <div
    id={listId}
    role="listbox"
    class="suggestions"
    hidden={!expanded}
    aria-label={m.am_users_label()}
  >
    {#each suggestions as user, i (user.id_user)}
      <div
        id="{inputId}-opt-{i}"
        role="option"
        tabindex="-1"
        aria-selected={i === active}
        class="suggestion"
        class:active={i === active}
        onmousedown={(e) => e.preventDefault()}
        onclick={() => pick(user)}
        onkeydown={() => {}}
      >
        <span>{userLabel(user)}</span>
        <Plus size={16} aria-hidden="true" />
      </div>
    {/each}
  </div>

  {#if selectedUsers.length > 0}
    <div class="choice-row">
      {#each selectedUsers as user (user.id_user)}
        <button
          type="button"
          class="chip active"
          onclick={() => onChange(selectedIds.filter((id) => id !== user.id_user))}
          {disabled}
        >
          <span>{userLabel(user)}</span>
          <X size={14} aria-hidden="true" />
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .user-search {
    display: flex;
    flex-direction: column;
    gap: 0.55rem;
  }
  .share-title {
    color: var(--text-primary);
    font-weight: 600;
    font-size: 0.875rem;
  }
  .search-box {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0 0.6rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-tertiary);
  }
  .search-box:focus-within {
    border-color: var(--accent);
  }
  .search-box input {
    border: 0;
    outline: none;
    padding: 0.65rem 0;
    background: transparent;
    color: var(--text-primary);
    font-size: 0.9rem;
    width: 100%;
  }
  .suggestions {
    max-height: 240px;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
  }
  .suggestions[hidden] {
    display: none;
  }
  .suggestion {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.6rem;
    padding: 0.65rem 0.7rem;
    color: var(--text-primary);
    font-size: 0.86rem;
    cursor: pointer;
  }
  .suggestion:hover,
  .suggestion.active {
    background: color-mix(in oklab, var(--accent) 12%, transparent);
  }
  .choice-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem;
  }
  .chip {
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
