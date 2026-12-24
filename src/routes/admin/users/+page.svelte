<script lang="ts">
  import { USER_ROLES } from '#lib/roles.ts';
  import {
    Search,
    Trash2,
    Download,
    Funnel,
    GraduationCap,
    BookOpen,
    CircleCheckBig,
    ScanFace,
    Eye,
    LogIn,
  } from '@lucide/svelte';
  import { refreshAll } from '$app/navigation';
  import { page } from '$app/state';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import AdminTiles from '#lib/components/AdminTiles.svelte';
  import PersonRow from '#lib/components/PersonRow.svelte';
  import PersonRows from '#lib/components/PersonRows.svelte';
  import PersonTag from '#lib/components/PersonTag.svelte';
  import AdminSearch from '#lib/components/AdminSearch.svelte';
  import AdminPager from '#lib/components/AdminPager.svelte';
  import { listHref } from '#lib/admin/paging.ts';
  import { adminEntry } from '#lib/admin/admin-sections.ts';
  import { personMeta } from '#lib/person-search.ts';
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
  import InfoTip from '#lib/components/InfoTip.svelte';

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

  /** The tiles: everyone, platform admins, one per association, and members of none. */
  const tiles = $derived([
    {
      key: 'all',
      label: m.usr_filter_all(),
      count: data.counts.all,
      href: listHref(base, page.url.searchParams, { f: null }),
      current: data.filter === 'all',
    },
    {
      key: 'admin',
      label: m.usr_filter_admin(),
      count: data.counts.admin,
      href: listHref(base, page.url.searchParams, { f: 'admin' }),
      current: data.filter === 'admin',
    },
    ...data.associations.map((a) => ({
      key: `assoc:${a.id}`,
      label: a.name,
      count: a.count,
      href: listHref(base, page.url.searchParams, { f: `assoc:${a.id}` }),
      current: data.filter === `assoc:${a.id}`,
    })),
    {
      key: 'none',
      label: m.usr_filter_none(),
      count: data.counts.none,
      href: listHref(base, page.url.searchParams, { f: 'none' }),
      current: data.filter === 'none',
    },
  ]);

  const ROLE_LABELS: Record<string, string> = {
    user: m.usr_role_user(),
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
      m.usr_face_withdraw(),
      undefined,
      undefined,
      true
    );
    if (!ok) {
      console.info('[admin-users] face withdrawal declined', target.id_user);
      return;
    }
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
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      toast.success(m.usr_role_updated({ name: user.name }));
      await refreshAll();
    } catch (e) {
      toast.error(m.common_fail_detail({ error: (e as Error).message }));
    } finally {
      savingId = null;
    }
  }

  /** Ask first (the deletion is irreversible), then delete the account and reload. */
  async function deleteUser(user: UserRow) {
    const yes = await showConfirm(
      `${m.usr_delete_body_before()}${user.name}${m.usr_delete_body_after()}`,
      m.usr_delete_title(),
      m.common_delete(),
      undefined,
      true
    );
    if (!yes) {
      console.info('[admin-users] deletion declined', user.id_user);
      return;
    }
    savingId = user.id_user;
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(user.id_user)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        console.warn('[admin-users] deletion refused', res.status);
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      toast.success(m.usr_deleted({ name: user.name }));
      await refreshAll();
    } catch (e) {
      toast.error(m.common_fail_detail({ error: (e as Error).message }));
    } finally {
      savingId = null;
    }
  }
</script>

<svelte:head>
  <title>{section.label()} - {m.adm_page_title()}</title>
</svelte:head>

