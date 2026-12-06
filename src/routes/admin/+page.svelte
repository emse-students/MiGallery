<script lang="ts">
  import { ChevronRight, ShieldCheck } from '#lib/icons.ts';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import { ADMIN_GROUPS, entriesOf } from '#lib/admin/admin-sections.ts';
  import { m } from '#lib/paraglide/messages.js';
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
  {#each ADMIN_GROUPS as group (group.key)}
    {@const GroupIcon = group.icon}
    <section class="hub-group" id="group-{group.key}" data-hub-group={group.key}>
      <h2><GroupIcon size={18} /> {group.label()}</h2>
      <ul class="hub-rows">
        {#each entriesOf(group.key) as entry (entry.key)}
          {@const Icon = entry.icon}
          <li>
            <a class="hub-row" href={entry.href} data-hub-row={entry.key}>
              <span class="hub-icon"><Icon size={20} /></span>
              <span class="hub-text">
                <strong>{entry.label()}</strong>
                <span>{entry.summary()}</span>
              </span>
              <ChevronRight size={18} />
            </a>
          </li>
        {/each}
      </ul>
    </section>
  {/each}
</AdminPage>

<style>
  .hub-group {
    margin-bottom: 2rem;
    scroll-margin-top: 1rem;
  }
  .hub-group h2 {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.95rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-secondary);
    margin: 0 0 0.75rem;
  }
  .hub-rows {
    list-style: none;
    margin: 0;
    padding: 0;
    background: var(--surface);
    border: 1px solid var(--surface-border);
    border-radius: var(--radius-lg);
    overflow: hidden;
  }
  .hub-rows li + li {
    border-top: 1px solid var(--border);
  }
  .hub-row {
    display: flex;
    align-items: center;
    gap: 1rem;
    padding: 0.9rem 1.1rem;
    color: var(--text-primary);
    text-decoration: none;
  }
  .hub-row:hover {
    background: var(--bg-tertiary);
  }
  .hub-icon {
    display: flex;
    color: var(--accent);
  }
  .hub-text {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    flex: 1;
    min-width: 0;
  }
  .hub-text span {
    font-size: 0.88rem;
    color: var(--text-secondary);
  }
</style>
