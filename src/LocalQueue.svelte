<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import Workspace from "./Workspace.svelte";
  import Pager from "./Pager.svelte";
  import ReportTable from "./ReportTable.svelte";
  import { PAGE_SIZE, type DisplayEntry } from "./results";
  import {
    request,
    sameFile,
    transfer,
    displayEntry,
    fileKey,
    matchResumes,
    QueueRequestError,
    type QueueItem,
    type QueueSnapshot,
  } from "./local-client";

  let snapshot = $state.raw<QueueSnapshot>();
  let page = $state(0);
  let notice = $state("");
  let connection = $state("");
  let busy = $state(false);
  let registrations = $state(0);
  let preview = $state<{ id: string; url: string }>();
  let picker: HTMLInputElement;
  let selection: { action: "preview" | "resume"; row?: QueueItem };
  const sources = new Map<string, File>();
  const transfers = new SvelteSet<string>();
  const lifetime = new AbortController();
  let transferController = new AbortController();
  let snapshotPage = -1;
  let snapshotJson = "";
  let registerTail = Promise.resolve();
  let transferTail = Promise.resolve();
  let readNumber = 0;
  let pollTimer: ReturnType<typeof setTimeout>;
  const rows = $derived(
    snapshot?.entries.map((row) => displayEntry(row, transfers.has(row.id))) ??
      [],
  );
  const message = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

  async function refresh() {
    const number = ++readNumber;
    const requestedPage = page;
    try {
      const state = await request<QueueSnapshot>(
        `/api/queue?offset=${requestedPage * PAGE_SIZE}&limit=${PAGE_SIZE}`,
        { signal: lifetime.signal },
      );
      if (
        number !== readNumber ||
        requestedPage !== page ||
        lifetime.signal.aborted
      )
        return;
      const lastPage = Math.max(0, Math.ceil(state.total / PAGE_SIZE) - 1);
      if (page > lastPage) {
        page = lastPage;
        return void refresh();
      }
      // Revision numbers can restart with the service, and different pages share one revision.
      const rendered = JSON.stringify(state);
      if (snapshotPage !== requestedPage || snapshotJson !== rendered) {
        snapshotPage = requestedPage;
        snapshotJson = rendered;
        snapshot = state;
      }
      connection = "";
    } catch (error) {
      if (!lifetime.signal.aborted && number === readNumber)
        connection = "Couldn’t reach the local queue. " + message(error);
    }
  }

  onMount(() => {
    async function poll() {
      if (lifetime.signal.aborted) return;
      await refresh();
      if (!lifetime.signal.aborted) pollTimer = setTimeout(poll, 900);
    }
    void poll();
  });
  onDestroy(() => {
    lifetime.abort();
    clearTimeout(pollTimer);
    closePreview();
  });

  function resumeTransfers(): AbortSignal {
    if (transferController.signal.aborted)
      transferController = new AbortController();
    return AbortSignal.any([lifetime.signal, transferController.signal]);
  }

  function uploadError(error: unknown, prefix: string) {
    if (error instanceof QueueRequestError && error.status === 507)
      transferController.abort();
    notice = prefix + message(error);
  }

  function sendFile(row: QueueItem, file: File, signal: AbortSignal) {
    sources.set(row.id, file);
    if (signal.aborted || row.status !== "uploading" || transfers.has(row.id))
      return;
    transfers.add(row.id);
    transferTail = transferTail.then(async () => {
      try {
        if (!signal.aborted) await transfer(row, file, signal);
      } catch (error) {
        if (!signal.aborted) uploadError(error, row.name + " · ");
      } finally {
        transfers.delete(row.id);
        if (!transfers.size && !lifetime.signal.aborted) await refresh();
      }
    });
  }

  function addFiles(files: File[]) {
    if (!files.length) return;
    const signal = resumeTransfers();
    registrations++;
    notice = "";
    registerTail = registerTail
      .then(async () => {
        // Register names before copying bytes so interrupted transfers are visible on reload.
        for (let start = 0; start < files.length; start += 100) {
          const group = files.slice(start, start + 100);
          const manifest = group.map(({ name, type, size, lastModified }) => ({
            id: crypto.randomUUID(),
            name,
            type,
            size,
            lastModified,
          }));
          const added = await request<{ entries: QueueItem[] }>(
            "/api/imports",
            {
              method: "POST",
              signal: lifetime.signal,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ files: manifest }),
            },
          );
          for (const [index, row] of added.entries.entries())
            sendFile(row, group[index], signal);
        }
        await refresh();
      })
      .catch((error) => {
        if (!lifetime.signal.aborted) uploadError(error, "Import stopped. ");
      })
      .finally(() => {
        registrations--;
      });
  }

  async function action(name: "start" | "pause" | "clear") {
    if (busy) return;
    busy = true;
    notice = "";
    try {
      await request("/api/queue/" + name, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (name === "clear") {
        closePreview();
        sources.clear();
        page = 0;
      }
      await refresh();
    } catch (error) {
      notice = message(error);
    } finally {
      busy = false;
    }
  }

  function closePreview() {
    if (preview) URL.revokeObjectURL(preview.url);
    preview = undefined;
  }
  function showPreview(id: string, file: File) {
    closePreview();
    preview = { id, url: URL.createObjectURL(file) };
  }
  function chooseOriginal(
    action: "preview" | "resume",
    display: DisplayEntry | undefined = undefined,
  ) {
    const row = display && snapshot?.entries.find((r) => r.id === display.id);
    if (display && !row) return;
    if (action === "preview" && row) {
      if (preview?.id === row.id) return closePreview();
      const file = sources.get(row.id);
      if (file) return showPreview(row.id, file);
    }
    selection = { action, row };
    picker.multiple = !row;
    picker.value = "";
    picker.click();
  }

  async function reselect(files: File[]) {
    if (!files.length) return;
    notice = "";
    const { action, row } = selection;
    let signal = lifetime.signal;
    try {
      if (row) {
        if (!sameFile(row, files[0]))
          throw new Error("Choose the original file for " + row.name + ".");
        if (action === "preview") {
          sources.set(row.id, files[0]);
          showPreview(row.id, files[0]);
        } else {
          sendFile(row, files[0], resumeTransfers());
        }
        return;
      }
      signal = resumeTransfers();
      const pending: QueueItem[] = [];
      const selectedKeys = new Set(files.map(fileKey));
      for (let offset = 0; ; ) {
        const part = await request<{ entries: QueueItem[]; total: number }>(
          `/api/imports?offset=${offset}&limit=100`,
          { signal },
        );
        pending.push(
          ...part.entries.filter(
            (item) =>
              !transfers.has(item.id) && selectedKeys.has(fileKey(item)),
          ),
        );
        offset += part.entries.length;
        if (!part.entries.length || offset >= part.total) break;
      }
      const matches = await matchResumes(pending, files, signal);
      for (const { row, file } of matches) sendFile(row, file, signal);
      const unmatched = files.length - matches.length;
      if (unmatched)
        notice = `${unmatched} selected file(s) could not be matched to an unfinished import. Use Reselect file on the corresponding row.`;
    } catch (error) {
      if (!signal.aborted) notice = message(error);
    }
  }
</script>

<Workspace local onfiles={addFiles} disabled={!snapshot || busy}>
  <input
    hidden
    bind:this={picker}
    type="file"
    accept=".mp4,.webm,video/mp4,video/webm"
    onchange={(e) => void reselect(Array.from(e.currentTarget.files ?? []))}
  />
  {#if connection}<p class="notice" role="alert">{connection}</p>{/if}
  {#if notice}<p class="notice" role="alert">{notice}</p>{/if}
  <section class="results" aria-labelledby="results-title">
    <div class="results-header">
      <div>
        <h2 id="results-title">Local queue</h2>
        {#if snapshot?.total}
          <p class="summary" aria-live="polite">
            <span
              >{snapshot.total}
              {snapshot.total === 1 ? "video" : "videos"}</span
            >
            <span>{snapshot.counts.done + snapshot.counts.error} finished</span>
            <span>{snapshot.counts.queued} queued</span>
            {#if snapshot.counts.uploading}<span
                >{snapshot.counts.uploading} importing</span
              >{/if}
            {#if snapshot.counts.done}<span>{snapshot.eligible} meet guide</span
              >{/if}
          </p>
        {/if}
      </div>
      {#if snapshot?.total}
        <div class="batch-tools">
          <button
            class="text-button"
            disabled={busy ||
              !!snapshot.active.length ||
              !!registrations ||
              !!transfers.size}
            onclick={() => action("clear")}>Clear batch</button
          >
          <button
            onclick={() => {
              location.href = "/api/results.csv";
            }}>Download CSV</button
          >
          {#if snapshot.counts.uploading > transfers.size}
            <button onclick={() => chooseOriginal("resume")}
              >Resume imports</button
            >
          {/if}
          {#if snapshot.running}
            <button disabled={busy} onclick={() => action("pause")}
              >Pause queue</button
            >
          {:else}
            <button
              class="primary"
              disabled={busy ||
                !(snapshot.counts.queued || snapshot.counts.uploading)}
              onclick={() => action("start")}>Start queue</button
            >
          {/if}
        </div>
      {/if}
    </div>
    {#if registrations}<p role="status">
        Adding selected files to the queue…
      </p>{/if}
    {#if snapshot}
      {#each snapshot.active as job (job.id)}
        <div class="analysis-progress">
          <span>Checking {job.name}</span><progress
            max="100"
            value={job.progress ?? undefined}
            aria-label={"Checking " + job.name}
          ></progress>
        </div>
      {/each}
      {#if snapshot.total}
        <ReportTable
          entries={rows}
          {preview}
          onpreview={(row) => chooseOriginal("preview", row)}
          onclosepreview={closePreview}
          onresume={(row) => chooseOriginal("resume", row)}
        />
        <Pager
          {page}
          total={snapshot.total}
          onchange={(value) => {
            page = value;
            closePreview();
            void refresh();
          }}
        />
      {:else}
        <div class="empty">
          Add videos to start a batch. Results stay on this computer until you
          clear the queue.
        </div>
      {/if}
    {:else if !connection}
      <p>Opening the local queue…</p>
    {/if}
  </section>
</Workspace>
