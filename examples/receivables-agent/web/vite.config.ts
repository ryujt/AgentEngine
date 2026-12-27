import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 업무 API와 로그인만 서버로 넘긴다.
const target = "http://127.0.0.1:4310";

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  server: { port: 5174, strictPort: true, proxy: { "/api/ar/v1": target, "/login": target } },
});
