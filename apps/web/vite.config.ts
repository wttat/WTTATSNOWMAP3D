import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { precacheAppShell } from './scripts/precacheAppShell';

export default defineConfig({
  plugins: [react(), precacheAppShell()],
  base: './',
  build: {
    target: 'es2020',
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
          react: ['react', 'react-dom', 'zustand'],
        },
      },
    },
  },
});
