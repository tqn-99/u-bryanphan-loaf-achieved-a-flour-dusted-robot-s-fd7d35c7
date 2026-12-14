// Loaf Achieved: A Flour-Dusted Robot's First Sourdough
// Gambar prosedural 1024x1024, deterministik, hanya pustaka standar Node.
// Renderer SDF (signed distance field) dengan anti-aliasing halus +
// encoder PNG sendiri (node:zlib untuk deflate).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const W = 1024;
const H = 1024;
type Col = [number, number, number];
type ColFn = Col | ((x: number, y: number) => Col);
type AlphaFn = number | ((x: number, y: number) => number);
const buf = new Uint8ClampedArray(W * H * 3);

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const mix = (a: Col, b: Col, t: number): Col => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
];
const hex = (s: string): Col => [
  parseInt(s.slice(1, 3), 16),
  parseInt(s.slice(3, 5), 16),
  parseInt(s.slice(5, 7), 16),
];

// RNG deterministik (mulberry32)
let seed = 20261217;
const rnd = () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// Isi bentuk dari SDF: jarak < 0 di dalam. Tepi dihaluskan 1px.
function fill(
  x0: number, y0: number, x1: number, y1: number,
  sdf: (x: number, y: number) => number,
  color: ColFn, alpha: AlphaFn = 1,
) {
  const ix0 = Math.max(0, Math.floor(x0));
  const iy0 = Math.max(0, Math.floor(y0));
  const ix1 = Math.min(W - 1, Math.ceil(x1));
  const iy1 = Math.min(H - 1, Math.ceil(y1));
  for (let y = iy0; y <= iy1; y++) {
    for (let x = ix0; x <= ix1; x++) {
      const d = sdf(x + 0.5, y + 0.5);
      if (d > 0.6) continue;
      const cov = clamp(0.5 - d, 0, 1);
      const a = cov * (typeof alpha === "number" ? alpha : alpha(x, y));
      if (a <= 0.001) continue;
      const c = typeof color === "function" ? color(x, y) : color;
      const i = (y * W + x) * 3;
      buf[i] = lerp(buf[i], c[0], a);
      buf[i + 1] = lerp(buf[i + 1], c[1], a);
      buf[i + 2] = lerp(buf[i + 2], c[2], a);
    }
  }
}

// --- Primitif SDF ---
const circ = (cx: number, cy: number, r: number) => (x: number, y: number) =>
  Math.hypot(x - cx, y - cy) - r;

function ell(cx: number, cy: number, rx: number, ry: number, rot = 0) {
  const cs = Math.cos(-rot), sn = Math.sin(-rot);
  return (x: number, y: number) => {
    const dx = x - cx, dy = y - cy;
    const px = dx * cs - dy * sn, py = dx * sn + dy * cs;
    const k = Math.hypot(px / rx, py / ry);
    return (k - 1) * Math.min(rx, ry);
  };
}

function rrect(cx: number, cy: number, hw: number, hh: number, r: number, rot = 0) {
  const cs = Math.cos(-rot), sn = Math.sin(-rot);
  return (x: number, y: number) => {
    const dx = x - cx, dy = y - cy;
    const px = Math.abs(dx * cs - dy * sn) - (hw - r);
    const py = Math.abs(dx * sn + dy * cs) - (hh - r);
    const ax = Math.max(px, 0), ay = Math.max(py, 0);
    return Math.hypot(ax, ay) + Math.min(Math.max(px, py), 0) - r;
  };
}

function capsule(x1: number, y1: number, x2: number, y2: number, r: number) {
  const vx = x2 - x1, vy = y2 - y1;
  const len2 = vx * vx + vy * vy;
  return (x: number, y: number) => {
    const t = clamp(((x - x1) * vx + (y - y1) * vy) / len2, 0, 1);
    return Math.hypot(x - (x1 + vx * t), y - (y1 + vy * t)) - r;
  };
}

function poly(pts: [number, number][]) {
  return (x: number, y: number) => {
    let d = Infinity;
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      const vx = xj - xi, vy = yj - yi;
      const t = clamp(((x - xi) * vx + (y - yi) * vy) / (vx * vx + vy * vy || 1), 0, 1);
      d = Math.min(d, Math.hypot(x - (xi + vx * t), y - (yi + vy * t)));
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside ? -d : d;
  };
}

// Busur: a0..a1 radian (0 = kanan, positif searah jarum jam di layar)
function arc(cx: number, cy: number, r: number, a0: number, a1: number, w: number) {
  return (x: number, y: number) => {
    const dx = x - cx, dy = y - cy;
    let a = Math.atan2(dy, dx);
    while (a < a0) a += Math.PI * 2;
    if (a <= a1) return Math.abs(Math.hypot(dx, dy) - r) - w / 2;
    const ex0 = cx + r * Math.cos(a0), ey0 = cy + r * Math.sin(a0);
    const ex1 = cx + r * Math.cos(a1), ey1 = cy + r * Math.sin(a1);
    return Math.min(Math.hypot(x - ex0, y - ey0), Math.hypot(x - ex1, y - ey1)) - w / 2;
  };
}

