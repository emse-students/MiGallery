<script lang="ts">
  import { refreshAll } from '$app/navigation';
  import { Landmark } from '#lib/icons.ts';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import { adminEntry } from '#lib/admin/admin-sections.ts';
  import {
    ASSOCIATION_NAME_MAX,
    MEMBER_RIGHTS,
    type MemberRight,
  } from '#lib/association-rights.ts';
  import { CAMPUSES, campusName, normaliseCampus, type Campus } from '#lib/campus.ts';
  import { toast } from '#lib/toast.ts';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();
  const section = adminEntry('associations');

  /** The label of each right: one message per column, so a new right is a compile error here. */
  const RIGHT_LABEL: Record<MemberRight, () => string> = {
    can_upload: () => m.assoc_right_can_upload(),
    can_manage_albums: () => m.assoc_right_can_manage_albums(),
    can_publish_outside: () => m.assoc_right_can_publish_outside(),
    can_moderate: () => m.assoc_right_can_moderate(),
    can_manage_members: () => m.assoc_right_can_manage_members(),
    can_see_all: () => m.assoc_right_can_see_all(),
  };

  /** The account chosen in each association's "add" form, by association id. */
  let chosen = $state<Record<string, string>>({});
  let busy = $state(false);

  /** Send one member change to the admin route, then reload the page data. */
  async function send(
    method: 'POST' | 'DELETE',
    associationId: string,
    body: Record<string, unknown>,
    done: string
  ) {
    busy = true;
    try {
      const res = await fetch(
        `/api/admin/associations/${encodeURIComponent(associationId)}/members`,
        {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      );
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      toast.success(done);
      await refreshAll();
    } catch (e) {
      console.warn('[admin-associations] member change failed', (e as Error).message);
      toast.error(m.common_fail_detail({ error: (e as Error).message }));
    } finally {
      busy = false;
    }
  }

  const nameOf = (id: string) => data.users.find((u) => u.id_user === id)?.name ?? id;

  /** The campus of an association, by its name: the stored `city` is read like the album code reads it. */
  function campusLabel(city: string | null): string | null {
    const campus = normaliseCampus(city);
    return campus ? campusName(campus) : city;
  }

  let newName = $state('');
  let newCampus = $state<Campus>('saint-etienne');

  /** The sentence of a creation refusal, worded by its CODE (the route never sends prose). */
  function createRefusal(code: string | undefined, status: number): string {
    if (code === 'association-exists') return m.assoc_create_exists();
    if (code === 'name-invalid') return m.assoc_create_name_invalid({ max: ASSOCIATION_NAME_MAX });
    return m.common_fail_detail({ error: code || `HTTP ${status}` });
  }

  /** Create the association, then reload: it appears above, ready for its members. */
  async function create() {
    const name = newName.trim();
    busy = true;
    try {
      const res = await fetch('/api/admin/associations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, campus: newCampus }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        console.warn('[admin-associations] create refused', res.status, err.error);
        toast.error(createRefusal(err.error, res.status));
        return;
      }
      toast.success(m.assoc_created({ name }));
      newName = '';
      await refreshAll();
    } catch (e) {
      console.warn('[admin-associations] create failed', (e as Error).message);
      toast.error(m.common_fail_detail({ error: (e as Error).message }));
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head>
  <title>{section.label()} - {m.adm_page_title()}</title>
</svelte:head>

<AdminPage
  title={section.label()}
  subtitle={section.summary()}
  icon={section.icon}
  maxWidth="1000px"
>
  <p class="text-muted note" data-testid="assoc-note">{m.assoc_note()}</p>

  {#each data.associations as association (association.id)}
    <section class="assoc" data-testid="assoc-{association.id}">
      <h2>
        {association.name}
        {#if association.city}<span class="text-muted">· {campusLabel(association.city)}</span>{/if}
        <span class="pill">{m.assoc_albums({ count: association.albums })}</span>
      </h2>
      <h3>{m.assoc_members_title()}</h3>
      {#if association.members.length === 0}
        <p class="text-muted">{m.assoc_no_members()}</p>
      {:else}
        <ul class="members">
          {#each association.members as member (member.id_user)}
            <li class="member">
              <strong>{member.name}</strong>
              <span class="rights">
                {#each MEMBER_RIGHTS as right (right)}
                  <label>
                    <input
                      type="checkbox"
                      checked={member[right] === 1}
                      disabled={busy}
                      onchange={(e) =>
                        send(
                          'POST',
                          association.id,
                          {
                            userId: member.id_user,
                            rights: { [right]: e.currentTarget.checked },
                          },
                          m.assoc_rights_saved({ name: String(member.name) })
                        )}
                    />
                    {RIGHT_LABEL[right]()}
                  </label>
                {/each}
              </span>
              <button
                type="button"
                class="btn"
                disabled={busy}
                onclick={() =>
                  send(
                    'DELETE',
                    association.id,
                    { userId: member.id_user },
                    m.assoc_removed({ name: String(member.name), association: association.name })
                  )}
              >
                {m.assoc_remove()}
              </button>
            </li>
          {/each}
        </ul>
      {/if}

      <h3>{m.assoc_add_title()}</h3>
      <div class="picker">
        <select class="text-input" bind:value={chosen[association.id]}>
          <option value="" disabled selected>{m.assoc_pick_user()}</option>
          {#each data.users.filter((u) => !association.members.some((x) => x.id_user === u.id_user)) as user (user.id_user)}
            <option value={user.id_user}>{user.name}</option>
          {/each}
        </select>
        <button
          type="button"
          class="btn primary"
          disabled={busy || !chosen[association.id]}
          onclick={() =>
            send(
              'POST',
              association.id,
              { userId: chosen[association.id] },
              m.assoc_added({
                name: nameOf(chosen[association.id]),
                association: association.name,
              })
            )}
        >
          {m.assoc_add()}
        </button>
      </div>
    </section>
  {/each}

  <section class="assoc" data-testid="assoc-create">
    <h2>{m.assoc_create_title()}</h2>
    <p class="text-muted note">{m.assoc_create_note()}</p>
    <form
      class="picker"
      onsubmit={(e) => {
        e.preventDefault();
        create();
      }}
    >
      <input
        class="text-input"
        type="text"
        maxlength={ASSOCIATION_NAME_MAX}
        placeholder={m.assoc_create_name()}
        aria-label={m.assoc_create_name()}
        bind:value={newName}
      />
      <select class="text-input" aria-label={m.assoc_create_campus()} bind:value={newCampus}>
        {#each CAMPUSES as campus (campus)}
          <option value={campus}>{campusName(campus)}</option>
        {/each}
      </select>
      <button type="submit" class="btn primary" disabled={busy || !newName.trim()}>
        {m.assoc_create()}
      </button>
    </form>
  </section>
</AdminPage>

<style>
  .note {
    margin: 0 0 1rem;
    font-size: 0.9rem;
  }
  .assoc {
    margin-bottom: 2rem;
  }
  h2 {
    font-size: 1.1rem;
    margin: 0 0 0.5rem;
    display: flex;
    gap: 0.5rem;
    align-items: center;
    flex-wrap: wrap;
  }
  h3 {
    font-size: 0.95rem;
    margin: 1rem 0 0.4rem;
  }
  .members {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.5rem;
  }
  .member {
    display: flex;
    gap: 0.8rem;
    align-items: center;
    flex-wrap: wrap;
    padding: 0.6rem 0.9rem;
    background: var(--surface);
    border: 1px solid var(--surface-border);
    border-radius: var(--radius-md);
  }
  .rights {
    display: flex;
    gap: 0.8rem;
    flex-wrap: wrap;
    flex: 1;
    font-size: 0.85rem;
    color: var(--text-secondary);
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
  .pill {
    font-size: 0.75rem;
    padding: 0.1rem 0.5rem;
    border-radius: 999px;
    background: var(--bg-tertiary);
    color: var(--text-secondary);
  }
</style>
