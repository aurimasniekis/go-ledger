<script setup lang="ts">
import { withBase } from 'vitepress'

// One real screenshot in both themes; the image matching the site's theme is displayed. The images come from
// site/scripts/screenshots.mjs and are inventoried in docs/SCREENSHOTS.md (checked by scripts/check-shots.mjs).
defineProps<{ name: string; alt: string; caption?: string; width?: number; height?: number }>()
</script>

<template>
  <figure class="shot">
    <img class="shot-light" :src="withBase(`/screenshots/${name}-light.webp`)" :alt="alt" :width="width ?? 1440" :height="height ?? 900" loading="lazy" decoding="async" />
    <img class="shot-dark" :src="withBase(`/screenshots/${name}-dark.webp`)" :alt="alt" :width="width ?? 1440" :height="height ?? 900" loading="lazy" decoding="async" />
    <figcaption v-if="caption">{{ caption }}</figcaption>
  </figure>
</template>
