<script lang="ts">
  import { onMount } from 'svelte';
  import { ShieldCheck } from '#lib/icons.ts';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import AdminTiles, { type AdminTile } from '#lib/components/AdminTiles.svelte';
  import { adminEntry } from '#lib/admin/admin-sections.ts';
  import { toneForCount, splitUptime } from '#lib/admin/dashboard.ts';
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

  const tone = (n: number | null) => toneForCount(n) === 'warn';

  /** One tile per section that has something to say: the number worth a look, and one line. */
  const tiles = $derived<AdminTile[]>([
    {
      key: 'api-keys',
      href: adminEntry('api-keys').href,
      label: adminEntry('api-keys').label(),
      count: data.keysToCheck ?? undefined,
      warn: tone(data.keysToCheck),
      sub:
        data.keysToCheck === null
          ? m.dash_unknown()
          : data.keysToCheck === 0
            ? m.dash_keys_none()
            : m.dash_keys_some({ count: data.keysToCheck }),
      current: false,
    },
    {
      key: 'corbeille',
      href: adminEntry('corbeille').href,
      label: adminEntry('corbeille').label(),
      count: binCount ?? undefined,
      warn: tone(binCount),
      sub:
        binCount === null
          ? m.dash_loading()
          : binCount === 0
            ? m.dash_bin_none()
            : m.dash_bin_some({ count: binCount }),
      current: false,
    },
    {
      key: 'medias',
      href: adminEntry('medias').href,
      label: adminEntry('medias').label(),
      count: anomalyCount ?? undefined,
      warn: tone(anomalyCount),
      sub:
        anomalyCount === null
          ? m.dash_anomalies_unknown()
          : anomalyCount === 0
            ? m.dash_anomalies_none()
            : m.dash_anomalies_some({ count: anomalyCount }),
      current: false,
    },
    {
      key: 'database',
      href: adminEntry('database').href,
      label: adminEntry('database').label(),
      warn: !data.lastBackup,
      sub:
        data.lastBackup && backupWhen
          ? m.dash_backup_last({
              when: backupWhen,
              size: formatFileSize(data.lastBackup.size, locale) ?? '',
            })
          : m.dash_backup_none(),
      current: false,
    },
    {
      key: 'health',
      href: `${adminEntry('database').href}#sante`,
      label: m.dash_health_title(),
      sub: m.dash_uptime({ days: up.days, hours: up.hours, minutes: up.minutes }),
      current: false,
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
  <AdminTiles {tiles} label={m.adms_hub_label()} testid="admin-dashboard" />
</AdminPage>
