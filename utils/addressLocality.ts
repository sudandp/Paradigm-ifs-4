/**
 * Onboarding address rules (pages/onboarding/AddressDetails.tsx, pages/onboarding/PreUpload.tsx):
 *   - The Aadhaar address is the permanent address.
 *   - The present address must be in Bengaluru. If the Aadhaar address is in Bengaluru it is also
 *     the present address; otherwise the present address is entered by hand, backed by one proof
 *     document, and confirmed by the field officer filling the form.
 */
import type { Address, AddressDetails } from '../types';

/** Bengaluru Urban (560xxx) and Bengaluru Rural (562xxx) pincodes. */
const BENGALURU_PINCODE = /^56[02]\d{3}$/;
const BENGALURU_TEXT = /\b(bengaluru|bangalore|banglore|bengalooru)\b/i;

export const PRESENT_ADDRESS_PROOF_TYPES = [
  'Rental / Lease Agreement',
  'Electricity Bill',
  'Water Bill',
  'Gas Connection Bill',
  'Bank Passbook / Statement',
  'Landline / Broadband Bill',
  'PG / Hostel Letter',
  'Other Address Proof',
];

type AddrLike = Partial<Pick<Address, 'line1' | 'line2' | 'city' | 'state' | 'pincode'>> | null | undefined;

export function isBengaluruAddress(addr: AddrLike): boolean {
  if (!addr) return false;
  const pin = String(addr.pincode || '').trim();
  if (BENGALURU_PINCODE.test(pin)) return true;
  if (pin && /^\d{6}$/.test(pin)) return false; // a real pincode outside Bengaluru wins over text
  return BENGALURU_TEXT.test([addr.city, addr.line1, addr.line2].filter(Boolean).join(' '));
}

/** Stable key of an address, to tell whether a confirmed address was edited afterwards. */
export function addressFingerprint(addr: AddrLike): string {
  const n = (v: any) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return [addr?.line1, addr?.line2, addr?.city, addr?.state, addr?.pincode].map(n).join('|');
}

const emptyAddress = (): Address => ({ line1: '', line2: '', city: '', state: '', country: 'India', pincode: '' });

/**
 * Address step values after an Aadhaar address was read: Aadhaar → permanent (verified).
 * Bengaluru Aadhaar → present is the same. Otherwise the present address is left for manual
 * entry (an already-entered Bengaluru present address is kept).
 */
export function addressFromAadhaar(
  aadhaar: { line1?: string; line2?: string; city?: string; state?: string; pincode?: string },
  current: Partial<AddressDetails> | undefined,
): Pick<AddressDetails, 'present' | 'permanent' | 'sameAsPresent'> {
  const verified = { line1: true, city: true, state: true, pincode: true, country: true };
  const permanent: Address = {
    line1: aadhaar.line1 || '',
    line2: aadhaar.line2 || '',
    city: aadhaar.city || '',
    state: aadhaar.state || '',
    pincode: aadhaar.pincode || '',
    country: 'India',
    verifiedStatus: verified,
  };
  if (isBengaluruAddress(permanent)) {
    return { permanent, present: { ...permanent }, sameAsPresent: true };
  }
  const existing = current?.present;
  const keepExisting = !!existing?.line1 && isBengaluruAddress(existing)
    && addressFingerprint(existing) !== addressFingerprint(current?.permanent);
  return { permanent, present: keepExisting ? existing! : emptyAddress(), sameAsPresent: false };
}

/**
 * Why a submission can't be verified yet because of its present address, or null if it can.
 * Accepts camelCase (app) or snake_case (raw onboarding_submissions.address) shapes.
 */
export function presentAddressBlocker(address: any): string | null {
  if (!address) return null;
  const same = address.sameAsPresent ?? address.same_as_present;
  if (same) return null;
  const present = address.present;
  if (!present?.line1 && !present?.pincode) return null; // address step not filled: other checks cover it
  if (!isBengaluruAddress(present)) return 'Present address is not in Bengaluru.';
  const proof = address.presentProof ?? address.present_proof;
  if (!proof?.type || !proof?.file) return 'Present address proof is missing.';
  const att = address.presentAttestation ?? address.present_attestation;
  const key = att?.addressKey ?? att?.address_key;
  if (!att || key !== addressFingerprint(present)) {
    return 'A field officer must confirm the present address and its proof (Address step).';
  }
  return null;
}
