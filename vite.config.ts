import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import {fileURLToPath} from 'node:url';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  build: { rollupOptions: { input: {main: fileURLToPath(new URL('./index.html',import.meta.url)), finance: fileURLToPath(new URL('./finance/index.html',import.meta.url))} } },
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
});
