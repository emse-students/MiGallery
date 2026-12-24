<script lang="ts">
  import { refreshAll } from '$app/navigation';
  import { page } from '$app/state';
  import { Landmark } from '#lib/icons.ts';
  import { Plus } from '@lucide/svelte';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import AdminTiles from '#lib/components/AdminTiles.svelte';
  import AssociationAudienceDefault from '#lib/components/AssociationAudienceDefault.svelte';
  import AssociationMembers from '#lib/components/AssociationMembers.svelte';
  import EmptyState from '#lib/components/EmptyState.svelte';
  import Modal from '#lib/components/Modal.svelte';
  import { adminEntry } from '#lib/admin/admin-sections.ts';
  import { listHref } from '#lib/admin/paging.ts';
  import { ASSOCIATION_NAME_MAX } from '#lib/association-rights.ts';
  import { CAMPUSES, campusName, normaliseCampus, type Campus } from '#lib/campus.ts';
  import { toast } from '#lib/toast.ts';
  import { m } from '#lib/paraglide/messages.js';
  import InfoTip from '#lib/components/InfoTip.svelte';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();
  const section = adminEntry('associations');
  const base = '/admin/associations';

  /** The campus of an association, by its name: the stored `city` is read like the album code reads it. */
  function campusLabel(city: string | null): string | null {
    const campus = normaliseCampus(city);
    return campus ? campusName(campus) : city;
  }

  const tiles = $derived(
    data.associations.map((a) => ({
      key: a.id,
      label: a.name,
      count: a.members,
      sub: [campusLabel(a.city), m.assoc_albums({ count: a.albums })]
        .filter(Boolean)
        .join(' \u00b7 '),
      href: listHref(base, page.url.searchParams, { a: a.id, q: null }),
      current: a.id === data.current?.id,
    }))
  );

  /** The sentence of a member-change refusal, worded by its CODE (the route never sends prose). */
  function memberRefusal(code: string | undefined, status: number): string {
    return m.common_fail_detail({ error: code || `HTTP ${status}` });
  }

  let showCreate = $state(false);
  let busy = $state(false);
  let newName = $state('');
  let newCampus = $state<Campus>('saint-etienne');

  /** The sentence of a creation refusal, worded by its CODE (the route never sends prose). */
  function createRefusal(code: string | undefined, status: number): string {
    if (code === 'association-exists') return m.assoc_create_exists();
    if (code === 'name-invalid') return m.assoc_create_name_invalid({ max: ASSOCIATION_NAME_MAX });
    return m.common_fail_detail({ error: code || `HTTP ${status}` });
  }

  /** Create the association, close the dialog and reload: it appears as a new tab. */
  async function create() {
    const name = newName.trim();
    console.debug('[admin-associations] creating', { campus: newCampus });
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
      showCreate = false;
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

<AdminPage title={section.label()} subtitle={section.summary()} icon={section.icon}>
  {#snippet actions()}
    <button type="button" class="btn primary" onclick={() => (showCreate = true)}>
      <Plus size={16} aria-hidden="true" />
      {m.assoc_create_title()}
    </button>
  {/snippet}

  {#if data.current}
    <AdminTiles {tiles} label={m.assoc_tabs_aria()} testid="assoc-tabs" />
    <AssociationMembers
      association={data.current}
      rows={data.members}
      paging={data.paging}
      total={data.memberTotal}
      q={data.q}
      {base}
      endpoint="/api/admin/associations"
      describeRefusal={memberRefusal}
    />
    {#if data.audience}
      {#key data.current.id}
        <AssociationAudienceDefault
          association={data.current}
          audience={data.audience}
          formations={data.formations}
        />
      {/key}
    {/if}
  {:else}
    <EmptyState icon={Landmark} title={m.assoc_none()} description={m.assoc_none_hint()} />
  {/if}
</AdminPage>

<Modal
  bind:show={showCreate}
  title={m.assoc_create_title()}
  variant="page"
  showActions={false}
  showCloseButton
  onCancel={() => (newName = '')}
>
  <form
    class="create-form"
    data-testid="assoc-create"
    onsubmit={(e) => {
      e.preventDefault();
      void create();
    }}
  >
    <div class="create-name">
      <input
        class="field"
        type="text"
        maxlength={ASSOCIATION_NAME_MAX}
        placeholder={m.assoc_create_name()}
        aria-label={m.assoc_create_name()}
        bind:value={newName}
      />
      <InfoTip text={m.assoc_create_note()} />
    </div>
    <select class="field" aria-label={m.assoc_create_campus()} bind:value={newCampus}>
      {#each CAMPUSES as campus (campus)}
        <option value={campus}>{campusName(campus)}</option>
      {/each}
    </select>
    <div class="create-actions">
      <button type="button" class="btn" onclick={() => (showCreate = false)}>
        {m.common_cancel()}
      </button>
      <button type="submit" class="btn primary" disabled={busy || !newName.trim()}>
        {m.assoc_create()}
      </button>
    </div>
  </form>
</Modal>

<style>
  .create-form {
    display: grid;
    gap: 0.75rem;
    min-width: min(24rem, 80vw);
  }
  .create-name {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .create-name .field {
    flex: 1;
    min-width: 0;
  }
  .field {
    padding: 0.6rem 0.9rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    color: var(--text-primary);
  }
  .create-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
  }
</style>
