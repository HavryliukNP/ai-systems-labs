// Збирає застосунок в один HTML-файл (dist/app_bundle.html): модулі, pdf.js, SheetJS і стилі всередині.
// Такий файл можна показати на будь-якій сторінці з адресою 127.0.0.1 (наприклад, на адресі самої Ollama),
// якщо немає змоги запустити вебсервер. Запуск: node tools/make_bundle.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = await build({ entryPoints: [path.join(root, 'app.js')], bundle: true, format: 'esm', minify: true, write: false });
const b64 = (buf) => Buffer.from(buf).toString('base64');
const app = b64(out.outputFiles[0].contents);
const worker = b64(fs.readFileSync(path.join(root, 'vendor/pdf.worker.min.mjs')));
const xlsx = b64(fs.readFileSync(path.join(root, 'vendor/xlsx.mini.min.js')));
const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const body = index.slice(index.indexOf('<body>') + 6, index.indexOf('<script src="vendor/'));
const html = `<!DOCTYPE html>
<html lang="uk"><head><meta charset="utf-8"><title>Звірка проформи із замовленням</title><style>${css}</style></head><body>${body}
<script>
(function () {
  function url(b, type) { var s = atob(b), u = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return URL.createObjectURL(new Blob([u], { type: type })); }
  window.__PDF_WORKER = url('${worker}', 'text/javascript;charset=utf-8');
  var x = document.createElement('script');
  x.src = url('${xlsx}', 'text/javascript;charset=utf-8');
  x.onload = function () { var m = document.createElement('script'); m.type = 'module'; m.src = url('${app}', 'text/javascript;charset=utf-8'); document.body.appendChild(m); };
  document.body.appendChild(x);
})();
</script>
</body></html>`;
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist/app_bundle.html'), html);
console.log('dist/app_bundle.html', (html.length / 1024 / 1024).toFixed(2), 'MB');
