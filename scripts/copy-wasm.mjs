// Copies the MediaPipe and ONNX Runtime WASM runtimes into public/ so the app serves them itself (no third-party CDN needed).
import { copyFileSync, cpSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dest = join(root, 'public', 'mediapipe')
mkdirSync(dest, { recursive: true })
cpSync(join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm'), dest, { recursive: true })
console.log('Copied MediaPipe WASM to public/mediapipe')

const ortDest = join(root, 'public', 'ort')
mkdirSync(ortDest, { recursive: true })
copyFileSync(join(root, 'node_modules', 'onnxruntime-web', 'dist', 'ort-wasm-simd-threaded.wasm'), join(ortDest, 'ort-wasm-simd-threaded.wasm'))
console.log('Copied ONNX Runtime WASM to public/ort')
