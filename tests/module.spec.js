// Rechenteile ohne Oberfläche: ZIP-Archiv und Kamera aus dem Foto
import { test, expect } from './helpers.js';

test.beforeEach(({ app }) => app.open());

test('ZIP: gepackte Dateien kommen unverändert zurück', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { createZip, readZip, crc32 } = await import('/js/archive.js');
    const bytes = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) % 256);
    const files = await readZip(await createZip([
      { name: 'texturen/Größe ä.txt', blob: new Blob(['Grüße']) },
      { name: 'leer.bin', blob: new Blob([]) },
      { name: 'daten.bin', blob: new Blob([bytes]) }
    ]));
    const back = new Uint8Array(await files.get('daten.bin').arrayBuffer());
    return {
      names: [...files.keys()],
      text: await files.get('texturen/Größe ä.txt').text(),
      emptySize: files.get('leer.bin').size,
      isSame: back.length === bytes.length && back.every((value, i) => value === bytes[i]),
      crc: crc32(new TextEncoder().encode('123456789')).toString(16)
    };
  });
  expect(result).toEqual({
    names: ['texturen/Größe ä.txt', 'leer.bin', 'daten.bin'],
    text: 'Grüße',
    emptySize: 0,
    isSame: true,
    crc: 'cbf43926' // Prüfwert aus der CRC-32-Norm
  });
});

test('ZIP: abgeschnittenes Archiv wird abgelehnt', async ({ page }) => {
  const message = await page.evaluate(async () => {
    const { createZip, readZip } = await import('/js/archive.js');
    const zip = await createZip([{ name: 'a.txt', blob: new Blob(['hallo']) }]);
    return readZip(zip.slice(0, zip.size - 10)).then(() => 'kein Fehler', err => err.message);
  });
  expect(message).toBe('Archiv ist unvollständig oder beschädigt.');
});

test('Fotokamera: findet Standort und Bildpunkte aus den vier Ecken', async ({ page }) => {
  const cases = await page.evaluate(async () => {
    const THREE = await import('three');
    const { orderCorners, solvePhotoCamera } = await import('/js/photo-camera.js');
    const [width, height, w, l] = [3000, 4000, 0.4, 0.9];
    const focal = 27 / 43.27 * Math.hypot(width, height); // übliche Handykamera
    const camera = new THREE.PerspectiveCamera(2 * Math.atan(height / 2 / focal) * 180 / Math.PI, width / height, 0.01, 100);
    const results = [];
    for (const eyeHeight of [1.2, 1.6, 1.9]) {
      for (const distance of [1.8, 2.5, 3.5]) {
        for (const angle of [-0.7, 0, 0.7]) {
          camera.position.set(Math.sin(angle) * distance, eyeHeight, Math.cos(angle) * distance);
          camera.lookAt(0, 0.2, 0);
          camera.updateMatrixWorld();
          const project = (x, y, z) => {
            const point = new THREE.Vector3(x, y, z).project(camera);
            return { x: (point.x + 1) / 2, y: (1 - point.y) / 2 };
          };
          const corners = orderCorners([project(-w, 0, l), project(w, 0, l), project(w, 0, -l), project(-w, 0, -l)]);
          const solution = solvePhotoCamera({ corners, width, height, widthMeters: 2 * w, lengthMeters: 2 * l });
          const expected = project(0, 1, -l); // Oberkante eines 1 m hohen Steins am Kopfende
          const actual = solution.project(0, 1, -l);
          results.push({
            cameraError: camera.position.distanceTo(new THREE.Vector3(...solution.position)),
            pixelError: Math.hypot((expected.x - actual.x) * width, (expected.y - actual.y) * height)
          });
        }
      }
    }
    return results;
  });
  expect(cases).toHaveLength(27);
  for (const { cameraError, pixelError } of cases) {
    expect(cameraError).toBeLessThan(0.01); // 1 cm
    expect(pixelError).toBeLessThan(3);
  }
});

test('Fotokamera: Reihenfolge der Ecken wird erkannt, unmögliche Ecken abgelehnt', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { orderCorners } = await import('/js/photo-camera.js');
    const [a, b, c, d] = [{ x: 0.2, y: 0.9 }, { x: 0.8, y: 0.9 }, { x: 0.65, y: 0.4 }, { x: 0.35, y: 0.4 }];
    return {
      forward: JSON.stringify(orderCorners([a, b, c, d])) === JSON.stringify([a, b, c, d]),
      reversed: JSON.stringify(orderCorners([a, d, c, b])) === JSON.stringify([a, b, c, d]),
      crossed: orderCorners([a, c, b, d]),
      dented: orderCorners([a, b, { x: 0.5, y: 0.85 }, d])
    };
  });
  expect(result).toEqual({ forward: true, reversed: true, crossed: null, dented: null });
});