const union = (...fs: ((x: number, y: number) => number)[]) =>
  (x: number, y: number) => Math.min(...fs.map((f) => f(x, y)));

// Gradien vertikal antara dua warna pada rentang y
const vgrad = (top: Col, bot: Col, y0: number, y1: number) =>
  (_x: number, y: number) => mix(top, bot, clamp((y - y0) / (y1 - y0), 0, 1));

const OUT = hex("#5d3423"); // garis tepi cokelat hangat
const D = Math.PI / 180;

// ================= LATAR: dapur hangat =================
fill(0, 0, W, H, () => -1, (x, y) => {
  let c = mix(hex("#f9dcb2"), hex("#eda56f"), clamp(y / H, 0, 1));
  const glow = Math.exp(-(((x - 512) / 520) ** 2 + ((y - 420) / 480) ** 2));
  c = mix(c, hex("#fff3d6"), glow * 0.55);
  return c;
});
// ubin dinding samar
for (let gx = 64; gx < W; gx += 128)
  fill(gx - 2, 0, gx + 2, 845, rrect(gx, 422, 1.5, 422, 1.5), hex("#ffffff"), 0.10);
for (let gy = 96; gy < 845; gy += 128)
  fill(0, gy - 2, W, gy + 2, rrect(512, gy, 512, 1.5, 1.5), hex("#ffffff"), 0.10);

// jendela lengkung kiri, cahaya pagi
const winShape = (grow: number) =>
  union(circ(196, 268, 118 + grow), rrect(196, 452, 118 + grow, 190 + grow, 10));
fill(60, 130, 335, 660, winShape(14), hex("#8a5636"));
fill(70, 140, 325, 650, winShape(0), vgrad(hex("#bfe6da"), hex("#ffe7b8"), 150, 640));
fill(110, 180, 290, 360, circ(248, 252, 46), hex("#fff0b3"), 0.95); // matahari
fill(70, 140, 325, 650, winShape(0), hex("#ffffff"), (x, y) =>
  clamp(0.35 - Math.hypot(x - 248, y - 252) / 420, 0, 0.35));
fill(70, 470, 325, 650, ell(150, 640, 190, 90), hex("#8fbf8a")); // bukit
fill(70, 500, 325, 650, ell(285, 665, 170, 95), hex("#6fae72"));
fill(188, 150, 204, 645, rrect(196, 400, 7, 245, 7), hex("#8a5636")); // palang
fill(78, 385, 315, 402, rrect(196, 393, 118, 7, 7), hex("#8a5636"));
// valance gingham merah di atas jendela (lingkaran berjajar)
for (let i = 0; i < 5; i++) {
  const cx = 104 + i * 46;
  fill(cx - 30, 138, cx + 30, 215, circ(cx, 172, 27), hex("#c94f42"));
  fill(cx - 30, 138, cx + 30, 215, circ(cx - 8, 162, 9), hex("#ffffff"), 0.30);
}
fill(72, 138, 322, 172, rrect(196, 154, 122, 17, 8), hex("#c94f42"));

// lampu gantung kanan atas
fill(838, 0, 850, 150, capsule(844, 0, 844, 128, 4), hex("#6b4230"));
fill(760, 105, 930, 215, poly([[844, 112], [776, 196], [912, 196]]), hex("#2f7d76"));
fill(760, 105, 930, 215, poly([[844, 112], [776, 196], [912, 196]]),
  vgrad(hex("#3d9a90"), hex("#25665f"), 112, 196));
fill(818, 178, 872, 232, circ(844, 204, 25), hex("#ffd873"));
fill(830, 186, 856, 212, circ(838, 196, 8), hex("#fff6d8"));
fill(730, 140, 960, 360, circ(844, 215, 120), hex("#ffdf8e"),
  (x, y) => clamp(0.30 - Math.hypot(x - 844, y - 215) / 420, 0, 0.30));

