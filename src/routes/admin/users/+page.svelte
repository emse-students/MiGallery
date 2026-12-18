<script lang="ts">
  import { ASSIGNABLE_ROLES, USER_ROLES, isLegacyMitviste } from '#lib/roles.ts';
  import {
    Users,
    Search,
    Trash2,
    Download,
    Funnel,
    GraduationCap,
    BookOpen,
    CircleCheckBig,
    ScanFace,
    Eye,
  } from '@lucide/svelte';
  import { fade, fly } from 'svelte/transition';
  import { refreshAll } from '$app/navigation';
  import { page } from '$app/state';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import Avatar from '#lib/components/Avatar.svelte';
  import AdminSearch from '#lib/components/AdminSearch.svelte';
  import AdminPager from '#lib/components/AdminPager.svelte';
  import { listHref } from '#lib/admin/paging.ts';
  import { adminEntry } from '#lib/admin/admin-sections.ts';
  import { roleChangeConsequence } from '#lib/admin/role-change.ts';
  import EmptyState from '#lib/components/EmptyState.svelte';
  import Modal from '#lib/components/Modal.svelte';
  import Spinner from '#lib/components/Spinner.svelte';
  import { toast } from '#lib/toast.ts';
  import { showConfirm } from '#lib/confirm.ts';
  import { exportTrombinoscope, mapWithConcurrency, sortMembers } from '#lib/trombi-pdf.ts';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageData } from './$types';
  import type { UserRow } from '#lib/types/api.ts';

  let { data }: { data: PageData } = $props();

  const section = adminEntry('users');

  /** A row of the list, with whether face matching is on for that member (lot A6). */
  type AdminUserRow = UserRow & {
    face_enrolled: boolean;
    homonym_hint: string | null;
    associations: string[];
  };

  /** The page of members shown; the PDF export loads the whole list when it is asked for. */
  const users = $derived(data.users as AdminUserRow[]);
  const base = '/admin/users';
  const currentUserId = $derived(data.currentUserId as string);

  const ROLE_LABELS: Record<string, string> = {
    user: m.usr_role_user(),
    mitviste: m.usr_role_mitviste(),
    admin: m.usr_role_admin(),
  };
  const ROLES = USER_ROLES;

  // Opaque internal keys for the "no promo" / "no program" buckets. Kept separate
  // from their localized labels so grouping/sorting stay language-independent.
  const STAFF_KEY = '__staff_other__';
  const NO_FORMATION_KEY = '__no_formation__';

  function promoLabel(key: string): string {
    return key === STAFF_KEY ? m.trombi_staff_other() : m.trombi_promo({ promo: key });
  }
  function promoKey(u: UserRow): string {
    return u.promo ? u.promo.toString() : STAFF_KEY;
  }
  function formationKey(u: UserRow): string {
    return u.formation || NO_FORMATION_KEY;
  }

  let savingId = $state<string | null>(null);

  let showDelete = $state(false);
  let deleteTarget = $state<UserRow | null>(null);

  // --- PDF export ---
  let showPdfModal = $state(false);
  let pdfSelectedPromos = $state<string[]>([]);
  let pdfSelectedFormations = $state<string[]>([]);
  /** Every member, fetched when the export dialog opens: the page itself only holds one page. */
  let exportable = $state<UserRow[]>([]);
  let loadingExportable = $state(false);

  let availablePromos = $derived(
    [...new Set(exportable.map(promoKey))].sort((a, b) => {
      if (a === STAFF_KEY) return 1;
      if (b === STAFF_KEY) return -1;
      return Number(b) - Number(a);
    })
  );

  let availableFormations = $derived(
    [...new Set(exportable.map(formationKey))].sort((a, b) => {
      if (a === NO_FORMATION_KEY) return 1;
      if (b === NO_FORMATION_KEY) return -1;
      return a.localeCompare(b, 'fr');
    })
  );

  let pdfSelectedCount = $derived.by(() => {
    const promoSet = new Set(pdfSelectedPromos);
    const formationSet = new Set(pdfSelectedFormations);
    return exportable.filter((u) => promoSet.has(promoKey(u)) && formationSet.has(formationKey(u)))
      .length;
  });

  async function openPdfModal() {
    if (loadingExportable) return;
    loadingExportable = true;
    try {
      const res = await fetch('/api/users');
      if (!res.ok) {
        console.warn('[admin-users] member list for the export refused', res.status);
        throw new Error(`HTTP ${res.status}`);
      }
      exportable = ((await res.json()) as { users: UserRow[] }).users;
      pdfSelectedPromos = [...availablePromos];
      pdfSelectedFormations = [...availableFormations];
      showPdfModal = true;
    } catch (e) {
      console.error('[admin-users] could not load the members for the export', e);
      toast.error(m.trombi_pdf_error());
    } finally {
      loadingExportable = false;
    }
  }

  function togglePromo(promo: string) {
    if (pdfSelectedPromos.includes(promo)) {
      pdfSelectedPromos = pdfSelectedPromos.filter((p) => p !== promo);
    } else {
      pdfSelectedPromos = [...pdfSelectedPromos, promo];
    }
  }

  function toggleFormation(f: string) {
    if (pdfSelectedFormations.includes(f)) {
      pdfSelectedFormations = pdfSelectedFormations.filter((x) => x !== f);
    } else {
      pdfSelectedFormations = [...pdfSelectedFormations, f];
    }
  }

  function startPdfExport() {
    const promoSet = new Set(pdfSelectedPromos);
    const formationSet = new Set(pdfSelectedFormations);
    const usersToExport = exportable.filter(
      (u) => promoSet.has(promoKey(u)) && formationSet.has(formationKey(u))
    );
    exportToPDF(usersToExport);
  }

  async function exportToPDF(usersToExport: UserRow[]) {
    showPdfModal = false;
    if (usersToExport.length === 0) {
      toast.info(m.trombi_no_users_export());
      return;
    }

    const toastId = toast.loading(m.trombi_pdf_generating());
    try {
      const loadImage = async (userId: string) => {
        try {
          const res = await fetch(`/api/users/${userId}/avatar`);
          if (!res.ok) {
            // 404 is a member with no photo: expected. Anything else is a fault worth a line.
            if (res.status !== 404) {
              console.error('[trombinoscope] avatar refused, initials used', userId, res.status);
            }
            return null;
          }
          const blob = await res.blob();
          // Anything that is not an image is no photo: the member gets the initials tile.
          if (!blob.type.startsWith('image/')) return null;
          return new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result as string);
            reader.readAsDataURL(blob);
          });
        } catch (e) {
          console.error('[trombinoscope] avatar download failed, initials used', userId, e);
          return null;
        }
      };

      const images: Record<string, string> = {};
      // Six downloads at a time: a burst of one per member is felt by the server and the browser.
      await mapWithConcurrency(usersToExport, 6, async (u) => {
        const dataUrl = await loadImage(u.id_user);
        if (dataUrl) images[u.id_user] = dataUrl;
      });

      const usersByPromo: Record<string, UserRow[]> = {};
      usersToExport.forEach((u) => {
        const p = promoKey(u);
        if (!usersByPromo[p]) usersByPromo[p] = [];
        usersByPromo[p].push(u);
      });

      const promos = Object.keys(usersByPromo).sort((a, b) => {
        if (a === STAFF_KEY) return 1;
        if (b === STAFF_KEY) return -1;
        return Number(b) - Number(a);
      });

      await exportTrombinoscope(
        promos.map((promo) => ({
          label: promoLabel(promo),
          members: sortMembers(
            usersByPromo[promo].map((u) => ({
              id: u.id_user,
              name: u.name || `${u.first_name || ''} ${u.last_name || ''}`.trim(),
              firstName: u.first_name,
              lastName: u.last_name,
              image: images[u.id_user] ?? null,
            }))
          ),
        })),
        {
          title: m.trombi_pdf_title(),
          subtitle: m.trombi_pdf_members({ count: usersToExport.length }),
          date: new Date().toLocaleDateString(getLocale(), {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
          }),
          page: (page, total) => m.trombi_pdf_page({ page, total }),
          count: (count) => m.trombi_pdf_members({ count }),
          continued: (label) => m.trombi_pdf_continued({ label }),
        },
        'trombinoscope'
      );

      toast.dismiss(toastId);
      toast.success(m.trombi_pdf_downloaded());
    } catch (e) {
      console.error(e);
      toast.dismiss(toastId);
      toast.error(m.trombi_pdf_error());
    }
  }

  // --- Face matching (lot A6): the admin sees whether it is on, and can withdraw it ---
  // Enrolment is the member's own act (a selfie and their agreement, /parametres): an admin can no
  // longer link a face for them. What stays is the withdrawal, the same erasure path as the
  // member's own.
  let showPhotoModal = $state(false);
  let photoTarget = $state<AdminUserRow | null>(null);
  let withdrawingFace = $state(false);

  function openPhotoModal(user: AdminUserRow) {
    photoTarget = user;
    showPhotoModal = true;
  }

  async function withdrawFace() {
    const target = photoTarget;
    if (!target) return;
    const ok = await showConfirm(
      m.usr_face_withdraw_confirm({ name: target.name }),
      m.usr_face_withdraw()
    );
    if (!ok) return;
    withdrawingFace = true;
    try {
      const res = await fetch('/api/users/me/face', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ person_id: null, user_id: target.id_user }),
      });
      if (!res.ok) {
        console.warn('[admin-users] face withdrawal refused', res.status);
        throw new Error(m.usr_face_withdraw_error());
      }
      await refreshAll();
      showPhotoModal = false;
      photoTarget = null;
      toast.success(m.usr_face_withdrawn());
    } catch (e: unknown) {
      toast.error(m.common_error_detail({ error: (e as Error).message }));
    } finally {
      withdrawingFace = false;
    }
  }

  async function changeRole(user: UserRow, newRole: string) {
    if (newRole === user.role) return;
    // Granting or removing admin opens or closes the whole administration: say so, then ask.
    const consequence = roleChangeConsequence(user.name, user.role, newRole, getLocale());
    if (consequence && !(await showConfirm(consequence, m.adm_role_confirm_title()))) {
      console.info('[admin-users] role change declined', user.id_user, newRole);
      await refreshAll();
      return;
    }
    savingId = user.id_user;
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(user.id_user)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: user.name,
          first_name: user.first_name,
          last_name: user.last_name,
          role: newRole,
          promo: user.promo,
          formation: user.formation,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
        // A coded refusal is shown in the member's language; the code, never the English text, decides.
        const coded = roleRefusalMessage(err.code);
        throw new Error(coded ?? (err.error || `HTTP ${res.status}`));
      }
      toast.success(m.usr_role_updated({ name: user.name }));
      await refreshAll();
    } catch (e) {
      toast.error(m.common_fail_detail({ error: (e as Error).message }));
    } finally {
      savingId = null;
    }
  }

  /** The translated sentence of a coded role refusal (PUT /api/users/[id]), or undefined. */
  function roleRefusalMessage(code: string | undefined): string | undefined {
    if (code === 'remove_membership_first') return m.usr_role_remove_membership_first();
    if (code === 'mitviste_not_assignable') return m.usr_role_mitviste_not_assignable();
    return undefined;
  }

  function askDelete(user: UserRow) {
    deleteTarget = user;
    showDelete = true;
  }

  async function confirmDelete() {
    const user = deleteTarget;
    if (!user) return;
    savingId = user.id_user;
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(user.id_user)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      toast.success(m.usr_deleted({ name: user.name }));
      await refreshAll();
    } catch (e) {
      toast.error(m.common_fail_detail({ error: (e as Error).message }));
    } finally {
      savingId = null;
      deleteTarget = null;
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
  maxWidth="900px"
>
  {#snippet actions()}
    <button
      type="button"
      class="btn export-pdf-btn"
      onclick={openPdfModal}
      disabled={loadingExportable}
      title={m.trombi_export_pdf()}
    >
      <Download size={18} />
      <span>PDF</span>
    </button>
  {/snippet}

  <p class="count-subtitle">{m.usr_count({ count: data.counts.all })}</p>

  <AdminSearch
    value={data.q}
    placeholder={m.usr_search_ph()}
    hrefFor={(q) => listHref(base, page.url.searchParams, { q })}
  />

  <div class="role-chips" role="group" aria-label={m.usr_filter_role()}>
    {#each ['all', ...ROLES] as r (r)}
      <a
        class="chip"
        class:current={data.role === r}
        aria-current={data.role === r ? 'true' : undefined}
        href={listHref(base, page.url.searchParams, { role: r === 'all' ? null : r })}
      >
        {r === 'all' ? m.usr_filter_all() : ROLE_LABELS[r]}
        <span class="chip-count">{data.counts[r as keyof typeof data.counts]}</span>
      </a>
    {/each}
  </div>

  <div class="data-table-container">
    <div class="data-list">
      {#each users as user (user.id_user)}
        {@const isSelf = user.id_user === currentUserId}
        <div class="data-row">
          <div class="row-identity">
            <Avatar
              userId={user.id_user}
              firstName={user.first_name}
              lastName={user.last_name}
              name={user.name}
              size={44}
            />
            <div class="identity-text">
              <div class="identity-name-line">
                <span class="txt-name">{user.name}</span>
                {#if isSelf}<span class="badge self-tag">{m.usr_you()}</span>{/if}
              </div>
              <div class="identity-meta-line">
                {#if user.promo}<span class="badge promo-tag">{user.promo}</span>{/if}
                {#if user.formation}<span class="txt-formation">{user.formation}</span>{/if}
                {#each user.associations as name (name)}<span class="badge promo-tag">{name}</span
                  >{/each}
                {#if user.homonym_hint}<span class="txt-homonym-id" title={m.usr_homonym_id_title()}
                    >{user.homonym_hint}</span
                  >{/if}
              </div>
            </div>
          </div>

          <div class="row-actions">
            <a
              class="action-btn-view"
              href="/admin/users/{encodeURIComponent(user.id_user)}"
              title={m.usr_view_as()}
              aria-label={m.usr_view_as_for({ name: user.name })}
            >
              <Eye size={16} />
              <span class="view-label">{m.usr_view_as()}</span>
            </a>

            <button
              type="button"
              class="action-btn-photo"
              disabled={savingId === user.id_user}
              title={m.usr_face_title()}
              aria-label={m.usr_face_title()}
              onclick={() => openPhotoModal(user)}
            >
              <ScanFace size={16} />
            </button>

            <div class="select-wrapper">
              <select
                class="action-select role-{user.role || 'user'}"
                value={user.role || 'user'}
                disabled={savingId === user.id_user || isSelf}
                title={isSelf ? m.usr_no_self_role() : m.usr_change_role()}
                onchange={(e) => changeRole(user, e.currentTarget.value)}
              >
                {#each isLegacyMitviste(user.role) ? USER_ROLES : ASSIGNABLE_ROLES as r (r)}
                  <option value={r} disabled={isLegacyMitviste(r)}>{ROLE_LABELS[r]}</option>
                {/each}
              </select>
            </div>

            <button
              type="button"
              class="action-btn-delete"
              disabled={savingId === user.id_user || isSelf}
              title={isSelf ? m.usr_no_self_delete() : m.common_delete()}
              onclick={() => askDelete(user)}
            >
              <Trash2 size={16} />
            </button>
          </div>
        </div>
      {:else}
        <div class="empty-wrap">
          <EmptyState
            icon={Search}
            title={m.usr_no_results()}
            description={m.usr_no_results_desc()}
            size="sm"
          />
        </div>
      {/each}
    </div>
  </div>
  <AdminPager
    paging={data.paging}
    hrefFor={(p) => listHref(base, page.url.searchParams, { page: p })}
  />
</AdminPage>

<Modal
  bind:show={showDelete}
  type="confirm"
  title={m.usr_delete_title()}
  confirmText={m.common_delete()}
  onConfirm={confirmDelete}
  onCancel={() => (deleteTarget = null)}
>
  <p>
    {m.usr_delete_body_before()}<strong>{deleteTarget?.name}</strong>{m.usr_delete_body_after()}
  </p>
</Modal>

<!-- PDF Export Modal -->
{#if showPdfModal}
  <div
    class="modal-backdrop"
    onclick={() => (showPdfModal = false)}
    role="presentation"
    transition:fade={{ duration: 200 }}
  >
    <div
      class="dialog-card pdf-modal"
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
      }}
      tabindex="0"
      role="dialog"
      transition:fly={{ y: 20, duration: 300 }}
    >
      <div class="modal-header">
        <h3><Funnel size={20} /> {m.trombi_export_pdf()}</h3>
      </div>

      <div class="modal-body">
        <div class="pdf-filters">
          <div class="pdf-filter-col">
            <div class="pdf-filter-heading">
              <GraduationCap size={15} />
              <span>{m.trombi_promotions()}</span>
              <div class="quick-btns">
                <button type="button" onclick={() => (pdfSelectedPromos = [...availablePromos])}
                  >{m.trombi_all()}</button
                >
                <button type="button" onclick={() => (pdfSelectedPromos = [])}
                  >{m.trombi_none()}</button
                >
              </div>
            </div>
            <div class="checkbox-list">
              {#each availablePromos as promo (promo)}
                <label class="checkbox-item">
                  <input
                    type="checkbox"
                    checked={pdfSelectedPromos.includes(promo)}
                    onchange={() => togglePromo(promo)}
                  />
                  <span>{promoLabel(promo)}</span>
                </label>
              {/each}
            </div>
          </div>

          <div class="pdf-filter-col">
            <div class="pdf-filter-heading">
              <BookOpen size={15} />
              <span>{m.trombi_formations()}</span>
              <div class="quick-btns">
                <button
                  type="button"
                  onclick={() => (pdfSelectedFormations = [...availableFormations])}
                  >{m.trombi_all()}</button
                >
                <button type="button" onclick={() => (pdfSelectedFormations = [])}
                  >{m.trombi_none()}</button
                >
              </div>
            </div>
            <div class="checkbox-list">
              {#each availableFormations as formation (formation)}
                <label class="checkbox-item">
                  <input
                    type="checkbox"
                    checked={pdfSelectedFormations.includes(formation)}
                    onchange={() => toggleFormation(formation)}
                  />
                  <span>{formation === NO_FORMATION_KEY ? m.trombi_no_formation() : formation}</span
                  >
                </label>
              {/each}
            </div>
          </div>
        </div>

        <p class="export-count">
          {m.trombi_export_count({ count: pdfSelectedCount })}
        </p>
      </div>

      <div class="modal-actions">
        <button class="btn-text" type="button" onclick={() => (showPdfModal = false)}
          >{m.common_cancel()}</button
        >
        <button
          class="action-pill primary"
          type="button"
          onclick={startPdfExport}
          disabled={pdfSelectedCount === 0}
        >
          <Download size={16} />
          {m.trombi_export()}
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- Profile Photo Modal -->
{#if showPhotoModal && photoTarget}
  <div
    class="modal-backdrop"
    onclick={() => !withdrawingFace && (showPhotoModal = false)}
    role="presentation"
    transition:fade={{ duration: 200 }}
  >
    <div
      class="dialog-card"
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
      }}
      tabindex="0"
      role="dialog"
      transition:fly={{ y: 20, duration: 300 }}
    >
      <div class="modal-header">
        <h3><ScanFace size={22} /> {photoTarget.name}</h3>
      </div>

      <div class="modal-body">
        <div class="photo-section">
          <div class="photo-header">
            <ScanFace size={18} />
            {m.usr_face_title()}
          </div>
          <div class="photo-content">
            {#if photoTarget.face_enrolled}
              <div class="photo-status success">
                <CircleCheckBig size={16} />
                <span>{m.usr_face_on()}</span>
              </div>
              <button
                type="button"
                class="btn danger"
                onclick={withdrawFace}
                disabled={withdrawingFace}
              >
                {#if withdrawingFace}<Spinner size={16} />{/if}
                {m.usr_face_withdraw()}
              </button>
            {:else}
              <p class="photo-status">{m.usr_face_off()}</p>
            {/if}
          </div>
          <p class="photo-hint">{m.usr_face_hint()}</p>
        </div>
      </div>

      <div class="modal-actions">
        <button
          class="btn-text"
          type="button"
          onclick={() => (showPhotoModal = false)}
          disabled={withdrawingFace}>{m.common_close()}</button
        >
      </div>
    </div>
  </div>
{/if}

<style>
  .count-subtitle {
    color: var(--text-secondary);
    font-size: 0.95rem;
    margin: 0 0 1rem;
  }

  .role-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    margin: 0.75rem 0 1rem;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    min-height: 2.25rem;
    padding: 0 0.85rem;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--bg-secondary);
    color: var(--text-secondary);
    font-size: 0.875rem;
    text-decoration: none;
  }
  .chip.current {
    border-color: var(--accent);
    color: var(--text-primary);
    font-weight: 600;
  }
  .chip-count {
    color: var(--text-muted);
    font-size: 0.8rem;
  }
  .action-btn-view {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    min-height: 2.25rem;
    padding: 0 0.7rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    color: var(--text-secondary);
    font-size: 0.85rem;
    text-decoration: none;
    white-space: nowrap;
  }
  .action-btn-view:hover {
    color: var(--text-primary);
    background: var(--bg-tertiary);
  }
  @media (max-width: 480px) {
    .view-label {
      display: none;
    }
  }

  /* Table container (unified look) */
  .data-table-container {
    background: var(--bg-secondary);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    overflow: hidden; /* Clips the row borders at the edges */
  }

  .data-list {
    display: flex;
    flex-direction: column;
  }

  /* Individual row */
  .data-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 1rem 1.25rem;
    background: transparent;
    border-bottom: 1px solid var(--border);
    transition: background-color 0.15s ease;
  }

  .data-row:last-child {
    border-bottom: none;
  }

  .data-row:hover {
    background: var(--bg-tertiary);
  }

  /* Left section (Info) */
  .row-identity {
    display: flex;
    align-items: center;
    gap: 1.25rem;
    flex: 1;
    min-width: 0; /* Vital for text truncation */
  }

  /* FORCE left alignment to break the old global behavior */
  .identity-text {
    display: flex;
    flex-direction: column;
    align-items: flex-start !important;
    justify-content: center;
    gap: 0.25rem;
    text-align: left !important;
    background: transparent !important;
    border: none !important;
    padding: 0 !important;
    margin: 0 !important;
    min-width: 0;
  }

  .identity-name-line {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    max-width: 100%;
  }

  .txt-name {
    font-weight: 600;
    font-size: 1rem;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .identity-meta-line {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .txt-homonym-id {
    font-family: var(--font-mono);
    color: var(--text-muted);
  }

  .txt-formation {
    font-size: 0.85rem;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  /* Badges */
  .badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0.15rem 0.5rem;
    border-radius: var(--radius-xs);
    font-weight: 600;
    font-size: 0.75rem;
    line-height: 1.2;
  }

  .promo-tag {
    background: color-mix(in srgb, var(--accent) 15%, transparent);
    color: var(--accent);
  }

  .self-tag {
    border: 1px solid var(--border);
    color: var(--text-muted);
    text-transform: uppercase;
    font-size: 0.65rem;
    letter-spacing: 0.05em;
  }

  /* Right section (Actions) */
  .row-actions {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }

  /* Custom select */
  .select-wrapper {
    position: relative;
  }

  /* Custom arrow integrated into the select */
  .select-wrapper::after {
    content: '';
    position: absolute;
    right: 0.8rem;
    top: 50%;
    transform: translateY(-50%);
    width: 14px;
    height: 14px;
    /* currentColor does NOT resolve inside a data-URI background image, so the
		   chevron rendered black (invisible in dark). Drive the colour via
		   background-color + an alpha mask so it follows the theme token. */
    background-color: var(--text-muted);
    -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'%3E%3C/polyline%3E%3C/svg%3E")
      center / contain no-repeat;
    mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'%3E%3C/polyline%3E%3C/svg%3E")
      center / contain no-repeat;
    pointer-events: none;
    opacity: 0.7;
  }

  .action-select {
    appearance: none;
    -webkit-appearance: none;
    min-width: 130px;
    background: var(--bg-primary);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    color: var(--text-primary);
    padding: 0.45rem 2.2rem 0.45rem 0.8rem;
    font-size: 0.85rem;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.2s ease;
  }

  .action-select:hover:not(:disabled) {
    border-color: var(--text-muted);
  }

  .action-select:focus {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
    border-color: transparent;
  }

  .action-select:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  /* Role colors in the select! */
  .action-select.role-admin {
    color: var(--error, #ef4444);
    background-color: color-mix(in srgb, var(--error, #ef4444) 6%, var(--bg-primary));
    border-color: color-mix(in srgb, var(--error, #ef4444) 20%, var(--border));
  }

  .action-select.role-mitviste {
    color: var(--edit, #f59e0b);
    background-color: color-mix(in srgb, var(--edit, #f59e0b) 6%, var(--bg-primary));
    border-color: color-mix(in srgb, var(--edit, #f59e0b) 20%, var(--border));
  }

  /* Photo + delete buttons */
  .action-btn-photo,
  .action-btn-delete {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    padding: 0;
    background: transparent;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    color: var(--text-muted);
    cursor: pointer;
    transition: all 0.2s ease;
  }

  .action-btn-photo:hover:not(:disabled) {
    border-color: var(--accent);
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 10%, transparent);
  }

  .action-btn-delete:hover:not(:disabled) {
    border-color: var(--error);
    color: var(--error);
    background: color-mix(in srgb, var(--error) 10%, transparent);
  }

  .action-btn-photo:disabled,
  .action-btn-delete:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .empty-wrap {
    padding: 3rem 1rem;
  }

  /* --- Modals (PDF + photo) --- */
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.7);
    z-index: 100;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1rem;
  }
  .dialog-card {
    background: var(--bg-secondary);
    width: 90%;
    max-width: 520px;
    border-radius: 18px;
    border: 1px solid var(--surface-border);
    box-shadow: var(--shadow-lg);
    text-align: left;
    position: relative;
    overflow: hidden;
    max-height: 90vh;
    display: flex;
    flex-direction: column;
  }
  .dialog-card.pdf-modal {
    max-width: 560px;
  }
  .modal-header {
    padding: 1.5rem;
    border-bottom: 1px solid var(--border);
    background: rgba(255, 255, 255, 0.02);
    flex-shrink: 0;
  }
  .modal-header h3 {
    margin: 0;
    font-size: 1.2rem;
    display: flex;
    align-items: center;
    gap: 0.75rem;
    color: var(--text-primary);
  }
  .modal-body {
    padding: 2rem;
    overflow-y: auto;
    flex: 1;
  }
  .modal-actions {
    padding: 1.5rem;
    border-top: 1px solid var(--border);
    background: rgba(255, 255, 255, 0.02);
    display: flex;
    justify-content: flex-end;
    gap: 1rem;
    flex-shrink: 0;
  }

  .action-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.6rem 1.5rem;
    border-radius: 99px;
    border: none;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
    font-size: 0.95rem;
  }
  .action-pill.primary {
    background: var(--accent);
    color: white;
  }
  .action-pill:disabled {
    opacity: 0.7;
    cursor: not-allowed;
    transform: none;
  }

  .btn-text {
    background: transparent;
    border: none;
    color: var(--text-secondary);
    font-weight: 600;
    cursor: pointer;
    padding: 0.5rem 1rem;
    transition: color 0.2s;
  }
  .btn-text:hover {
    color: var(--text-primary);
  }

  /* PDF Filter Modal */
  .pdf-filters {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 1.5rem;
    margin-bottom: 1.25rem;
  }
  .pdf-filter-col {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }
  .pdf-filter-heading {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.85rem;
    font-weight: 700;
    color: var(--text-secondary);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  .quick-btns {
    margin-left: auto;
    display: flex;
    gap: 0.35rem;
  }
  .quick-btns button {
    background: transparent;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 0.1rem 0.45rem;
    font-size: 0.75rem;
    color: var(--text-secondary);
    cursor: pointer;
    transition: all 0.15s;
  }
  .quick-btns button:hover {
    border-color: var(--accent);
    color: var(--accent);
  }
  .checkbox-list {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    max-height: 200px;
    overflow-y: auto;
    padding-right: 0.25rem;
  }
  .checkbox-item {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.9rem;
    color: var(--text-primary);
    cursor: pointer;
    padding: 0.3rem 0.5rem;
    border-radius: var(--radius-xs);
    transition: background 0.15s;
  }
  .checkbox-item:hover {
    background: color-mix(in srgb, var(--accent) 7%, transparent);
  }
  .checkbox-item input[type='checkbox'] {
    accent-color: var(--accent);
    width: 15px;
    height: 15px;
    flex-shrink: 0;
  }
  .export-count {
    font-size: 0.85rem;
    color: var(--text-secondary);
    text-align: right;
    margin: 0;
    font-style: italic;
  }

  /* Photo Section in Modal */
  .photo-section {
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 1.5rem;
  }
  .photo-header {
    font-weight: 600;
    margin-bottom: 1rem;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    color: var(--text-primary);
  }
  .photo-content {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    flex-wrap: wrap;
  }
  .photo-status {
    margin: 0;
    color: var(--text-secondary);
    font-size: 0.9rem;
  }
  .photo-status.success {
    color: var(--success);
    font-size: 0.9rem;
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .photo-hint {
    font-size: 0.8rem;
    color: var(--text-secondary);
    margin-top: 0.8rem;
    font-style: italic;
  }

  /* Adaptation Mobile */
  @media (max-width: 640px) {
    .pdf-filters {
      grid-template-columns: 1fr;
    }
    .photo-content {
      flex-direction: column;
      align-items: stretch;
    }
  }

  @media (max-width: 540px) {
    .data-row {
      flex-direction: column;
      align-items: stretch;
      gap: 1.25rem;
      padding: 1.25rem;
    }

    .row-actions {
      justify-content: flex-end;
    }

    .select-wrapper {
      flex: 1;
    }

    .action-select {
      width: 100%; /* Le select prend toute la place sur mobile */
    }
  }
</style>
