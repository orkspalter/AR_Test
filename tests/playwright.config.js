import { defineConfig } from '@playwright/test';

const PORT = 8137;

export default defineConfig({
  testDir: '.',
  outputDir: 'ergebnisse',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // Die Rechner bei GitHub sind mal doppelt so langsam, eine längere Wartezeit verdeckt keine Fehler
  timeout: process.env.CI ? 120_000 : 45_000,
  expect: { timeout: process.env.CI ? 30_000 : 10_000 },
  reporter: 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}/`,
    browserName: 'chromium',
    viewport: { width: 1100, height: 700 },
    serviceWorkers: 'block', // nur der Offline-Test braucht ihn
    screenshot: 'only-on-failure',
    launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }
  },
  webServer: {
    command: `node server.js ${PORT}`,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: false
  }
});
