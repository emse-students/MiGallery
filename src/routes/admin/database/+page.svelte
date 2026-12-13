<script lang="ts">
  import { onMount } from 'svelte';
  import {
    Save,
    Download,
    Wrench,
    TriangleAlert,
    CloudUpload,
    CircleCheckBig,
    CircleX,
    Archive,
    Inbox,
    FileText,
    RotateCcw,
    Activity,
    RefreshCw,
    Stethoscope,
  } from '@lucide/svelte';
  import { refreshAll } from '$app/navigation';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import { adminEntry } from '#lib/admin/admin-sections.ts';
  import { memoryStatus } from '#lib/admin/dashboard.ts';
  import { splitUptime } from '#lib/admin/dashboard.ts';
  import EmptyState from '#lib/components/EmptyState.svelte';
  import { page } from '$app/state';
  import type { PageData } from './$types';
  import { asApiResponse } from '#lib/ts-utils.ts';
  import { showConfirm } from '#lib/confirm.ts';
  import { toast } from '#lib/toast.ts';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import { formatFileSize } from '#lib/viewer-info.ts';

  const section = adminEntry('database');

  // DERIVED, not read once: refreshAll() after a backup, import or restore reloads `page.data`, and
  // the figures and the backup list on screen must follow it.
  const data = $derived(page.data as PageData);
  const backups = $derived(data.backups ?? []);
  const health = $derived(data.health);
  const up = $derived(splitUptime(health.uptimeSeconds));
  const memory = $derived(memoryStatus(health.memory.rss));

  let uploadFile = $state<File | null>(null);
  let importing = $state(false);
  let exporting = $state(false);
  let backing = $state(false);
  let inspecting = $state(false);
  let repairing = $state(false);
  let refreshing = $state(false);
  let databaseStatus = $state<any>(null);
  let showRepairModal = $state(false);
  // Set once the page is interactive: the "read at" time is a wall clock, never rendered in SSR.
  let readAt = $state<string | null>(null);

  /** The ONE byte formatter (viewer-info), in the reader's locale. */
  const formatBytes = (bytes: number) => formatFileSize(bytes, getLocale()) ?? '';

  /** A backup's date, readable: "8 déc. 2026, 14:32" - the file name is only the download key. */
  const formatWhen = (mtime: number) =>
    new Date(mtime).toLocaleString(getLocale(), { dateStyle: 'long', timeStyle: 'short' });

  function stamp() {
    readAt = new Date().toLocaleTimeString(getLocale());
  }

  async function refreshHealth() {
    refreshing = true;
    try {
      await refreshAll();
      stamp();
    } finally {
      refreshing = false;
    }
  }

  onMount(stamp);

  function handleFileSelect(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) {
      uploadFile = input.files[0];
    }
  }

  async function exportDatabase() {
    exporting = true;
    try {
      const response = await fetch('/api/admin/db-export');
      if (!response.ok) throw new Error(m.db_export_fail());

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `migallery_export_${new Date().toISOString().split('T')[0]}.db`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);

      toast.success(m.db_export_success());
    } catch (error: unknown) {
      toast.error(m.db_export_error({ error: String(error) }));
    } finally {
      exporting = false;
    }
  }

  async function importDatabase() {
    if (!uploadFile) {
      toast.error(m.db_select_file());
      return;
    }

    const ok = await showConfirm(m.db_import_confirm(), m.db_import_title());
    if (!ok) return;

    importing = true;
    try {
      const formData = new FormData();
      formData.append('file', uploadFile);

      const response = await fetch('/api/admin/db-import', {
        method: 'POST',
        body: formData,
      });

      const jsonData = await response.json();
      const result = asApiResponse(jsonData);

      if (!response.ok) throw new Error(result.error || m.db_import_fail());

      toast.success(m.db_import_success());
      await refreshAll();
    } catch (error: unknown) {
      toast.error(m.db_import_error({ error: String(error) }));
    } finally {
      importing = false;
    }
  }

  async function createBackup() {
    backing = true;
    try {
      const response = await fetch('/api/admin/db-backup', { method: 'POST' });
      const jsonData = await response.json();
      const result = asApiResponse(jsonData);

      if (!response.ok) throw new Error(result.error || m.db_backup_fail());

      toast.success(m.db_backup_success());
      await refreshAll();
    } catch (error: unknown) {
      toast.error(m.db_backup_error({ error: String(error) }));
    } finally {
      backing = false;
    }
  }

  async function inspectDatabase() {
    inspecting = true;
    try {
      const response = await fetch('/admin/api/database');
      const result = await response.json();

      if (result.success) {
        databaseStatus = result;
        if (result.status === 'healthy') {
          toast.success(m.db_healthy_toast());
        } else {
          toast.error(m.db_incomplete_toast({ count: result.missingTables?.length || 0 }));
        }
      } else {
        toast.error(m.db_inspect_error({ error: String(result.error) }));
      }
    } catch (error: unknown) {
      toast.error(m.db_inspect_error({ error: String(error) }));
    } finally {
      inspecting = false;
    }
  }

  async function repairDatabase() {
    repairing = true;
    showRepairModal = false;
    try {
      const response = await fetch('/admin/api/database', { method: 'POST' });
      const result = await response.json();

      if (result.success) {
        toast.success(m.db_repair_success());
        databaseStatus = result.newStatus;
        await inspectDatabase();
      } else {
        toast.error(m.db_repair_error({ error: String(result.error) }));
      }
    } catch (error: unknown) {
      toast.error(m.common_error_detail({ error: String(error) }));
    } finally {
      repairing = false;
    }
  }

  async function restoreBackup(backup: { filename: string; mtime: number }) {
    const ok = await showConfirm(
      m.db_restore_confirm({ when: formatWhen(backup.mtime) }),
      m.db_restore_title()
    );
    if (!ok) return;

    try {
      const response = await fetch('/api/admin/db-restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: backup.filename }),
      });

      const jsonData = await response.json();
      const result = asApiResponse(jsonData);

      if (!response.ok) throw new Error(result.error || m.db_restore_fail());

      toast.success(m.db_restore_success());
      await refreshAll();
    } catch (error: unknown) {
      toast.error(m.db_restore_error({ error: String(error) }));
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
  <div class="sections">
    <!-- 1. Backups -->
    <section class="surface" id="sauvegardes">
      <div class="head">
        <h2 class="section-title"><Archive size={20} /> {m.db_backups()}</h2>
        <div class="head-actions">
          <button type="button" class="btn primary" onclick={createBackup} disabled={backing}>
            <Save size={16} />
            {backing ? m.db_in_progress() : m.db_backup_btn()}
          </button>
          <button
            type="button"
            class="btn"
            onclick={exportDatabase}
            disabled={exporting}
            title={m.db_export_desc()}
          >
            <Download size={16} />
            {exporting ? m.db_in_progress() : m.db_export_btn()}
          </button>
        </div>
      </div>

      {#if backups.length === 0}
        <EmptyState icon={Inbox} title={m.db_no_backups()} />
      {:else}
        <ul class="backup-list">
          {#each backups as backup (backup.filename)}
            <li class="backup-row">
              <span class="backup-icon"><FileText size={20} /></span>
              <span class="backup-details">
                <span class="backup-name">{formatWhen(backup.mtime)}</span>
                <span class="backup-meta">{formatBytes(backup.size)}</span>
              </span>
              <a
                class="icon-btn"
                href="/api/admin/db-backup/download?filename={encodeURIComponent(backup.filename)}"
                title={m.db_backup_download()}
                aria-label={m.db_backup_download()}
                download
              >
                <Download size={18} />
              </a>
              <button
                type="button"
                class="icon-btn"
                onclick={() => restoreBackup(backup)}
                title={m.db_restore_title()}
                aria-label={m.db_restore_title()}
              >
                <RotateCcw size={18} />
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <!-- 2. Health -->
    <section class="surface" id="sante">
      <div class="head">
        <h2 class="section-title"><Activity size={20} /> {m.db_health_title()}</h2>
        <div class="head-actions">
          {#if readAt}<span class="muted">{m.db_health_updated({ time: readAt })}</span>{/if}
          <button
            type="button"
            class="btn icon"
            onclick={refreshHealth}
            disabled={refreshing}
            title={m.common_refresh()}
            aria-label={m.common_refresh()}
          >
            <RefreshCw size={16} />
          </button>
          <button type="button" class="btn" onclick={inspectDatabase} disabled={inspecting}>
            <Stethoscope size={16} />
            {inspecting ? m.db_analyzing() : m.db_inspect_btn()}
          </button>
        </div>
      </div>

      <dl class="facts">
        <div>
          <dt>{m.db_health_uptime()}</dt>
          <dd>
            {m.db_health_uptime_value({ days: up.days, hours: up.hours, minutes: up.minutes })}
          </dd>
        </div>
        <div>
          <dt>{m.db_health_memory()}</dt>
          <dd>
            {formatBytes(health.memory.rss)}
            <span class="pill {memory}" data-testid="memory-status">
              {memory === 'ok'
                ? m.db_mem_ok()
                : memory === 'watch'
                  ? m.db_mem_watch()
                  : m.db_mem_high()}
            </span>
          </dd>
        </div>
        <div>
          <dt>{m.db_health_version()}</dt>
          <dd>{health.nodeVersion}</dd>
        </div>
        <div>
          <dt>{m.db_health_db_size()}</dt>
          <dd>{formatBytes(data.dbSize)}</dd>
        </div>
      </dl>

      {#if databaseStatus}
        <div class="slide-in">
          <div class="head">
            <h3 class="sub-title">{m.db_system_state()}</h3>
            <span class="pill {databaseStatus.status === 'healthy' ? 'ok' : 'high'}">
              {databaseStatus.status === 'healthy' ? m.db_status_healthy() : m.db_status_problem()}
            </span>
          </div>
          <div class="tables-grid">
            {#each databaseStatus.tables || [] as table (table.name)}
              <div class="table-check-item {table.exists ? 'valid' : 'invalid'}">
                {#if table.exists}
                  <CircleCheckBig size={16} />
                {:else}
                  <CircleX size={16} />
                {/if}
                <span class="t-name">{table.name}</span>
                <span class="t-count">{table.rowCount ?? 0}</span>
              </div>
            {/each}
          </div>
          {#if databaseStatus.missingTables?.length > 0}
            <div class="missing">
              <strong>{m.db_missing_label()}</strong>
              <div class="chips">
                {#each databaseStatus.missingTables as t (t)}<span class="chip">{t}</span>{/each}
              </div>
            </div>
          {/if}
          {#if databaseStatus.status !== 'healthy'}
            <button
              type="button"
              class="btn warning"
              onclick={() => (showRepairModal = true)}
              disabled={repairing}
            >
              <Wrench size={16} />
              {m.db_repair_btn()}
            </button>
          {/if}
        </div>
      {/if}

      <details class="tech">
        <summary>{m.db_health_details()}</summary>
        <dl class="facts small">
          <div>
            <dt>{m.db_tech_pid()}</dt>
            <dd>{health.pid}</dd>
          </div>
          <div>
            <dt>{m.db_tech_rss()}</dt>
            <dd>{formatBytes(health.memory.rss)}</dd>
          </div>
          <div>
            <dt>{m.metr_heap_used()}</dt>
            <dd>{formatBytes(health.memory.heapUsed)}</dd>
          </div>
          <div>
            <dt>{m.db_tech_heap_total()}</dt>
            <dd>{formatBytes(health.memory.heapTotal)}</dd>
          </div>
          <div>
            <dt>{m.db_tech_external()}</dt>
            <dd>{formatBytes(health.memory.external)}</dd>
          </div>
          <div>
            <dt>{m.db_tech_buffers()}</dt>
            <dd>{formatBytes(health.memory.arrayBuffers)}</dd>
          </div>
        </dl>
      </details>
    </section>

    <!-- 3. Danger zone -->
    <section class="surface danger-zone" id="zone-de-danger">
      <h2 class="section-title danger"><TriangleAlert size={20} /> {m.db_danger_zone()}</h2>
      <p class="muted">{m.db_danger_note()}</p>

      <div class="file-drop-area">
        <input
          type="file"
          id="db_upload"
          accept=".db"
          onchange={handleFileSelect}
          disabled={importing}
        />
        <label for="db_upload">
          <CloudUpload size={28} />
          <span>{uploadFile ? uploadFile.name : m.db_choose_file()}</span>
        </label>
      </div>

      <button
        type="button"
        class="btn danger"
        onclick={importDatabase}
        disabled={importing || !uploadFile}
      >
        {importing ? m.db_importing() : m.db_import_btn()}
      </button>
    </section>
  </div>

  <!-- Repair Modal -->
  {#if showRepairModal}
    <div class="modal-backdrop" onclick={() => (showRepairModal = false)} role="presentation">
      <div
        class="dialog-card"
        onclick={(e) => e.stopPropagation()}
        role="dialog"
        tabindex="0"
        aria-modal="true"
        aria-labelledby="repairDialogTitle"
        onkeydown={(e) => {
          if (e.key === 'Escape') showRepairModal = false;
          else e.stopPropagation();
        }}
      >
        <div class="modal-icon warning">
          <Wrench size={32} />
        </div>
        <h3 id="repairDialogTitle">{m.db_repair_modal_title()}</h3>
        <p>
          {m.db_repair_modal_body()}
        </p>
        <div class="modal-actions">
          <button type="button" class="btn" onclick={() => (showRepairModal = false)}
            >{m.common_cancel()}</button
          >
          <button type="button" class="btn primary" onclick={repairDatabase} disabled={repairing}>
            {repairing ? m.db_repairing() : m.db_repair_confirm_btn()}
          </button>
        </div>
      </div>
    </div>
  {/if}
</AdminPage>

<style>
  .sections {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
  }
  .surface {
    background: var(--surface);
    border: 1px solid var(--surface-border);
    border-radius: var(--radius-lg);
    padding: 1.5rem;
    /* the dashboard links here with a hash: leave room under the sticky bars */
    scroll-margin-top: calc(var(--topbar-height) + 4rem);
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    margin-bottom: 1rem;
  }
  .head-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }
  .section-title {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    margin: 0;
    font-size: 1.1rem;
    font-weight: 700;
    color: var(--text-primary);
  }
  .section-title.danger {
    color: var(--danger, #ef4444);
    margin-bottom: 0.5rem;
  }
  .sub-title {
    margin: 0;
    font-size: 0.95rem;
    font-weight: 600;
  }
  .muted {
    color: var(--text-muted);
    font-size: 0.85rem;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    min-height: 2.5rem;
  }

  .backup-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .backup-row {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.6rem 0.75rem;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg-secondary);
  }
  .backup-icon {
    color: var(--text-muted);
    display: flex;
  }
  .backup-details {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .backup-name {
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .backup-meta {
    font-size: 0.8rem;
    color: var(--text-muted);
  }
  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 2.75rem;
    height: 2.75rem;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    background: var(--bg-tertiary);
    color: var(--text-primary);
    cursor: pointer;
  }
  .icon-btn:hover {
    border-color: var(--accent);
    color: var(--accent);
  }

  .facts {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(12rem, 100%), 1fr));
    gap: 0.75rem;
    margin: 0;
  }
  .facts > div {
    padding: 0.75rem 1rem;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg-secondary);
  }
  .facts dt {
    font-size: 0.78rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
  }
  .facts dd {
    margin: 0.25rem 0 0;
    font-size: 1.1rem;
    font-weight: 700;
    overflow-wrap: anywhere;
  }
  .facts.small dd {
    font-size: 0.95rem;
    font-weight: 600;
  }
  .pill {
    display: inline-block;
    margin-left: 0.4rem;
    padding: 0.1rem 0.55rem;
    border-radius: 999px;
    font-size: 0.78rem;
    font-weight: 600;
    background: var(--bg-tertiary);
  }
  .pill.ok {
    color: #16a34a;
  }
  .pill.watch {
    color: #d97706;
  }
  .pill.high {
    color: #dc2626;
  }
  .tech {
    margin-top: 1rem;
  }
  .tech summary {
    cursor: pointer;
    color: var(--text-secondary);
    font-weight: 600;
    min-height: 2.5rem;
    display: flex;
    align-items: center;
  }
  .tech .facts {
    margin-top: 0.5rem;
  }
  .slide-in {
    margin-top: 1rem;
  }
  .tables-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(11rem, 100%), 1fr));
    gap: 0.5rem;
    margin-bottom: 0.75rem;
  }
  .table-check-item {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.4rem 0.6rem;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    font-size: 0.85rem;
  }
  .table-check-item.valid {
    color: #16a34a;
  }
  .table-check-item.invalid {
    color: #dc2626;
  }
  .t-name {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    color: var(--text-primary);
  }
  .t-count {
    color: var(--text-muted);
  }
  .missing {
    margin: 0.75rem 0;
    padding: 0.75rem;
    border-radius: var(--radius);
    border: 1px solid rgb(239 68 68 / 0.25);
    background: rgb(239 68 68 / 0.08);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    margin-top: 0.4rem;
  }
  .chip {
    padding: 0.1rem 0.5rem;
    border-radius: var(--radius-sm);
    background: rgb(239 68 68 / 0.2);
    font-size: 0.8rem;
  }

  .danger-zone {
    border-color: rgb(239 68 68 / 0.35);
  }
  .file-drop-area {
    margin: 1rem 0;
    border: 2px dashed var(--border);
    border-radius: var(--radius);
  }
  .file-drop-area input {
    display: none;
  }
  .file-drop-area label {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.4rem;
    padding: 1.25rem;
    cursor: pointer;
    color: var(--text-secondary);
    text-align: center;
    overflow-wrap: anywhere;
  }

  /* --- REPAIR DIALOG --- */
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.55);
    z-index: 100;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .dialog-card {
    background: var(--bg-elevated);
    width: 90%;
    max-width: 520px;
    padding: 1.75rem;
    border-radius: var(--radius-lg);
    border: 1px solid var(--border);
    box-shadow: var(--shadow-lg);
    text-align: center;
  }
  .modal-icon.warning {
    width: 4rem;
    height: 4rem;
    background: rgba(245, 158, 11, 0.1);
    color: #f59e0b;
    border-radius: var(--radius-lg);
    display: flex;
    align-items: center;
    justify-content: center;
    margin: 0 auto 1rem;
  }
  .dialog-card h3 {
    font-size: 1.4rem;
    margin-bottom: 0.5rem;
    color: var(--text-primary);
  }
  .dialog-card p {
    color: var(--text-secondary);
    margin-bottom: 1.5rem;
    line-height: 1.6;
  }
  .modal-actions {
    display: flex;
    gap: 1rem;
    justify-content: center;
  }
</style>
