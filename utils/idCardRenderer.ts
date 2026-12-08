import QRCode from 'qrcode';
import { isSouthWallEmployee } from '../services/companyScope';
import { getFullName } from './personName';
import { fetchStorageFile, getProxyUrl, type StorageFileLike } from './fileUrl';

/**
 * Draws the employee ID card on a canvas at printer resolution.
 * CR-80 card, portrait: 54 x 85.6 mm at 300 dpi = 638 x 1011 px.
 * The same PNGs are shown as the preview and sent to the Entrust printer,
 * so what HR sees is exactly what gets printed.
 *
 * Two designs:
 *   - Paradigm: modern green layout (round photo, geometric corners)
 *   - SouthWall: navy & grey layout with the round SouthWall badge
 *
 * Optional signature images (PNG, transparent or white background), printed
 * on the back if present:
 *   public/id-card/paradigm-signature.png
 *   public/id-card/southwall-signature.png
 */
export const CARD_W = 638;
export const CARD_H = 1011;

type CompanyKey = 'paradigm' | 'southwall';

export interface IdCardData {
  name: string;
  employeeId: string;
  idLabel: 'Emp ID' | 'Ref No'; // Emp ID = EPFO / payroll number; Ref No = app-generated reference
  designation: string;
  site: string;
  bloodGroup: string;
  joiningDate: string; // dd/mm/yyyy
  mobile: string;
  emergencyName: string;
  emergencyPhone: string;
  photoUrl: string | null;
  company: CompanyKey;
}

/** Company details printed on the back. Edit here if they change. */
const COMPANY = {
  paradigm: {
    name: 'PARADIGM INTEGRATED FACILITY SERVICES PVT. LTD.',
    address: ['KSF Building, 1st Floor, No. 15, Golf View Road,', 'HAL Airport Road, Kodihalli, Bengaluru – 560008'],
    phone: '', // TODO: office phone number
    logo: '/paradigm-logo.png',
    signature: '/id-card/paradigm-signature.png',
  },
  southwall: {
    name: 'SOUTHWALL SECURITY LLP',
    address: ['198, 2nd Floor, CMH Road, Indiranagar – 560038'],
    phone: '080 4204 3037',
    logo: '/logo-southwall.jpg', // round badge
    signature: '/id-card/southwall-signature.png',
  },
} as const;

const INSTRUCTIONS = [
  'This ID card is issued solely for identification purposes. It is valid as long as the employee is employed by the company and is non-transferable.',
  'Loss or damage of the card should be reported to the issuing authority immediately. If found, please return the card to the company.',
  'This card must be carried and displayed at all times while on duty and must be returned to the company at the time of separation.',
];

// Paradigm palette (from the logo)
const PG_DARK = '#14532D';
const PG_GREEN = '#4CAF50';
const PG_TEXT = '#1F5130';

const SANS = '"Segoe UI", Arial, sans-serif';

