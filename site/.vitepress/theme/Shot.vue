<script setup lang="ts">
import { computed } from 'vue'
import { withBase } from 'vitepress'

// One real screenshot in both themes; the image matching the site's theme is displayed, and a link opens it full size
// in the same tab (the desktop images are small in the guide column). The images come from site/scripts/screenshots.mjs
// (captured at 2x) and are inventoried in docs/SCREENSHOTS.md (checked by scripts/check-shots.mjs).
// width: the display width in CSS pixels for a narrow (phone) image, so it is never stretched past its natural size.
const props = defineProps<{ name: string; alt: string; caption?: string; width?: number }>()
const style = computed(() => (props.width ? { maxWidth: props.width + 'px' } : undefined))
const light = computed(() => withBase(`/screenshots/${props.name}-light.webp`))
const dark = computed(() => withBase(`/screenshots/${props.name}-dark.webp`))
</script>

<template>
  <figure class="shot" :style="style">
    <a class="shot-link shot-light" :href="light" :aria-label="`Open the full-size image: ${alt}`" title="Open the full-size image">
      <img :src="light" :alt="alt" loading="lazy" decoding="async" />
    </a>
    <a class="shot-link shot-dark" :href="dark" :aria-label="`Open the full-size image: ${alt}`" title="Open the full-size image">
      <img :src="dark" :alt="alt" loading="lazy" decoding="async" />
    </a>
    <figcaption v-if="caption">{{ caption }}</figcaption>
  </figure>
</template>
