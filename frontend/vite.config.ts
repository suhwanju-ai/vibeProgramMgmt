import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

import { PORTAL_NAME } from "./src/brand.ts";

const portalTitle: Plugin = {
  name: "portal-title",
  transformIndexHtml: () => [{ tag: "title", children: PORTAL_NAME, injectTo: "head" }],
};

export default defineConfig({
  plugins: [react(), tailwindcss(), portalTitle],
  server: {
    // 백엔드의 PUBLIC_ORIGIN과 같아야 하므로 포트가 바뀌면 안 된다.
    port: 5173,
    strictPort: true,
    proxy: {
      "/api/": process.env.BACKEND_URL ?? "http://127.0.0.1:8000",
    },
  },
  build: {
    // CSP가 data: 주소를 막으므로 자산을 내장하지 않는다.
    assetsInlineLimit: 0,
    rolldownOptions: {
      output: {
        // 화면 코드보다 드물게 바뀌는 React와 라우터를 따로 두어 배포한 뒤에도 캐시를 쓰게 한다.
        codeSplitting: {
          groups: [
            {
              name: "react",
              test: /[\\/]node_modules[\\/](react|react-dom|react-router|scheduler)[\\/]/,
            },
          ],
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["./src/test-setup.ts"],
    restoreMocks: true,
    unstubGlobals: true,
  },
});
