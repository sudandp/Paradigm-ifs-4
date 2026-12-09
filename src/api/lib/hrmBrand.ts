/**
 * Shared branding + formatting for candidate-facing HRM letters and emails, so the offer letter,
 * the emails around it and the candidate portal all name the same company.
 */
export const HRM_COMPANY_NAME = 'Paradigm Services';
export const HRM_COMPANY_ADDRESS =
  'First Floor, Golf Avenue, 15, Road off HAL Old Airport Road, behind Indian Oil Petrol Bunk, Kodihalli, Bengaluru, Karnataka 560008';

/** Private bucket holding issued letter PDFs (see migration 20261211). */
export const LETTERS_BUCKET = 'hrm-letters';
const LETTERS_PREFIX = `${LETTERS_BUCKET}/`;

/** "09 Dec 2026" — unambiguous, unlike 9/12/2026. */
export function formatLetterDate(value: Date | string | null | undefined): string {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

/** Storage path stored in hrm_letters.pdf_path for PDFs in the private bucket. */
export const letterPdfStoragePath = (letterType: string, refNumber: string) =>
  `${LETTERS_PREFIX}${letterType}/${refNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`;

export const isPrivateLetterPdf = (pdfPath: string | null | undefined): pdfPath is string =>
  typeof pdfPath === 'string' && pdfPath.startsWith(LETTERS_PREFIX);

/** Path inside the bucket (without the bucket name). */
export const letterPdfObjectPath = (pdfPath: string) => pdfPath.slice(LETTERS_PREFIX.length);
