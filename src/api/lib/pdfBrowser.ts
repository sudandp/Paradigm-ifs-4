/**
 * Headless browser for rendering HR letters to PDF.
 *
 * - Serverless (Vercel / AWS Lambda): puppeteer-core + @sparticuz/chromium, a Linux x64 Chromium
 *   that unpacks itself into /tmp on the first (cold) call. Its bin/ files must ship with the
 *   function — see "includeFiles" for api/hrm.ts in vercel.json.
 * - Everywhere else (local dev, a normal Node server): full puppeteer with its own Chrome.
 *
 * Both packages are loaded lazily so neither is pulled in until a letter is actually issued.
 */
import type { Browser } from 'puppeteer-core';

const isServerless = (): boolean =>
  !!(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) && !process.env.HRM_PDF_FORCE_LOCAL_CHROME;

export async function launchPdfBrowser(): Promise<Browser> {
  if (isServerless()) {
    const [{ default: chromium }, { default: puppeteerCore }] = await Promise.all([
      import('@sparticuz/chromium'),
      import('puppeteer-core'),
    ]);
    chromium.setGraphicsMode = false; // no WebGL needed for text documents; faster cold start
    return puppeteerCore.launch({
      args: await puppeteerCore.defaultArgs({ args: chromium.args, headless: 'shell' }),
      executablePath: await chromium.executablePath(),
      headless: 'shell',
    });
  }
  const { default: puppeteer } = await import('puppeteer');
  return (await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  })) as unknown as Browser;
}
