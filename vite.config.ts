import preact from "@preact/preset-vite";
import { defineConfig } from "vitest/config";
import { VitePWA } from "vite-plugin-pwa";
import { version } from "./package.json" with { type: "json" };

// base "./" keeps the build working under any path (the server, vite preview, a subfolder).
export default defineConfig({
  base: "./",
  define: { __APP_VERSION__: JSON.stringify(version) },
  // Rooms run in the Node server (npm start); the dev server forwards the socket to it.
  server: { proxy: { "/ws": { target: "ws://localhost:8080", ws: true } } },
  plugins: [
    preact(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg"],
      manifest: {
        name: "Fakt?",
        short_name: "Fakt?",
        description: "Vedomostná hra pre partiu na jednom telefóne.",
        lang: "sk",
        display: "standalone",
        start_url: "./",
        scope: "./",
        background_color: "#e2e6ea",
        theme_color: "#e2e6ea",
        icons: [{ src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,json}"],
        navigateFallback: null,
        ignoreURLParametersMatching: [/.*/],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.origin === "https://fonts.googleapis.com" || url.origin === "https://fonts.gstatic.com",
            handler: "CacheFirst",
            options: { cacheName: "fonts", expiration: { maxEntries: 60, maxAgeSeconds: 60 * 60 * 24 * 365 } },
          },
        ],
      },
    }),
  ],
  test: {
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
  },
});
