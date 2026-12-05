<script lang="ts">
  import { page } from '$app/state';
  import { m } from '#lib/paraglide/messages.js';
  import './shared-admin.css';
  import {
    BookOpen,
    Activity,
    ScrollText,
    Users,
    Key,
    Database,
    Images,
    Trash2,
    ShieldCheck,
  } from '#lib/icons.ts';

  const links = [
    { href: '/admin', label: m.adm_nav_docs, icon: BookOpen },
    { href: '/admin/metrics', label: m.adm_nav_health, icon: Activity },
    { href: '/admin/logs', label: m.adm_nav_logs, icon: ScrollText },
    { href: '/admin/users', label: m.adm_nav_users, icon: Users },
    { href: '/admin/api-keys', label: m.adm_nav_keys, icon: Key },
    { href: '/admin/database', label: m.adm_nav_database, icon: Database },
    { href: '/admin/medias', label: m.adm_nav_medias, icon: Images },
    { href: '/admin/corbeille', label: m.adm_nav_trash, icon: Trash2 },
  ];
  let { children } = $props();

  let tabStrip: HTMLElement | null = $state(null);

  /**
   * On a phone the tabs are one row that scrolls sideways, and nothing brought the active tab
   * into it: on Users, Medias or Trash it sat off screen (R10 of docs/wiki/responsive-readings.md).
   * The strip is scrolled so the active tab is centred; its cut-off neighbours then show that the
   * row scrolls. A no-op on desktop, where the column does not overflow sideways.
   */
  $effect(() => {
    void page.url.pathname;
    const strip = tabStrip;
    const active = strip?.querySelector<HTMLElement>('a.active');
    if (!strip || !active || strip.scrollWidth <= strip.clientWidth) return;
    const tab = active.getBoundingClientRect();
    const row = strip.getBoundingClientRect();
    const left = strip.scrollLeft + tab.left - row.left - (strip.clientWidth - tab.width) / 2;
    console.debug('[admin] centring the active tab', page.url.pathname, Math.round(left));
    strip.scrollTo({ left, behavior: 'instant' });
  });
</script>

<svelte:head>
  <title>{m.adm_page_title()}</title>
</svelte:head>

<div class="admin-root">
  <aside class="sidebar">
    <div class="brand"><ShieldCheck size={22} /> {m.adm_brand()}</div>
    <nav bind:this={tabStrip}>
      {#each links as l (l.href)}
        {@const Icon = l.icon}
        <a class:active={page.url.pathname === l.href} href={l.href}>
          <span class="icon"><Icon size={20} /></span>
          <span>{l.label()}</span>
        </a>
      {/each}
    </nav>
    <div class="meta">
      <a href="/" class="back-home">← {m.adm_back_site()}</a>
      <small>{m.adm_version({ version: __APP_VERSION__ })}</small>
    </div>
  </aside>

  <!-- A div, not a <main>: the root layout's <main> is the page's one landmark (#10). -->
  <div class="content admin-shell">
    {@render children()}
  </div>
</div>

<style>
  .admin-root {
    display: flex;
    min-height: 100vh;
    background: var(--bg-primary);
    color: var(--text-primary);
    gap: 0;
    border-radius: 1.5rem;
  }

  .sidebar {
    width: 260px;
    padding: 1.5rem 1rem;
    background: var(--bg-secondary);
    border-right: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    position: sticky;
    top: 0;
    height: 100vh;
    border-radius: 1.5rem;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-weight: 700;
    font-size: 1.25rem;
    margin-bottom: 2rem;
    color: var(--accent);
    padding: 0.5rem;
  }

  nav {
    flex: 1;
  }

  nav a {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.75rem 1rem;
    border-radius: var(--radius-sm);
    color: var(--text-secondary);
    text-decoration: none;
    margin-bottom: 0.25rem;
    transition: all 0.2s var(--ease);
    font-weight: 500;
    font-size: 0.9375rem;
  }

  nav a:hover {
    background: var(--bg-tertiary);
    color: var(--text-primary);
  }

  nav a.active {
    background: var(--accent);
    color: white;
    font-weight: 600;
  }

  .icon {
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 1.5rem;
  }

  .meta {
    margin-top: auto;
    padding-top: 1rem;
    border-top: 1px solid var(--border);
    color: var(--text-muted);
    font-size: 0.875rem;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .back-home {
    color: var(--accent);
    text-decoration: none;
    font-weight: 500;
    transition: all 0.2s var(--ease);
  }

  .back-home:hover {
    color: var(--text-primary);
  }

  .content {
    flex: 1;
    /* min-width:0 lets this flex item shrink below its intrinsic content width.
       Without it, a wide child (e.g. the api-keys min-width:700px table) forces
       the whole page to scroll horizontally instead of scrolling inside its own
       overflow-x:auto wrapper. */
    min-width: 0;
    padding: 0;
    max-width: 100%;
    overflow-y: auto;
  }

  @media (max-width: 768px) {
    /* Stack: sidebar becomes a horizontal, scrollable top bar so the content
       area gets the full viewport width (no more 200px column eating the screen). */
    .admin-root {
      flex-direction: column;
      border-radius: 0;
    }

    .sidebar {
      width: 100%;
      height: auto;
      position: sticky;
      top: 0;
      z-index: 50;
      flex-direction: row;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
      padding: 0.6rem 0.75rem;
      border-right: none;
      border-bottom: 1px solid var(--border);
      border-radius: 0;
    }

    .brand {
      margin-bottom: 0;
      flex-shrink: 0;
      font-size: 1.1rem;
    }

    /* Two rows: the brand and the way back on the first, the section tabs alone on the second.
       One row left the tabs a ~130px window between the two (a tab cut mid-word, the "back"
       link pressed against it). */
    nav {
      order: 3;
      flex: 1 1 100%;
      min-width: 0;
      display: flex;
      flex-direction: row;
      gap: 0.4rem;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      scrollbar-width: none;
    }

    nav::-webkit-scrollbar {
      display: none;
    }

    nav a {
      margin-bottom: 0;
      padding: 0.5rem 0.75rem;
      white-space: nowrap;
      flex-shrink: 0;
    }

    /* Footer meta collapses into the bar: keep the "back to site" link at the
       end, drop the version line and the top border/spacing. */
    .meta {
      order: 2;
      margin-top: 0;
      margin-left: auto;
      padding-top: 0;
      border-top: none;
      flex-shrink: 0;
      flex-direction: row;
      align-items: center;
    }

    .meta small {
      display: none;
    }

    .back-home {
      white-space: nowrap;
      font-size: 0.85rem;
    }
  }

  /* Force sidebar visible in case some pages override it (diagnostic / fallback) */
  :global(.sidebar) {
    display: flex !important;
    opacity: 1 !important;
    visibility: visible !important;
    transform: none !important;
    z-index: 50 !important;
  }
</style>
