/* Low-poly backdrop: a jittered triangle mesh lit like faceted rock under a burning, illithid sky. */
(() => {
  'use strict';
  const canvas = document.getElementById('bg');
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext('2d');

  // Deterministic randomness so the mesh doesn't reshuffle on every resize.
  let seed = 1337;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

  // Colour field: [x, y, r, g, b, radius, strength] glows over a dark obsidian base.
  const GLOWS = [
    [0.5, -0.05, 150, 32, 40, 0.75, 0.85],   // crimson fire over the top
    [0.08, 0.95, 92, 40, 150, 0.7, 0.75],    // illithid violet, bottom left
    [0.95, 0.6, 60, 28, 96, 0.55, 0.6],      // dusk purple, right
    [0.5, 0.45, 40, 22, 52, 0.9, 0.5],       // general haze
  ];
  const BASE = [12, 8, 18];

  function colourAt(x, y) {
    let r = BASE[0], g = BASE[1], b = BASE[2];
    for (const [gx, gy, cr, cg, cb, rad, str] of GLOWS) {
      const d = Math.hypot(x - gx, (y - gy) * 1.1) / rad;
      const k = Math.max(0, 1 - d) ** 2 * str;
      r += (cr - r) * k; g += (cg - g) * k; b += (cb - b) * k;
    }
    return [r, g, b];
  }

  function draw() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth, h = Math.max(window.innerHeight, drawnH);
    drawnW = w; drawnH = h;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    seed = 1337;
    const cell = Math.max(70, Math.min(130, Math.min(w, h) / 7));
    const cols = Math.ceil(w / cell) + 2, rows = Math.ceil(h / cell) + 2;
    const pts = [];
    for (let j = 0; j < rows; j++) {
      const row = [];
      for (let i = 0; i < cols; i++) {
        const edgeX = i === 0 || i === cols - 1, edgeY = j === 0 || j === rows - 1;
        row.push({
          x: (i - 0.5) * cell + (edgeX ? 0 : (rand() - 0.5) * cell * 0.85),
          y: (j - 0.5) * cell + (edgeY ? 0 : (rand() - 0.5) * cell * 0.85),
          z: rand() * cell * 0.9,
        });
      }
      pts.push(row);
    }

    const light = norm3([-0.45, -0.7, 0.9]);
    const tri = (a, b, c) => {
      // Flat shading from the facet normal, like a lit low-poly model.
      const u = [b.x - a.x, b.y - a.y, b.z - a.z], v = [c.x - a.x, c.y - a.y, c.z - a.z];
      let n = norm3([u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]);
      if (n[2] < 0) n = n.map(x => -x);
      const shade = 0.55 + 0.75 * Math.max(0, n[0] * light[0] + n[1] * light[1] + n[2] * light[2]);
      const cx = (a.x + b.x + c.x) / 3 / w, cy = (a.y + b.y + c.y) / 3 / h;
      const [r, g, bl] = colourAt(cx, cy);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.closePath();
      ctx.fillStyle = `rgb(${clamp(r * shade)},${clamp(g * shade)},${clamp(bl * shade)})`;
      ctx.fill();
      ctx.strokeStyle = `rgba(${clamp(r * 1.6 + 20)},${clamp(g * 1.4 + 10)},${clamp(bl * 1.5 + 20)},0.18)`;
      ctx.lineWidth = 1;
      ctx.stroke();
    };
    for (let j = 0; j < rows - 1; j++) {
      for (let i = 0; i < cols - 1; i++) {
        const a = pts[j][i], b = pts[j][i + 1], c = pts[j + 1][i], d = pts[j + 1][i + 1];
        if ((i + j) % 2) { tri(a, b, d); tri(a, d, c); } else { tri(a, b, c); tri(b, d, c); }
      }
    }

    // Embers: a few bright shards drifting in the crimson glow.
    seed = 99;
    for (let k = 0; k < 26; k++) {
      const x = rand() * w, y = rand() * h * 0.55, s = 2 + rand() * 4;
      ctx.beginPath();
      ctx.moveTo(x, y - s); ctx.lineTo(x + s * 0.6, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s * 0.6, y); ctx.closePath();
      ctx.fillStyle = `rgba(255,${150 + rand() * 80 | 0},90,${0.15 + rand() * 0.35})`;
      ctx.fill();
    }
  }

  function norm3(v) { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
  function clamp(x) { return Math.max(0, Math.min(255, Math.round(x))); }

  // Only redraw when the width changes or the viewport grows, so mobile URL-bar resizes don't reshuffle it.
  let t, drawnW = 0, drawnH = 0;
  window.addEventListener('resize', () => {
    if (window.innerWidth === drawnW && window.innerHeight <= drawnH) return;
    clearTimeout(t); t = setTimeout(() => { if (window.innerWidth !== drawnW) drawnH = 0; draw(); }, 120);
  });
  draw();
})();
