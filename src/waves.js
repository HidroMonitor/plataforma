// Ondas decorativas da marca, usadas na landing e no painel (/app).

// Ondas decorativas: cada camada desenha dois períodos idênticos e desliza
// meio caminho (-50%) em loop, então a emenda nunca aparece.
const WAVE = {
  // [y da crista, y do vale, ondas por tela] num viewBox de 2400 × 100 (duas telas)
  path([top, bottom, perScreen], fill) {
    const mid = (top + bottom) / 2;
    const w = 1200 / perScreen; // largura de uma onda
    let d = `M0,${mid}`;
    for (let x = 0; x < 2400; x += w) {
      d += ` C${x + w / 6},${top} ${x + w / 3},${top} ${x + w / 2},${mid} S${x + (5 * w) / 6},${bottom} ${x + w},${mid}`;
    }
    return d + (fill ? " L2400,100 L0,100 Z" : "");
  },
  layers: {
    lines: [[20, 80, 2], [35, 65, 3], [8, 92, 1]],
    fill: [[0, 80, 2], [20, 95, 3]],
    // entre seções: três camadas, da mais clara (fundo) à cor da página (frente)
    depth: [[4, 62, 2], [26, 80, 3], [50, 94, 2]],
    // dentro de um cartão: duas camadas baixas, como água no fundo
    card: [[30, 80, 2], [50, 92, 3]],
  },
};

export function setupWaves(raiz = document) {
  for (const el of raiz.querySelectorAll("[data-wave]")) {
    const kind = el.dataset.wave;
    const fill = kind !== "lines";
    el.innerHTML = (WAVE.layers[kind] || WAVE.layers.fill)
      .map((layer, i) => `<svg class="wave-layer wave-layer-${i + 1}" viewBox="0 0 2400 100" preserveAspectRatio="none" focusable="false"><path d="${WAVE.path(layer, fill)}" /></svg>`)
      .join("");
  }
}
