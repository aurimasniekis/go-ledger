<!-- Structure adapted from go-hallpass's Flow.vue (Apache-2.0, same author). -->
<template>
  <figure class="ld-flow">
    <svg viewBox="0 0 900 330" role="img" aria-labelledby="ld-flow-title">
      <title id="ld-flow-title">
        Ledger imports read-only bank data, keeps your commitments and corrections beside it, and shows the month and
        the outlook per currency. It never presents money as safe to spend.
      </title>
      <defs>
        <marker id="ld-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0,0 L10,5 L0,10 z" class="ld-flow-arrowhead" />
        </marker>
      </defs>

      <!-- bank -->
      <rect x="10" y="40" width="190" height="96" rx="12" class="ld-flow-box" />
      <text x="105" y="80" class="ld-flow-title">Your bank</text>
      <text x="105" y="104" class="ld-flow-sub">via Enable Banking</text>
      <text x="105" y="122" class="ld-flow-sub">you authorise at the bank</text>

      <!-- ledger -->
      <rect x="320" y="20" width="260" height="136" rx="14" class="ld-flow-box ld-flow-main" />
      <text x="450" y="58" class="ld-flow-title">Ledger</text>
      <text x="450" y="84" class="ld-flow-sub">bank facts, kept as received</text>
      <text x="450" y="106" class="ld-flow-sub">your commitments and corrections</text>
      <text x="450" y="128" class="ld-flow-sub">matching · freshness · audit</text>

      <!-- outputs -->
      <rect x="700" y="40" width="190" height="96" rx="12" class="ld-flow-box" />
      <text x="795" y="80" class="ld-flow-title">Month and outlook</text>
      <text x="795" y="104" class="ld-flow-sub">paid · upcoming · overdue</text>
      <text x="795" y="122" class="ld-flow-sub">still due vs balances</text>

      <!-- arrows -->
      <line x1="200" y1="88" x2="316" y2="88" class="ld-flow-line" marker-end="url(#ld-arrow)" />
      <text x="258" y="70" class="ld-flow-label">read-only</text>
      <text x="258" y="122" class="ld-flow-label">import</text>
      <line x1="580" y1="88" x2="696" y2="88" class="ld-flow-line" marker-end="url(#ld-arrow)" />
      <text x="638" y="70" class="ld-flow-label">per currency,</text>
      <text x="638" y="122" class="ld-flow-label">dated</text>

      <!-- you -->
      <rect x="320" y="226" width="260" height="84" rx="12" class="ld-flow-box" />
      <text x="450" y="260" class="ld-flow-title">You</text>
      <text x="450" y="286" class="ld-flow-sub">web UI · CLI · API · Terraform · MCP</text>
      <line x1="450" y1="222" x2="450" y2="160" class="ld-flow-line" marker-end="url(#ld-arrow)" />
      <text x="462" y="196" class="ld-flow-label ld-flow-left">record, correct, undo</text>
    </svg>
  </figure>
</template>

<style scoped>
.ld-flow {
  margin: 24px 0;
}
svg {
  width: 100%;
  height: auto;
  font-family: var(--vp-font-family-base);
}
.ld-flow-box {
  fill: var(--vp-c-bg-soft);
  stroke: var(--vp-c-divider);
  stroke-width: 1.5;
}
.ld-flow-main {
  fill: var(--vp-c-brand-soft);
  stroke: var(--vp-c-brand-1);
  stroke-width: 2;
}
.ld-flow-title {
  text-anchor: middle;
  font-size: 19px;
  font-weight: 600;
  fill: var(--vp-c-text-1);
}
.ld-flow-sub {
  text-anchor: middle;
  font-size: 14px;
  fill: var(--vp-c-text-2);
}
.ld-flow-label {
  text-anchor: middle;
  font-size: 13px;
  fill: var(--vp-c-text-2);
}
.ld-flow-left {
  text-anchor: start;
}
.ld-flow-line {
  stroke: var(--vp-c-text-3);
  stroke-width: 2;
}
.ld-flow-arrowhead {
  fill: var(--vp-c-text-3);
}
</style>
