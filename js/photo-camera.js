// ==========================================================================
// Kamera aus einem Foto berechnen: Lage, Blickrichtung und Brennweite aus den vier Ecken der Grabstelle
//
// Reine Mathematik ohne Three.js. Welt: Mitte der Grabstelle = Ursprung, x = rechts, y = oben, z = nach vorn
// (Fußende). Kamera intern: x = rechts, y = unten, z = in Blickrichtung. Bildpunkte ab der Bildmitte.
// ==========================================================================
const DEFAULT_FOCAL_35 = 27; // übliche Hauptkamera eines Handys
const FULL_FRAME_DIAGONAL = 43.27;
const CORNER_SIGMA = 0.003; // Tippgenauigkeit, Anteil der Bilddiagonale
const KNOWN_FOCAL_SIGMA = 0.03;
const GUESSED_FOCAL_SIGMA = 0.35;
const FOCAL_STARTS = [1, 0.6, 1.7];

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale = (a, s) => a.map(v => v * s);
const normalize = a => scale(a, 1 / Math.hypot(...a));

// Gauß-Verfahren mit Zeilentausch; null, wenn das System nicht lösbar ist
function solveLinear(matrix, rhs) {
  const n = rhs.length;
  const rows = matrix.map((row, i) => [...row, rhs[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(rows[r][col]) > Math.abs(rows[pivot][col])) pivot = r;
    if (Math.abs(rows[pivot][col]) < 1e-12) return null;
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = rows[r][col] / rows[col][col];
      for (let c = col; c <= n; c++) rows[r][c] -= factor * rows[col][c];
    }
  }
  return rows.map((row, i) => row[n] / row[i]);
}

// Abbildung Boden (x, z) -> Bild, Spalten der 3×3-Matrix
function solveHomography(ground, image) {
  const matrix = [];
  const rhs = [];
  ground.forEach(([x, , z], i) => {
    const [u, v] = image[i];
    matrix.push([x, z, 1, 0, 0, 0, -u * x, -u * z], [0, 0, 0, x, z, 1, -v * x, -v * z]);
    rhs.push(u, v);
  });
  const h = solveLinear(matrix, rhs);
  return h && [[h[0], h[3], h[6]], [h[1], h[4], h[7]], [h[2], h[5], 1]];
}

function poseFromHomography(columns, focal) {
  let [x, z, t] = columns.map(([a, b, c]) => [a / focal, b / focal, c]);
  const s = Math.sign(t[2]) * 2 / (Math.hypot(...x) + Math.hypot(...z));
  [x, z, t] = [scale(x, s), scale(z, s), scale(t, s)];
  // Beide Achsen gleichmäßig zueinander rechtwinklig machen
  const sum = normalize(normalize(x).map((v, i) => v + normalize(z)[i]));
  const y = normalize(cross(z, x));
  const side = cross(y, sum);
  x = normalize(sum.map((v, i) => v + side[i]));
  z = cross(x, y);
  return { axes: [x, y, z], t };
}

// axes = Weltachsen in Kamerakoordinaten
const toCamera = ({ axes: [x, y, z], t }, p) => t.map((v, i) => v + x[i] * p[0] + y[i] * p[1] + z[i] * p[2]);

function rotate(vector, omega) {
  const angle = Math.hypot(...omega);
  if (angle < 1e-12) return vector;
  const axis = scale(omega, 1 / angle);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const k = dot(axis, vector) * (1 - c);
  const w = cross(axis, vector);
  return vector.map((v, i) => v * c + w[i] * s + axis[i] * k);
}

const step = (pose, d) => ({
  axes: pose.axes.map(axis => rotate(axis, d.slice(0, 3))),
  t: pose.t.map((v, i) => v + d[3 + i]),
  focal: pose.focal * Math.exp(d[6])
});

