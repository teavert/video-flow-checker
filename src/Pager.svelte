<script lang="ts">
  import { PAGE_SIZE } from "./results";
  let {
    page,
    total,
    onchange,
  }: { page: number; total: number; onchange: (value: number) => void } =
    $props();
</script>

{#if total > PAGE_SIZE}
  <nav class="pager" aria-label="Results pages">
    <span
      >{page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {total}</span
    >
    <button disabled={page === 0} onclick={() => onchange(page - 1)}
      >Previous</button
    >
    <button
      disabled={(page + 1) * PAGE_SIZE >= total}
      onclick={() => onchange(page + 1)}>Next</button
    >
  </nav>
{/if}
