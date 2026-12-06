import { fileURLToPath, URL } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

const base = process.env.VITE_BASE || '/'
const port = Number(process.env.VITE_PORT || 3001)

export default defineConfig(({ mode }) => ({
  base,
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port,
    strictPort: true,
    host: true,
    proxy: {
      '/api': {
        target: loadEnv(mode, process.cwd(), 'VITE_').VITE_DEV_API_TARGET || 'http://localhost:8001',
        changeOrigin: true
      },
    }
  }
}))
