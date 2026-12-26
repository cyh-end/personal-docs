import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base 使用相对路径 './'：
// GitHub Pages 项目页地址为 https://<user>.github.io/<repo>/，
// 相对路径可同时兼容项目子路径、自定义域名与本地预览，避免静态资源 404。
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});
