import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const BASE = '/demos/integration-hub/';

// Qualquer 404 ou erro de console na página derruba o teste, salvo exceções declaradas no próprio teste.
type Guarded = { __problems: string[]; __allow: RegExp[] };
const guard = (page: Page): Guarded => page as unknown as Guarded;
function allowNotFound(page: Page, url: RegExp): void { (guard(page).__allow ??= []).push(url); }

test.beforeEach(({ page }) => {
  const g = guard(page);
  g.__problems = [];
  g.__allow = [];
  page.on('response', (r) => {
    if (r.status() === 404 && !g.__allow.some((re) => re.test(r.url()))) g.__problems.push(`404 ${r.url()}`);
  });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (m.text().includes('Failed to load resource') && g.__allow.length) return;   // o 404 esperado já é tratado acima
    g.__problems.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => g.__problems.push(`pageerror: ${e.message}`));
});
test.afterEach(({ page }) => {
  const problems = guard(page).__problems ?? [];
  expect(problems, problems.join('\n')).toEqual([]);
});

async function gotoLang(page: Page, lang: 'pt' | 'en' | 'es', hash = '#/') {
  await page.goto(`${BASE}?lang=${lang}&palette=navy-gold${hash}`);
  await page.waitForSelector('.overview, .panel, .detail');
}

test('fluxo completo: iniciar, quebrar o ERP, esgotar tentativas, reparar, repetir e recarregar', async ({ page }) => {
  await gotoLang(page, 'pt');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('quatro protocolos');

  // Quebra o ERP e cria um pedido: as tentativas se esgotam.
  await page.getByRole('button', { name: 'Quebrar o ERP' }).click();
  await page.locator('.faults-box summary').click();
  await expect(page.locator('[data-system="erp"] [data-mode="server_error"]')).toHaveAttribute('aria-pressed', 'true');
  await page.goto(`${BASE}?lang=pt#/start`);
  await page.locator('input[value="order"]').check({ force: true });
  await page.getByRole('button', { name: 'Iniciar sincronização' }).click();
  await expect(page).toHaveURL(/#\/syncs\/syn_/);
  const url = page.url();
  const id = /syn_\d+/.exec(url)![0];
  await expect(page.locator('.chip[data-status="failed"]').first()).toBeVisible({ timeout: 30_000 });
  // Quatro tentativas no ERP, nenhuma a mais.
  const erpStep = page.locator('.tl-step[data-system="erp"]');
  await expect(erpStep.locator('.pip')).toHaveCount(4);

  // Repara, repete da etapa com falha e conclui.
  await page.goto(`${BASE}?lang=pt#/`);
  await page.getByRole('button', { name: 'Reparar tudo' }).click();
  await page.goto(`${BASE}?lang=pt#/syncs/${id}`);
  await page.getByRole('button', { name: 'Repetir da etapa com falha' }).click();
  await expect(page.locator('.chip[data-status="succeeded"]').first()).toBeVisible({ timeout: 30_000 });

  // Recarrega uma rota interna (hash) e continua no mesmo lugar.
  await page.reload();
  await expect(page.locator('.tl-step')).toHaveCount(4);
  await expect(page.locator('.detail-head code').first()).toContainText(id);
});

test('visão geral: quebrar, falhar, "Reparar e repetir" conserta o ERP e conclui, sem passar de 4 tentativas', async ({ page }) => {
  await gotoLang(page, 'pt');
  await page.getByRole('button', { name: 'Quebrar o ERP' }).click();
  await page.getByRole('button', { name: 'Enviar pedido' }).click();
  const live = page.locator('.live');
  await expect(live).toHaveAttribute('data-status', 'failed', { timeout: 30_000 });
  // Guarda cada texto de tentativa que aparecer durante a recuperação.
  await page.evaluate(() => {
    const seen: string[] = ((window as unknown as { __seen: string[] }).__seen = []);
    new MutationObserver(() => { const m = /Tentativa (\d+) de 4/.exec(document.querySelector('.live')?.textContent ?? ''); if (m) seen.push(m[1]!); })
      .observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await page.getByRole('button', { name: 'Reparar e repetir' }).click();
  await expect(live).toHaveAttribute('data-status', 'succeeded', { timeout: 30_000 });
  await expect(page.locator('.station[data-system="erp"] .health')).toHaveAttribute('data-health', 'healthy');
  const seen = await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every((n) => Number(n) <= 4)).toBe(true);
});

test('três idiomas trocam os textos', async ({ page }) => {
  await gotoLang(page, 'pt');
  await page.getByRole('combobox').first().selectOption('en');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('four protocols');
  await page.getByRole('combobox').first().selectOption('es');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('cuatro protocolos');
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
});

test('360 px sem rolagem horizontal', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await gotoLang(page, 'pt', '#/');
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(360);
});
test('360 px: o rodapé fica acima da barra inferior ao rolar até o fim', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await gotoLang(page, 'pt', '#/start');
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const link = page.locator('.foot .back.mob:not(.contact)');
  const bar = page.locator('.tabbar');
  const lb = await link.boundingBox();
  const bb = await bar.boundingBox();
  expect(lb && bb && lb.y + lb.height <= bb.y).toBe(true);
});

