/** Where Tesseract's own files are served, from Pocky's origin (see scripts/ocr-assets-plugin.ts). */
declare module 'virtual:ocr-assets' {
  export const workerPath: string
  /** A folder: the worker loads the WebAssembly build the device supports from it. */
  export const corePath: string
  /** A folder holding eng.traineddata.gz. */
  export const langPath: string
  /** The model's key in the browser's own storage (IndexedDB), so it is downloaded once. */
  export const cacheKey: string
  /** "tesseract.js 7.0.0 · eng 4.0.0_best_int": recorded with each reading. */
  export const engine: string
}