// Levenberg-Marquardt: gleicht Ecken und erwartete Brennweite gewichtet aus
function refine(start, getResiduals) {
  const cost = residuals => residuals.reduce((sum, r) => sum + r * r, 0);
  let pose = start;
  let residuals = getResiduals(pose);
  let damping = 1e-3;
  for (let i = 0; i < 60 && damping < 1e9; i++) {
    const jacobian = Array.from({ length: 7 }, (_, k) => {
      const d = [0, 0, 0, 0, 0, 0, 0];
      d[k] = 1e-6;
      return getResiduals(step(pose, d)).map((r, j) => (r - residuals[j]) / 1e-6);
    });
    const normal = jacobian.map(a => jacobian.map(b => a.reduce((sum, v, j) => sum + v * b[j], 0)));
    const gradient = jacobian.map(a => -a.reduce((sum, v, j) => sum + v * residuals[j], 0));
    normal.forEach((row, k) => { row[k] *= 1 + damping; });
    const delta = solveLinear(normal, gradient);
    const next = delta && step(pose, delta);
    const nextResiduals = next && getResiduals(next);
    if (nextResiduals && cost(nextResiduals) < cost(residuals)) {
      const gain = cost(residuals) - cost(nextResiduals);
      pose = next;
      residuals = nextResiduals;
      damping /= 10;
      if (gain < 1e-10) break;
    } else {
      damping *= 10;
    }
  }
  return { pose, cost: cost(residuals) };
}

// Bringt die Ecken in die Reihenfolge vorn links, vorn rechts, hinten rechts, hinten links.
// null, wenn sie kein Viereck ohne Einbuchtung bilden.
export function orderCorners(corners) {
  const turns = corners.map((a, i) => {
    const b = corners[(i + 1) % 4];
    const c = corners[(i + 2) % 4];
    return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
  });
  if (turns.every(turn => turn < -1e-5)) return corners;
  if (turns.every(turn => turn > 1e-5)) return [corners[0], corners[3], corners[2], corners[1]];
  return null;
}

// corners: vier Punkte { x, y } als Anteil von Bildbreite und -höhe, Reihenfolge wie orderCorners
// Ergebnis: position, Achsen right/up/back in Weltkoordinaten, fovDeg (senkrecht), error (Anteil der Diagonale),
// project(x, y, z) -> { x, y } als Anteil des Bildes. null, wenn keine Kamera dazu passt.
export function solvePhotoCamera({ corners, width, height, widthMeters, lengthMeters, focal35 = 0 }) {
  const diagonal = Math.hypot(width, height);
  const w = widthMeters / 2;
  const l = lengthMeters / 2;
  const ground = [[-w, 0, l], [w, 0, l], [w, 0, -l], [-w, 0, -l]];
  const image = corners.map(({ x, y }) => [(x - 0.5) * width / diagonal, (y - 0.5) * height / diagonal]);
  const columns = solveHomography(ground, image);
  if (!columns) return null;

  const expectedFocal = (focal35 || DEFAULT_FOCAL_35) / FULL_FRAME_DIAGONAL;
  const focalSigma = focal35 ? KNOWN_FOCAL_SIGMA : GUESSED_FOCAL_SIGMA;
  const project = (pose, point) => {
    const [x, y, z] = toCamera(pose, point);
    return z > 1e-3 ? [pose.focal * x / z, pose.focal * y / z] : [1e3, 1e3];
  };
  const getResiduals = pose => [
    ...ground.flatMap((point, i) => project(pose, point).map((v, k) => (v - image[i][k]) / CORNER_SIGMA)),
    Math.log(pose.focal / expectedFocal) / focalSigma
  ];

  const [best] = FOCAL_STARTS
    .map(factor => refine({ ...poseFromHomography(columns, expectedFocal * factor), focal: expectedFocal * factor }, getResiduals))
    .filter(({ cost }) => Number.isFinite(cost))
    .sort((a, b) => a.cost - b.cost);
  if (!best) return null;

  const { pose } = best;
  const inWorld = v => pose.axes.map(axis => dot(axis, v));
  const position = inWorld(scale(pose.t, -1));
  if (position[1] < 0.05) return null;
  const errors = ground.map((point, i) => Math.hypot(...project(pose, point).map((v, k) => v - image[i][k])));
  return {
    position,
    right: inWorld([1, 0, 0]),
    up: inWorld([0, -1, 0]),
    back: inWorld([0, 0, -1]),
    fovDeg: 2 * Math.atan(height / diagonal / 2 / pose.focal) * 180 / Math.PI,
    focal35: pose.focal * FULL_FRAME_DIAGONAL,
    error: Math.max(...errors),
    project: (x, y, z) => {
      const [u, v] = project(pose, [x, y, z]);
      return { x: u * diagonal / width + 0.5, y: v * diagonal / height + 0.5 };
    }
  };
}
