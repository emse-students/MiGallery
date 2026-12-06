<script lang="ts">
  import { UserSearch } from '#lib/icons.ts';
  import AdminPage from '#lib/components/AdminPage.svelte';
  import { adminEntry } from '#lib/admin/admin-sections.ts';
  import { ruleText } from '#lib/admin/visibility-text.ts';
  import { getLocale } from '#lib/paraglide/runtime.js';
  import { m } from '#lib/paraglide/messages.js';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();
  const section = adminEntry('voir-en-tant-que');

  let chosen = $state('');
  const result = $derived(data.result && !data.result.unknown ? data.result : null);
  const open = $derived(result ? result.rows.filter((r) => r.allowed).length : 0);
</script>

<svelte:head>
  <title>{section.label()} - {m.adm_page_title()}</title>
</svelte:head>

<AdminPage title={section.label()} subtitle={section.summary()} icon={UserSearch} maxWidth="1000px">
  <p class="text-muted note" data-testid="vet-readonly">{m.vet_readonly()}</p>

  <!-- A GET form: the choice is in the address, nothing is sent that writes. -->
  <form class="picker" method="GET">
    <label for="vet-user">{m.vet_pick()}</label>
    <select id="vet-user" name="u" class="text-input" bind:value={chosen}>
      <option value="" disabled>{m.vet_member_ph()}</option>
      <option value="visitor">{m.vet_visitor()}</option>
      {#each data.members as member (member.id_user)}
        <option value={member.id_user}>{member.name}</option>
      {/each}
    </select>
    <button type="submit" class="btn primary" disabled={!chosen}>{m.vet_show()}</button>
  </form>

  {#if data.result?.unknown}
    <p class="warn" role="alert">{m.vet_unknown()}</p>
  {:else if result}
    <h2>
      {m.vet_result_title({ who: result.label || m.vet_result_visitor() })}
    </h2>
    <p class="text-muted">{m.vet_count({ open, total: result.rows.length })}</p>
    {#if result.as !== 'visitor'}
      <p>
        <a class="btn" href="/admin/login-as?u={encodeURIComponent(result.as)}">
          {m.vet_act_as()}
        </a>
      </p>
    {/if}
    <ul class="albums">
      {#each result.rows as row (row.id)}
        <li class="album" class:closed={!row.allowed} data-allowed={row.allowed}>
          <div class="album-head">
            <strong>{row.name}</strong>
            <span class="pill">{row.allowed ? m.vet_open() : m.vet_closed()}</span>
            {#if row.allowed && !row.listed}
              <span class="pill" data-testid="vet-hidden">{m.vet_hidden()}</span>
            {/if}
          </div>
          <p class="why">{ruleText(row.rule, getLocale())}</p>
        </li>
      {/each}
    </ul>
  {/if}
</AdminPage>

<style>
  .note {
    margin: 0 0 1rem;
    font-size: 0.9rem;
  }
  .picker {
    display: flex;
    gap: 0.75rem;
    align-items: center;
    flex-wrap: wrap;
    margin-bottom: 1.5rem;
  }
  .picker label {
    font-weight: 600;
    color: var(--text-secondary);
  }
  .text-input {
    padding: 0.6rem 0.9rem;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    color: var(--text-primary);
    min-width: 14rem;
  }
  h2 {
    font-size: 1.1rem;
    margin: 0 0 0.25rem;
  }
  .albums {
    list-style: none;
    margin: 1rem 0 0;
    padding: 0;
    display: grid;
    gap: 0.6rem;
  }
  .album {
    padding: 0.7rem 1rem;
    background: var(--surface);
    border: 1px solid var(--surface-border);
    border-left: 4px solid var(--success);
    border-radius: var(--radius-md);
  }
  .album.closed {
    border-left-color: var(--text-secondary);
    opacity: 0.85;
  }
  .album-head {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .pill {
    font-size: 0.75rem;
    padding: 0.1rem 0.5rem;
    border-radius: 999px;
    background: var(--bg-tertiary);
    color: var(--text-secondary);
  }
  .why {
    margin: 0.3rem 0 0;
    font-size: 0.88rem;
    color: var(--text-secondary);
  }
  .warn {
    color: var(--warning, var(--text-primary));
  }
</style>