// Links para o portfólio: idioma atual, em cabeçalho e rodapé.
test('links de volta e de contato seguem o idioma', async ({ page }) => {
  const expected: Record<'pt' | 'en' | 'es', [string, string]> = {
    pt: ['/', '/#contact'],
    en: ['/en/', '/en/#contact'],
    es: ['/en/', '/en/#contact'],
  };
  for (const lang of ['pt', 'en', 'es'] as const) {
    await gotoLang(page, lang, '#/');
    const [home, contact] = expected[lang];
    await expect(page.locator('.controls .back.desk').first()).toHaveAttribute('href', home);
    await expect(page.locator('.controls .contact')).toHaveAttribute('href', contact);
    await expect(page.locator('.foot .contact')).toHaveAttribute('href', contact);
    await expect(page.locator('.foot .back.mob:not(.contact)')).toHaveAttribute('href', home);
  }
});

test('360 px: link de contato com alvo de 44 px e sem rolagem horizontal', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await gotoLang(page, 'pt', '#/');
  const link = page.locator('.foot .contact');
  await expect(link).toBeVisible();
  const box = await link.boundingBox();
  expect(box && box.height >= 44).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

// A última sincronização da demo é de cliente: a transportadora não se aplica.
test('visão geral: transportadora sem envio em sincronização de cliente', async ({ page }) => {
  await gotoLang(page, 'pt', '#/');
  const carrier = page.locator('li.station[data-system="carrier"]');
  await expect(carrier.locator('[data-na]')).toHaveText('Não se aplica: cadastro de cliente não gera envio');
  await expect(carrier).toHaveAttribute('data-step-status', 'none');
});

for (const hash of ['#/', '#/syncs', '#/records', '#/start']) {
  test(`axe sem violações em ${hash}`, async ({ page }) => {
    await gotoLang(page, 'pt', hash);
    await page.waitForTimeout(400);
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
}

// Nove paletas: axe na visão geral e no detalhe de uma sincronização.
const PALETTES = ['navy-gold', 'ice-gold'];
for (const pal of PALETTES) {
  test(`axe nas nove paletas: ${pal}`, async ({ page }) => {
    for (const hash of ['#/', '#/syncs/syn_022']) {
      await page.goto(`${BASE}?lang=pt&palette=${pal}${hash}`);
      await page.waitForTimeout(300);
      const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.help}`), `${pal} ${hash}`).toEqual([]);
    }
  });
}

test('parâmetros de URL inválidos não quebram a página', async ({ page }) => {
  allowNotFound(page, /syn_999999/);   // a API responde 404 para um id que não existe: é o esperado
  await page.goto(`${BASE}?lang=xx&palette=nao-existe#/syncs/syn_999999`);
  await expect(page.locator('main')).toContainText('Sincronização não encontrada');
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
});

test('contato e volta ao portfólio visíveis em qualquer largura, sem estourar a tela', async ({ page }) => {
  for (const width of [360, 721, 900, 961, 1024, 1240, 1241, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('./?lang=es');
    await expect(page.locator('a.contact').filter({ visible: true }), String(width)).toHaveCount(1);
    await expect(page.locator('a.back:not(.contact)').filter({ visible: true }), String(width)).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), String(width)).toBeLessThanOrEqual(0);
  }
});
