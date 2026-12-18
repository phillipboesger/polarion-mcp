import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const manifest = JSON.parse(fs.readFileSync('docs/clients.json', 'utf8'));
const screenshotDir = process.env.DOCS_SCREENSHOT_DIR || '/tmp/sol-docs3';

async function noOverflow(page) {
  expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth)).toBe(true);
}

async function screenshot(page, name) {
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotDir, name) });
}

test('hero breathes and the landing page follows the complete user journey', async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.evaluate(() => globalThis.document.fonts.ready);
  await expect(page.getByRole('heading', { level: 1 })).toBeInViewport();
  for (const text of ['304', 'Preview', 'Open source', 'Release', 'Stars']) await expect(page.locator('.proof').getByText(text, { exact: false })).toBeInViewport();
  await expect(page.locator('.hero .outcomes')).toHaveCount(0);
  await expect(page.locator('.hero .button')).toHaveCount(1);
  await expect(page.locator('body')).not.toContainText(/unverified|Web connector/i);
  expect(await page.locator('main > section').evaluateAll(sections => sections.map(section => section.id || section.className))).toEqual(['hero', 'demo', 'clients', 'faq', 'features', 'official']);
  await expect(page.locator('#demo video')).toHaveAttribute('poster', /demo-poster\.jpg/);
  expect(await page.locator('#demo video').evaluate(video => ({ muted: video.muted, playsInline: video.playsInline }))).toEqual({ muted: true, playsInline: true });
  await noOverflow(page);
  await screenshot(page, `after-${info.project.name}.png`);
  for (const section of ['demo', 'features', 'clients', 'faq']) {
    await page.locator(`#${section}`).scrollIntoViewIfNeeded();
    await noOverflow(page);
    await screenshot(page, `after-${info.project.name}-${section}.png`);
  }
  await page.screenshot({ path: path.join(screenshotDir, `after-${info.project.name}-full.png`), fullPage: true });
  await expect(page.locator('#clients-title')).toHaveText('How to install it for your client');
  // Every chapter heading has its intro sentence directly below the title, across the full width.
  for (const section of await page.locator('.section-heading').all()) {
    const { below, full } = await section.evaluate(el => {
      const h2 = el.querySelector('h2').getBoundingClientRect(); const p = el.querySelector(':scope > p').getBoundingClientRect(); const box = el.getBoundingClientRect();
      return { below: p.top >= h2.bottom, full: Math.abs(p.width - box.width) < 2 };
    });
    expect(below).toBe(true);
    expect(full).toBe(true);
  }
  const intro = page.locator('#clients .section-heading>p');
  expect(await intro.evaluate(el => el.compareDocumentPosition(document.querySelector('#clients .path-entries')) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
  await expect(page.locator('.under-setup')).toHaveCount(0);
  await expect(page.locator('#setup')).toHaveCount(0);
  expect(errors).toEqual([]);
});

const guideBase = 'https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/';

const primary = id => `.node.primary[data-node="${id}"]`;
const satellite = id => `.satellite[data-client="${id}"]`;
// The fixed bottom sheet can cover map nodes on small screens, so dispatch clicks there.
const isMobile = info => info.project.name.includes('mobile');
const siteMap = manifest.map.filter(node => node.site !== false);
const siteClients = new Set(siteMap.flatMap(node => node.clients));
const detailId = info => (isMobile(info) ? '#galaxy-sheet' : '#galaxy-panel');
// The side panel (desktop) and sheet (mobile) exist only while a tool is open; the map is centered without them.
const expectDetailClosed = async (page, info) => {
  await expect(page.locator(detailId(info))).toBeHidden();
  if (!isMobile(info)) {
    const map = await page.locator('.galaxy-stage').boundingBox();
    const box = await page.locator('#galaxy').boundingBox();
    expect(Math.abs(map.x + map.width / 2 - (box.x + box.width / 2))).toBeLessThan(2);
  }
};
const press = (info, locator) => (isMobile(info) ? locator.dispatchEvent('click') : locator.click());

test('the map starts with seven products, no panel and a complete no-JS guide list', async ({ page }, info) => {
  await page.goto('/');
  await expect(page.locator('#setup')).toHaveCount(0);
  await expect(page.locator('#clients .setup-steps, #clients pre, #clients ol, #clients input[name="path"]')).toHaveCount(0);
  await expect(page.locator('.node.primary')).toHaveCount(7);
  await expect(page.locator('.satellite')).toHaveCount(0);
  await expect(page.locator('#galaxy-sheet')).toBeHidden();
  await expectDetailClosed(page, info);
  await expect(page.locator('.galaxy-list')).toBeHidden();
  await expect(page.locator('#galaxy-hint')).toHaveText('Select a product to see its options');
  await expect(page.locator('.galaxy-list a.guide-link')).toHaveCount(manifest.clients.length);
  await expect(page.locator('.galaxy-more a')).toHaveAttribute('href', `${guideBase.replace('guides/', '')}clients.md`);
  for (const client of manifest.clients) {
    await expect(page.locator(`.galaxy-list a[href="${guideBase}clients/${client.id}.md"]`)).toHaveCount(1);
    expect(fs.existsSync(`docs/guides/clients/${client.id}.md`)).toBe(true);
  }
  await expect(page.getByRole('link', { name: /Open the local guide/ })).toHaveAttribute('href', `${guideBase}local-npm.md`);
  await expect(page.getByRole('link', { name: /Open the server guide/ })).toHaveAttribute('href', `${guideBase}server-docker.md`);
  await noOverflow(page);
});

test('desktop map and portrait detail panel sit side by side; mobile keeps the bottom sheet', async ({ page }, info) => {
  await page.goto('/');
  const desktop = !info.project.name.includes('mobile');
  await page.locator(primary('claude')).click();
  await page.locator(satellite('claude-code')).dispatchEvent('click');
  if (desktop) {
    const map = await page.locator('.galaxy-stage').boundingBox();
    const panel = await page.locator('#galaxy-panel').boundingBox();
    expect(panel.x).toBeGreaterThan(map.x + map.width);
    expect(panel.height).toBeGreaterThan(panel.width);
    expect(Math.abs(panel.y + panel.height / 2 - (map.y + map.height / 2))).toBeLessThan(2);
  } else {
    await expect(page.locator('#galaxy-sheet')).toBeVisible();
    expect(await page.locator('#galaxy-sheet').evaluate(el => getComputedStyle(el).position)).toBe('fixed');
  }
});

test('one provider branch is open at a time; hub, second click and Escape step back', async ({ page }, info) => {
  await page.goto('/');
  for (const node of siteMap) {
    await press(info, page.locator(primary(node.id)));
    await expect(page.locator(primary(node.id))).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.satellite')).toHaveCount(node.clients.length === 1 ? 0 : node.clients.length);
    await expect(page.locator('.node.primary[aria-expanded="true"]')).toHaveCount(1);
  }
  await press(info, page.locator(primary('claude')));
  await expect(page.locator('.satellite')).toHaveCount(3);
  await press(info, page.locator(satellite('claude-code')));
  await expect(page.locator(detailId(info))).toBeVisible();
  await page.keyboard.press('Escape');
  await expectDetailClosed(page, info);
  await expect(page.locator('.satellite')).toHaveCount(3);
  await page.locator(satellite('claude-code')).focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('.satellite')).toHaveCount(0);
  await press(info, page.locator(primary('claude')));
  await press(info, page.locator('#galaxy-hub'));
  await expect(page.locator('.satellite')).toHaveCount(0);
  await expectDetailClosed(page, info);
  await press(info, page.locator(primary('claude')));
  await press(info, page.locator(primary('claude')));
  await expect(page.locator('.satellite')).toHaveCount(0);
});

