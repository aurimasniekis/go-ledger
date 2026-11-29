<script setup lang="ts">
import { computed } from 'vue'
import { withBase } from 'vitepress'

// One real screenshot in both themes; the image matching the site's theme is displayed. The images come from
// site/scripts/screenshots.mjs (captured at 2x) and are inventoried in docs/SCREENSHOTS.md (checked by scripts/check-shots.mjs).
// width: the display width in CSS pixels for a narrow (phone) image, so it is never stretched past its natural size.
const props = defineProps<{ name: string; alt: string; caption?: string; width?: number }>()
const style = computed(() => (props.width ? { maxWidth: props.width + 'px' } : undefined))
</script>

<template>
  <figure class="shot" :style="style">
    <img class="shot-light" :src="withBase(`/screenshots/${name}-light.webp`)" :alt="alt" loading="lazy" decoding="async" />
    <img class="shot-dark" :src="withBase(`/screenshots/${name}-dark.webp`)" :alt="alt" loading="lazy" decoding="async" />
    <figcaption v-if="caption">{{ caption }}</figcaption>
  </figure>
</template>