<AdminPage title={section.label()} subtitle={section.summary()} icon={section.icon}>
  {#snippet actions()}
    <button type="button" class="btn primary" onclick={openPdfModal} disabled={loadingExportable}>
      <Download size={16} aria-hidden="true" />
      {m.trombi_export_pdf()}
    </button>
  {/snippet}

  <AdminTiles {tiles} label={m.usr_filter_role()} testid="usr-tiles" />

  <AdminSearch
    value={data.q}
    placeholder={m.usr_search_ph()}
    hrefFor={(q) => listHref(base, page.url.searchParams, { q })}
  />

  {#if data.paging.total === 0}
    <EmptyState icon={Search} title={m.usr_no_results()} description={m.usr_no_results_desc()} />
  {:else}
    <p class="count">{m.usr_count({ count: data.paging.total })}</p>
    <PersonRows testid="usr-rows">
      {#each users as user (user.id_user)}
        {@const isSelf = user.id_user === currentUserId}
        <PersonRow
          person={user}
          lines={[personMeta(user), user.associations.join(' \u00b7 ')]}
          testid="user-{user.id_user}"
        >
          {#snippet badges()}
            {#if isSelf}<PersonTag text={m.usr_you()} />{/if}
            {#if user.homonym_hint}
              <PersonTag text={user.homonym_hint} title={m.usr_homonym_id_title()} />
            {/if}
          {/snippet}
          {#snippet actions()}
            <a
              class="btn"
              href="/admin/users/{encodeURIComponent(user.id_user)}"
              aria-label={m.usr_view_as_for({ name: user.name })}
            >
              <Eye size={16} aria-hidden="true" />
              {m.usr_view_as()}
            </a>
            {#if !isSelf}
              <a
                class="btn"
                href="/admin/login-as?u={encodeURIComponent(user.id_user)}"
                aria-label={m.usr_act_as_for({ name: user.name })}
              >
                <LogIn size={16} aria-hidden="true" />
                {m.usr_act_as()}
              </a>
            {/if}
            <button
              type="button"
              class="btn icon"
              disabled={savingId === user.id_user}
              title={m.usr_face_title()}
              aria-label={m.usr_face_title()}
              onclick={() => openPhotoModal(user)}
            >
              <ScanFace size={16} />
            </button>
            <select
              class="role-select"
              value={user.role || 'user'}
              disabled={savingId === user.id_user || isSelf}
              title={isSelf ? m.usr_no_self_role() : m.usr_change_role()}
              aria-label={m.usr_change_role()}
              onchange={(e) => changeRole(user, e.currentTarget.value)}
            >
              {#each USER_ROLES as r (r)}
                <option value={r}>{ROLE_LABELS[r]}</option>
              {/each}
            </select>
            <button
              type="button"
              class="btn danger icon"
              disabled={savingId === user.id_user || isSelf}
              title={isSelf ? m.usr_no_self_delete() : m.common_delete()}
              aria-label={m.common_delete()}
              onclick={() => deleteUser(user)}
            >
              <Trash2 size={16} />
            </button>
          {/snippet}
        </PersonRow>
      {/each}
    </PersonRows>
    <AdminPager
      paging={data.paging}
      hrefFor={(p) => listHref(base, page.url.searchParams, { page: p })}
    />
  {/if}
</AdminPage>

<!-- PDF export: which promotions and formations go in the trombinoscope -->
<Modal
  bind:show={showPdfModal}
  type="confirm"
  wide
  variant="page"
  title={m.trombi_export_pdf()}
  confirmText={m.trombi_export()}
  confirmDisabled={pdfSelectedCount === 0}
  onConfirm={startPdfExport}
>
  <div class="pdf-filters">
    <div class="pdf-filter-col">
      <div class="pdf-filter-heading">
        <GraduationCap size={15} aria-hidden="true" />
        <span>{m.trombi_promotions()}</span>
        <button
          type="button"
          class="btn"
          onclick={() => (pdfSelectedPromos = [...availablePromos])}
        >
          {m.trombi_all()}
        </button>
        <button type="button" class="btn" onclick={() => (pdfSelectedPromos = [])}>
          {m.trombi_none()}
        </button>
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
        <BookOpen size={15} aria-hidden="true" />
        <span>{m.trombi_formations()}</span>
        <button
          type="button"
          class="btn"
          onclick={() => (pdfSelectedFormations = [...availableFormations])}
        >
          {m.trombi_all()}
        </button>
        <button type="button" class="btn" onclick={() => (pdfSelectedFormations = [])}>
          {m.trombi_none()}
        </button>
      </div>
      <div class="checkbox-list">
        {#each availableFormations as formation (formation)}
          <label class="checkbox-item">
            <input
              type="checkbox"
              checked={pdfSelectedFormations.includes(formation)}
              onchange={() => toggleFormation(formation)}
            />
            <span>{formation === NO_FORMATION_KEY ? m.trombi_no_formation() : formation}</span>
          </label>
        {/each}
      </div>
    </div>
  </div>
  <p class="export-count">
    <Funnel size={14} aria-hidden="true" />
    {m.trombi_export_count({ count: pdfSelectedCount })}
  </p>
</Modal>

<!-- What the member's face matching says, and the way to withdraw it -->
<Modal
  bind:show={showPhotoModal}
  title={photoTarget?.name ?? ''}
  variant="page"
  icon="camera"
  showActions={false}
  showCloseButton
>
  {#if photoTarget}
    <div class="face-section">
      <div class="title-row">
        <h3>
          <ScanFace size={18} aria-hidden="true" />
          {m.usr_face_title()}
        </h3>
        <InfoTip text={m.usr_face_hint()} />
      </div>
      {#if photoTarget.face_enrolled}
        <p class="face-status">
          <CircleCheckBig size={16} aria-hidden="true" />
          {m.usr_face_on()}
        </p>
        <button type="button" class="btn danger" onclick={withdrawFace} disabled={withdrawingFace}>
          {#if withdrawingFace}<Spinner size={16} />{/if}
          {m.usr_face_withdraw()}
        </button>
      {:else}
        <p class="face-status">{m.usr_face_off()}</p>
      {/if}
    </div>
  {/if}
</Modal>

<style>
  .role-select {
    flex: none;
    width: 9rem;
  }
  .count {
    margin: 1rem 0 0.5rem;
    font-size: 0.9rem;
    color: var(--text-secondary);
  }
  .pdf-filters {
    display: grid;
    gap: 1rem;
    grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
  }
  .pdf-filter-heading {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
    margin-bottom: 0.5rem;
    font-weight: 600;
    color: var(--text-primary);
  }
  .pdf-filter-heading .btn {
    padding: 0.3rem 0.6rem;
    font-size: 0.8rem;
  }
  .checkbox-list {
    display: grid;
    gap: 0.25rem;
    max-height: 16rem;
    overflow-y: auto;
  }
  .checkbox-item {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    color: var(--text-secondary);
  }
  .export-count {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin: 1rem 0 0;
    color: var(--text-secondary);
  }
  .face-section {
    display: grid;
    gap: 0.75rem;
    justify-items: start;
  }
  .face-section h3 {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0;
    font-size: 1rem;
  }
  .face-status {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin: 0;
    color: var(--text-secondary);
  }

  .title-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
</style>