test('every client opens a panel with its guide, working modes and explained unsupported modes', async ({ page }, info) => {
  await page.goto('/');
  for (const client of manifest.clients.filter(item => siteClients.has(item.id))) {
    const node = siteMap.find(item => item.clients.includes(client.id));
    await press(info, page.locator(primary(node.id)));
    if (node.clients.length > 1) await press(info, page.locator(satellite(client.id)));
    const panel = page.locator(detailId(info));
    await expect(panel).toBeVisible();
    await expect(panel.locator('h3')).toHaveText(client.name);
    await expect(panel.locator('a.go').first()).toHaveAttribute('href', `${guideBase}clients/${client.id}.md`);
    await expect(panel.locator('a.vendor-link')).toHaveCount(0);
    for (const mode of ['local', 'server']) {
      const button = panel.locator(`.env[data-env="${mode}"]`);
      if (client[mode].reason) {
        await expect(button).toHaveAttribute('aria-disabled', 'true');
        await expect(panel.locator('.why')).toContainText(client[mode].reason);
      } else {
        await expect(button).not.toHaveAttribute('aria-disabled', 'true');
      }
    }
    const first = client.local.reason ? 'server' : 'local';
    await expect(panel.locator(`.env[data-env="${first}"]`)).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.locator('.chips li').first()).toBeVisible();
    await press(info, page.locator('#galaxy-hub'));
  }
});

