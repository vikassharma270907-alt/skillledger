import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom'],
          'cytoscape-vendor': ['cytoscape'],
          'lucide-vendor': ['lucide-react'],
        },
      },
    },
  },
  optimizeDeps: {
    exclude: ['@relate/relate-wasm'],
  },
  assetsInclude: ['**/*.wasm'],
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
    },
  },
});
