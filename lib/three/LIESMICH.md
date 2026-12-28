Three.js 0.188.0, unverändert aus dem npm-Paket `three`. Nur `build/three.module.min.js` ist selbst erzeugt, weil das Paket keine verkleinerte Fassung mehr enthält:

    npm pack three@0.188.0 && tar xzf three-0.188.0.tgz
    npx esbuild package/build/three.module.js --bundle --format=esm --minify --legal-comments=inline --outfile=three.module.min.js

`addons/` enthält nur die benötigten Dateien aus `package/examples/jsm/`. Neue Dateien gehören auch in die Liste `FILES` in `sw.js`.
