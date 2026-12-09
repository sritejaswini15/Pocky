/**
 * Serves Tesseract's files from Pocky's own origin, so receipt OCR never reaches a CDN or any
 * other server: its web worker, its WebAssembly core (the three LSTM builds; the worker picks the
 * one the device supports) and the English model. In development they are served from
 * node_modules; in a build they are copied into dist/ocr/. Their paths carry the package versions,
 * so a host can cache them for good, and the app reads them from `virtual:ocr-assets`.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { Plugin } from 'vite'

const VIRTUAL = 'virtual:ocr-assets'
const RESOLVED = `\0${VIRTUAL}`
/** The English model built for the LSTM engine alone (the smallest that reads well). */
const MODEL = '4.0.0_best_int'
const CORE_BUILDS = ['tesseract-core-relaxedsimd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-lstm.wasm.js']

interface OcrAsset {
  /** Served at, under the app's base. */
  path: string
  file: string
  type: string
}

function packageDir(from: string, name: string): { dir: string; version: string } {
  const json = createRequire(from).resolve(`${name}/package.json`)
  return { dir: dirname(json), version: (JSON.parse(readFileSync(json, 'utf8')) as { version: string }).version }
}

export function ocrAssets(from = import.meta.url) {
  const tesseract = packageDir(from, 'tesseract.js')
  // The core is tesseract.js's own dependency: the version it was built against.
  const core = packageDir(join(tesseract.dir, 'package.json'), 'tesseract.js-core')
  const eng = packageDir(from, '@tesseract.js-data/eng')
  const workerPath = `ocr/tesseract-${tesseract.version}/worker.min.js`
  const corePath = `ocr/tesseract-core-${core.version}`
  const langPath = `ocr/eng-${eng.version}-${MODEL}`
  const assets: OcrAsset[] = [
    { path: workerPath, file: join(tesseract.dir, 'dist', 'worker.min.js'), type: 'text/javascript' },
    ...CORE_BUILDS.map((name) => ({ path: `${corePath}/${name}`, file: join(core.dir, name), type: 'text/javascript' })),
    { path: `${langPath}/eng.traineddata.gz`, file: join(eng.dir, MODEL, 'eng.traineddata.gz'), type: 'application/octet-stream' },
  ]
  const engine = `tesseract.js ${tesseract.version} · eng ${MODEL}`
  return { workerPath, corePath, langPath, cacheKey: `pocky-ocr/eng-${eng.version}-${MODEL}`, engine, assets }
}

export function ocrAssetsPlugin(): Plugin {
  const ocr = ocrAssets()
  let base = '/'
  return {
    name: 'pocky-ocr-assets',
    configResolved(config) {
      base = config.base
    },
    resolveId(id) {
      return id === VIRTUAL ? RESOLVED : null
    },
    load(id) {
      if (id !== RESOLVED) return null
      return [
        `export const workerPath = ${JSON.stringify(base + ocr.workerPath)}`,
        `export const corePath = ${JSON.stringify(base + ocr.corePath)}`,
        `export const langPath = ${JSON.stringify(base + ocr.langPath)}`,
        `export const cacheKey = ${JSON.stringify(ocr.cacheKey)}`,
        `export const engine = ${JSON.stringify(ocr.engine)}`,
      ].join('\n')
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = decodeURIComponent((req.url ?? '').split('?')[0]!)
        const asset = ocr.assets.find((a) => base + a.path === path)
        if (!asset) return next()
        res.setHeader('Content-Type', asset.type)
        res.setHeader('Cache-Control', 'no-cache')
        res.end(readFileSync(asset.file))
      })
    },
    generateBundle() {
      for (const asset of ocr.assets) this.emitFile({ type: 'asset', fileName: asset.path, source: readFileSync(asset.file) })
    },
  }
}
