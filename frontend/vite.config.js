import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const port = Number(env.VITE_PORT) || 5173;

  return {
    base: './',
    plugins: [react()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    server: {
      port,
      strictPort: true,
      host: env.VITE_HOST || 'localhost',
    },
    build: {
      rolldownOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('three') || id.includes('@react-three')) return 'vendor-three';
            if (id.includes('framer-motion') || id.includes('gsap')) return 'vendor-motion';
            if (id.includes('@codemirror') || id.includes('@lezer') || id.includes('/codemirror/')) {
              return 'vendor-codemirror';
            }
            if (id.includes('marked')) return 'vendor-markdown';
            if (id.includes('react-dom') || id.includes('/react/') || id.includes('@headlessui')) {
              return 'vendor-react';
            }
            return undefined;
          },
        },
      },
    },
  };
});
