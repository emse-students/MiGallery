<script lang="ts">
  import { refreshAll } from '$app/navigation';
  import { Users } from '@lucide/svelte';
  import { MEMBER_RIGHTS, type MemberRight } from '#lib/association-rights.ts';
  import { toast } from '#lib/toast.ts';
  import { m } from '#lib/paraglide/messages.js';
  import PageHeader from '#lib/components/PageHeader.svelte';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();

  /** The label of each right: one message per column, so a new right is a compile error here. */
  const RIGHT_LABEL: Record<MemberRight, () => string> = {
    can_upload: () => m.assoc_right_can_upload(),
    can_manage_albums: () => m.assoc_right_can_manage_albums(),
    can_publish_outside: () => m.assoc_right_can_publish_outside(),
    can_moderate: () => m.assoc_right_can_moderate(),
    can_manage_members: () => m.assoc_right_can_manage_members(),
    can_see_all: () => m.assoc_right_can_see_all(),
  };
  /** What each right allows, in plain words. */
  const RIGHT_HELP: Record<MemberRight, () => string> = {
    can_upload: () => m.myassoc_right_can_upload_help(),
    can_manage_albums: () => m.myassoc_right_can_manage_albums_help(),
    can_publish_outside: () => m.myassoc_right_can_publish_outside_help(),
    can_moderate: () => m.myassoc_right_can_moderate_help(),
    can_manage_members: () => m.myassoc_right_can_manage_members_help(),
    can_see_all: () => m.myassoc_right_can_see_all_help(),
  };
  /** The sentence of a refusal the route typed; the code, never the English text, decides. */
  const REFUSAL: Record<string, () => string> = {
    ceiling: () => m.myassoc_err_ceiling(),
    'last-manager': () => m.myassoc_err_last_manager(),
    'not-a-manager': () => m.myassoc_err_not_manager(),
    'invalid-target': () => m.myassoc_err_invalid_target(),
  };

  let busy = $state(false);

  /** Send one member change to the manager route, then reload the page data. */
  async function send(method: 'POST' | 'DELETE', body: Record<string, unknown>, done: string) {
    busy = true;
    try {
      const res = await fetch(`/api/associations/${encodeURIComponent(data.current.id)}/members`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        const known = err.error ? REFUSAL[err.error] : undefined;
        // Every code the route answers has a sentence; anything else is generic, never raw text.
        throw new Error(known ? known() : m.myassoc_err_unknown());
      }
      toast.success(done);
      await refreshAll();
    } catch (e) {
      console.warn('[mon-association] member change failed', (e as Error).message);
      toast.error(m.common_fail_detail({ error: (e as Error).message }));
      // A refused checkbox must go back to what is stored.
      await refreshAll();
    } finally {
      busy = false;
    }
  }

  const SEARCH_MIN = 2;
</script>

<svelte:head>
  <title>{m.myassoc_page_title()}</title>
</svelte:head>

