// Dateien im Repository: läuft ohne Browser
import { test, expect } from '@playwright/test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = name => readFileSync(ROOT + name, 'utf8');
const listFiles = folder => readdirSync(ROOT + folder, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => `${entry.parentPath}/${entry.name}`.replaceAll('\\', '/').slice(ROOT.length));

test('sw.js: Offline-Liste nennt genau die Dateien der Seite', () => {
  const block = read('sw.js').match(/const FILES = \[([\s\S]*?)\];/)[1];
  const listed = [...block.matchAll(/'([^']+)'/g)].map(match => match[1]);
  const expected = [
    './', 'styles.css', 'steine.json', 'modelle.json', 'manifest.webmanifest',
    ...['js', 'assets', 'lib'].flatMap(listFiles).filter(name => !/LICENSE$|\.md$/.test(name))
  ];
  expect([...listed].sort()).toEqual(expected.sort());
});

test('js: Module hängen nicht im Kreis voneinander ab', () => {
  const imports = new Map(listFiles('js').map(name => [
    name, [...read(name).matchAll(/^(?:import|export|\}) ?[^;]*?from '\.\/([^']+)'/gm)].map(match => `js/${match[1]}`)
  ]));
  expect(imports.get('js/main.js').length, 'Importe werden erkannt').toBeGreaterThan(20);
  const done = new Set();
  const visit = (name, path) => {
    if (path.includes(name)) throw new Error(`Kreis: ${[...path.slice(path.indexOf(name)), name].join(' → ')}`);
    if (done.has(name)) return;
    imports.get(name).forEach(next => visit(next, [...path, name]));
    done.add(name);
  };
  [...imports.keys()].forEach(name => visit(name, []));
});

for (const [file, key, needed] of [['steine.json', 'steine', ['color']], ['modelle.json', 'modelle', ['file']]]) {
  test(`${file}: Einträge vollständig, Kennungen eindeutig, Dateien vorhanden`, () => {
    const items = JSON.parse(read(file))[key];
    expect(Array.isArray(items)).toBe(true);
    const ids = items.map(item => item.id);
    expect(new Set(ids).size, 'doppelte Kennung (id)').toBe(ids.length);
    for (const item of items) {
      for (const field of ['id', 'name', ...needed]) expect(item[field], `${item.id}: Angabe „${field}“`).toBeTruthy();
      const paths = Object.values(item).filter(value => typeof value === 'string' && value.startsWith('./'));
      for (const path of paths) expect(existsSync(ROOT + path.slice(2)), `${item.id}: Datei ${path}`).toBe(true);
    }
  });
}
