// Rendering e2e for vchart code blocks in assistant messages.
//
// What it proves:
// 1. The examples persona.rs teaches — extracted and unescaped straight from
//    the Rust source, so the test verifies exactly what the model is told to
//    output — parse as JSON and VChart really paints pixels for them in a
//    real browser.
// 2. An invalid-JSON `vchart` fence degrades to a plain code block instead of
//    breaking the page.
//
// How: a temporary vite lib build (iife) bundles the real Markdown component
// with the extracted specs, served on localhost, driven by headless
// Chrome/Edge through Playwright.
//
// Browser resolution: $VCHART_BROWSER, else Playwright's bundled chromium
// (when installed), else system Chrome/Edge.
//
// Run: npm run test:vchart-render --prefix webui

import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { e2eLaunch } from './e2e-launch.mjs';

const webui = fileURLToPath(new URL('..', import.meta.url));
const personaPath = join(webui, '..', 'crates', 'atomcode-coding', 'src', 'persona.rs');
const entryPath = join(webui, 'vchart-e2e-entry.tsx');
const configPath = join(webui, 'vchart-e2e.config.mjs');
const outDir = 'vchart-e2e-dist';

let browser;
let server;
try {
  // ── 1. Extract the vchart examples persona.rs teaches ──────────────────
  // The Rust string escapes every line (`\"` quotes, trailing `\n\`
  // continuation); undo both, then JSON.parse — a broken example fails here.
  const personaSrc = await readFile(personaPath, 'utf8');
  assert.ok(
    personaSrc.includes('## DATA VISUALIZATION (VChart):'),
    'persona.rs must carry the DATA VISUALIZATION (VChart) section',
  );
  const examples = [];
  const lines = personaSrc.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes('```vchart')) continue;
    const body = [];
    let j = i + 1;
    for (; j < lines.length && !lines[j].includes('```'); j++) body.push(lines[j]);
    const jsonText = body.map(l => l.replace(/\\n\\$/, '')).join('').replace(/\\"/g, '"');
    examples.push(JSON.parse(jsonText));
    i = j;
  }
  assert.ok(
    examples.length >= 2,
    `persona.rs must teach at least 2 vchart examples (found ${examples.length})`,
  );
  console.log(`persona examples extracted: ${examples.length} (${examples.map(e => e.type).join(', ')})`);

  // ── 2. Temporary vite lib build around the real Markdown component ────
  // Inline the extracted examples as a JS literal — template interpolation
  // inserts the value verbatim, so no escaping is needed even if specs
  // contain backticks; avoids a .json import in the temp lib build.
  const specsLiteral = JSON.stringify(examples);
  await writeFile(entryPath, `import { h, render } from 'preact';
import { Markdown } from './src/components/Markdown';

const specs = ${specsLiteral};

const cases = [
  ...specs.map((spec, i) => ({
    key: 'case-' + i,
    cls: 'case',
    content: '数据如下：\\n\\n\`\`\`vchart\\n' + JSON.stringify(spec) + '\\n\`\`\`\\n',
  })),
  { key: 'case-invalid', cls: 'case case-invalid', content: '\`\`\`vchart\\n{broken json,,}\\n\`\`\`\\n' },
];

render(
  h('div', null, cases.map(c => h('div', { key: c.key, class: c.cls }, h(Markdown, { content: c.content })))),
  document.getElementById('app'),
);
`);
  await writeFile(configPath, `import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

export default defineConfig({
  plugins: [preact()],
  build: {
    outDir: '${outDir}',
    emptyOutDir: true,
    minify: false,
    target: 'chrome100',
    lib: {
      entry: 'vchart-e2e-entry.tsx',
      formats: ['iife'],
      name: 'VChartE2EHarness',
      fileName: () => 'harness.js',
    },
  },
});
`);
  try {
    execFileSync(
      process.execPath,
      [join(webui, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--config', 'vchart-e2e.config.mjs'],
      { cwd: webui, timeout: 240_000 },
    );
  } catch (err) {
    // execFileSync's error carries stderr as a Buffer — re-raise with the
    // decoded text so the real vite error is readable, not a byte dump.
    const raw = err && err.stderr;
    const text = raw ? (Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)) : '';
    throw new Error('vite build failed:\n' + (text.trim() || String((err && err.message) || err)));
  }
  const bundle = await readFile(join(webui, outDir, 'harness.js'), 'utf8');
  assert.ok(bundle.length > 10_000, 'harness bundle looks suspiciously small');

  // ── 3. Serve the harness and drive a real browser ──────────────────────
  const html =
    '<!doctype html><html><head><meta charset="utf-8"><style>' +
    'body{margin:0;padding:16px;width:820px;font-family:sans-serif;}' +
    '.vchart-block{position:relative;margin:12px 0;border:1px solid #ccc;border-radius:8px;overflow:hidden;}' +
    '.vchart-canvas{width:100%;height:360px;min-height:200px;}' +
    '.copy-button{position:absolute;top:8px;right:8px;}' +
    '</style></head><body><main id="app"></main><script>' +
    bundle.replace(/<\/script/gi, '<\\/script') +
    '</script></body></html>';
  server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(html);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${server.address().port}`;

  let bundled = '';
  try { bundled = chromium.executablePath(); } catch { /* not installed — fall through */ }
  const executablePath = [
    process.env.VCHART_BROWSER,
    bundled,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find(p => p && existsSync(p));
  assert.ok(executablePath, 'no browser available for the vchart render e2e (set VCHART_BROWSER)');
  browser = await e2eLaunch({ headless: true, executablePath });

  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e && e.message ? String(e.message) : String(e)));
  await page.goto(base, { waitUntil: 'load' });

  // Valid examples: each renders a canvas with real painted pixels.
  await page.waitForSelector('.case .vchart-block .vchart-canvas canvas', { timeout: 20_000 });
  const stats = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.case:not(.case-invalid) .vchart-block')).map(block => {
      const canvases = Array.from(block.querySelectorAll('.vchart-canvas canvas'));
      let painted = 0;
      let width = 0;
      let height = 0;
      for (const c of canvases) {
        width = Math.max(width, c.width);
        height = Math.max(height, c.height);
        const ctx = c.getContext('2d');
        if (ctx && c.width > 0 && c.height > 0) {
          const data = ctx.getImageData(0, 0, c.width, c.height).data;
          for (let i = 3; i < data.length; i += 4) if (data[i] > 0) painted++;
        }
      }
      return { canvasCount: canvases.length, width, height, painted };
    }),
  );
  assert.equal(stats.length, examples.length, `expected ${examples.length} rendered chart blocks`);
  for (const [i, s] of stats.entries()) {
    const label = `chart ${i} (${examples[i].type})`;
    assert.ok(s.canvasCount >= 1, `${label}: VChart created no canvas`);
    assert.ok(s.width > 0 && s.height > 0, `${label}: canvas has zero size`);
    assert.ok(
      s.painted > 200,
      `${label}: canvas is blank (${s.painted} painted pixels) — the spec did not render`,
    );
  }
  console.log(`charts painted: ${stats.map(s => `${s.width}x${s.height}/${s.painted}px`).join(', ')}`);

  // Invalid JSON fence: falls back to a code block, nothing breaks.
  assert.equal(await page.locator('.case-invalid .vchart-block').count(), 0, 'invalid JSON must not produce a chart block');
  assert.equal(
    await page.locator('.case-invalid .code-block-wrapper code.language-vchart').count(),
    1,
    'invalid JSON must fall back to a language-vchart code block',
  );
  assert.equal(await page.locator('.vchart-invalid').count(), 0, 'no chart block should carry the invalid marker');
  assert.deepEqual(pageErrors, [], 'the harness page must stay free of uncaught errors');

  console.log('vchart render e2e: persona examples render real pixels; invalid JSON degrades to a code block');
} finally {
  await browser?.close().catch(() => {});
  if (server) await new Promise(done => server.close(done));
  if (!process.env.VCHART_E2E_KEEP) {
    await Promise.all([
      rm(entryPath, { force: true }),
      rm(configPath, { force: true }),
      rm(join(webui, outDir), { recursive: true, force: true }),
    ]);
  }
}