// rak kanan + stoples
fill(700, 500, 975, 532, rrect(837, 516, 138, 13, 8), hex("#8a5636"));
fill(700, 500, 975, 520, rrect(837, 508, 138, 6, 6), hex("#a97144"));
const jar = (cx: number, h: number, body: Col, lid: Col) => {
  fill(cx - 42, 516 - h, cx + 42, 516, rrect(cx, 516 - h / 2, 36, h / 2, 14), body, 0.92);
  fill(cx - 42, 516 - h - 16, cx + 42, 516 - h + 12, rrect(cx, 516 - h - 2, 38, 11, 8), lid);
  fill(cx - 26, 516 - h + 14, cx - 8, 505, rrect(cx - 17, 516 - h / 2, 7, h / 2 - 14, 7),
    hex("#ffffff"), 0.35);
};
jar(752, 96, hex("#f3e2c2"), hex("#c94f42"));
jar(842, 122, hex("#e9b96a"), hex("#2f7d76"));
jar(930, 84, hex("#d98a5a"), hex("#8a5636"));
// jam dinding dapur kanan
fill(862, 548, 972, 658, circ(917, 603, 52), hex("#8a5636"));
fill(868, 554, 966, 652, circ(917, 603, 45), hex("#fff6e3"));
for (let i = 0; i < 12; i++) {
  const a = i * 30 * D;
  fill(880, 565, 955, 642, circ(917 + 36 * Math.cos(a), 603 + 36 * Math.sin(a), 3.5),
    hex("#8a5636"));
}
fill(910, 560, 950, 612, capsule(917, 603, 917, 572, 5), hex("#5d3423"));
fill(910, 595, 952, 615, capsule(917, 603, 942, 612, 5), hex("#5d3423"));
fill(908, 594, 926, 612, circ(917, 603, 7), hex("#c94f42"));

// lampu tali (string lights) di atas
for (let i = 0; i <= 10; i++) {
  const t = i / 10;
  const x = 40 + t * 944;
  const y = 46 + Math.sin(t * Math.PI) * 44;
  if (i < 10) {
    const t2 = (i + 1) / 10;
    const y2 = 46 + Math.sin(t2 * Math.PI) * 44;
    fill(x, Math.min(y, y2) - 4, 40 + t2 * 944, Math.max(y, y2) + 4,
      capsule(x, y, 40 + t2 * 944, y2, 2.5), hex("#7a4a35"), 0.8);
  }
  fill(x - 16, y, x + 16, y + 34, circ(x, y + 17, 11), hex("#ffd873"));
  fill(x - 16, y, x + 16, y + 34, circ(x - 3, y + 13, 4), hex("#fff6d8"));
}

// ================= MEJA / COUNTER =================
fill(0, 838, W, H, rrect(512, 931, 512, 93, 0), vgrad(hex("#b97c4a"), hex("#8a5636"), 838, 1024));
fill(0, 830, W, 862, rrect(512, 846, 512, 16, 6), vgrad(hex("#d69a5f"), hex("#b97c4a"), 830, 862));
for (let gx = 128; gx < W; gx += 170)
  fill(gx - 3, 862, gx + 3, H, rrect(gx, 943, 2.5, 81, 2.5), hex("#6b4230"), 0.45);
for (let i = 0; i < 26; i++) { // serat kayu
  const y = 878 + rnd() * 130;
  const x = rnd() * 900;
  fill(x, y - 3, x + 130, y + 3, capsule(x, y, x + 90 + rnd() * 60, y + (rnd() - 0.5) * 6, 2),
    hex("#6b4230"), 0.20);
}
// tumpahan tepung di meja
for (const [cx, cy, rx, ry] of [
  [512, 918, 300, 42], [300, 940, 150, 30], [740, 945, 170, 32], [150, 905, 90, 20],
] as const)
  fill(cx - rx, cy - ry, cx + rx, cy + ry, ell(cx, cy, rx, ry), hex("#ffffff"), 0.55);

// mangkuk telur kiri
fill(60, 770, 270, 905, ell(165, 848, 102, 52), hex("#2f7d76"));
fill(60, 770, 270, 870, ell(165, 822, 102, 34), hex("#25665f"));
for (const [ex, ey] of [[122, 806], [168, 792], [212, 808]] as const) {
  fill(ex - 30, ey - 38, ex + 30, ey + 38, ell(ex, ey, 26, 34), hex("#fff4e0"));
  fill(ex - 30, ey - 38, ex + 30, ey + 38, ell(ex - 8, ey - 12, 9, 14), hex("#ffffff"), 0.8);
}
// penggilas adonan kiri depan
fill(40, 920, 330, 990, capsule(88, 952, 282, 934, 21), hex("#e0aa6e"));
fill(40, 920, 330, 990, capsule(88, 945, 282, 927, 8), hex("#f0c48c"));
fill(30, 930, 110, 975, capsule(42, 956, 88, 952, 11), hex("#a97144"));
fill(270, 912, 345, 955, capsule(282, 934, 330, 930, 11), hex("#a97144"));

// karung tepung tumbang kanan
fill(745, 680, 985, 925, rrect(862, 800, 108, 118, 34, 9 * D), OUT);
fill(750, 685, 980, 920, rrect(862, 800, 101, 111, 30, 9 * D),
  vgrad(hex("#f6e7c8"), hex("#e3c491"), 690, 915));
