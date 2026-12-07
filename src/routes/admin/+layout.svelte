<script lang="ts">
  import { page } from '$app/state';
  import { m } from '#lib/paraglide/messages.js';
  import './shared-admin.css';
  import { ChevronDown, LayoutDashboard, ShieldCheck } from '#lib/icons.ts';
  import { ADMIN_GROUPS, adminCrumbs, entriesOf, entryForPath } from '#lib/admin/admin-sections.ts';

  const crumbs = $derived(adminCrumbs(page.url.pathname));
  let { children } = $props();

  /** The page the admin is on, named on the phone's menu button (the dashboard when none matches). */
  const currentLabel = $derived(entryForPath(page.url.pathname)?.label() ?? m.adms_hub_label());

  /** On a phone the navigation is a menu behind one button; a page change closes it. */
  let menuOpen = $state(false);

  $effect(() => {
    void page.url.pathname;
    menuOpen = false;
  });
</script>

<svelte:head>
  <title>{m.adm_page_title()}</title>
</svelte:head>

<div class="admin-root">
  <aside class="sidebar">
    <div class="bar">
      <div class="brand"><ShieldCheck size={22} /> {m.adm_brand()}</div>
      <button
        type="button"
        class="menu-button"
        aria-expanded={menuOpen}
        aria-controls="admin-nav"
        onclick={() => (menuOpen = !menuOpen)}
      >
        <span class="menu-current">{currentLabel}</span>
        <ChevronDown size={18} />
      </button>
      <a href="/" class="back-home bar-back">← {m.adm_back_site()}</a>
    </div>
    <nav id="admin-nav" class:open={menuOpen} aria-label={m.adm_nav_aria()}>
      <a class:active={page.url.pathname === '/admin'} href="/admin">
        <span class="icon"><LayoutDashboard size={20} /></span>
        <span>{m.adms_hub_label()}</span>
      </a>
      {#each ADMIN_GROUPS as group (group.key)}
        <p class="group-label">{group.label()}</p>
        {#each entriesOf(group.key) as l (l.href)}
          {@const Icon = l.icon}
          <a class:active={page.url.pathname.startsWith(l.href)} href={l.href}>
            <span class="icon"><Icon size={20} /></span>
            <span>{l.label()}</span>
          </a>
        {/each}
      {/each}
    </nav>
    <div class="meta">
      <a href="/admin/documentation" class="doc-link">{m.adms_docs_label()}</a>
      <a href="/" class="back-home">← {m.adm_back_site()}</a>
      <small>{m.adm_version({ version: __APP_VERSION__ })}</small>
    </div>
  </aside>

  <!-- A div, not a <main>: the root layout's <main> is the page's one landmark (#10). -->
  <div class="content admin-shell">
    {#if crumbs.length > 1}
      <nav class="breadcrumb" aria-label={m.adms_breadcrumb()}>
        {#each crumbs as crumb, i (crumb.href)}
          {#if i > 0}<span aria-hidden="true">/</span>{/if}
          {#if i === crumbs.length - 1}
            <span aria-current="page">{crumb.label}</span>
          {:else}
            <a href={crumb.href}>{crumb.label}</a>
          {/if}
        {/each}
      </nav>
    {/if}
    {@render children()}
  </div>
</div>

<style>
  .admin-root {
    display: flex;
    align-items: flex-start;
    min-height: calc(100vh - var(--topbar-height));
    background: var(--bg-primary);
    color: var(--text-primary);
    gap: 0;
  }

  /* One navigation on the whole area: the site's own drawer steps aside (root layout), this one
     sticks under the site's top bar and scrolls on its own when the window is short. */
  .sidebar {
    width: 240px;
    flex-shrink: 0;
    padding: 1rem 0.75rem;
    background: var(--bg-secondary);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg, 1rem);
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    position: sticky;
    top: calc(var(--topbar-height) + 0.5rem);
    max-height: calc(100vh - var(--topbar-height) - 1rem);
  }

  .bar {
    display: contents;
  }

  .menu-button,
  .bar-back {
    display: none;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-weight: 700;
    font-size: 1.15rem;
    margin-bottom: 0.75rem;
    color: var(--accent);
    padding: 0.25rem 0.5rem;
  }

  .sidebar nav {
    flex: 1;
  }

  .group-label {
    margin: 0.9rem 0 0.25rem;
    padding: 0 1rem;
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--text-muted);
  }

  .sidebar nav a {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.55rem 1rem;
    border-radius: var(--radius-sm);
    color: var(--text-secondary);
    text-decoration: none;
    margin-bottom: 0.125rem;
    transition: all 0.2s var(--ease);
    font-weight: 500;
    font-size: 0.9375rem;
  }

  .sidebar nav a:hover {
    background: var(--bg-tertiary);
    color: var(--text-primary);
  }

  .sidebar nav a.active {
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
    margin-top: 0.75rem;
    padding-top: 0.75rem;
    border-top: 1px solid var(--border);
    color: var(--text-muted);
    font-size: 0.875rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .doc-link {
    color: var(--text-secondary);
    text-decoration: none;
  }

  .doc-link:hover {
    color: var(--text-primary);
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
    /* min-width:0 lets this flex item shrink below its intrinsic content width: a wide child
       scrolls inside its own overflow-x:auto wrapper instead of widening the page. */
    min-width: 0;
    padding: 0;
    max-width: 100%;
  }

  @media (max-width: 768px) {
    .admin-root {
      flex-direction: column;
      align-items: stretch;
    }

    /* A slim bar under the site's top bar: the menu button names the current page and opens the
       grouped list below it, so no label is ever cut mid-word in a scroller. */
    .sidebar {
      width: 100%;
      max-height: none;
      overflow: visible;
      top: var(--topbar-height);
      z-index: 45;
      padding: 0.5rem 0.75rem;
      border-radius: var(--radius-sm);
    }

    .bar {
      display: flex;
      align-items: center;
      gap: 0.75rem;
    }

    .brand,
    .meta {
      display: none;
    }

    .menu-button {
      display: flex;
      flex: 1;
      min-width: 0;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0.6rem 0.9rem;
      min-height: 2.75rem;
      background: var(--bg-tertiary);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      color: var(--text-primary);
      font-weight: 600;
      font-size: 0.95rem;
    }

    .menu-current {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .bar-back {
      display: inline;
      flex-shrink: 0;
      white-space: nowrap;
      font-size: 0.85rem;
    }

    .sidebar nav {
      display: none;
      position: absolute;
      left: 0;
      right: 0;
      top: 100%;
      max-height: calc(100vh - var(--topbar-height) - 4rem);
      overflow-y: auto;
      padding: 0.5rem 0.75rem 0.75rem;
      background: var(--bg-secondary);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      box-shadow: 0 12px 24px rgb(0 0 0 / 0.25);
    }

    .sidebar nav.open {
      display: block;
    }

    .sidebar nav a {
      min-height: 2.75rem;
    }
  }

  .breadcrumb {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
    padding: 0.25rem 1.5rem 0;
    max-width: 1400px;
    margin: 0 auto;
    font-size: 0.85rem;
    color: var(--text-secondary);
  }
  .breadcrumb a {
    color: var(--text-secondary);
    text-decoration: none;
  }
  .breadcrumb a:hover {
    color: var(--accent);
  }
  .breadcrumb [aria-current='page'] {
    color: var(--text-primary);
    font-weight: 600;
  }
</style>
