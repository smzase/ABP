import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  root: 'src/renderer',
  plugins: [vue(), tailwindcss()],
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer/src'),
      '@shared': resolve('src/shared'),
      '@codemirror/language-data': resolve('src/renderer/src/lib/empty-languages.ts')
    }
  },
  build: {
    outDir: resolve('dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: { index: resolve('src/renderer/index.html'), menu: resolve('src/renderer/dashboard-menu.html') },
      output: {
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          if (id.includes('@codemirror') || id.includes('/codemirror/')) return 'codemirror'
          if (id.includes('md-editor-v3')) return 'md-editor'
        }
      }
    }
  }
})
