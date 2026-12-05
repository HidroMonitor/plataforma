import { defineConfig } from "vite";
import { resolve } from "node:path";

// Duas páginas no mesmo build:
//   /      → index.html (landing)
//   /app/  → app/index.html (painel do síndico e do morador; rotas por hash)
// Tudo em public/ é copiado como está — inclusive public/suge888stao/ndex.html.
// Os endpoints do funil ficam em api/ e rodam como funções do Vercel.
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        app: resolve(import.meta.dirname, "app/index.html"),
      },
    },
  },
});
