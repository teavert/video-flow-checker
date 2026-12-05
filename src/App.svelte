<script lang="ts">
  import { onDestroy } from "svelte";
  import { GUIDE_STEPS, ImportAnalyzer, qualityPercent } from "./analysis";
  import {
    fileIssue,
    issueLabel,
    LIMIT_FILES,
    meetsGuide,
    POSE_LABELS,
    resultReasons,
    resultsCsv,
    verdict,
    type Entry,
  } from "./results";

  let entries = $state<Entry[]>([]);
  let fileInput: HTMLInputElement;
  let active = $state(false);
  let stopping = false;
  let dragDepth = $state(0);
  let notice = $state("");
  let announcement = $state("");
  let preview = $state<{ id: number; url: string }>();
  let analyzer: ImportAnalyzer | undefined;
  let nextId = 0;

  const ready = $derived(
    entries.filter((entry) => entry.result.status === "ready"),
  );
  const eligible = $derived(
    entries.filter(
      ({ result }) => result.status === "complete" && meetsGuide(result.report),
    ).length,
  );
  const assessed = $derived(
    entries.filter(({ result }) => result.status === "complete").length,
  );
  const failed = $derived(
    entries.filter(({ result }) => result.status === "error").length,
  );
  const checking = $derived(
    entries.find(({ result }) => result.status === "checking"),
  );

  function addFiles(files: FileList | null) {
    if (active || !files?.length) return;
    if (entries.length + files.length > LIMIT_FILES) {
      const remaining = LIMIT_FILES - entries.length;
      notice = remaining
        ? `This batch has room for ${remaining} more ${remaining === 1 ? "file" : "files"}.`
        : "This batch is full. Clear it to add more videos.";
      return;
    }

    notice = "";
    entries.push(
      ...Array.from(files, (file): Entry => {
        const reason = fileIssue(file);
        return {
          id: nextId++,
          file,
          result: reason
            ? { status: "error", reason, retryable: false }
            : { status: "ready" },
        };
      }),
    );
    announcement = `Added ${files.length} ${files.length === 1 ? "file" : "files"}.`;
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    dragDepth = 0;
    addFiles(event.dataTransfer?.files ?? null);
  }

  async function run(ids: number[]) {
    if (active || !ids.length) return;
    active = true;
    stopping = false;
    notice = "";
    try {
      for (const id of ids) {
        if (stopping) break;
        const entry = entries.find((item) => item.id === id)!;
        entry.result = { status: "checking", progress: undefined };
        announcement = `Checking ${entry.file.name}.`;
        const url = URL.createObjectURL(entry.file);
        try {
          analyzer = new ImportAnalyzer();
          const report = await analyzer.analyze(url, (seconds, duration) => {
            if (
              entry.result.status === "checking" &&
              Number.isFinite(duration) &&
              duration > 0
            ) {
              entry.result.progress = Math.min(
                99,
                Math.floor((100 * seconds) / duration),
              );
            }
          });
          entry.result = stopping
            ? { status: "ready" }
            : { status: "complete", report };
        } catch (error) {
          entry.result = stopping
            ? { status: "ready" }
            : {
                status: "error",
                retryable: true,
                reason:
                  error instanceof Error
                    ? error.message
                    : "Video analysis failed. Try checking this file again.",
              };
        } finally {
          analyzer?.close();
          analyzer = undefined;
          URL.revokeObjectURL(url);
        }
      }
      announcement = stopping
        ? "Check stopped. Completed results are still available."
        : "Check finished.";
    } finally {
      active = false;
    }
  }

  function stop() {
    stopping = true;
    analyzer?.close();
  }

  function closePreview() {
    if (preview) URL.revokeObjectURL(preview.url);
    preview = undefined;
  }

  function togglePreview(entry: Entry) {
    const wasOpen = preview?.id === entry.id;
    closePreview();
    if (!wasOpen)
      preview = { id: entry.id, url: URL.createObjectURL(entry.file) };
  }

  function clearBatch() {
    closePreview();
    entries = [];
    notice = "";
    announcement = "Batch cleared.";
  }

  function downloadCsv() {
    const csv = new Blob(["\uFEFF", resultsCsv(entries)], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(csv);
    const link = document.createElement("a");
    link.href = url;
    link.download = "video-flow-results.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }

  onDestroy(() => {
    stop();
    closePreview();
  });
</script>

<header class="topbar">
  <div class="topbar-inner">
    <div class="app-label">
      <span class="app-mark" aria-hidden="true"></span> Video Flow Checker
    </div>
    <a href="https://github.com/teavert/video-flow-checker" target="_blank" rel="noopener noreferrer"
      >GitHub <span class="outbound" aria-hidden="true"></span></a
    >
  </div>
</header>

<main>
  <div class="intro">
    <h1>Check your videos</h1>
    <p>
      Review saved recordings against the five-step head-turn guide and
      picture-quality requirements.
    </p>
  </div>

  <div class="workspace">
    <section
      class="drop-area"
      class:dragging={dragDepth > 0 && !active}
      aria-labelledby="import-title"
      ondragover={(event) => event.preventDefault()}
      ondragenter={() => dragDepth++}
      ondragleave={() => (dragDepth = Math.max(0, dragDepth - 1))}
      ondrop={drop}
    >
      <span class="upload-mark" aria-hidden="true"><i></i></span>
      <h2 id="import-title">Import videos</h2>
      <p>Drop files here or choose them from your device.</p>
      <input
        type="file"
        multiple
        accept="video/mp4,video/webm,.mp4,.webm"
        hidden
        bind:this={fileInput}
        onchange={(event) => {
          addFiles(event.currentTarget.files);
          event.currentTarget.value = "";
        }}
      />
      <button
        class="primary"
        type="button"
        onclick={() => fileInput.click()}
        disabled={active}>Choose videos</button
      >
      <p class="limits">
        MP4 or WebM · 32 MiB and 3 minutes per video · Up to 100 files
      </p>
    </section>

    <aside class="guide" aria-labelledby="guide-title">
      <h2 id="guide-title">What a video needs</h2>
      <p>Complete all five poses in this order.</p>
      <ol class="poses">
        {#each GUIDE_STEPS as pose}
          <li>
            <span class="pose-mark {pose}" aria-hidden="true"
            ></span>{POSE_LABELS[pose]}
          </li>
        {/each}
      </ol>
      <div class="quality-rule">
        <strong>At least 90% usable frames</strong>
        <p>Sampled frames need one visible face and a clear picture.</p>
      </div>
      <p class="privacy">Videos stay in your browser.</p>
    </aside>
  </div>

  {#if notice}<p role="alert" class="notice">{notice}</p>{/if}
  <p class="visually-hidden" role="status">{announcement}</p>

  <section class="results" aria-labelledby="results-title">
    <div class="results-header">
      <div>
        <h2 id="results-title">Batch results</h2>
        {#if entries.length}
          <p class="summary">
            <span
              >{entries.length}
              {entries.length === 1 ? "video" : "videos"}</span
            >
            <span>{eligible} meet guide</span>
            <span>{assessed - eligible} don’t meet guide</span>
            {#if failed}<span>{failed} couldn’t be assessed</span>{/if}
          </p>
        {/if}
      </div>
      {#if entries.length}
        <div class="batch-tools">
          <button
            class="text-button"
            type="button"
            disabled={active}
            onclick={clearBatch}>Clear batch</button
          >
          <button
            type="button"
            disabled={active || assessed + failed === 0}
            onclick={downloadCsv}>Download CSV</button
          >
          {#if active}
            <button type="button" onclick={stop}>Stop check</button>
          {:else if ready.length}
            <button
              class="primary"
              type="button"
              onclick={() => run(ready.map(({ id }) => id))}
            >
              Check {ready.length}
              {ready.length === 1 ? "video" : "videos"}
            </button>
          {/if}
        </div>
      {/if}
    </div>

    {#if checking && checking.result.status === "checking"}
      <div class="analysis-progress">
        <span>Checking {checking.file.name}</span>
        <progress
          max="100"
          value={checking.result.progress}
          aria-label="Current video analysis"
        ></progress>
      </div>
    {/if}
    {#if entries.length}
      <div class="table-frame">
        <table aria-labelledby="results-title">
          <thead
            ><tr
              ><th scope="col">Video</th><th scope="col">Verdict</th><th
                scope="col">Poses</th
              ><th scope="col">Usable frames</th><th scope="col">Review</th></tr
            ></thead
          >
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
                    class:invalid={result.status === "error"}
                    >{verdict(result)}</span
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
                  {#if result.status === "complete" || result.status === "error"}
                    <details ontoggle={(event) => {
                      if (!event.currentTarget.open && preview?.id === entry.id) closePreview()
                    }}>
                      <summary
                        >Details<span class="visually-hidden">
                          for {entry.file.name}</span
                        ></summary
                      >
                      {#if result.status === "complete"}
                        <p class="detail-label">
                          {result.report.usable} of {result.report.samples} samples
                          usable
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
                          onclick={() => togglePreview(entry)}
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
                        {#if result.retryable}
                          <button
                            class="text-button"
                            type="button"
                            disabled={active}
                            onclick={() => run([entry.id])}>Try again</button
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
    {:else}
      <div class="empty">
        Add videos to start a batch. Results and the CSV download will appear
        here.
      </div>
    {/if}
  </section>
</main>