fill(762, 652, 972, 748, rrect(866, 700, 98, 40, 26, 9 * D), hex("#e3c491")); // lipatan mulut karung
fill(788, 648, 948, 724, ell(867, 692, 72, 34, 9 * D), hex("#ffffff")); // gundukan tepung
fill(812, 656, 924, 706, ell(867, 684, 46, 22, 9 * D), hex("#fbf6ea"));
for (const fx of [800, 866, 932]) // garis lipatan karung
  fill(fx - 8, 700, fx + 14, 748, capsule(fx, 706, fx + 6, 742, 3.5), hex("#c9a468"), 0.8);
fill(800, 740, 930, 875, circ(864, 806, 56), hex("#c94f42"), 0.92); // label
fill(806, 746, 922, 868, circ(864, 806, 49), hex("#f9ecd2"));
// emblem gandum pada label
fill(858, 762, 870, 852, capsule(864, 848, 864, 768, 4), hex("#c98a2e"));
for (let i = 0; i < 4; i++) {
  const gy = 782 + i * 17;
  fill(828, gy - 14, 866, gy + 14, ell(846, gy, 17, 8, -38 * D), hex("#e0a83e"));
  fill(862, gy - 14, 900, gy + 14, ell(882, gy, 17, 8, 38 * D), hex("#e0a83e"));
}
// tepung tumpah dari karung
for (const [cx, cy, rx, ry] of [[800, 918, 120, 26], [905, 905, 95, 22]] as const)
  fill(cx - rx, cy - ry, cx + rx, cy + ry, ell(cx, cy, rx, ry), hex("#ffffff"), 0.85);

// bayangan robot
fill(250, 875, 775, 955, ell(512, 916, 255, 38), hex("#5d3423"), 0.30);

// ================= ROBOT =================
// kaki + sepatu merah
for (const fx of [438, 586]) {
  fill(fx - 26, 838, fx + 26, 905, capsule(fx, 845, fx, 892, 21), hex("#2f7d76"));
  fill(fx - 62, 878, fx + 62, 928, rrect(fx, 902, 56, 24, 20), OUT);
  fill(fx - 62, 878, fx + 62, 928, rrect(fx, 900, 50, 19, 16),
    vgrad(hex("#e0665a"), hex("#b23a30"), 882, 920));
  fill(fx - 40, 884, fx + 6, 904, ell(fx - 18, 893, 22, 8), hex("#ffffff"), 0.35);
}

// lengan terangkat (di belakang badan/kepala, di depan latar)
const arm = (sx: number, ex: number, ey: number, hx: number, hy: number) => {
  fill(Math.min(sx, ex, hx) - 45, hy - 45, Math.max(sx, ex, hx) + 45, 730,
    capsule(sx, 692, ex, ey, 30), OUT);
  fill(Math.min(sx, ex, hx) - 45, hy - 45, Math.max(sx, ex, hx) + 45, 730,
    capsule(sx, 692, ex, ey, 24), vgrad(hex("#7fc4b8"), hex("#4d9a8f"), hy, 700));
  fill(Math.min(ex, hx) - 45, hy - 45, Math.max(ex, hx) + 45, ey + 45,
    capsule(ex, ey, hx, hy, 27), OUT);
  fill(Math.min(ex, hx) - 45, hy - 45, Math.max(ex, hx) + 45, ey + 45,
    capsule(ex, ey, hx, hy, 21), vgrad(hex("#8fd0c2"), hex("#57a89b"), hy, ey));
  fill(ex - 34, ey - 34, ex + 34, ey + 34, circ(ex, ey, 27), hex("#e0aa6e")); // sendi
  fill(ex - 34, ey - 34, ex + 34, ey + 34, circ(ex, ey, 11), hex("#8a5636"));
  fill(sx - 48, 644, sx + 48, 740, circ(sx, 692, 42), hex("#c94f42")); // manset bahu
  fill(sx - 48, 644, sx + 48, 740, circ(sx - 12, 678, 15), hex("#ffffff"), 0.30);
};
arm(378, 256, 505, 300, 322);
arm(646, 770, 492, 716, 368);

// badan
fill(345, 590, 680, 905, rrect(512, 748, 162, 152, 78), OUT);
fill(350, 595, 675, 900, rrect(512, 748, 155, 145, 72),
  vgrad(hex("#a8d8cc"), hex("#5ea89b"), 603, 893));
fill(375, 610, 520, 760, ell(438, 678, 62, 84, -18 * D), hex("#ffffff"), 0.28); // kilau
// tombol dada
for (let i = 0; i < 3; i++)
  fill(492, 640 + i * 30, 532, 668 + i * 30, circ(512, 654 + i * 30, 10),
    [hex("#e0665a"), hex("#ffd873"), hex("#7fc4b8")][i]);

