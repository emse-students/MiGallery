<script lang="ts">
  import { onMount } from 'svelte';
  import { ChevronRight, ShieldCheck } from '#lib/icons.ts';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import { adminEntry } from '#lib/admin/admin-sections.ts';
  import { toneForCount, splitUptime, type AttentionTone } from '#lib/admin/dashboard.ts';
  import { formatFileSize } from '#lib/viewer-info.ts';
  import { m } from '#lib/paraglide/messages.js';
  import { getLocale } from '#lib/paraglide/runtime.js';

  const { data } = $props();

  /** Counted by the browser after the page shows: each costs a round trip to the photo server. */
  let binCount = $state<number | null>(null);
  let anomalyCount = $state<number | null>(null);

  onMount(() => {
    void (async () => {
      try {
        const res = await fetch('/api/immich/timeline/buckets?isTrashed=true&size=MONTH');
        if (res.ok) {
          const buckets = (await res.json()) as { count: number }[];
          binCount = Array.isArray(buckets) ? buckets.reduce((n, b) => n + (b.count || 0), 0) : 0;
        } else {
          console.warn('dashboard: bin count unavailable', res.status);
        }
      } catch (e: unknown) {
        console.warn('dashboard: bin count failed', e);
      }
    })();
    void (async () => {
      try {
        const res = await fetch('/api/admin/medias');
        if (res.ok) {
          const body = (await res.json()) as { scan?: { lastScan?: { multiAlbumCount: number } } };
          anomalyCount = body.scan?.lastScan?.multiAlbumCount ?? null;
        } else {
          console.warn('dashboard: anomalies unavailable', res.status);
        }
      } catch (e: unknown) {
        console.warn('dashboard: anomalies failed', e);
      }
    })();
  });

  const locale = $derived(getLocale());
  const backupWhen = $derived(
    data.lastBackup
      ? new Date(data.lastBackup.mtime).toLocaleString(locale, {
          dateStyle: 'medium',
          timeStyle: 'short',
        })
      : null
  );
  const up = $derived(splitUptime(data.uptimeSeconds));

  type Line = {
    key: string;
    href: string;
    tone: AttentionTone;
    title: string;
    text: string;
    icon: ReturnType<typeof adminEntry>['icon'];
  };

  const lines = $derived<Line[]>([
    {
      key: 'api-keys',
      href: adminEntry('api-keys').href,
      tone: toneForCount(data.keysToCheck),
      title: adminEntry('api-keys').label(),
      text:
        data.keysToCheck === null
          ? m.dash_unknown()
          : data.keysToCheck === 0
            ? m.dash_keys_none()
            : m.dash_keys_some({ count: data.keysToCheck }),
      icon: adminEntry('api-keys').icon,
    },
    {
      key: 'corbeille',
      href: adminEntry('corbeille').href,
      tone: toneForCount(binCount),
      title: adminEntry('corbeille').label(),
      text:
        binCount === null
          ? m.dash_loading()
          : binCount === 0
            ? m.dash_bin_none()
            : m.dash_bin_some({ count: binCount }),
      icon: adminEntry('corbeille').icon,
    },
    {
      key: 'medias',
      href: adminEntry('medias').href,
      tone: toneForCount(anomalyCount),
      title: adminEntry('medias').label(),
      text:
        anomalyCount === null
          ? m.dash_anomalies_unknown()
          : anomalyCount === 0
            ? m.dash_anomalies_none()
            : m.dash_anomalies_some({ count: anomalyCount }),
      icon: adminEntry('medias').icon,
    },
    {
      key: 'database',
      href: adminEntry('database').href,
      tone: data.lastBackup ? 'ok' : 'warn',
      title: adminEntry('database').label(),
      text:
        data.lastBackup && backupWhen
          ? m.dash_backup_last({
              when: backupWhen,
              size: formatFileSize(data.lastBackup.size, locale) ?? '',
            })
          : m.dash_backup_none(),
      icon: adminEntry('database').icon,
    },
    {
      key: 'metrics',
      href: adminEntry('metrics').href,
      tone: 'neutral',
      title: adminEntry('metrics').label(),
      text: m.dash_uptime({ days: up.days, hours: up.hours, minutes: up.minutes }),
      icon: adminEntry('metrics').icon,
    },
  ]);
</script>

<svelte:head>
  <title>{m.adms_hub_label()} - {m.adm_page_title()}</title>
</svelte:head>

<AdminPage
  title={m.adms_hub_label()}
  subtitle={m.adms_hub_summary()}
  icon={ShieldCheck}
  maxWidth="900px"
>
  <ul class="attention" data-testid="admin-dashboard">
    {#each lines as line (line.key)}
      {@const Icon = line.icon}
      <li>
        <a class="line" href={line.href} data-line={line.key} data-tone={line.tone}>
          <span class="dot" aria-hidden="true"></span>
          <span class="line-icon"><Icon size={20} /></span>
          <span class="line-text">
            <strong>{line.title}</strong>
            <span>{line.text}</span>
          </span>
          <ChevronRight size={18} />
        </a>
      </li>
    {/each}
  </ul>
</AdminPage>

<style>
  .attention {
    list-style: none;
    margin: 0;
    padding: 0;
    background: var(--surface);
    border: 1px solid var(--surface-border);
    border-radius: var(--radius-lg);
    overflow: hidden;
  }
  .attention li + li {
    border-top: 1px solid var(--border);
  }
  .line {
    display: flex;
    align-items: center;
    gap: 0.9rem;
    padding: 0.9rem 1.1rem;
    color: var(--text-primary);
    text-decoration: none;
  }
  .line:hover {
    background: var(--bg-tertiary);
  }
  .dot {
    width: 0.6rem;
    height: 0.6rem;
    border-radius: 999px;
    flex-shrink: 0;
    background: var(--text-muted);
  }
  .line[data-tone='ok'] .dot {
    background: var(--success, #2e9e5b);
  }
  .line[data-tone='warn'] .dot {
    background: var(--warning, #e0a100);
  }
  .line-icon {
    display: flex;
    color: var(--accent);
  }
  .line-text {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    flex: 1;
    min-width: 0;
  }
  .line-text span {
    font-size: 0.88rem;
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }
</style>
