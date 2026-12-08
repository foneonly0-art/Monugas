import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const expoRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(expoRoot, '..');
const distDir = path.join(repoRoot, 'dist');
const outDir = path.join(expoRoot, 'assets', 'webapp');
const outHtmlPath = path.join(outDir, 'index.html');

const MIME_MAP = {
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

function inlineCssAssetUrls(cssText) {
  return cssText.replace(/url\((['"]?)([^)'"]+)\1\)/g, (full, _q, rawUrl) => {
    const trimmed = String(rawUrl || '').trim();
    if (
      !trimmed ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('data:') ||
      trimmed.startsWith('http:') ||
      trimmed.startsWith('https:')
    ) {
      return full;
    }
    const cleanRel = trimmed.replace(/^\//, '').split('?')[0].split('#')[0];
    if (!cleanRel) return full;
    const absPath = path.join(distDir, cleanRel);
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
      return full;
    }
    const ext = path.extname(absPath).toLowerCase();
    const mime = MIME_MAP[ext] || 'application/octet-stream';
    const b64 = fs.readFileSync(absPath).toString('base64');
    return `url("data:${mime};base64,${b64}")`;
  });
}

function main() {
  const distIndexPath = path.join(distDir, 'index.html');
  if (!fs.existsSync(distIndexPath)) {
    console.error('Error: dist/index.html not found. Run "npm run build" in repository root first.');
    process.exit(1);
  }

  let html = fs.readFileSync(distIndexPath, 'utf8');

  // Inline local stylesheets
  html = html.replace(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi, (tag, href) => {
    const cleanHref = href.replace(/^\//, '');
    const cssPath = path.join(distDir, cleanHref);
    if (!fs.existsSync(cssPath)) return tag;
    const rawCss = fs.readFileSync(cssPath, 'utf8');
    const inlinedCss = inlineCssAssetUrls(rawCss);
    return `<style data-inlined-src="${cleanHref}">${inlinedCss}</style>`;
  });

  // Inline local JS bundles (supporting classic + type="module" inside standalone WebView HTML)
  html = html.replace(/<script\b[^>]*src=["']([^"']+)["'][^>]*><\/script>/gi, (tag, src) => {
    const cleanSrc = src.replace(/^\//, '');
    const jsPath = path.join(distDir, cleanSrc);
    if (!fs.existsSync(jsPath)) return tag;
    const rawJs = fs.readFileSync(jsPath, 'utf8').replace(/<\/script>/gi, '<\\/script>');
    return `<script type="module" data-inlined-src="${cleanSrc}">\n${rawJs}\n</script>`;
  });

  // Strip Vite modulepreload hints pointing to externalized chunks already bundled
  html = html.replace(/<link\b[^>]*rel=["']modulepreload["'][^>]*>/gi, '');

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outHtmlPath, html, 'utf8');

  const sizeKb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
  console.log(`Bundled standalone offline WebView HTML -> ${path.relative(repoRoot, outHtmlPath)} (${sizeKb} KB)`);
}

main();
