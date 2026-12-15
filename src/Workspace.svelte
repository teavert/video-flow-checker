<script lang="ts">
  import type { Snippet } from "svelte";
  import { GUIDE_STEPS } from "./analysis/flow";
  import { POSE_LABELS } from "./results";
  import { MAX_VIDEO_MIB } from "./shared-rules.mjs";
  let {
    local = false,
    disabled = false,
    onfiles,
    children,
  }: {
    local?: boolean;
    disabled?: boolean;
    onfiles: (files: File[]) => void;
    children: Snippet;
  } = $props();
  let fileInput: HTMLInputElement;
  let dragDepth = $state(0);
  function drop(event: DragEvent) {
    event.preventDefault();
    dragDepth = 0;
    if (!disabled) onfiles(Array.from(event.dataTransfer?.files ?? []));
  }
</script>

<header class="topbar">
  <div class="topbar-inner">
    <div class="app-label">
      <span class="app-mark" aria-hidden="true"></span> Video Flow Checker
    </div>
    <a
      href="https://github.com/teavert/video-flow-checker"
      target="_blank"
      rel="noopener noreferrer"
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
    <p class="mode-note">
      {#if local}
        Once imported, videos keep checking when you refresh or close this tab.
      {:else}
        For a queue that survives a refresh, <a
          href="https://github.com/teavert/video-flow-checker#run-the-windows-desktop-queue"
          target="_blank"
          rel="noopener noreferrer">run the local checker</a
        >.
      {/if}
    </p>
  </div>

  <div class="workspace">
    <section
      class="drop-area"
      class:dragging={dragDepth > 0 && !disabled}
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
          onfiles(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }}
      />
      <button
        class="primary"
        type="button"
        onclick={() => fileInput.click()}
        {disabled}>Choose videos</button
      >
      <p class="limits">MP4 or WebM · {MAX_VIDEO_MIB} MiB and 3 minutes per video</p>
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
      <p class="privacy">
        {local
          ? "Videos stay on this computer."
          : "Videos stay in your browser."}
      </p>
    </aside>
  </div>

  {@render children()}
</main>