// celemek
const apron = poly([[428, 668], [596, 668], [642, 878], [382, 878]]);
fill(370, 655, 655, 890, poly([[428, 660], [596, 660], [650, 886], [374, 886]]), OUT);
fill(370, 655, 655, 890, apron, vgrad(hex("#fffaf0"), hex("#f0dfc2"), 668, 878));
// tali leher + pinggang gingham
fill(452, 600, 480, 685, capsule(466, 606, 452, 676, 11), hex("#c94f42"));
fill(545, 600, 575, 685, capsule(558, 606, 572, 676, 11), hex("#c94f42"));
fill(385, 742, 640, 778, rrect(512, 760, 128, 15, 12), hex("#c94f42"));
for (let i = 0; i < 7; i++)
  fill(404 + i * 36, 748, 424 + i * 36, 772, circ(414 + i * 36, 760, 7), hex("#ffffff"), 0.55);
// pita pinggang samping
fill(330, 725, 430, 800, poly([[398, 760], [338, 728], [344, 792]]), hex("#c94f42"));
fill(595, 725, 695, 800, poly([[626, 760], [686, 728], [680, 792]]), hex("#c94f42"));
// saku + emblem gandum kecil
fill(448, 788, 576, 868, rrect(512, 828, 58, 36, 14), hex("#f3e2c2"));
fill(448, 788, 576, 868, rrect(512, 828, 58, 36, 14), hex("#c94f42"), 0);
fill(448, 788, 576, 806, rrect(512, 796, 58, 8, 8), hex("#c94f42"));
fill(506, 806, 518, 858, capsule(512, 856, 512, 812, 3.5), hex("#c98a2e"));
for (let i = 0; i < 3; i++) {
  const gy = 820 + i * 13;
  fill(484, gy - 11, 514, gy + 11, ell(499, gy, 14, 6.5, -38 * D), hex("#e0a83e"));
  fill(510, gy - 11, 540, gy + 11, ell(525, gy, 14, 6.5, 38 * D), hex("#e0a83e"));
}
// noda tepung di celemek + cap tangan
for (const [cx, cy, rx, ry, a] of [
  [448, 714, 34, 19, 0.75], [512, 872, 70, 16, 0.65],
  [420, 820, 26, 17, 0.7], [606, 832, 24, 15, 0.7],
] as const)
  fill(cx - rx, cy - ry, cx + rx, cy + ry, ell(cx, cy, rx, ry), hex("#ffffff"), a);
// cap tangan tepung di celemek kanan
fill(552, 692, 618, 762, ell(585, 730, 21, 25), hex("#ffffff"), 0.9);
for (let i = 0; i < 4; i++)
  fill(552 + i * 16, 670, 574 + i * 16, 716,
    capsule(561 + i * 16, 710, 557 + i * 16, 684 - (i % 2) * 6, 6.5), hex("#ffffff"), 0.9);

// leher + kepala
fill(478, 588, 546, 645, rrect(512, 616, 30, 26, 10), hex("#4d9a8f"));
fill(320, 395, 705, 700, rrect(512, 548, 182, 142, 86), OUT);
fill(325, 400, 700, 695, rrect(512, 548, 175, 135, 80),
  vgrad(hex("#fdf3df"), hex("#b9ddd2"), 413, 683));
fill(355, 425, 520, 560, ell(428, 488, 70, 62, -20 * D), hex("#ffffff"), 0.45);
// telinga / kenop samping
for (const ex of [332, 692]) {
  fill(ex - 40, 505, ex + 40, 595, circ(ex, 550, 36), OUT);
  fill(ex - 40, 505, ex + 40, 595, circ(ex, 550, 30),
    vgrad(hex("#e0665a"), hex("#b23a30"), 520, 580));
  fill(ex - 16, 534, ex + 16, 566, circ(ex, 550, 13), hex("#ffd873"));
}
// layar wajah
fill(368, 448, 656, 652, rrect(512, 550, 138, 96, 58), hex("#0f2e2c"));
fill(372, 452, 652, 648, rrect(512, 550, 132, 90, 54),
  vgrad(hex("#1d4a46"), hex("#122f2d"), 460, 640));
