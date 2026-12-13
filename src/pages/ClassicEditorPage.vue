<script setup lang="ts">
import { useRouter } from 'vue-router'
import VideoTrimmer from '@/components/VideoTrimmer.vue'

const router = useRouter()
</script>

<template>
  <VideoTrimmer @open-timeline="router.push({ name: 'timeline' })" />
</template>
