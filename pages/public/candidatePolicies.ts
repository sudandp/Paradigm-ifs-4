/**
 * Company policies a self-onboarding candidate must acknowledge before submitting (CONTRACT §7).
 * Keys and version must match the server (`REQUIRED_POLICY_KEYS` / `POLICY_VERSION` in
 * src/api/controllers/publicOnboarding.controller.ts). Bump the version when a policy text changes —
 * candidates are then asked to acknowledge again.
 */

export type CandidatePolicyKey = 'code_of_conduct' | 'posh' | 'employee_handbook' | 'data_privacy';

export const CANDIDATE_POLICY_VERSION = '2026-12';

export interface CandidatePolicy {
    key: CandidatePolicyKey;
    version: string;
    title: string;
    summary: string;
    points: string[];
}

export const CANDIDATE_POLICIES: CandidatePolicy[] = [
    {
        key: 'code_of_conduct',
        version: CANDIDATE_POLICY_VERSION,
        title: 'Code of Conduct',
        summary:
            'Sets out how every Paradigm employee is expected to behave at client sites, in the office and when representing the company.',
        points: [
            'Act honestly and with integrity; do not accept bribes, gifts or favours that could influence your work.',
            'Treat colleagues, clients and the public with respect and courtesy at all times.',
            'Follow site safety rules, wear the issued uniform and ID, and report hazards or incidents immediately.',
            'Protect company and client property and confidential information.',
            'Attendance, punctuality and use of the attendance app are mandatory; misuse is a disciplinary matter.',
        ],
    },
    {
        key: 'posh',
        version: CANDIDATE_POLICY_VERSION,
        title: 'Prevention of Sexual Harassment (POSH)',
        summary:
            'Paradigm has zero tolerance for sexual harassment, in line with the Sexual Harassment of Women at Workplace (Prevention, Prohibition and Redressal) Act, 2013.',
        points: [
            'Any unwelcome physical, verbal or non-verbal conduct of a sexual nature is prohibited.',
            'Complaints can be raised with the Internal Committee (IC) and are handled confidentially.',
            'Retaliation against anyone who raises a complaint or takes part in an inquiry is prohibited.',
            'Violations can lead to disciplinary action, up to and including termination.',
        ],
    },
    {
        key: 'employee_handbook',
        version: CANDIDATE_POLICY_VERSION,
        title: 'Employee Handbook',
        summary:
            'Covers working hours, leave, holidays, payroll, statutory benefits (PF, ESI, insurance) and the rules for separation.',
        points: [
            'Salary is paid monthly to the bank account you provide; statutory deductions are made as per law.',
            'Leave must be applied for and approved through the app in advance, except in emergencies.',
            'You must give the notice period mentioned in your appointment letter before resigning.',
            'The full handbook is available from HR and on the employee app after you join.',
        ],
    },
    {
        key: 'data_privacy',
        version: CANDIDATE_POLICY_VERSION,
        title: 'Data Privacy Notice (DPDP Act, 2023)',
        summary:
            'Explains how Paradigm collects, uses, stores and deletes your personal data during onboarding and employment.',
        points: [
            'Your data is used only for employment, payroll, statutory compliance and background verification.',
            'Identity, bank and statutory details are shared only with government bodies, banks and verification partners as required.',
            'If you do not join, your onboarding data is deleted after the retention period.',
            'You can ask HR to access, correct or erase your data, or withdraw consent, subject to legal retention requirements.',
        ],
    },
];

export const CANDIDATE_POLICY_KEYS: CandidatePolicyKey[] = CANDIDATE_POLICIES.map(p => p.key);