<div class="mine">
  <PageHeader title={m.myassoc_page_title()} subtitle={data.current.name} />

  {#if data.managed.length > 1}
    <nav class="switcher" aria-label={m.myassoc_switch_aria()}>
      {#each data.managed as a (a.id)}
        <a
          class="chip"
          class:active={a.id === data.current.id}
          aria-current={a.id === data.current.id ? 'true' : undefined}
          href={`?a=${encodeURIComponent(a.id)}`}>{a.name}</a
        >
      {/each}
    </nav>
  {/if}

  <p class="text-muted note" data-testid="myassoc-intro">
    {m.myassoc_intro({ association: data.current.name })}
  </p>
  <p class="text-muted note" data-testid="myassoc-levels">{m.myassoc_levels()}</p>

  <section>
    <h2><Users size={18} /> {m.assoc_members_title()}</h2>
    <p class="text-muted note">{m.myassoc_ceiling_note()}</p>
    <ul class="members" data-testid="myassoc-members">
      {#each data.members as member (member.id_user)}
        <li class="member">
          <strong>{member.name}</strong>
          <ul class="rights">
            {#each MEMBER_RIGHTS as right (right)}
              <li>
                <label>
                  <input
                    type="checkbox"
                    checked={member[right] === 1}
                    disabled={busy || data.ceiling?.[right] !== 1}
                    onchange={(e) =>
                      send(
                        'POST',
                        { userId: member.id_user, rights: { [right]: e.currentTarget.checked } },
                        m.assoc_rights_saved({ name: String(member.name) })
                      )}
                  />
                  {RIGHT_LABEL[right]()}
                </label>
                <span class="help text-muted">{RIGHT_HELP[right]()}</span>
              </li>
            {/each}
          </ul>
          <button
            type="button"
            class="btn"
            disabled={busy}
            onclick={() =>
              send(
                'DELETE',
                { userId: member.id_user },
                m.assoc_removed({ name: String(member.name), association: data.current.name })
              )}
          >
            {m.assoc_remove()}
          </button>
        </li>
      {/each}
    </ul>

    <h3>{m.assoc_add_title()}</h3>
    <form method="GET" class="picker" role="search">
      <input type="hidden" name="a" value={data.current.id} />
      <label class="sr-only" for="myassoc-q">{m.myassoc_search_label()}</label>
      <input
        id="myassoc-q"
        class="text-input"
        name="q"
        type="search"
        autocomplete="off"
        placeholder={m.myassoc_search_placeholder()}
        value={data.q}
      />
      <button type="submit" class="btn">{m.myassoc_search_button()}</button>
    </form>
    {#if data.q && data.q.length < SEARCH_MIN}
      <p class="text-muted note">{m.myassoc_search_short()}</p>
    {:else if data.q}
      {#if data.candidates.length === 0}
        <p class="text-muted note">{m.myassoc_search_none()}</p>
      {:else}
        <ul class="candidates" data-testid="myassoc-candidates">
          {#each data.candidates as c (c.id_user)}
            <li>
              <span>{c.name}</span>
              <button
                type="button"
                class="btn primary"
                disabled={busy}
                onclick={() =>
                  send(
                    'POST',
                    { userId: c.id_user },
                    m.assoc_added({ name: c.name, association: data.current.name })
                  )}
              >
                {m.assoc_add()}
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  </section>

  <section>
    <h2>{m.myassoc_albums_title()}</h2>
    <p class="text-muted note">{m.myassoc_albums_note()}</p>
    {#if data.albums.length === 0}
      <p class="text-muted">{m.myassoc_albums_empty()}</p>
    {:else}
      <ul class="albums" data-testid="myassoc-albums">
        {#each data.albums as album (album.id)}
          <li><a href={`/albums/${album.id}`}>{album.name}</a></li>
        {/each}
      </ul>
    {/if}
    <p class="text-muted note">{m.myassoc_bin_note()}</p>
  </section>
</div>

<style>
  .mine {
    max-width: 800px;
    color: var(--text-primary);
    padding-bottom: 6rem;
  }
  .note {
    margin: 0 0 0.75rem;
    font-size: var(--text-sm, 0.875rem);
  }
  section {
    margin-top: 1.5rem;
  }
  h2 {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    font-size: 1.1rem;
    margin: 0 0 0.5rem;
  }
  h3 {
    font-size: 0.95rem;
    margin: 1.25rem 0 0.5rem;
  }
  .switcher {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
    margin-bottom: 1rem;
  }
  .chip {
    padding: 0.35rem 0.9rem;
    border-radius: 999px;
    border: 1px solid var(--surface-border);
    background: var(--surface);
    color: var(--text-secondary);
    text-decoration: none;
    font-size: 0.875rem;
  }
  .chip.active {
    color: var(--text-primary);
    border-color: var(--text-primary);
  }
  .members,
  .candidates,
  .albums,
  .rights {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .members {
    display: grid;
    gap: 0.6rem;
  }
  .member {
    display: grid;
    gap: 0.6rem;
    padding: 0.8rem 0.9rem;
    background: var(--surface);
    border: 1px solid var(--surface-border);
    border-radius: var(--radius-md);
  }
  .rights {
    display: grid;
    gap: 0.4rem;
    font-size: 0.875rem;
  }
  .help {
    display: block;
    margin-left: 1.5rem;
    font-size: 0.8rem;
  }
  .picker {
    display: flex;
    gap: 0.75rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .text-input {
    padding: 0.6rem 0.9rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    color: var(--text-primary);
    min-width: 14rem;
  }
  .candidates {
    display: grid;
    gap: 0.4rem;
    margin-top: 0.75rem;
  }
  .candidates li {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
  }
  .albums {
    display: grid;
    gap: 0.3rem;
  }
</style>
