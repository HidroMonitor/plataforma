import { defineConfig } from "vite";
import { resolve } from "node:path";

// Entrada da plataforma: /app/ → app/index.html (rotas por hash).
// Tudo em public/ é copiado como está — inclusive public/sugestao/index.html.
// Os endpoints em api/ rodam como funções serverless do Vercel.
export default defineConfig({
  build: {
    // Fica sob /app/ para a landing repassar /app/* sem colidir com os /assets dela (mesmo domínio).
    assetsDir: "app/assets",
    rollupOptions: {
      input: {
        app: resolve(import.meta.dirname, "app/index.html"),
      },
    },
  },
});