test('switching the environment updates requirements and flow; disabled modes stay put', async ({ page }, info) => {
  await page.goto('/');
  await press(info, page.locator(primary('claude')));
  await press(info, page.locator(satellite('claude-code')));
  const panel = page.locator(detailId(info));
  await expect(panel.locator('.flow')).toContainText('Polarion MCP (npx)');
  await panel.locator('.env[data-env="server"]').click();
  await expect(panel.locator('.flow')).toContainText('Polarion MCP (Docker)');
  await expect(panel.locator('.env[data-env="server"]')).toHaveAttribute('aria-pressed', 'true');
  await press(info, page.locator('#galaxy-hub'));
  await press(info, page.locator(primary('editors')));
  await press(info, page.locator(satellite('jetbrains-ai')));
  await panel.locator('.env[data-env="server"]').click({ force: true });
  await expect(panel.locator('.env[data-env="local"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('.why')).toContainText('Authorization header');
});

test('the map works from the keyboard', async ({ page }, info) => {
  await page.goto('/');
  await page.locator(primary('openai')).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator(primary('openai'))).toHaveAttribute('aria-expanded', 'true');
  await page.locator(satellite('codex-cli')).focus();
  await page.keyboard.press('Space');
  await expect(page.locator(detailId(info))).toBeVisible();
  await expect(page.locator(detailId(info))).toBeFocused();
  await page.keyboard.press('Escape');
  await expectDetailClosed(page, info);
  await expect(page.locator(satellite('codex-cli'))).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator(primary('openai'))).toBeFocused();
  await expect(page.locator('#path-status')).not.toBeEmpty();
});

test('nodes stay large enough and the map never overflows on desktop', async ({ page }, info) => {
  await page.goto('/');
  await page.locator('#galaxy-hub').scrollIntoViewIfNeeded();
  const size = async selector => (await page.locator(selector).first().locator('.disc').boundingBox()).width;
  const wide = info.project.name.includes('mobile') ? 0 : 1;
  await page.locator(primary('editors')).click();
  if (wide) {
    expect(await size(primary('editors'))).toBeGreaterThanOrEqual(70);
    expect(await size('.satellite')).toBeGreaterThanOrEqual(50);
  }
  await page.locator(satellite('cursor')).click();
  await noOverflow(page);
  await screenshot(page, `after-${info.project.name}-galaxy.png`);
});

test('the chooser degrades to a guide list without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.locator('.galaxy-list')).toBeVisible();
  await expect(page.locator('.galaxy-stage')).toBeHidden();
  await expect(page.locator('.galaxy-list a.guide-link')).toHaveCount(manifest.clients.length);
  await context.close();
});

test('reduced motion removes map animation', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.locator(primary('claude')).click();
  expect(await page.locator(satellite('claude-code')).evaluate(el => getComputedStyle(el).animationName)).toBe('none');
  expect(await page.locator('.galaxy .pulse').evaluate(el => getComputedStyle(el).animationName)).toBe('none');
});

