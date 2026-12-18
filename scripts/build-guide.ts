import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { createDatabase } from '../server/src/db/database.js';
import { seedDatabase } from '../server/src/db/seed.js';
import { createApp } from '../server/src/app.js';
import { GUIDE_SECTIONS } from '../server/src/guide/content.js';

function resolveChromiumPath(): string | undefined {
  const cached =
    '/Users/apple/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-x64/chrome-headless-shell';
  return fs.existsSync(cached) ? cached : undefined;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\n/g, '<br/>');
}

async function main() {
  process.env.DEMO_MODE = 'true';
  const clientDist = path.resolve(process.cwd(), 'client', 'dist');
  if (!fs.existsSync(clientDist)) {
    throw new Error('client/dist not found. Run npm run build before npm run build:guide.');
  }

  const db = createDatabase(':memory:');
  seedDatabase(db);
  const app = createApp(db, { serveClient: true });

  let server: ReturnType<typeof app.listen>;
  const baseUrl = await new Promise<string>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        resolve(`http://127.0.0.1:${addr.port}`);
      }
    });
  });

  const executablePath = resolveChromiumPath();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });

  const screenshots: Record<string, string> = {};

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    const capture = async (key: string, route: string) => {
      await page.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(350);
      const buf = await page.screenshot({ type: 'png' });
      screenshots[key] = `data:image/png;base64,${buf.toString('base64')}`;
      console.log(`[build:guide] Captured ${key} (${route})`);
    };

    const loginAs = async (role: string) => {
      await context.clearCookies();
      await page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' });
      await page.click(`[data-testid="demo-card-${role}"]`);
      await page.waitForTimeout(500);
    };

    // 1. Login screen
    await capture('login', '/login');

    // 2. Resident screens
    await loginAs('resident');
    await capture('intake', '/intake');

    // 3. Operator screens
    await loginAs('operator');
    await capture('dashboard', '/');
    await capture('autopilot', '/autopilot');
    await capture('bringup', '/bringup');

    // 4. Society Admin screens
    await loginAs('society_admin');
    await capture('impact', '/impact');
    await capture('iot', '/iot');

    // 5. Buyer screen
    await loginAs('buyer');
    await capture('marketplace', '/marketplace');

    // 6. Platform Admin screen
    await loginAs('platform_admin');
    await capture('admin', '/admin');

    // Build printable HTML guidebook
    const sectionBlocks = GUIDE_SECTIONS.map((sec) => {
      const imgData = sec.screenshotKey ? screenshots[sec.screenshotKey] : undefined;
      return `
        <section class="section">
          <h2>${sec.title}</h2>
          <p class="summary">${sec.summary}</p>
          <div class="body">${escapeHtml(sec.bodyMarkdown)}</div>
          ${
            imgData
              ? `<div class="shot"><img src="${imgData}" alt="${sec.title}" /><div class="caption">Live screenshot: ${sec.screenshotKey}</div></div>`
              : ''
          }
        </section>
      `;
    }).join('\n');

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>CompostIQ Virtual Twin — Field Guidebook</title>
<style>
  @page { size: A4; margin: 14mm 12mm; }
  body {
    font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
    background: #EFEBDD;
    color: #1F3D2F;
    margin: 0;
    padding: 0;
    font-size: 11px;
    line-height: 1.5;
  }
  .cover {
    background: #1F3D2F;
    color: #EFEBDD;
    border-radius: 14px;
    padding: 28px 24px;
    margin-bottom: 18px;
  }
  .cover h1 {
    font-family: 'Poppins', -apple-system, BlinkMacSystemFont, sans-serif;
    font-size: 24px;
    margin: 0 0 6px 0;
  }
  .cover .meta {
    color: #A9BBA3;
    font-size: 11px;
  }
  .section {
    background: #FFFFFF;
    border: 1px solid #8FA68C;
    border-radius: 12px;
    padding: 14px 16px;
    margin-bottom: 14px;
    page-break-inside: avoid;
  }
  h2 {
    font-family: 'Poppins', -apple-system, BlinkMacSystemFont, sans-serif;
    font-size: 14px;
    color: #1F3D2F;
    margin: 0 0 6px 0;
    border-bottom: 1px solid #A9BBA3;
    padding-bottom: 4px;
  }
  .summary {
    color: #5A4632;
    font-weight: 600;
    margin: 0 0 8px 0;
  }
  code {
    background: #EFEBDD;
    border: 1px solid #8FA68C;
    border-radius: 4px;
    padding: 1px 4px;
    font-size: 10px;
  }
  .shot {
    margin-top: 10px;
    border: 1px solid #8FA68C;
    border-radius: 8px;
    overflow: hidden;
    background: #EFEBDD;
  }
  .shot img {
    width: 100%;
    display: block;
  }
  .caption {
    font-size: 9px;
    color: #5A4632;
    padding: 4px 8px;
    font-weight: 600;
  }
</style>
</head>
<body>
  <div class="cover">
    <h1>CompostIQ Virtual Twin — Operations &amp; Hardware Guidebook</h1>
    <div class="meta">
      Blueprint CIQ-BP-003 Rev 4 · Quasar 5.0 PS02 · Team Doom's Brigade<br/>
      Generated automatically with live Playwright screenshots of every role workspace.
    </div>
  </div>
  ${sectionBlocks}
</body>
</html>`;

    const pdfPage = await browser.newPage();
    await pdfPage.setContent(html, { waitUntil: 'load' });
    const outDir = path.resolve(process.cwd(), 'docs');
    fs.mkdirSync(outDir, { recursive: true });
    const outPath = path.join(outDir, 'CompostIQ_Guidebook.pdf');
    await pdfPage.pdf({
      path: outPath,
      format: 'A4',
      printBackground: true,
      margin: { top: '12mm', bottom: '12mm', left: '10mm', right: '10mm' },
    });

    const stat = fs.statSync(outPath);
    console.log(`[build:guide] Generated ${outPath} (${Math.round(stat.size / 1024)} KB)`);
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    db.close();
  }
}

main().catch((err) => {
  console.error('[build:guide error]', err);
  process.exit(1);
});
