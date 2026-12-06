import { runMatte, type MatteConfig } from './cutoutCore'

self.onmessage = async (e: MessageEvent<{ id: number; cfg: MatteConfig; rgba: Uint8ClampedArray }>) => {
  const { id, cfg, rgba } = e.data
  try {
    const alpha = await runMatte(cfg, rgba)
    ;(self as unknown as Worker).postMessage({ id, alpha }, [alpha.buffer])
  } catch (err) {
    ;(self as unknown as Worker).postMessage({ id, error: (err as Error)?.message ?? String(err) })
  }
}
