// hls.js's smaller build (no subtitles or alternate audio, which Declutter doesn't use) has the same API as the full one.
declare module 'hls.js/light' {
  export { default } from 'hls.js';
  export * from 'hls.js';
}
