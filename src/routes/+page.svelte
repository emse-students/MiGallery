<script lang="ts">
  import { page } from '$app/state';
  import type { User } from '#lib/types/api.ts';
  import { LogIn, UserPlus } from '@lucide/svelte';
  import BackgroundBlobs from '#lib/components/BackgroundBlobs.svelte';
  import { fade, fly } from 'svelte/transition';
  import { m } from '#lib/paraglide/messages.js';
  import { loginUrlWithRedirect, REDIRECT_PARAM } from '#lib/auth-redirect.ts';
  import { greetingAt } from '#lib/first-paint.ts';
  import InfoTip from '#lib/components/InfoTip.svelte';

  let user = $derived(page.data.session?.user as User | undefined);
  let isAuthenticated = $derived(!!user);
  let hasIdPhotos = $derived(!!user?.face_enrolled);

  // Read from the layout's one draw, never from `new Date()`: the server's clock and the browser's
  // used to disagree, and the greeting flipped once the page hydrated (see `#lib/first-paint.ts`).
  let greeting = $derived.by(() => {
    const name = user?.first_name || user?.name || '';
    const g = greetingAt(page.data.firstPaint.at);
    if (g.kind === 'day') return m.greeting_day({ name });
    if (g.kind === 'evening') return m.greeting_evening({ name });
    return [m.greeting_night_0, m.greeting_night_1, m.greeting_night_2][g.variant]({ name });
  });

  function handleSignIn() {
    // A guard that bounced someone here left the page they asked for in the
    // URL - hand it to the login so the round trip comes back to it.
    window.location.href = loginUrlWithRedirect(page.url.searchParams.get(REDIRECT_PARAM));
  }
</script>

<svelte:head>
  <title>{m.home_page_title()}</title>
</svelte:head>

<!-- A div, not a <main>: the layout's <main> is the landmark and the page container (#10). -->
<div class="home-main">
  <BackgroundBlobs />

  <div class="content-wrapper" in:fade={{ duration: 800 }}>
    <header class="header">
      <div class="logo-container">
        <img
          src="/logo.webp"
          alt="MiGallery Logo"
          class="logo"
          width="256"
          height="256"
          fetchpriority="high"
        />
      </div>
      <h1>MiGallery</h1>
      <p class="tagline">by MiTV</p>
    </header>

    <div class="actions-container" in:fly={{ y: 20, duration: 800, delay: 200 }}>
      {#if !isAuthenticated}
        <div class="card surface">
          <div class="title-row">
            <h2>{m.home_welcome_title()}</h2>
            <InfoTip text={m.home_alumni_note()} />
          </div>
          <p>{m.home_welcome_sub()}</p>
          <p>{m.home_about()}</p>
          <button type="button" onclick={handleSignIn} class="btn primary">
            <LogIn size={20} />
            {m.home_signin()}
          </button>
        </div>
      {:else if !hasIdPhotos}
        <div class="card surface warning">
          <div class="icon-wrapper">
            <UserPlus size={32} />
          </div>
          <h2>{greeting}</h2>
          <p>
            {m.home_finish_profile()}
          </p>
          <a href="/parametres" class="btn primary">{m.home_configure_profile()}</a>
        </div>
      {:else}
        <div class="surface card">
          <h2>{greeting}</h2>
        </div>
      {/if}
    </div>
  </div>
</div>

<style>
  :global(body) {
    margin: 0;
    font-family: 'Inter', system-ui, sans-serif;
    background-color: var(--bg-primary, #0f172a);
    color: var(--text-primary, white);
    overflow-x: hidden;
  }

  /* Exactly the layout's content box, so the card is centred and the landing never scrolls
     (ui-redesign #23): main's min-height less its two paddings (the bottom one includes the
     bottom bar, 0 when signed out). */
  .home-main {
    position: relative;
    min-height: calc(
      100svh - var(--topbar-height) - 2 * var(--mobile-nav-height) - 2 * var(--container-padding)
    );
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    border-radius: 1.5rem;
  }

  /* --- Content --- */
  .content-wrapper {
    position: relative;
    z-index: 10;
    text-align: center;
    padding: 2rem;
    max-width: 600px;
    width: 100%;
  }

  .header {
    margin-bottom: 3rem;
  }

  .logo {
    display: block;
    width: 120px;
    height: auto;
    margin: 0 auto;
  }

  h1 {
    font-size: 3rem;
    font-weight: 800;
    margin: 0.5rem 0 0;
    color: var(--text-primary);
  }

  .tagline {
    font-size: 1.2rem;
    color: var(--text-secondary, #94a3b8);
    margin-top: 0;
    letter-spacing: 2px;
    text-transform: uppercase;
  }

  /* --- Cards --- */
  .card {
    padding: 2rem;
    border-radius: 1.5rem;
    text-align: center;
    transition: transform 0.3s ease;
  }

  .surface {
    background: var(--surface);
    border: 1px solid var(--surface-border);
  }

  .surface:hover {
    border-color: var(--surface-border-hover);
  }

  .card h2 {
    margin: 0 0 0.5rem;
    font-size: 1.5rem;
    color: var(--text-primary);
  }

  .card p {
    color: var(--text-secondary);
    margin-bottom: 1.5rem;
    line-height: 1.6;
  }

  /* A flex box, not inline content: lucide's svg is a block, so `text-align: center` left it on the
     card's left edge under a centred heading. */
  .icon-wrapper {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 3.5rem;
    height: 3.5rem;
    margin: 0 auto 1rem;
    border-radius: 50%;
    background: color-mix(in srgb, var(--warning) 15%, transparent);
    color: var(--warning);
  }

  .title-row {
    justify-content: center;
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
</style>
