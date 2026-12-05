<script lang="ts">
  import { onDestroy } from "svelte";
  import { ImportAnalyzer } from "./analysis";
  import {
    fileIssue,
    type DisplayEntry,
    meetsGuide,
    PAGE_SIZE,
    resultsCsv,
    type Entry,
  } from "./results";

  import Workspace from "./Workspace.svelte";
  import ReportTable from "./ReportTable.svelte";
  import Pager from "./Pager.svelte";
  let entries = $state<Entry[]>([]);

  let active = $state(false);
  let stopping = false;
  let page = $state(0);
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

  function addFiles(files: File[]) {
    if (active || !files.length) return;
    for (const file of files) {
      const reason = fileIssue(file);
      entries.push({
        id: nextId++,
        file,
        result: reason
          ? { status: "error", reason, retryable: false }
          : { status: "ready" },
      });
    }
    announcement = `Added ${files.length} files.`;
  }

  async function run(selected: Entry[]) {
    if (active || !selected.length) return;
    active = true;
    stopping = false;
    try {
      for (const entry of selected) {
        if (stopping) break;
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

  function togglePreview(row: DisplayEntry) {
    const entry = entries.find((entry) => entry.id === row.id)!;
    const wasOpen = preview?.id === entry.id;
    closePreview();
    if (!wasOpen)
      preview = { id: entry.id, url: URL.createObjectURL(entry.file) };
  }

  function clearBatch() {
    closePreview();
    entries = [];
    page = 0;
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

<Workspace disabled={active} onfiles={addFiles}>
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
            <button class="primary" type="button" onclick={() => run(ready)}>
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
      <ReportTable
        entries={entries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)}
        busy={active}
        {preview}
        onpreview={togglePreview}
        onclosepreview={closePreview}
        onretry={(row) => run(entries.filter((entry) => entry.id === row.id))}
      />
      <Pager
        {page}
        total={entries.length}
        onchange={(value) => (page = value)}
      />
    {:else}
      <div class="empty">
        Add videos to start a batch. Results and the CSV download will appear
        here.
      </div>
    {/if}
  </section>
</Workspace>
