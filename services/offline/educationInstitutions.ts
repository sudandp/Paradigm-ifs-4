/**
 * Knowledge base of Indian universities, school boards and technical boards used by the
 * on-device OCR to recognise the issuing institution on education certificates.
 *
 * OCR on decorative / gothic certificate fonts is noisy (e.g. "University of Madras" is
 * often read as "ANIBERSITY OF FLADRAS"), so matching is fuzzy: every significant word of a
 * phrase must appear in order, allowing a few letter errors per word.
 *
 * To teach the app a new institution, add an entry below:
 *   - name:    the clean name to fill into the form
 *   - phrases: ways the name is printed on certificates (case-insensitive, words only)
 *   - clues:   optional regexes for unique address text (e.g. "Chepauk") used when the name itself is unreadable
 */

export interface KnownInstitution {
  name: string;
  phrases: string[];
  clues?: RegExp[];
}

export const KNOWN_INSTITUTIONS: KnownInstitution[] = [
  // ── Tamil Nadu ──
  { name: 'University of Madras', phrases: ['University of Madras', 'Madras University'], clues: [/chepauk/i, /chennai\s*[-–]?\s*600\s*005/i] },
  { name: 'Anna University', phrases: ['Anna University'], clues: [/guindy.*600\s*025/i] },
  { name: 'Annamalai University', phrases: ['Annamalai University'], clues: [/annamalai\s*nagar/i] },
  { name: 'Bharathiar University', phrases: ['Bharathiar University'] },
  { name: 'Bharathidasan University', phrases: ['Bharathidasan University'] },
  { name: 'Madurai Kamaraj University', phrases: ['Madurai Kamaraj University'] },
  { name: 'Manonmaniam Sundaranar University', phrases: ['Manonmaniam Sundaranar University'] },
  { name: 'Alagappa University', phrases: ['Alagappa University'] },
  { name: 'Periyar University', phrases: ['Periyar University'] },
  { name: 'Thiruvalluvar University', phrases: ['Thiruvalluvar University'] },
  { name: 'Mother Teresa Women\'s University', phrases: ['Mother Teresa Womens University'] },
  { name: 'Tamil Nadu Open University', phrases: ['Tamil Nadu Open University'] },
  { name: 'Tamil Nadu Dr. M.G.R. Medical University', phrases: ['MGR Medical University', 'Tamil Nadu Medical University'] },
  { name: 'Tamil Nadu Agricultural University', phrases: ['Tamil Nadu Agricultural University'] },
  { name: 'SRM Institute of Science and Technology', phrases: ['SRM Institute of Science', 'SRM University'] },
  { name: 'Vellore Institute of Technology', phrases: ['Vellore Institute of Technology'] },
  { name: 'Sathyabama Institute of Science and Technology', phrases: ['Sathyabama Institute', 'Sathyabama University'] },
  { name: 'Sastra University', phrases: ['Sastra University', 'Shanmugha Arts Science Technology'] },
  // ── Karnataka ──
  { name: 'Bangalore University', phrases: ['Bangalore University', 'Bengaluru University'] },
  { name: 'Bengaluru City University', phrases: ['Bengaluru City University', 'Bangalore City University'] },
  { name: 'Bengaluru North University', phrases: ['Bengaluru North University'] },
  { name: 'Visvesvaraya Technological University', phrases: ['Visvesvaraya Technological University'] },
  { name: 'University of Mysore', phrases: ['University of Mysore', 'Mysore University'] },
  { name: 'Karnataka University', phrases: ['Karnataka University'] },
  { name: 'Karnataka State Open University', phrases: ['Karnataka State Open University'] },
  { name: 'Kuvempu University', phrases: ['Kuvempu University'] },
  { name: 'Mangalore University', phrases: ['Mangalore University', 'Mangaluru University'] },
  { name: 'Gulbarga University', phrases: ['Gulbarga University', 'Kalaburagi University'] },
  { name: 'Tumkur University', phrases: ['Tumkur University', 'Tumakuru University'] },
  { name: 'Davangere University', phrases: ['Davangere University'] },
  { name: 'Rajiv Gandhi University of Health Sciences', phrases: ['Rajiv Gandhi University of Health Sciences'] },
  { name: 'Christ University', phrases: ['Christ University'] },
  { name: 'Jain University', phrases: ['Jain University'] },
  { name: 'Manipal Academy of Higher Education', phrases: ['Manipal Academy of Higher Education', 'Manipal University'] },
  // ── Kerala ──
  { name: 'University of Kerala', phrases: ['University of Kerala', 'Kerala University'] },
  { name: 'University of Calicut', phrases: ['University of Calicut', 'Calicut University'] },
  { name: 'Mahatma Gandhi University', phrases: ['Mahatma Gandhi University'] },
  { name: 'Kannur University', phrases: ['Kannur University'] },
  { name: 'Cochin University of Science and Technology', phrases: ['Cochin University of Science'] },
  { name: 'APJ Abdul Kalam Technological University', phrases: ['Abdul Kalam Technological University'] },
  // ── Andhra Pradesh / Telangana ──
  { name: 'Osmania University', phrases: ['Osmania University'] },
  { name: 'Andhra University', phrases: ['Andhra University'] },
  { name: 'Sri Venkateswara University', phrases: ['Sri Venkateswara University'] },
  { name: 'Acharya Nagarjuna University', phrases: ['Acharya Nagarjuna University'] },
  { name: 'Kakatiya University', phrases: ['Kakatiya University'] },
  { name: 'Jawaharlal Nehru Technological University', phrases: ['Jawaharlal Nehru Technological University'] },
  { name: 'Sri Krishnadevaraya University', phrases: ['Sri Krishnadevaraya University'] },
  { name: 'Dr. B.R. Ambedkar Open University', phrases: ['Ambedkar Open University'] },
  // ── Maharashtra / Gujarat / Goa ──
  { name: 'University of Mumbai', phrases: ['University of Mumbai', 'University of Bombay', 'Mumbai University'] },
  { name: 'Savitribai Phule Pune University', phrases: ['Savitribai Phule Pune University', 'University of Pune', 'Pune University'] },
  { name: 'Rashtrasant Tukadoji Maharaj Nagpur University', phrases: ['Nagpur University'] },
  { name: 'Shivaji University', phrases: ['Shivaji University'] },
  { name: 'Dr. Babasaheb Ambedkar Marathwada University', phrases: ['Marathwada University'] },
  { name: 'Gujarat University', phrases: ['Gujarat University'] },
  { name: 'Goa University', phrases: ['Goa University'] },
  // ── North / East / Central ──
  { name: 'University of Delhi', phrases: ['University of Delhi', 'Delhi University'] },
  { name: 'Jawaharlal Nehru University', phrases: ['Jawaharlal Nehru University'] },
  { name: 'Jamia Millia Islamia', phrases: ['Jamia Millia Islamia'] },
  { name: 'Indira Gandhi National Open University', phrases: ['Indira Gandhi National Open University', 'IGNOU'] },
  { name: 'Banaras Hindu University', phrases: ['Banaras Hindu University'] },
  { name: 'Aligarh Muslim University', phrases: ['Aligarh Muslim University'] },
  { name: 'University of Lucknow', phrases: ['University of Lucknow', 'Lucknow University'] },
  { name: 'University of Allahabad', phrases: ['University of Allahabad', 'Allahabad University'] },
  { name: 'Chhatrapati Shahu Ji Maharaj University', phrases: ['Shahu Ji Maharaj University', 'Kanpur University'] },
  { name: 'Patna University', phrases: ['Patna University'] },
  { name: 'University of Rajasthan', phrases: ['University of Rajasthan', 'Rajasthan University'] },
  { name: 'Panjab University', phrases: ['Panjab University', 'Punjab University'] },
  { name: 'Kurukshetra University', phrases: ['Kurukshetra University'] },
  { name: 'Maharshi Dayanand University', phrases: ['Maharshi Dayanand University'] },
  { name: 'University of Calcutta', phrases: ['University of Calcutta', 'Calcutta University'] },
  { name: 'Jadavpur University', phrases: ['Jadavpur University'] },
  { name: 'Utkal University', phrases: ['Utkal University'] },
  { name: 'Berhampur University', phrases: ['Berhampur University'] },
  { name: 'Sambalpur University', phrases: ['Sambalpur University'] },
  { name: 'Gauhati University', phrases: ['Gauhati University'] },
  { name: 'Ranchi University', phrases: ['Ranchi University'] },
  { name: 'Barkatullah University', phrases: ['Barkatullah University'] },
  { name: 'Devi Ahilya Vishwavidyalaya', phrases: ['Devi Ahilya Vishwavidyalaya'] },
  { name: 'Amity University', phrases: ['Amity University'] },

  // ── School boards (10th / 12th) ──
  { name: 'Central Board of Secondary Education (CBSE)', phrases: ['Central Board of Secondary Education'] },
  { name: 'Council for the Indian School Certificate Examinations (CISCE)', phrases: ['Council for the Indian School Certificate', 'Indian Certificate of Secondary Education'] },
  { name: 'National Institute of Open Schooling (NIOS)', phrases: ['National Institute of Open Schooling'] },
  { name: 'Karnataka School Examination and Assessment Board', phrases: ['Karnataka School Examination and Assessment Board', 'Karnataka Secondary Education Examination Board'] },
  { name: 'Department of Pre-University Education, Karnataka', phrases: ['Department of Pre University Education', 'Pre University Examination Board'] },
  { name: 'Government Examinations, Tamil Nadu', phrases: ['Government Examinations Tamil Nadu', 'Directorate of Government Examinations', 'Board of Higher Secondary Examination Tamil Nadu', 'State Board of School Examinations'] },
  { name: 'Kerala Board of Public Examinations', phrases: ['Board of Public Examinations', 'Kerala Pareeksha Bhavan', 'Directorate of Higher Secondary Education Kerala'] },
  { name: 'Board of Secondary Education, Andhra Pradesh', phrases: ['Board of Secondary Education Andhra Pradesh', 'Board of Intermediate Education Andhra Pradesh'] },
  { name: 'Board of Secondary Education, Telangana', phrases: ['Board of Secondary Education Telangana', 'Telangana State Board of Intermediate Education'] },
  { name: 'Maharashtra State Board of Secondary and Higher Secondary Education', phrases: ['Maharashtra State Board of Secondary'] },
  { name: 'Board of Secondary Education, Odisha', phrases: ['Board of Secondary Education Odisha', 'Board of Secondary Education Orissa'] },
  { name: 'Council of Higher Secondary Education, Odisha', phrases: ['Council of Higher Secondary Education Odisha', 'Council of Higher Secondary Education Orissa'] },
  { name: 'West Bengal Board of Secondary Education', phrases: ['West Bengal Board of Secondary Education'] },
  { name: 'West Bengal Council of Higher Secondary Education', phrases: ['West Bengal Council of Higher Secondary Education'] },
  { name: 'Bihar School Examination Board', phrases: ['Bihar School Examination Board'] },
  { name: 'Uttar Pradesh Madhyamik Shiksha Parishad', phrases: ['Madhyamik Shiksha Parishad', 'Board of High School and Intermediate Education Uttar Pradesh'] },
  { name: 'Board of Secondary Education, Rajasthan', phrases: ['Board of Secondary Education Rajasthan'] },
  { name: 'Gujarat Secondary and Higher Secondary Education Board', phrases: ['Gujarat Secondary and Higher Secondary Education Board', 'Gujarat Secondary Education Board'] },
  { name: 'Board of Secondary Education, Madhya Pradesh', phrases: ['Board of Secondary Education Madhya Pradesh', 'Madhya Pradesh Board of Secondary Education'] },
  { name: 'Punjab School Education Board', phrases: ['Punjab School Education Board'] },
  { name: 'Board of School Education Haryana', phrases: ['Board of School Education Haryana'] },
  { name: 'Assam Higher Secondary Education Council', phrases: ['Assam Higher Secondary Education Council'] },
  { name: 'Board of Secondary Education, Assam', phrases: ['Board of Secondary Education Assam'] },
  { name: 'Jharkhand Academic Council', phrases: ['Jharkhand Academic Council'] },

  // ── Technical / vocational boards (Diploma, ITI) ──
  { name: 'Department of Technical Education, Karnataka', phrases: ['Department of Technical Education Karnataka', 'Board of Technical Examinations Karnataka'] },
  { name: 'Directorate of Technical Education, Tamil Nadu', phrases: ['Directorate of Technical Education Tamil Nadu', 'Department of Technical Education Tamil Nadu'] },
  { name: 'State Board of Technical Education and Training, Andhra Pradesh', phrases: ['State Board of Technical Education and Training'] },
  { name: 'Maharashtra State Board of Technical Education', phrases: ['Maharashtra State Board of Technical Education'] },
  { name: 'National Council for Vocational Training (NCVT)', phrases: ['National Council for Vocational Training', 'National Trade Certificate'] },
  { name: 'State Council for Vocational Training', phrases: ['State Council for Vocational Training'] },
];

