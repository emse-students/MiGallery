<!--
  PersonRow.svelte - the ONE row of every admin list of people: avatar, name, up to two grey info
  lines (promo · formation · campus, then what the section adds), an optional middle block (the right
  pills) and the actions, right-aligned. Sits inside `PersonRows`.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Avatar from './Avatar.svelte';
  import { personLabel, personMeta, type PersonOption } from '#lib/person-search.ts';

  interface Props {
    person: PersonOption;
    /** The grey lines under the name; defaults to the person's promo · formation · campus. */
    lines?: string[];
    /** Small tags after the name ("you"). */
    badges?: Snippet;
    /** Between the identity and the actions: the rights of a member. */
    children?: Snippet;
    actions?: Snippet;
    testid?: string;
  }

  let { person, lines, badges, children, actions, testid }: Props = $props();
  const shownLines = $derived((lines ?? [personMeta(person)]).filter((line) => line.length > 0));
</script>

<div class="person-row" data-testid={testid}>
  <div class="identity">
    <Avatar
      userId={person.id_user}
      firstName={person.first_name}
      lastName={person.last_name}
      name={person.name}
      size={44}
    />
    <div class="identity-text">
      <div class="name-line">
        <span class="name">{personLabel(person)}</span>
        {#if badges}{@render badges()}{/if}
      </div>
      {#each shownLines as line (line)}
        <div class="info-line">{line}</div>
      {/each}
    </div>
  </div>
  {#if children}<div class="middle">{@render children()}</div>{/if}
  {#if actions}<div class="actions">{@render actions()}</div>{/if}
</div>

<style>
  .person-row {
    display: flex;
    align-items: center;
    gap: 0.75rem 1rem;
    flex-wrap: wrap;
    padding: 0.7rem 1rem;
  }
  .person-row:hover {
    background: var(--bg-secondary);
  }
  .identity {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    /* Does not grow: the space left over goes to the middle block, so a member's six right pills
       hold on one line at a laptop width instead of wrapping beside an empty gap. */
    flex: 0 1 13rem;
    min-width: 0;
  }
  .identity-text {
    min-width: 0;
  }
  .name-line {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }
  .name {
    font-weight: 600;
    color: var(--text-primary);
    overflow-wrap: anywhere;
  }
  .info-line {
    font-size: 0.82rem;
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }
  .middle {
    flex: 1 1 18rem;
    min-width: 0;
  }
  .actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 0.5rem;
    flex-wrap: wrap;
    margin-left: auto;
  }
</style>