fill(400, 460, 560, 545, ell(472, 498, 82, 34, -14 * D), hex("#ffffff"), 0.10);
// pipi merona
fill(398, 565, 478, 625, ell(438, 595, 36, 20), hex("#ff9d8a"), 0.75);
fill(548, 565, 628, 625, ell(588, 595, 36, 20), hex("#ff9d8a"), 0.75);
// mata kiri bulat penuh harap (bercahaya)
fill(418, 495, 495, 575, circ(456, 534, 34), hex("#ffb84d"), 0.35);
fill(428, 505, 485, 565, circ(456, 534, 25), hex("#ffd873"));
fill(441, 519, 472, 550, circ(456, 534, 13), hex("#5d3423"));
fill(446, 512, 466, 532, circ(456, 522, 7), hex("#ffffff"));
// mata kanan menyipit bangga: busur senyum terbalik (∩)
fill(528, 500, 625, 575, arc(576, 548, 27, 195 * D, 345 * D, 13), hex("#ffd873"));
fill(528, 500, 625, 575, arc(576, 548, 27, 210 * D, 330 * D, 6), hex("#fff3c4"));
// alis terangkat
fill(418, 468, 498, 505, arc(458, 512, 34, 205 * D, 320 * D, 9), hex("#ffd873"), 0.9);
fill(535, 462, 620, 500, arc(577, 508, 34, 215 * D, 335 * D, 9), hex("#ffd873"), 0.9);
// hidung mungil + mulut bangga terbuka
fill(500, 548, 526, 572, circ(513, 560, 7), hex("#ffb84d"));
// senyum bangga lebar + mulut terbuka kecil di tengah
fill(458, 566, 570, 640, arc(514, 584, 48, 28 * D, 152 * D, 10), hex("#ffe9b8"));
fill(486, 592, 542, 640, ell(514, 614, 24, 17), hex("#7a2e22"));
fill(492, 606, 536, 636, ell(514, 622, 17, 10), hex("#ff8a7a")); // lidah
// tepung di wajah: bercak putih di dahi + hidung + dagu
for (const [cx, cy, rx, ry, a] of [
  [424, 466, 38, 16, 0.9], [602, 470, 30, 14, 0.85], [513, 556, 15, 9, 0.95],
  [448, 642, 28, 12, 0.8], [604, 630, 22, 11, 0.75],
] as const)
  fill(cx - rx, cy - ry, cx + rx, cy + ry, ell(cx, cy, rx, ry), hex("#ffffff"), a);

// topi koki miring, agak penyok di kanan
const hatPuffs: [number, number, number][] = [
  [408, 392, 60], [500, 362, 80], [596, 388, 58], [452, 376, 66], [552, 370, 64],
];
for (const [cx, cy, r] of hatPuffs)
  fill(cx - r - 8, cy - r - 8, cx + r + 8, cy + r + 8, circ(cx, cy, r + 6), OUT);
for (const [cx, cy, r] of hatPuffs)
  fill(cx - r - 8, cy - r - 8, cx + r + 8, cy + r + 8, circ(cx, cy, r),
    vgrad(hex("#ffffff"), hex("#e8ddcb"), cy - r, cy + r));
fill(372, 398, 652, 468, rrect(512, 432, 134, 33, 18, -3 * D), OUT);
fill(376, 402, 648, 464, rrect(512, 432, 128, 27, 15, -3 * D),
  vgrad(hex("#ffffff"), hex("#eadfc9"), 405, 459));
for (let i = 0; i < 5; i++) // lipatan topi
  fill(420 + i * 46, 402, 436 + i * 46, 462,
    capsule(428 + i * 46, 408, 424 + i * 46, 456, 4), hex("#d8c9ac"), 0.8);
// garis pemisah gumpalan topi yang terlihat di bawah papan
for (const [ax, ay] of [[438, 372], [522, 360], [600, 374]] as const)
  fill(ax - 46, ay - 30, ax + 46, ay + 46, arc(ax, ay, 40, 35 * D, 145 * D, 5),
    hex("#d8c9ac"), 0.85);
// simpul syal merah di sisi topi
fill(612, 408, 690, 500, poly([[634, 432], [684, 462], [640, 486]]), hex("#c94f42"));
fill(606, 410, 652, 456, circ(629, 433, 19), hex("#e0665a"));

// ================= PAPAN + ROTI MIRING =================
const boardA = 7 * D; // papan miring: kanan lebih rendah
// papan kayu
fill(160, 255, 870, 400, rrect(512, 326, 338, 27, 24, boardA), OUT);
fill(165, 260, 865, 395, rrect(512, 326, 331, 21, 19, boardA),
  (x, y) => mix(hex("#d69a5f"), hex("#a97144"), clamp((y - 285) / 80, 0, 1)));
for (let i = -1; i <= 1; i++) { // serat papan
  const off = i * 11;
  fill(200, 270, 830, 385,
    capsule(215, 326 - 36 + off, 812, 326 + 36 + off, 2.5), hex("#8a5636"), 0.45);
}
fill(178, 272, 232, 326, circ(205, 299, 12), hex("#8a5636")); // lubang gagang
fill(184, 278, 226, 320, circ(205, 299, 7), hex("#f9dcb2"));
// tangan menggenggam tepi depan papan (di depan papan, jari melengkung ke atas)
for (const [hx, hy] of [[300, 326], [716, 374]] as const) {
  fill(hx - 50, hy - 34, hx + 50, hy + 52, ell(hx, hy + 8, 43, 40), OUT);
  fill(hx - 50, hy - 34, hx + 50, hy + 52, ell(hx, hy + 8, 37, 34),
    vgrad(hex("#fdf3df"), hex("#a9cfc2"), hy - 26, hy + 42));
  for (let i = 0; i < 4; i++) { // jari di atas tepi papan
    const fx = hx - 27 + i * 18;
    fill(fx - 12, hy - 52, fx + 12, hy + 8, capsule(fx, hy - 2, fx, hy - 40, 9), OUT);
    fill(fx - 12, hy - 52, fx + 12, hy + 8, capsule(fx, hy - 2, fx, hy - 40, 6.5),
      hex("#fdf3df"));
  }
  fill(hx - 38, hy - 16, hx + 38, hy + 30, ell(hx, hy + 4, 34, 20), hex("#ffffff"), 0.85);
}

