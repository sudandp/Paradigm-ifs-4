import { Capacitor } from '@capacitor/core';
import { downloadFile } from './fileDownloader';

/**
 * Universal print handler that provides parity across Web and Native:
 * - On Web: triggers browser print dialog (window.print()).
 * - On Native (Android / iOS): captures the specified DOM element (or main document)
 *   via html2canvas, generates a high-quality PDF via jsPDF, and invokes downloadFile()
 *   to launch the system share sheet / print intent.
 */
const PRINT_ROOT_ID = 'ph-print-root';

export interface PrintOptions {
  /** Text printed at the bottom of every page, e.g. "© 2026 Company. All rights reserved." */
  footerText?: string;
}

/**
 * Prints one element: a copy of it is placed in its own container directly under <body> and,
 * for print only, every other body child is hidden. Nothing from the app layout (scroll
 * containers, fixed heights, overlays, effects) sits above the copy, and it shares the page's
 * styles and already-cached images, so the printout matches the screen.
 * The browser's own header / footer (date, URL) is suppressed with a zero @page margin; an
 * optional company footer is drawn on every page instead.
 */
async function printElementCopy(target: HTMLElement, title: string, options: PrintOptions = {}): Promise<void> {
  document.getElementById(PRINT_ROOT_ID)?.remove();

  const root = document.createElement('div');
  root.id = PRINT_ROOT_ID;
  const copy = target.cloneNode(true) as HTMLElement;
  copy.removeAttribute('id');
  copy.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
  copy.querySelectorAll('img[loading="lazy"]').forEach(img => img.setAttribute('loading', 'eager'));
  root.appendChild(copy);

  if (options.footerText) {
    const footer = document.createElement('div');
    footer.className = 'ph-print-footer';
    footer.textContent = options.footerText;
    root.appendChild(footer);
  }

  const style = document.createElement('style');
  style.textContent = `
    @media screen { #${PRINT_ROOT_ID} { display: none !important; } }
    @media print {
      @page { size: A4 portrait; margin: 0; }
      html, body {
        position: static !important; overflow: visible !important;
        height: auto !important; min-height: 0 !important; max-height: none !important;
        margin: 0 !important; padding: 0 !important; transform: none !important;
        filter: none !important; opacity: 1 !important; visibility: visible !important;
        background: white !important; zoom: 1 !important;
      }
      body > *:not(#${PRINT_ROOT_ID}) { display: none !important; }
      #${PRINT_ROOT_ID} {
        display: block !important; position: static !important;
        padding: 6mm 8mm 0 !important; background: white !important; color: #0f172a;
      }
      #${PRINT_ROOT_ID}, #${PRINT_ROOT_ID} * {
        -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important;
        animation-duration: 0s !important; animation-delay: 0s !important; transition: none !important;
      }
      #${PRINT_ROOT_ID} .print\\:hidden, #${PRINT_ROOT_ID} .no-print { display: none !important; }
      #${PRINT_ROOT_ID} .ph-print-footer {
        position: fixed; left: 0; right: 0; bottom: 4mm; text-align: center;
        font-size: 8pt; color: #64748b; font-family: ui-sans-serif, system-ui, sans-serif;
      }
    }
  `;
  root.appendChild(style);
  document.body.appendChild(root);

  // The copy's images are the ones already on screen (cached); make sure they are decoded.
  const imgs = Array.from(copy.querySelectorAll('img'));
  await Promise.race([
    Promise.all(imgs.map(img => img.decode().catch(() => undefined))),
    new Promise(resolve => setTimeout(resolve, 5000)),
  ]);

  const prevTitle = document.title;
  document.title = title;

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    root.remove();
    document.title = prevTitle;
  };
  window.addEventListener('afterprint', cleanup, { once: true });
  try {
    window.print();
  } finally {
    // window.print() blocks in most browsers; clean up even if afterprint never fires.
    setTimeout(cleanup, 1000);
  }
}

export async function triggerPrint(elementId?: string, defaultTitle: string = 'Document', options: PrintOptions = {}): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    const targetElement = elementId ? document.getElementById(elementId) : null;
    if (targetElement) {
      await printElementCopy(targetElement, defaultTitle, options);
      return;
    }
    window.print();
    return;
  }

  try {
    const targetElement = elementId 
      ? document.getElementById(elementId) 
      : (document.querySelector('main') || document.body);

    if (!targetElement) {
      window.print();
      return;
    }

    const html2canvasModule = await import('html2canvas');
    const html2canvas = (html2canvasModule.default || html2canvasModule) as any;
    const jsPdfModule = await import('jspdf');
    const jsPDF = (jsPdfModule.default || jsPdfModule.jsPDF || jsPdfModule) as any;

    const canvas = await html2canvas(targetElement as HTMLElement, {
      scale: 2,
      useCORS: true,
      logging: false,
    });

    const imgData = canvas.toDataURL('image/jpeg', 0.95);
    const pdf = new jsPDF({
      orientation: canvas.width > canvas.height ? 'landscape' : 'portrait',
      unit: 'px',
      format: [canvas.width, canvas.height],
    });

    pdf.addImage(imgData, 'JPEG', 0, 0, canvas.width, canvas.height);
    const pdfBlob = pdf.output('blob');
    const fileName = `${defaultTitle.replace(/\s+/g, '_')}_${new Date().toISOString().slice(0, 10)}.pdf`;

    await downloadFile(pdfBlob, fileName, 'application/pdf');
  } catch (err) {
    console.error('[printHelper] Native print capture failed, attempting window.print fallback:', err);
    try {
      window.print();
    } catch {
      // Print not supported in current environment
    }
  }
}
