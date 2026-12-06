// Builds the app as a claude.ai Artifact: one page (CSS + JS inlined) plus the files it loads
// at runtime (fonts, MediaPipe WASM, vision models). Output: dist-artifact/
import { execSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'dist-artifact')
const tmp = join(root, 'node_modules', '.tmp', 'artifact-build')
const cache = join(root, 'node_modules', '.cache', 'roster-models')

const MODELS = {
  'face.tflite': 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
  // Person cut-out model: ormbg (Apache-2.0), official int8 ONNX export, pinned revision.
  'ormbg.onnx': 'https://huggingface.co/onnx-community/ormbg-ONNX/resolve/034e2d884afbab897e10e78fc5bb566b29533fd6/onnx/model_quantized.onnx',
  'seg.tflite': 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite',
}

rmSync(out, { recursive: true, force: true })
rmSync(tmp, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

execSync(`npx vite build --base ./ --outDir ${JSON.stringify(tmp)} --emptyOutDir`, { cwd: root, stdio: 'inherit' })

// ---- Page: inline the bundle ----
const assetsDir = join(tmp, 'assets')
const files = readdirSync(assetsDir)
const js = files.filter((f) => f.endsWith('.js'))
const css = files.filter((f) => f.endsWith('.css'))
if (js.length !== 1) throw new Error(`Expected one JS chunk, found ${js.join(', ')}`)
const style = css.map((f) => readFileSync(join(assetsDir, f), 'utf8')).join('\n').replace(/<\/style/gi, '<\\/style')
// ASCII-only output so the page renders correctly whatever charset it is served with.
const ascii = (t) => t.replace(/[\u0080-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
const script = ascii(readFileSync(join(assetsDir, js[0]), 'utf8').replace(/<\/script/gi, '<\\/script'))
const page = `<title>Roster Trifold</title>
<style>${style}</style>
<div id="root"></div>
<script type="module">${script}</script>
`
writeFileSync(join(out, 'index.html'), page)

// ---- Runtime files ----
mkdirSync(join(out, 'fonts'))
for (const f of readdirSync(join(root, 'public', 'fonts'))) if (f.endsWith('.ttf')) copyFileSync(join(root, 'public', 'fonts', f), join(out, 'fonts', f))
mkdirSync(join(out, 'mediapipe'))
const wasm = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm')
for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) copyFileSync(join(wasm, f), join(out, 'mediapipe', f))
mkdirSync(join(out, 'ort'))
copyFileSync(join(root, 'node_modules', 'onnxruntime-web', 'dist', 'ort-wasm-simd-threaded.wasm'), join(out, 'ort', 'ort-wasm-simd-threaded.wasm'))

mkdirSync(cache, { recursive: true })
for (const [name, url] of Object.entries(MODELS)) {
  const p = join(cache, name)
  if (!existsSync(p)) {
    const r = await fetch(url)
    if (!r.ok) throw new Error(`Could not download ${url}: HTTP ${r.status}`)
    writeFileSync(p, Buffer.from(await r.arrayBuffer()))
  }
}
mkdirSync(join(out, 'models'))
copyFileSync(join(cache, 'face.tflite'), join(out, 'models', 'face-model.wasm'))
// Artifacts serve only web file types and cap files at 15 MB: the models ship as opaque .wasm-typed
// byte files (fetched as raw bytes, never compiled), and the 16 MB segmenter in two halves.
const seg = readFileSync(join(cache, 'seg.tflite'))
const half = Math.ceil(seg.length / 2)
writeFileSync(join(out, 'models', 'seg-model.1.wasm'), seg.subarray(0, half))
writeFileSync(join(out, 'models', 'seg-model.2.wasm'), seg.subarray(half))
// Must match ARTIFACT_MODEL_PARTS in src/lib/cutout.ts.
const ormbg = readFileSync(join(cache, 'ormbg.onnx'))
const PARTS = 3
const part = Math.ceil(ormbg.length / PARTS)
if (part > 15 * 1024 * 1024) throw new Error('Cut-out model parts exceed the 15 MB file limit')
for (let i = 0; i < PARTS; i++) writeFileSync(join(out, 'models', `matte-model.${i + 1}.wasm`), ormbg.subarray(i * part, (i + 1) * part))

rmSync(tmp, { recursive: true, force: true })
console.log(`Artifact built in dist-artifact/ (page ${(page.length / 1024).toFixed(0)} KB)`)