const STOP_WORDS = new Set(['OF', 'THE', 'AND', 'FOR', 'IN', 'AT', 'A', 'AN']);

const levenshtein = (a: string, b: string, max: number): number => {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
};

/** Allowed OCR letter errors for a word of the given length. */
const allowedErrors = (len: number): number => (len <= 3 ? 0 : len <= 5 ? 1 : len <= 9 ? 2 : 3);

/** True when an OCR token is close enough to the expected word. */
export const fuzzyWordMatch = (token: string, word: string): boolean =>
  token === word || levenshtein(token, word, allowedErrors(word.length)) <= allowedErrors(word.length);

export const tokenizeForMatching = (text: string): string[] =>
  text.toUpperCase().replace(/[^A-Z]+/g, ' ').trim().split(' ').filter(Boolean);

const significantWords = (phrase: string): string[] =>
  tokenizeForMatching(phrase).filter(w => !STOP_WORDS.has(w));

/**
 * Finds the significant words of `phrase` in order inside `tokens`, each within a small gap
 * of the previous one. Returns the number of matched letters (0 if the phrase is not found).
 */
const matchPhrase = (tokens: string[], phrase: string): number => {
  const words = significantWords(phrase);
  if (words.length === 0) return 0;
  // Long phrases (boards) may lose one word to OCR noise.
  const mayMiss = words.length >= 4 ? 1 : 0;
  let best = 0;

  for (let start = 0; start < tokens.length; start++) {
    if (!fuzzyWordMatch(tokens[start], words[0]) && !(mayMiss && words.length > 1 && fuzzyWordMatch(tokens[start], words[1]))) continue;
    let pos = start;
    let missed = 0;
    let letters = 0;
    let wi = fuzzyWordMatch(tokens[start], words[0]) ? 0 : (missed++, 1);
    letters += words[wi].length;
    wi++;
    for (; wi < words.length; wi++) {
      let found = -1;
      for (let k = pos + 1; k <= Math.min(tokens.length - 1, pos + 3); k++) {
        if (fuzzyWordMatch(tokens[k], words[wi])) { found = k; break; }
      }
      if (found === -1) {
        if (++missed > mayMiss) { letters = 0; break; }
        continue;
      }
      pos = found;
      letters += words[wi].length;
    }
    if (letters > best) best = letters;
  }
  return best;
};

/** Returns the best-matching known institution for the OCR text, or null. */
export const matchKnownInstitution = (rawText: string): string | null => {
  const tokens = tokenizeForMatching(rawText);
  let bestName: string | null = null;
  let bestScore = 0;

  for (const inst of KNOWN_INSTITUTIONS) {
    for (const phrase of inst.phrases) {
      const score = matchPhrase(tokens, phrase);
      if (score > bestScore) {
        bestScore = score;
        bestName = inst.name;
      }
    }
  }
  if (bestName) return bestName;

  // Name unreadable — fall back to unique address clues printed on the certificate.
  for (const inst of KNOWN_INSTITUTIONS) {
    if (inst.clues?.some(re => re.test(rawText))) return inst.name;
  }
  return null;
};
