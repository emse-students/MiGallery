<script lang="ts">
  /**
   * THE MEMBER TABLE of one association, shared by the platform admin's "Associations" page and the
   * manager's "Mon association": a filter over the members, the picker that adds a person (typed, from
   * the server, never a list of every account), one row per member with the rights as toggle pills and
   * a removal that asks first, 50 rows a page. The two pages differ only in the route that takes the
   * writes (`endpoint`), the grant ceiling (a manager cannot toggle a right they lack) and the words of
   * a refusal.
   */
  import { refreshAll } from '$app/navigation';
  import { page } from '$app/state';
  import { Users } from '@lucide/svelte';
  import AdminPager from './AdminPager.svelte';
  import AdminSearch from './AdminSearch.svelte';
  import EmptyState from './EmptyState.svelte';
  import PersonPicker from './PersonPicker.svelte';
  import PersonRow from './PersonRow.svelte';
  import PersonRows from './PersonRows.svelte';
  import RightPills from './RightPills.svelte';
  import { listHref } from '#lib/admin/paging.ts';
  import type { MemberRight } from '#lib/association-rights.ts';
  import { personLabel, type PersonOption } from '#lib/person-search.ts';
  import { showConfirm } from '#lib/confirm.ts';
  import { toast } from '#lib/toast.ts';
  import { m } from '#lib/paraglide/messages.js';
  import type { MemberListRow } from '#lib/server/association-member-list.ts';

  interface Props {
    association: { id: string; name: string };
    rows: MemberListRow[];
    paging: {
      page: number;
      pages: number;
      total: number;
      size: number;
    };
    /** Members of the association whatever the filter: 0 means "no member at all". */
    total: number;
    q: string;
    /** The list's own path, for the filter and the pager. */
    base: string;
    /** The route that takes the writes: `/api/admin/associations` or `/api/associations`. */
    endpoint: string;
    /** The rights the viewer may toggle; absent means all (the platform admin). */
    ceiling?: Partial<Record<MemberRight, number>> | null;
    /** The sentence of a refusal, worded from its CODE (the routes never send prose). */
    describeRefusal: (code: string | undefined, status: number) => string;
  }

  let {
    association,
    rows,
    paging,
    total,
    q,
    base,
    endpoint,
    ceiling = null,
    describeRefusal,
  }: Props = $props();

  let busy = $state(false);
  let pickerText = $state('');

  /** Send one member change to the writes route, then reload the page data. */
  async function send(method: 'POST' | 'DELETE', body: Record<string, unknown>, done: string) {
    console.debug('[association-members] change', method, association.id, Object.keys(body));
    busy = true;
    try {
      const res = await fetch(`${endpoint}/${encodeURIComponent(association.id)}/members`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        console.warn('[association-members] change refused', res.status, err.error);
        toast.error(describeRefusal(err.error, res.status));
        // A refused pill must go back to what is stored.
        await refreshAll();
        return;
      }
      toast.success(done);
      await refreshAll();
    } catch (e) {
      console.warn('[association-members] change failed', (e as Error).message);
      toast.error(m.common_fail_detail({ error: (e as Error).message }));
      await refreshAll();
    } finally {
      busy = false;
    }
  }

  /** Add the picked person, then clear the field so the next search starts empty. */
  async function add(person: PersonOption) {
    await send(
      'POST',
      { userId: person.id_user },
      m.assoc_added({ name: personLabel(person), association: association.name })
    );
    pickerText = '';
  }

  /** Remove a member after an explicit yes: the account stays, the rights go. */
  async function remove(member: MemberListRow) {
    const name = personLabel(member);
    const yes = await showConfirm(
      m.assoc_remove_confirm({ name, association: association.name }),
      m.assoc_remove_confirm_title(),
      m.assoc_remove(),
      undefined,
      true
    );
    if (!yes) {
      console.debug('[association-members] removal declined', member.id_user);
      return;
    }
    await send(
      'DELETE',
      { userId: member.id_user },
      m.assoc_removed({ name, association: association.name })
    );
  }
</script>

<div class="toolbar">
  <AdminSearch
    value={q}
    placeholder={m.assoc_members_filter()}
    hrefFor={(text) => listHref(base, page.url.searchParams, { q: text })}
  />
  <PersonPicker
    mode="single"
    placeholder={m.assoc_add_placeholder()}
    notInAssociation={association.id}
    bind:query={pickerText}
    disabled={busy}
    optionsDisabled={busy}
    onPick={add}
  />
</div>

{#if total === 0}
  <EmptyState icon={Users} title={m.assoc_no_members()} description={m.assoc_no_members_hint()} />
{:else if paging.total === 0}
  <EmptyState icon={Users} title={m.assoc_members_no_match()} size="sm" />
{:else}
  <p class="count">{m.assoc_members_count({ count: paging.total })}</p>
  <PersonRows testid="assoc-members">
    {#each rows as member (member.id_user)}
      <PersonRow person={member} testid="member-{member.id_user}">
        <RightPills
          held={(right) => member[right] === 1}
          locked={(right) => busy || (ceiling !== null && ceiling[right] !== 1)}
          onToggle={(right, next) =>
            send(
              'POST',
              { userId: member.id_user, rights: { [right]: next } },
              m.assoc_rights_saved({ name: personLabel(member) })
            )}
        />
        {#snippet actions()}
          <button type="button" class="btn danger" disabled={busy} onclick={() => remove(member)}>
            {m.assoc_remove()}
          </button>
        {/snippet}
      </PersonRow>
    {/each}
  </PersonRows>
  <AdminPager {paging} hrefFor={(p) => listHref(base, page.url.searchParams, { page: p })} />
{/if}

<style>
  .toolbar {
    display: grid;
    gap: 0.75rem;
    grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
    margin-bottom: 1rem;
  }
  .count {
    margin: 0 0 0.5rem;
    font-size: 0.9rem;
    color: var(--text-secondary);
  }
</style>
