<script setup>
import { data } from './decisions.data'
</script>

# Architecture decisions

Significant tradeoffs are recorded as numbered architecture decision records (ADRs) in [docs/decisions](https://github.com/aurimasniekis/go-ledger/tree/main/docs/decisions). An accepted ADR is not rewritten; a new one supersedes it. This index is generated from the files when the site is built.

<table>
  <thead><tr><th>ADR</th><th>Title</th><th>Status</th></tr></thead>
  <tbody>
    <tr v-for="a in data" :key="a.number">
      <td><a :href="a.url">{{ a.number }}</a></td>
      <td>{{ a.title }}</td>
      <td>{{ a.status }}</td>
    </tr>
  </tbody>
</table>
