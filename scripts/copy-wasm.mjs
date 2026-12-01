// Copies MediaPipe's WASM runtime into public/ so the app serves it itself (no third-party CDN needed).
import { cpSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dest = join(root, 'public', 'mediapipe')
mkdirSync(dest, { recursive: true })
cpSync(join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm'), dest, { recursive: true })
console.log('Copied MediaPipe WASM to public/mediapipe')