// ----------------------------------------------------------------- data
const fmtDate = (d?: string | null) => {
  if (!d) return '';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(dt.getDate())}/${p(dt.getMonth() + 1)}/${dt.getFullYear()}`;
};

const blobToDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error || new Error('read failed'));
    r.readAsDataURL(blob);
  });

/**
 * Load a stored photo (URL, bucket path or UploadedFile-like object) through the authorized storage
 * proxy and return it as a data: URL, so the canvas can draw it without CORS taint on every platform
 * (onboarding-documents is private: signed URLs are not available to non-staff users).
 */
const resolvePhotoUrl = async (photo: any): Promise<string | null> => {
  if (!photo) return null;
  if (typeof photo === 'string' && (photo.startsWith('data:') || photo.startsWith('blob:'))) return photo;
  const ref: string | StorageFileLike = typeof photo === 'string'
    ? photo
    : (typeof photo.path === 'string' && photo.path ? { path: photo.path } : photo);
  try {
    return await blobToDataUrl(await fetchStorageFile(ref));
  } catch (err) {
    console.warn('[idCardRenderer] could not load photo through proxy:', err);
    return getProxyUrl(photo) || null;
  }
};

export const buildIdCardData = async (job: {
  employeeId?: string | null;
  epfoEmpNo?: string | null;
  enrollmentDate?: string | null;
  personal: Record<string, any>;
  organization: Record<string, any>;
  organizationName?: string | null;
  cardOverrides?: { site?: string } | null;
}): Promise<IdCardData> => {
  const p = job.personal || {};
  const o = job.organization || {};
  const southWall = isSouthWallEmployee({ personal: p, organization: o, organization_name: job.organizationName });
  return {
    name: getFullName(p) || p.preferredName || 'Employee',
    // EPFO employee number (from the Active Members import) wins over the app ID
    employeeId: job.epfoEmpNo || job.employeeId || p.employeeId || '',
    idLabel: job.epfoEmpNo ? 'Emp ID' : 'Ref No',
    designation: o.designation || '',
    site: job.cardOverrides?.site || job.organizationName || o.organizationName || '',
    bloodGroup: p.bloodGroup || '',
    joiningDate: fmtDate(o.joiningDate || o.dateOfJoining || job.enrollmentDate),
    mobile: p.mobile || p.phone || '',
    emergencyName: p.emergencyContactName || '',
    emergencyPhone: p.emergencyContactNumber || '',
    photoUrl: await resolvePhotoUrl(p.photo),
    company: southWall ? 'southwall' : 'paradigm',
  };
};

// ----------------------------------------------------------------- drawing helpers
const loadImage = (src: string): Promise<HTMLImageElement | null> =>
  new Promise(resolve => {
    if (!src) return resolve(null);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img.naturalWidth > 0 ? img : null);
    img.onerror = () => resolve(null);
    img.src = src;
  });

const font = (size: number, weight = '700', family = SANS, style = '') =>
  `${style ? style + ' ' : ''}${weight} ${size}px ${family}`;

/** Draw text, shrinking the font until it fits maxWidth. */
const fitText = (
  ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number,
  size: number, weight = '700', family = SANS, minSize = 16,
) => {
  let s = size;
  ctx.font = font(s, weight, family);
  while (ctx.measureText(text).width > maxWidth && s > minSize) {
    s -= 1;
    ctx.font = font(s, weight, family);
  }
  ctx.fillText(text, x, y, maxWidth);
};

/** Word-wrap into lines no wider than maxWidth (ctx.font must be set). */
const wrap = (ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] => {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
};

const roundRect = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
};

/** Draw an image to cover the box (centre crop, biased to the top for faces). */
const drawCover = (ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number) => {
  const scale = Math.max(w / img.width, h / img.height);
  const sw = w / scale, sh = h / scale;
  ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) * 0.3, sw, sh, x, y, w, h);
};

const drawContain = (ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number) => {
  const scale = Math.min(w / img.width, h / img.height);
  const dw = img.width * scale, dh = img.height * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
};

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';

const photoPlaceholder = (ctx: CanvasRenderingContext2D, name: string, cx: number, cy: number, size: number) => {
  ctx.fillStyle = '#E2E8F0';
  ctx.fill();
  ctx.fillStyle = '#64748B';
  ctx.textAlign = 'center';
  ctx.font = font(size, '700');
  ctx.fillText(initials(name), cx, cy + size * 0.35);
};

/** Rounded square rotated 45° (diamond), filled or outlined. */
const diamond = (
  ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number,
  opts: { fill?: string; stroke?: string; lineWidth?: number },
) => {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.PI / 4);
  roundRect(ctx, -size / 2, -size / 2, size, size, size * 0.12);
  if (opts.fill) { ctx.fillStyle = opts.fill; ctx.fill(); }
  if (opts.stroke) { ctx.strokeStyle = opts.stroke; ctx.lineWidth = opts.lineWidth || 6; ctx.stroke(); }
  ctx.restore();
};

const triangle = (ctx: CanvasRenderingContext2D, pts: [number, number][], fill: string) => {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (const [x, y] of pts.slice(1)) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
};

const newCanvas = () => {
  const c = document.createElement('canvas');
  c.width = CARD_W;
  c.height = CARD_H;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  ctx.textBaseline = 'alphabetic';
  return { c, ctx };
};

const qrImage = async (d: IdCardData, size: number) =>
  loadImage(await QRCode.toDataURL(`${d.company === 'southwall' ? 'SOUTHWALL' : 'PARADIGM'}-ID|${d.employeeId}|${d.name}`,
    { margin: 0, width: size, errorCorrectionLevel: 'M' }));

// ----------------------------------------------------------------- Paradigm
const paradigmDecor = (ctx: CanvasRenderingContext2D, mirrored: boolean) => {
  ctx.save();
  if (mirrored) { ctx.translate(CARD_W, 0); ctx.scale(-1, 1); }
  // top-left green triangle + outlined diamond at the top-right corner
  triangle(ctx, [[0, 0], [250, 0], [125, 125]], PG_GREEN);
  diamond(ctx, CARD_W + 10, 10, 190, { stroke: PG_DARK, lineWidth: 7 });
  // right edge dark diamond (lower half)
  diamond(ctx, CARD_W + 20, 800, 200, { fill: PG_DARK });
  // bottom-left outlined diamond
  diamond(ctx, -10, CARD_H + 10, 190, { stroke: PG_DARK, lineWidth: 7 });
  // bottom-centre green triangle with outline behind
  diamond(ctx, CARD_W / 2 - 30, CARD_H + 40, 190, { stroke: PG_DARK, lineWidth: 7 });
  triangle(ctx, [[CARD_W / 2 - 120, CARD_H], [CARD_W / 2 + 120, CARD_H], [CARD_W / 2, CARD_H - 120]], PG_GREEN);
  ctx.restore();
};

const renderParadigmFront = async (d: IdCardData): Promise<string> => {
  const { c, ctx } = newCanvas();
  paradigmDecor(ctx, false);

  const logo = await loadImage(COMPANY.paradigm.logo);
  if (logo) drawContain(ctx, logo, 34, 130, CARD_W - 68, 90);

  // Round photo with green ring
  const cx = CARD_W / 2, cy = 400, r = 150;
  ctx.beginPath(); ctx.arc(cx, cy, r + 18, 0, Math.PI * 2);
  ctx.strokeStyle = PG_DARK; ctx.lineWidth = 4; ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy, r + 9, 0, Math.PI * 2);
  ctx.strokeStyle = PG_GREEN; ctx.lineWidth = 12; ctx.stroke();
  const photo = d.photoUrl ? await loadImage(d.photoUrl) : null;
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.closePath();
  ctx.clip();
  if (photo) drawCover(ctx, photo, cx - r, cy - r, r * 2, r * 2);
  else photoPlaceholder(ctx, d.name, cx, cy, 110);
  ctx.restore();

  // Name / position
  ctx.textAlign = 'center';
  ctx.fillStyle = PG_DARK;
  fitText(ctx, d.name.toUpperCase(), cx, 625, CARD_W - 80, 46, '800', SANS, 24);
  ctx.fillStyle = PG_GREEN;
  fitText(ctx, d.designation.toUpperCase(), cx, 668, CARD_W - 100, 30, '700', SANS, 18);

  // Details
  const rows: [string, string][] = [
    [d.idLabel || 'Emp ID', d.employeeId],
    ['Site', d.site],
    ['Phone', d.mobile],
    ['Blood', d.bloodGroup],
    ['DOJ', d.joiningDate],
  ];
  ctx.textAlign = 'left';
  let y = 725;
  for (const [label, value] of rows) {
    ctx.fillStyle = PG_TEXT;
    ctx.font = font(25, '600');
    ctx.fillText(label, 95, y);
    ctx.fillText(':', 210, y);
    fitText(ctx, value || '—', 230, y, 290, 25, '600', SANS, 15);
    y += 38;
  }
  return c.toDataURL('image/png');
};

const renderParadigmBack = async (d: IdCardData): Promise<string> => {
  const { c, ctx } = newCanvas();
  paradigmDecor(ctx, true);
  const co = COMPANY.paradigm;
  const cx = CARD_W / 2;

  const logo = await loadImage(co.logo);
  if (logo) drawContain(ctx, logo, 34, 130, CARD_W - 68, 90);

  ctx.textAlign = 'center';
  ctx.fillStyle = PG_DARK;
  ctx.font = font(30, '700');
  ctx.fillText('Terms and Conditions', cx, 262);

  ctx.fillStyle = '#334155';
  ctx.font = font(19, '500');
  let y = 300;
  INSTRUCTIONS.forEach((t, i) => {
    for (const line of wrap(ctx, `${i + 1}. ${t}`, CARD_W - 130)) {
      ctx.fillText(line, cx, y);
      y += 25;
    }
    y += 8;
  });

  y += 18;
  ctx.fillStyle = PG_TEXT;
  ctx.font = font(23, '600');
  ctx.fillText(`Joined: ${d.joiningDate || '—'}    Blood: ${d.bloodGroup || '—'}`, cx, y);
  y += 34;
  const emergency = [d.emergencyName, d.emergencyPhone].filter(Boolean).join(' - ');
  fitText(ctx, `Emergency: ${emergency || '—'}`, cx, y, CARD_W - 120, 23, '600', SANS, 15);

  y += 52;
  ctx.fillStyle = PG_DARK;
  ctx.font = font(22, '700');
  ctx.fillText('If found, please return to:', cx, y);
  y += 30;
  ctx.fillStyle = '#334155';
  fitText(ctx, co.name, cx, y, CARD_W - 100, 20, '700', SANS, 14);
  ctx.font = font(18, '500');
  for (const line of co.address) { y += 25; ctx.fillText(line, cx, y, CARD_W - 100); }
  if (co.phone) { y += 25; ctx.fillText(`Tel: ${co.phone}`, cx, y); }

  // QR (left) + signature (right), placed below the address
  const blockTop = Math.max(770, y + 22);
  const qr = await qrImage(d, 130);
  if (qr) ctx.drawImage(qr, 95, blockTop + 30, 130, 130);
  const lineY = blockTop + 118;
  const sig = await loadImage(co.signature);
  if (sig) drawContain(ctx, sig, 365, blockTop + 4, 190, lineY - blockTop - 10);
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(350, lineY); ctx.lineTo(570, lineY); ctx.stroke();
  ctx.fillStyle = PG_TEXT;
  ctx.font = font(19, '600');
  ctx.fillText('Authorised Signatory', 460, lineY + 28);

  return c.toDataURL('image/png');
};

// ----------------------------------------------------------------- SouthWall
// Navy & grey design: navy header with the round SouthWall badge, round photo
// across the band, details below; back is navy with white text.
const SW_NAVY = '#1B2A4E';
const SW_NAVY_2 = '#24375F';
const SW_GREY = '#C9CED8';
const SW_GREY_DARK = '#8D96A8';
const SW_TEXT = '#1B2A4E';

/** Round SouthWall badge (the source JPG has white corners, so clip to a circle). */
const southWallBadge = async (ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) => {
  const badge = await loadImage(COMPANY.southwall.logo);
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.closePath();
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.clip();
  if (badge) ctx.drawImage(badge, cx - r * 1.02, cy - r * 1.02, r * 2.04, r * 2.04);
  ctx.restore();
};

/** Draw a black-on-transparent image in another colour (e.g. white signature on navy). */
const tinted = (img: HTMLImageElement, color: string): HTMLCanvasElement => {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const x = c.getContext('2d')!;
  x.drawImage(img, 0, 0);
  x.globalCompositeOperation = 'source-in';
  x.fillStyle = color;
  x.fillRect(0, 0, c.width, c.height);
  return c;
};

const renderSouthWallFront = async (d: IdCardData): Promise<string> => {
  const { c, ctx } = newCanvas();
  const cx = CARD_W / 2;

  // Header: navy block with grey sweep underneath
  triangle(ctx, [[0, 0], [CARD_W, 0], [CARD_W, 330], [0, 395]], SW_NAVY);
  triangle(ctx, [[0, 395], [CARD_W, 330], [CARD_W, 352], [0, 417]], SW_GREY_DARK);
  triangle(ctx, [[0, 417], [CARD_W, 352], [CARD_W, 384], [0, 449]], SW_GREY);

  await southWallBadge(ctx, cx, 105, 72);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = font(30, '800', SANS);
  ctx.fillText('SOUTHWALL SECURITY', cx, 220);

  // Round photo with white ring, sitting across the band
  const py = 395, r = 125;
  ctx.beginPath(); ctx.arc(cx, py, r + 12, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF'; ctx.fill();
  ctx.strokeStyle = SW_GREY_DARK; ctx.lineWidth = 3; ctx.stroke();
  const photo = d.photoUrl ? await loadImage(d.photoUrl) : null;
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, py, r, 0, Math.PI * 2); ctx.closePath();
  ctx.clip();
  if (photo) drawCover(ctx, photo, cx - r, py - r, r * 2, r * 2);
  else photoPlaceholder(ctx, d.name, cx, py, 100);
  ctx.restore();

  // Name / designation
  ctx.textAlign = 'center';
  ctx.fillStyle = SW_TEXT;
  fitText(ctx, d.name.toUpperCase(), cx, 595, CARD_W - 70, 44, '800', SANS, 24);
  ctx.fillStyle = '#5B6475';
  fitText(ctx, d.designation.toUpperCase(), cx, 637, CARD_W - 90, 27, '600', SANS, 16);

  // Details
  const rows: [string, string][] = [
    [d.idLabel || 'Emp ID', d.employeeId],
    ['Site', d.site],
    ['Blood', d.bloodGroup],
    ['Phone', d.mobile],
    ['DOJ', d.joiningDate],
  ];
  ctx.textAlign = 'left';
  let y = 700;
  for (const [label, value] of rows) {
    ctx.fillStyle = '#5B6475';
    ctx.font = font(25, '600');
    ctx.fillText(label, 110, y);
    ctx.fillText(':', 235, y);
    ctx.fillStyle = SW_TEXT;
    fitText(ctx, value || '—', 255, y, 300, 25, '700', SANS, 15);
    y += 40;
  }

  // Footer bar
  ctx.fillStyle = SW_GREY;
  ctx.fillRect(0, CARD_H - 84, CARD_W, 8);
  ctx.fillStyle = SW_NAVY;
  ctx.fillRect(0, CARD_H - 76, CARD_W, 76);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#FFFFFF';
  fitText(ctx, COMPANY.southwall.name, cx, CARD_H - 28, CARD_W - 60, 26, '700', SANS, 16);

  return c.toDataURL('image/png');
};

const renderSouthWallBack = async (d: IdCardData): Promise<string> => {
  const { c, ctx } = newCanvas();
  const co = COMPANY.southwall;
  const cx = CARD_W / 2;
  const left = 48, maxW = CARD_W - 96;

  ctx.fillStyle = SW_NAVY;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  triangle(ctx, [[0, 0], [CARD_W, 0], [CARD_W, 40], [0, 120]], SW_NAVY_2);

  await southWallBadge(ctx, cx, 92, 58);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#FFFFFF';
  fitText(ctx, `Blood Group: ${d.bloodGroup || '—'}`, left, 205, maxW, 26, '700', SANS, 16);
  fitText(ctx, `Emergency Contact No.: ${d.emergencyPhone || '—'}`, left, 241, maxW, 26, '700', SANS, 16);

  ctx.fillStyle = SW_GREY_DARK;
  ctx.fillRect(left, 262, maxW, 3);

  ctx.font = font(28, '800', SANS);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText('Instructions', left, 305);

  // Instructions: shrink until the signature has room (fonts differ per PC)
  const LABEL_Y_MAX = 785;
  const SIG_MIN_H = 105;
  const top = 345;
  let lines: { text: string; indent: boolean; gap: boolean }[] = [];
  let lh = 29, gap = 16;
  for (let size = 22; size >= 16; size--) {
    ctx.font = font(size, '500', SANS);
    lh = Math.round(size * 1.32);
    gap = Math.round(size * 0.7);
    lines = [];
    INSTRUCTIONS.forEach((t, i) => wrap(ctx, `${i + 1}. ${t}`, maxW).forEach((text, li) =>
      lines.push({ text, indent: li > 0, gap: li === 0 && i > 0 })));
    const end = top + (lines.length - 1) * lh + gap * (INSTRUCTIONS.length - 1);
    if (end + 20 + SIG_MIN_H + 30 <= LABEL_Y_MAX) break;
  }
  ctx.fillStyle = '#E5E9F2';
  let y = top;
  lines.forEach((l, i) => {
    if (i > 0) y += lh + (l.gap ? gap : 0);
    ctx.fillText(l.text, l.indent ? left + 22 : left, y);
  });

  // Signature (white) above "Authorised"
  const sigTop = y + 20;
  const labelY = Math.min(LABEL_Y_MAX, sigTop + 125 + 30);
  const sigH = labelY - 30 - sigTop;
  ctx.font = font(22, '700', SANS);
  const authRight = CARD_W - 45;
  const authCenter = authRight - ctx.measureText('Authorised').width / 2;
  const sig = await loadImage(co.signature);
  if (sig) {
    const white = tinted(sig, '#FFFFFF');
    const scale = Math.min(210 / white.width, sigH / white.height);
    const dw = white.width * scale, dh = white.height * scale;
    const sx = Math.min(authCenter - dw / 2, CARD_W - 30 - dw);
    ctx.drawImage(white, sx, sigTop + (sigH - dh) / 2, dw, dh);
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'left';
  ctx.fillText("Employee's Signature", 35, labelY);
  ctx.textAlign = 'right';
  ctx.fillText('Authorised', authRight, labelY);

  // Return address
  ctx.fillStyle = SW_GREY;
  ctx.fillRect(0, 812, CARD_W, 6);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = font(21, '600', SANS);
  ctx.fillText('If found, please return this card to:', cx, 855);
  ctx.font = font(23, '800', SANS);
  ctx.fillText(co.name, cx, 893);
  let ay = 893;
  for (const line of co.address) { ay += 32; fitText(ctx, line, cx, ay, CARD_W - 60, 21, '600', SANS, 14); }
  ctx.font = font(22, '700', SANS);
  ctx.fillText(`Tel: ${co.phone}`, cx, ay + 40);

  return c.toDataURL('image/png');
};

// ----------------------------------------------------------------- public
export interface SideAdjust { brightness: number; contrast: number; saturation: number } // percent, 100 = unchanged
export interface PrintAdjustments { front: SideAdjust; back: SideAdjust }
export const DEFAULT_ADJUST: PrintAdjustments = {
  front: { brightness: 100, contrast: 100, saturation: 100 },
  back: { brightness: 100, contrast: 100, saturation: 100 },
};

/**
 * Apply brightness / contrast / saturation to a rendered side. Done with
 * pixel maths (not ctx.filter) so every browser prints the same result.
 */
const adjustSide = async (dataUrl: string, a?: SideAdjust): Promise<string> => {
  if (!a || (a.brightness === 100 && a.contrast === 100 && a.saturation === 100)) return dataUrl;
  const img = await loadImage(dataUrl);
  if (!img) return dataUrl;
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0);
  const im = ctx.getImageData(0, 0, c.width, c.height);
  const px = im.data;
  const b = a.brightness / 100, k = a.contrast / 100, sat = a.saturation / 100;
  const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);
  for (let i = 0; i < px.length; i += 4) {
    let r = px[i] * b, g = px[i + 1] * b, bl = px[i + 2] * b;
    r = (r - 128) * k + 128; g = (g - 128) * k + 128; bl = (bl - 128) * k + 128;
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
    px[i] = clamp(l + (r - l) * sat);
    px[i + 1] = clamp(l + (g - l) * sat);
    px[i + 2] = clamp(l + (bl - l) * sat);
  }
  ctx.putImageData(im, 0, 0);
  return c.toDataURL('image/png');
};

export const renderIdCard = async (d: IdCardData, adjust?: PrintAdjustments | null): Promise<{ front: string; back: string }> => {
  const [front, back] = d.company === 'southwall'
    ? await Promise.all([renderSouthWallFront(d), renderSouthWallBack(d)])
    : await Promise.all([renderParadigmFront(d), renderParadigmBack(d)]);
  const adj = adjust || DEFAULT_ADJUST;
  return { front: await adjustSide(front, adj.front), back: await adjustSide(back, adj.back) };
};

/**
 * Fallback: print through the browser dialog (pick the Entrust printer,
 * paper CR80, duplex on). Page size is set to the exact card size.
 */
export const printCardsInBrowser = (cards: { front: string; back: string }[]) => {
  const w = window.open('', '_blank', 'width=420,height=700');
  if (!w) throw new Error('Popup blocked — allow popups to print');
  const pages = cards
    .flatMap(c => [c.front, c.back])
    .map(src => `<div class="pg"><img src="${src}"/></div>`)
    .join('');
  w.document.write(`<!doctype html><html><head><title>ID Cards</title><style>
    @page { size: 54mm 85.6mm; margin: 0; }
    html, body { margin: 0; padding: 0; }
    .pg { width: 54mm; height: 85.6mm; page-break-after: always; overflow: hidden; }
    .pg:last-child { page-break-after: auto; }
    img { width: 54mm; height: 85.6mm; display: block; }
  </style></head><body>${pages}
  <script>window.onload = () => { setTimeout(() => { window.print(); }, 300); };<\/script>
  </body></html>`);
  w.document.close();
};
