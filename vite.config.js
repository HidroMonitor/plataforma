import { defineConfig } from "vite";
import { resolve } from "node:path";

// Duas páginas no mesmo build:
//   /landing/ → landing/index.html (landing page)
//   /app/     → app/index.html (painel do síndico e do morador; rotas por hash)
// Tudo em public/ é copiado como está — inclusive public/sugestao/index.html.
// Os endpoints em api/ rodam como funções serverless do Vercel.
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        landing: resolve(import.meta.dirname, "landing/index.html"),
        app: resolve(import.meta.dirname, "app/index.html"),
      },
    },
  },
});