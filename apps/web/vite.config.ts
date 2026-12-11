import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';

// Signaling accepts only the localhost origin, so advertise that name instead
// of the address the dev server is bound to.
const advertiseLocalhost: Plugin = {
  name: 'advertise-localhost',
  configureServer(server) {
    const printUrls = server.printUrls;
    server.printUrls = () => {
      if (server.resolvedUrls) {
        server.resolvedUrls.local = server.resolvedUrls.local.map((url) => url.replace('//127.0.0.1', '//localhost'));
      }
      printUrls();
    };
  },
};

export default defineConfig({
  // The security policy blocks fonts and images inlined as data: URLs.
  build: { assetsInlineLimit: 0 },
  plugins: [svelte(), tailwindcss(), advertiseLocalhost],
  server: {
    // Not "localhost", which may bind ::1: Firefox gathers no ICE candidates for
    // a page served from ::1 on a machine without an IPv6 route.
    host: '127.0.0.1',
    proxy: {
      '/signal': { target: `ws://127.0.0.1:${process.env.SIGNAL_PORT ?? 8787}`, ws: true },
      // Uploaded images.
      '^/i(?:/|$)': { target: `http://127.0.0.1:${process.env.SIGNAL_PORT ?? 8787}` },
    },
  },
});
