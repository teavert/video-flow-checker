<script lang="ts">
  import type { DisplayEntry } from "./results";
  import { GUIDE_STEPS, qualityPercent } from "./analysis";
  import { meetsGuide, verdict, resultReasons, issueLabel } from "./results";
  let {
    entries,
    busy = false,
    preview,
    onpreview,
    onclosepreview,
    onretry,
    onresume,
  }: {
    entries: DisplayEntry[];
    busy?: boolean;
    preview?: { id: string | number; url: string };
    onpreview: (entry: DisplayEntry) => void;
    onclosepreview: () => void;
    onretry?: (entry: DisplayEntry) => void;
    onresume?: (entry: DisplayEntry) => void;
  } = $props();
</script>

<div class="table-frame">
  <table aria-labelledby="results-title">
    <thead>
      <tr>
        <th scope="col">Video</th>
        <th scope="col">Verdict</th>
        <th scope="col">Poses</th>
        <th scope="col">Usable frames</th>
        <th scope="col">Review</th>
      </tr>
    </thead>
    <tbody>
      {#each entries as entry (entry.id)}
        {@const result = entry.result}
        <tr>
          <th scope="row" class="file-cell">
            <span class="file-name">{entry.file.name}</span>
            <small
              >{(entry.file.size / 1024 / 1024).toFixed(1)} MiB{result.status ===
              "complete"
                ? ` · ${(result.report.durationMs / 1000).toFixed(1)} s`
                : ""}</small
            >
          </th>
          <td data-label="Verdict">
            <span
              class="verdict"
              class:met={result.status === "complete" &&
                meetsGuide(result.report)}
              class:unmet={result.status === "complete" &&
                !meetsGuide(result.report)}
              class:invalid={result.status === "error"}>{verdict(result)}</span
            >
          </td>
          <td data-label="Poses" class="number"
            >{result.status === "complete"
              ? `${result.report.completedSteps.length} / ${GUIDE_STEPS.length}`
              : "—"}</td
          >
          <td data-label="Usable frames" class="number"
            >{result.status === "complete"
              ? `${qualityPercent(result.report)}%`
              : "—"}</td
          >
          <td class="review">
            {#if result.status === "importing"}
              <small>{Math.floor(result.uploadedBytes / 1024)} KiB saved</small>
              {#if result.needsFile}
                <button
                  type="button"
                  class="text-button"
                  onclick={() => onresume?.(entry)}>Reselect file</button>
              {/if}
            {/if}
            {#if result.status === "complete" || result.status === "error"}
              <details
                ontoggle={(event) => {
                  if (!event.currentTarget.open && preview?.id === entry.id)
                    onclosepreview();
                }}
              >
                <summary
                  >Details<span class="visually-hidden">
                    for {entry.file.name}</span
                  ></summary
                >
                {#if result.status === "complete"}
                  <p class="detail-label">
                    {result.report.usable} of {result.report.samples} samples usable
                  </p>
                  {#if result.report.completedSteps.length}
                    <p>{result.report.completedSteps.join(" → ")}</p>
                  {/if}
                  {#each resultReasons(result.report) as reason}<p>
                      {reason}
                    </p>{/each}
                  {#each [{ label: "Issues", values: result.report.issues }, { label: "Advisories", values: result.report.warnings }] as group}
                    {#if Object.keys(group.values).length}
                      <p class="detail-label">{group.label}</p>
                      <ul>
                        {#each Object.entries(group.values).sort((a, b) => b[1] - a[1]) as [issue, count]}
                          <li>{issueLabel(issue)} · {count}</li>
                        {/each}
                      </ul>
                    {/if}
                  {/each}
                  <button
                    type="button"
                    class="text-button preview-button"
                    onclick={() => onpreview(entry)}
                  >
                    {preview?.id === entry.id
                      ? "Hide preview"
                      : "Preview video"}
                  </button>
                  {#if preview?.id === entry.id}
                    <video
                      controls
                      playsinline
                      preload="metadata"
                      src={preview.url}
                      aria-label={`Preview of ${entry.file.name}`}
                      ><track kind="captions" /></video
                    >
                  {/if}
                {:else}
                  <p>{result.reason}</p>
                  {#if result.retryable && onretry}
                    <button
                      class="text-button"
                      type="button"
                      disabled={busy}
                      onclick={() => onretry?.(entry)}>Try again</button
                    >
                  {/if}
                {/if}
              </details>
            {/if}
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
</div>