// roti sourdough: kubah besar kiri + sisi kanan melorot turun
const loaf = (grow: number) => union(
  ell(478, 232, 252 + grow, 104 + grow, 5 * D),
  ell(382, 222, 152 + grow, 106 + grow, -4 * D),
  ell(672, 272, 128 + grow, 84 + grow, 24 * D),
  ell(768, 322, 62 + grow, 52 + grow, 32 * D),
);
fill(205, 95, 845, 390, loaf(7), OUT);
fill(210, 100, 840, 385, loaf(0), (x, y) => {
  let c = mix(hex("#f0b45e"), hex("#b96a28"), clamp((y - 130) / 210, 0, 1));
  const hi = Math.exp(-(((x - 400) / 240) ** 2 + ((y - 175) / 110) ** 2));
  c = mix(c, hex("#ffd98c"), hi * 0.55);
  const shade = clamp((x - 640) / 220, 0, 1) * clamp((y - 240) / 130, 0, 1);
  c = mix(c, hex("#8a4a1c"), shade * 0.45);
  return c;
});
// perut roti yang melorot: garis regang
for (let i = 0; i < 4; i++)
  fill(640 + i * 34, 268, 700 + i * 34, 360,
    arc(672 + i * 34, 300, 34, 300 * D, 420 * D, 5), hex("#8a4a1c"), 0.5);
// sayatan (scoring) diagonal krem di muka roti
for (const [sx, sy, len] of [[318, 232, 104], [452, 208, 118], [584, 228, 96]] as const) {
  fill(sx - 14, sy - 34, sx + len + 14, sy + 20,
    capsule(sx, sy + 6, sx + len, sy - 26, 11), hex("#8a4a1c"), 0.55);
  fill(sx - 14, sy - 38, sx + len + 14, sy + 16,
    capsule(sx, sy + 2, sx + len, sy - 30, 9), hex("#ffe9bd"));
  fill(sx - 14, sy - 38, sx + len + 14, sy + 16,
    capsule(sx + 8, sy - 1, sx + len - 10, sy - 29, 4), hex("#fff6dd"));
}
// taburan tepung di atas roti
for (const [cx, cy, rx, ry, a] of [
  [400, 148, 120, 28, 0.42], [560, 156, 95, 23, 0.38], [300, 180, 62, 20, 0.36],
  [688, 224, 56, 19, 0.36],
] as const)
  fill(cx - rx, cy - ry, cx + rx, cy + ry, ell(cx, cy, rx, ry, 5 * D), hex("#ffffff"), a);
// retakan kecil
for (const [x1, y1, x2, y2] of [
  [300, 262, 348, 282], [520, 292, 572, 306], [430, 300, 470, 316],
] as const)
  fill(x1 - 8, y1 - 8, x2 + 8, y2 + 8, capsule(x1, y1, x2, y2, 4), hex("#8a4a1c"), 0.6);

// ujung jari menggenggam tepi depan papan, di depan roti
for (const [hx, hy] of [[300, 326], [716, 374]] as const) {
  for (let i = 0; i < 4; i++) {
    const fx = hx - 27 + i * 18;
    fill(fx - 12, hy - 34, fx + 12, hy + 14, capsule(fx, hy + 6, fx, hy - 24, 9.5), OUT);
    fill(fx - 12, hy - 34, fx + 12, hy + 14, capsule(fx, hy + 6, fx, hy - 24, 6.5),
      hex("#fdf3df"));
  }
}

// bendera mungil di puncak roti
fill(618, 62, 636, 178, capsule(627, 172, 627, 70, 4), hex("#8a5636"));
fill(627, 62, 716, 122, poly([[627, 70], [710, 84], [627, 108]]), hex("#c94f42"));
fill(648, 78, 682, 104, circ(665, 90, 10), hex("#ffffff"));