test('the hero has one CTA to the chooser and shows the star count; old #setup links land on the chooser', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Connect your assistant' }).click();
  await expect(page.locator('#clients-title')).toBeInViewport();
  await expect(page.getByRole('link', { name: 'Run with Docker' })).toHaveCount(0);
  await expect(page.locator('#gh-stars')).toHaveText(/^\d+ stars?$/);
  await expect(page.locator('.hero-quickstart code')).toContainText('npx -y polarion-mcp');
  await expect(page.locator('.hero-quickstart code')).toContainText('API_BASE_URL=');
  await expect(page.locator('.hero-quickstart code')).toContainText('BEARER_TOKEN=');
  await expect(page.locator('#features .feature-card')).toHaveCount(7);
  const builtin = page.locator('#compare-builtin');
  const mcp = page.locator('#compare-mcp');
  await expect(builtin.getByRole('heading', { level: 3 })).toHaveText('Built-in Polarion 2612 server');
  await expect(mcp.getByRole('heading', { level: 3 })).toHaveText('Polarion MCP');
  await expect(builtin.locator('.compare-number')).toHaveText('44,070 tokens');
  await expect(builtin.locator('.compare-figure-note')).toHaveText('Tool list: 67 tool definitions');
  await expect(mcp.locator('.compare-number')).toHaveText('698 tokens');
  await expect(mcp.locator('.compare-figure-note')).toHaveText('Code Mode tool list: 2 tool definitions');
  const labels = ['Setup', 'Polarion releases', 'Writes', 'Edit conflicts', 'LiveDocs', 'History', 'Skills'];
  for (const card of [builtin, mcp]) {
    await expect(card.locator('.compare-row dt')).toHaveText(labels);
    await expect(card.locator('.compare-row dd')).toHaveCount(labels.length);
    await card.scrollIntoViewIfNeeded();
    await expect(card.locator('.compare-row dd').last()).toBeVisible();
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await expect(builtin.locator('dd.no')).toHaveText(['Not documented', 'Not documented', 'Not documented']);
  await expect(mcp.locator('dd.no')).toHaveCount(0);
  await expect(builtin.locator('.compare-row', { hasText: 'Polarion releases' }).locator('dd')).toHaveText('2612 and newer');
  await expect(mcp.locator('.compare-row', { hasText: 'Polarion releases' }).locator('dd')).toHaveText('2506, 2512, 2606 and 2612');
  await expect(page.locator('#official table')).toHaveCount(0);
  await expect(page.locator('#official a[href$="docs/comparison.md"]')).toHaveCount(1);
  const [builtinBox, mcpBox] = [await builtin.boundingBox(), await mcp.boundingBox()];
  if (page.viewportSize().width <= 700) expect(mcpBox.y).toBeGreaterThan(builtinBox.y + builtinBox.height - 1);
  else {
    expect(Math.abs(mcpBox.y - builtinBox.y)).toBeLessThan(1);
    // Rows line up across both cards on desktop.
    const tops = async card => card.locator('.compare-row').evaluateAll(rows => rows.map(row => Math.round(row.getBoundingClientRect().top)));
    expect(await tops(mcp)).toEqual(await tops(builtin));
  }
  await noOverflow(page);
  await page.goto('/#setup/claude-code');
  await expect(page).toHaveURL(/#clients$/);
});

test('FAQ is usable inline and community links match enabled repository features', async ({ page }, info) => {
  await page.goto('/');
  const questions = page.locator('#faq details');
  await expect(questions).toHaveCount(manifest.faq.length);
  for (const item of await questions.all()) {
    await item.locator('summary').click();
    await expect(item).toHaveAttribute('open', '');
    await expect(item.locator('p')).toBeVisible();
    await noOverflow(page);
    await item.locator('summary').press('Enter');
    await expect(item).not.toHaveAttribute('open', '');
  }
  await expect(page.locator('#faq a[href$="/issues"]')).toHaveCount(1);
  await expect(page.locator('a[href*="/discussions"]')).toHaveCount(0);
  await page.locator('#faq details').nth(1).locator('summary').click();
  await page.locator('#faq').scrollIntoViewIfNeeded();
  await screenshot(page, `after-${info.project.name}-faq-open.png`);
});

test('seven feature cards each show an icon, a headline and one sentence without expanders', async ({ page }) => {
  await page.goto('/');
  const cards = page.locator('#features .feature-cards > article.feature-card');
  await expect(cards).toHaveCount(7);
  await expect(page.locator('#features .coverage')).toHaveCount(0);
  await expect(page.locator('#features details, #features summary, #features .feature-detail')).toHaveCount(0);
  await expect(page.locator('#features')).not.toContainText(/Show example|Hide example/);
  await expect(page.locator('#features .topics-label')).toHaveText('What the 304 operations cover');
  await expect(page.locator('#feature-rest h3')).toHaveText('Everything the REST API can do.');
  await expect(page.locator('#feature-history .feature-text')).toContainText('work items, LiveDocs, pages');
  for (const card of await cards.all()) {
    await expect(card.locator('.feature-icon svg')).toHaveCount(1);
    await expect(card.locator('h3')).toBeVisible();
    await expect(card.locator('.feature-text')).toBeVisible();
  }
  if (page.viewportSize().width > 700) await expect(page.locator('#feature-rest .feature-stat strong')).toHaveText('304');
  await noOverflow(page);
});

test('the hero example is an offline simulation: approve and reset work by keyboard, nothing autoplays', async ({ page }) => {
  const sent = [];
  await page.goto('/');
  page.on('request', request => sent.push(request.url()));
  const example = page.locator('.hero .example');
  const approve = example.locator('#approve');
  await expect(example.getByText('Offline example')).toBeVisible();
  await expect(example.getByRole('status')).toContainText('No changes saved.');
  await approve.focus();
  await page.keyboard.press('Enter');
  await expect(approve).toHaveText('Reset example');
  await expect(example.getByRole('status')).toContainText('Simulated');
  await expect(example.locator('.tests .eyebrow')).toHaveText('Linked tests');
  await page.keyboard.press('Enter');
  await expect(approve).toContainText('Approve links');
  await expect(example.getByRole('status')).toContainText('No changes saved.');
  await expect(example.locator('.tests .eyebrow')).toHaveText('Test drafts');
  expect(sent).toEqual([]);
  await expect(page.locator('canvas')).toHaveCount(0);
  await expect(page.locator('video[autoplay]')).toHaveCount(0);
  expect(await page.locator('.hero').evaluate(hero => hero.getAnimations({ subtree: true }).length)).toBe(0);
});

test('without JavaScript the hero keeps the example and hides its button', async ({ browser }) => {
  const page = await browser.newPage({ javaScriptEnabled: false });
  await page.goto('http://127.0.0.1:8767/');
  await expect(page.getByText('Preview only. No changes saved.')).toBeVisible();
  await expect(page.locator('#approve')).toBeHidden();
  await page.close();
});

test('topic carousel advances on its own, responds to controls and honors reduced motion', async ({ page }) => {
  await page.goto('/');
  const track = page.locator('.carousel-track');
  await track.scrollIntoViewIfNeeded();
  await expect(page.locator('.carousel-dot[aria-current="true"]')).toHaveAttribute('data-slide', '0');
  await expect.poll(() => track.evaluate(el => el.scrollLeft), { timeout: 9000 }).toBeGreaterThan(0);
  await page.locator('.carousel-dot').nth(2).click();
  await expect(page.locator('.carousel-dot[aria-current="true"]')).toHaveAttribute('data-slide', '2');
  await noOverflow(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await track.scrollIntoViewIfNeeded();
  await page.waitForTimeout(5500);
  expect(await track.evaluate(el => el.scrollLeft)).toBeLessThan(10);
});

test('a node with one client opens its panel directly and closes with it', async ({ page }, info) => {
  await page.goto('/');
  await press(info, page.locator(primary('mistral')));
  await expect(page.locator('.satellite')).toHaveCount(0);
  await expect(page.locator(detailId(info))).toBeVisible();
  await expect(page.locator(detailId(info)).locator('h3')).toHaveText('Mistral Le Chat');
  await page.keyboard.press('Escape');
  await expectDetailClosed(page, info);
  await expect(page.locator(primary('mistral'))).toHaveAttribute('aria-expanded', 'false');
});

test('mobile menu closes when focus leaves it and Example points at the example', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/');
  await expect(page.locator('#example')).toHaveCount(1);
  await page.locator('.menu summary').click();
  await page.locator('.menu a').last().focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('.menu')).not.toHaveAttribute('open', '');
});
