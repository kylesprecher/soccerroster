import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // The cut-out worker imports ONNX Runtime as an ES module.
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
})