// uap berbentuk S: rantai kapsul mengikuti gelombang sinus
for (const [ux, uy, s] of [[368, 128, 1], [498, 112, 1.2], [600, 132, 0.85]] as const) {
  let px = ux, py = uy;
  for (let i = 1; i <= 14; i++) {
    const t = i / 14;
    const x = ux + Math.sin(t * Math.PI * 2.2) * 20 * s;
    const y = uy - t * 92 * s;
    fill(Math.min(px, x) - 14, Math.min(py, y) - 14, Math.max(px, x) + 14, Math.max(py, y) + 14,
      capsule(px, py, x, y, (7 - t * 2.5) * s), hex("#ffffff"), 0.70 - t * 0.35);
    px = x; py = y;
  }
}

// ================= AWAN TEPUNG + PARTIKEL =================
// awan tepung: gugus lingkaran kecil tumpang-tindih, alpha rendah (bukan gelembung)
const puff = (cx: number, cy: number, r: number, a: number) => {
  const blobs: [number, number, number][] = [
    [0.05, 0.02, 0.66], [-0.62, 0.24, 0.42], [0.58, 0.2, 0.5],
    [-0.38, -0.34, 0.4], [0.3, -0.44, 0.46], [-0.08, 0.48, 0.38], [0.72, -0.18, 0.34],
  ];
  for (const [ox, oy, s] of blobs)
    fill(cx + ox * r - r * s, cy + oy * r - r * s, cx + ox * r + r * s, cy + oy * r + r * s,
      circ(cx + ox * r, cy + oy * r, r * s), hex("#ffffff"), a * 0.42);
};
puff(292, 438, 54, 0.8);
puff(724, 458, 50, 0.8);
puff(342, 664, 42, 0.65);
puff(690, 670, 44, 0.65);
puff(824, 664, 46, 0.75);
puff(214, 706, 38, 0.55);
// bintik tepung beterbangan (deterministik)
for (let i = 0; i < 150; i++) {
  const x = 90 + rnd() * 844;
  const y = 90 + rnd() * 800;
  const r = 1.4 + rnd() * 3.4;
  const near = Math.exp(-(((x - 512) / 430) ** 2 + ((y - 500) / 430) ** 2));
  fill(x - r - 1, y - r - 1, x + r + 1, y + r + 1, circ(x, y, r),
    hex("#ffffff"), 0.16 + near * 0.5);
}
// kilau bintang 4 sudut
const sparkle = (cx: number, cy: number, r: number, c: Col) => {
  const pts: [number, number][] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i * 45 - 90) * D;
    const rr = i % 2 === 0 ? r : r * 0.28;
    pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
  }
  fill(cx - r, cy - r, cx + r, cy + r, poly(pts), c, 0.95);
};
sparkle(238, 250, 30, hex("#ffd873"));
sparkle(812, 238, 24, hex("#ffd873"));
sparkle(286, 590, 20, hex("#ffe9b8"));
sparkle(756, 600, 22, hex("#ffe9b8"));
sparkle(512, 118, 18, hex("#ffffff"));

// vinyet lembut di sudut
fill(0, 0, W, H, () => -1, hex("#7a3b1e"), (x, y) =>
  clamp((Math.hypot(x - 512, y - 512) - 560) / 620, 0, 0.30));

// ================= ENCODER PNG =================
const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}
function crc32(data: Buffer): number {
  let c = -1;
  for (let i = 0; i < data.length; i++) c = (c >>> 8) ^ crcTable[(c ^ data[i]) & 0xff];
  return (c ^ -1) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

// Filter per baris: pilih yang jumlah |byte bertanda|-nya terkecil
const raw = Buffer.alloc(H * (1 + W * 3));
for (let y = 0; y < H; y++) {
  const rowOff = y * (1 + W * 3);
  let bestFilter = 0;
  let bestScore = Infinity;
  let bestRow: Buffer | null = null;
  for (let f = 0; f <= 4; f++) {
    const row = Buffer.alloc(W * 3);
    let score = 0;
    for (let i = 0; i < W * 3; i++) {
      const cur = buf[y * W * 3 + i];
      const left = i >= 3 ? buf[y * W * 3 + i - 3] : 0;
      const up = y > 0 ? buf[(y - 1) * W * 3 + i] : 0;
      const upLeft = y > 0 && i >= 3 ? buf[(y - 1) * W * 3 + i - 3] : 0;
      let pred = 0;
      if (f === 1) pred = left;
      else if (f === 2) pred = up;
      else if (f === 3) pred = (left + up) >> 1;
      else if (f === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
        pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      const v = (cur - pred) & 0xff;
      row[i] = v;
      score += v < 128 ? v : 256 - v;
    }
    if (score < bestScore) {
      bestScore = score;
      bestFilter = f;
      bestRow = row;
    }
  }
  raw[rowOff] = bestFilter;
  bestRow!.copy(raw, rowOff + 1);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 2; // color type RGB
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "entry.png"), png);
console.log(`entry.png ${W}x${H} ${png.length} bytes`);
