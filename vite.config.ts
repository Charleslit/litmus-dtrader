import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Don't inherit a postcss.config.js from parent folders.
  css: { postcss: { plugins: [] } },
  server: { port: 5190, host: '127.0.0.1' },
  preview: { port: 5191, host: '127.0.0.1' },
});
