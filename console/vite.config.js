import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // 500 kB를 넘는 청크는 다이어그램을 그릴 때만 불러오는 Mermaid 모듈이다.
  build: { chunkSizeWarningLimit: 700 },
});
