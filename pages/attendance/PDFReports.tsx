import { Buffer } from 'buffer';

import { getFullName } from '../../utils/personName';
// Ensure Buffer is globally defined for browser @react-pdf/renderer image processing
if (typeof window !== 'undefined' && !(window as any).Buffer) {
  (window as any).Buffer = Buffer;
}
if (typeof globalThis !== 'undefined' && !(globalThis as any).Buffer) {
  (globalThis as any).Buffer = Buffer;
}

import React from 'react';
import { Document, Page, View, Text, StyleSheet, Image, Font } from '@react-pdf/renderer';
import { format, startOfMonth, endOfMonth, eachDayOfInterval } from 'date-fns';
import { calculateStatsForDateRange, resolveMonthlyDayHeaders, formatDepartment } from '../../utils/attendanceCalculations';
import { FIXED_HOLIDAYS } from '../../utils/constants';
import { isSecurityEmployee } from '../../utils/reportLogos';
import { INVOICE_SELLER, INVOICE_HSN_SAC, INVOICE_PAYMENT_TERMS_DAYS, GST_RATE, formatINR, formatPercent, getInvoiceDates, getStateFromGstin, amountInWords, isDeductionItem } from '../../utils/taxInvoice';

// Register a standard font if needed, or use defaults
// Font.register({ family: 'Inter', src: '...' });

const styles = StyleSheet.create({
  page: {
    padding: 40,
    fontFamily: 'Helvetica',
    fontSize: 10,
    color: '#000',
    backgroundColor: '#fff',
    flexDirection: 'column',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderBottomWidth: 2,
    borderBottomColor: '#000',
    paddingBottom: 10,
    marginBottom: 20,
  },
  headerLeft: {
    width: '35%',
  },
  headerRight: {
    width: '35%',
    textAlign: 'right',
  },
  logo: {
    height: 40,
    width: 'auto',
  },
  title: {
    fontSize: 18,
    fontWeight: 'bold',
    textTransform: 'uppercase',
    marginBottom: 5,
  },
  subtitle: {
    fontSize: 11,
    color: '#333',
    marginBottom: 3,
  },
  metaText: {
    fontSize: 9,
    color: '#666',
  },
  table: {
    width: 'auto',
    borderStyle: 'solid',
    borderWidth: 1,
    borderColor: '#000',
    marginBottom: 10,
  },
  tableRow: {
    flexDirection: 'row',
  },
  tableColHeader: {
    borderStyle: 'solid',
    borderWidth: 1,
    borderColor: '#000',
    backgroundColor: '#f2f2f2',
    padding: 5,
  },
  tableCol: {
    borderStyle: 'solid',
    borderWidth: 1,
    borderColor: '#ccc',
    padding: 5,
  },
  tableCellHeader: {
    fontSize: 10,
    fontWeight: 'bold',
    textAlign: 'center',
  },
  detailBlock: {
    flexDirection: 'row',
    gap: 15,
    marginBottom: 20,
  },
  detailItem: {
    flex: 1,
    backgroundColor: '#F3F4F6',
    padding: 10,
    borderRadius: 8,
  },
  detailLabel: {
    fontSize: 8,
    color: '#9CA3AF',
    textTransform: 'uppercase',
    fontWeight: 'bold',
    marginBottom: 2,
  },
  detailValue: {
    fontWeight: 'bold',
    fontSize: 10,
    color: '#111827',
  },
  sectionHeader: {
    backgroundColor: '#E5E7EB',
    padding: 6,
    borderRadius: 4,
    marginBottom: 8,
    marginTop: 10,
  },
  sectionTitle: {
    fontWeight: 'bold',
    fontSize: 10,
    color: '#374151',
    textTransform: 'uppercase',
  },
  noteBlock: {
    backgroundColor: '#FFFBEB',
    padding: 8,
    borderRadius: 4,
    marginTop: 4,
    marginBottom: 8,
  },
  noteText: {
    fontSize: 9,
    color: '#92400E',
    fontStyle: 'italic',
  },
  gmcHeader: {
    borderBottomWidth: 2,
    borderBottomColor: '#006B3F',
    paddingBottom: 15,
    marginBottom: 20,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
  },
  gmcTitle: {
    fontSize: 22,
    fontWeight: 'black',
    color: '#006B3F',
    textTransform: 'uppercase',
  },
  planBox: {
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#DCFCE7',
    borderRadius: 12,
    padding: 15,
    marginBottom: 20,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  onboardingBorderBox: {
    borderWidth: 4,
    borderColor: '#000',
    padding: 24,
    height: '100%',
  },
  onboardingHeader: {
    textAlign: 'center',
    fontSize: 20,
    fontWeight: 'bold',
    letterSpacing: 2,
    marginBottom: 32,
  },
  onboardingField: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 32,
  },
  onboardingLabel: {
    width: 180,
    fontSize: 14,
    fontWeight: 'bold',
  },
  onboardingValue: {
    flex: 1,
    borderBottomWidth: 1,
    borderBottomColor: '#000',
    fontSize: 14,
    marginLeft: 8,
    paddingBottom: 2,
  },
  grid: {
    flexDirection: 'row',
    gap: 20,
    marginBottom: 20,
  },
  gridCol: {
    flex: 1,
  },
  label: {
    fontSize: 8,
    color: '#9CA3AF',
    textTransform: 'uppercase',
    fontWeight: 'bold',
    marginBottom: 2,
  },
  value: {
    fontSize: 10,
    color: '#111827',
    fontWeight: 'bold',
  },
  receiptHeader: {
    borderBottomWidth: 4,
    borderBottomColor: '#006B3F',
    paddingBottom: 20,
    marginBottom: 30,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  receiptLogo: {
    width: 60,
    height: 60,
    backgroundColor: '#006B3F',
    padding: 10,
    borderRadius: 12,
  },
  signatureArea: {
    marginTop: 60,
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopStyle: 'dashed',
    borderTopColor: '#E5E7EB',
    paddingTop: 40,
  },
  signatureBox: {
    width: '40%',
    textAlign: 'center',
  },
  signatureLine: {
    borderBottomWidth: 1,
    borderBottomColor: '#D1D5DB',
    height: 40,
    marginBottom: 10,
  },
  tableCell: {
    fontSize: 9,
    textAlign: 'center',
  },
  tableCellLeft: {
    fontSize: 9,
    textAlign: 'left',
  },
  statusCell: {
    fontSize: 8,
    textAlign: 'center',
    padding: 1,
  },
  footer: {
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#ccc',
    textAlign: 'center',
    fontSize: 9,
    color: '#888',
  },
  portraitPage: {
    paddingTop: 20,
    paddingBottom: 32,
    paddingLeft: 20,
    paddingRight: 20,
    fontFamily: 'Helvetica',
    fontSize: 8,
    color: '#111827',
    backgroundColor: '#FFFFFF',
    flexDirection: 'column',
  },
  portraitHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    borderBottomWidth: 1.5,
    borderBottomColor: '#1F2937',
    paddingBottom: 6,
    marginBottom: 8,
    height: 52,
    maxHeight: 52,
  },
  portraitHeaderLeft: {
    width: '28%',
  },
  portraitHeaderCenter: {
    width: '36%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  portraitHeaderRight: {
    width: '36%',
    textAlign: 'right',
  },
  portraitTitle: {
    fontSize: 12,
    fontWeight: 'bold',
    textTransform: 'uppercase',
    color: '#111827',
    marginBottom: 2,
  },
  portraitSubtitle: {
    fontSize: 7.5,
    color: '#374151',
    marginBottom: 1.5,
  },
  portraitMetaText: {
    fontSize: 6.8,
    color: '#6B7280',
  },
  portraitTable: {
    width: '100%',
    borderStyle: 'solid',
    borderWidth: 0.5,
    borderColor: '#D1D5DB',
  },
  portraitTableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 18,
    maxHeight: 22,
  },
  portraitTableColHeader: {
    borderStyle: 'solid',
    borderWidth: 0.5,
    borderColor: '#9CA3AF',
    backgroundColor: '#F3F4F6',
    paddingTop: 3,
    paddingBottom: 3,
    paddingLeft: 2,
    paddingRight: 2,
    justifyContent: 'center',
    alignItems: 'center',
    height: 20,
  },
  portraitTableCol: {
    borderStyle: 'solid',
    borderWidth: 0.5,
    borderColor: '#E5E7EB',
    paddingTop: 2.5,
    paddingBottom: 2.5,
    paddingLeft: 2,
    paddingRight: 2,
    justifyContent: 'center',
    alignItems: 'center',
    minHeight: 18,
  },
  portraitTableCellHeader: {
    fontSize: 7.2,
    fontWeight: 'bold',
    textAlign: 'center',
    color: '#111827',
  },
  portraitTableCell: {
    fontSize: 6.8,
    textAlign: 'center',
    color: '#374151',
  },
  portraitTableCellLeft: {
    fontSize: 6.8,
    textAlign: 'left',
    color: '#111827',
  },
  portraitTableCellHours: {
    fontSize: 6.8,
    textAlign: 'center',
    color: '#111827',
  },
  portraitFooterContainer: {
    position: 'absolute',
    bottom: 10,
    left: 20,
    right: 20,
    borderTopWidth: 0.5,
    borderTopColor: '#D1D5DB',
    paddingTop: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  portraitFooterText: {
    fontSize: 7,
    color: '#4B5563',
    fontWeight: 'bold',
    textAlign: 'center',
    marginBottom: 1,
  },
  portraitFooterPageText: {
    fontSize: 6.5,
    color: '#6B7280',
    textAlign: 'center',
  },
  metricRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 15,
    gap: 10,
  },
  metricCard: {
    padding: 8,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    flexDirection: 'column',
    gap: 2,
    minWidth: 80,
  },
  metricLabel: {
    fontSize: 7,
    fontWeight: 'bold',
    color: '#64748B',
    textTransform: 'uppercase',
  },
  metricValue: {
    fontSize: 10,
    fontWeight: 'bold',
    color: '#0F172A',
  },
  payableDaysCard: {
    padding: 8,
    borderRadius: 6,
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#DCFCE7',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 2,
    minWidth: 80,
  },
  payableDaysLabel: {
    fontSize: 7,
    fontWeight: 'bold',
    color: '#15803D',
    textTransform: 'uppercase',
  },
  payableDaysValue: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#166534',
  },
  attendanceBadge: {
    padding: '3 6',
    borderRadius: 4,
    fontSize: 7,
    fontWeight: 'bold',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    borderWidth: 1,
  },
  matrixRowLabel: {
    width: 60,
    fontSize: 7,
    fontWeight: 'bold',
    color: '#475569',
    padding: 3,
    backgroundColor: '#F8FAFC',
    borderRightWidth: 1,
    borderRightColor: '#E2E8F0',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  matrixCell: {
    flex: 1,
    fontSize: 6.5,
    textAlign: 'center',
    padding: '3 0',
    borderRightWidth: 1,
    borderRightColor: '#F1F5F9',
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  headerCenter: {
    width: '30%',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 4,
    backgroundColor: '#F3F4F6',
    borderRadius: 6,
  },
  filterBadgeContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 3,
    marginTop: 2,
  },
  filterBadge: {
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 3,
    borderWidth: 0.5,
  },
  filterLabel: {
    fontSize: 6,
    fontWeight: 'bold',
    color: '#4B5563',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 2,
  },
  notationSection: {
    marginTop: 15,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    paddingTop: 8,
  },
  notationTitle: {
    fontSize: 7,
    fontWeight: 'bold',
    color: '#94A3B8',
    textTransform: 'uppercase',
    marginBottom: 4,
  },
  notationGrid: {
    flexDirection: 'row',
    gap: 15,
  },
  notationCol: {
    flex: 1,
    flexDirection: 'column',
    gap: 2,
  },
  notationItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  notationBadge: {
    width: 25,
    textAlign: 'center',
    fontSize: 6,
    fontWeight: 'bold',
    borderRadius: 2,
    padding: '1 2',
  },
  notationText: {
    fontSize: 6.5,
    color: '#475569',
    fontWeight: 'bold',
  },
});

export interface AppliedFilters {
  company?: string;
  location?: string;
  site?: string;
  staffCategory?: string;
  role?: string;
}

const renderPDFHeaderCenter = (filters?: AppliedFilters) => {
  if (!filters || !(filters.company || filters.location || filters.site || filters.staffCategory || filters.role)) {
    return <View style={{ width: '30%' }} />;
  }

  return (
    <View style={{ width: '30%', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center' }}>
      <View style={{ gap: 2 }}>
        {filters.company && (
          <Text style={{ fontSize: 8, color: '#1F2937', fontWeight: 'bold', textTransform: 'uppercase' }}>
            {filters.company}
          </Text>
        )}
        {filters.location && (
          <Text style={{ fontSize: 8, color: '#4B5563', fontWeight: 'bold' }}>
            {filters.location}
          </Text>
        )}
        {filters.site && (
          <Text style={{ fontSize: 8, color: '#6B7280' }}>
            {filters.site}
          </Text>
        )}
        {filters.staffCategory && (
          <Text style={{ fontSize: 8, color: '#059669', fontWeight: 'bold', textTransform: 'uppercase' }}>
            {filters.staffCategory}
          </Text>
        )}
        {filters.role && (
          <Text style={{ fontSize: 8, color: '#6B7280' }}>
            {filters.role.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}
          </Text>
        )}
      </View>
    </View>
  );
};

const renderPDFNotationReference = () => {
  return (
    <View style={styles.notationSection}>
      <Text style={styles.notationTitle}>NOTATION REFERENCE</Text>
      <View style={styles.notationGrid}>
        {/* Column 1 */}
        <View style={styles.notationCol}>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#DCFCE7', color: '#059669' }]}>P</Text>
            <Text style={styles.notationText}>PRESENT — Full day attendance</Text>
          </View>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#DBEAFE', color: '#2563EB' }]}>0.5P</Text>
            <Text style={styles.notationText}>HALF DAY — 50% attendance</Text>
          </View>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#D1FAE5', color: '#059669' }]}>0.75P</Text>
            <Text style={styles.notationText}>THREE-QUARTER DAY — 75% attendance</Text>
          </View>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#E0F2FE', color: '#0369A1' }]}>0.25P</Text>
            <Text style={styles.notationText}>QUARTER DAY — 25% attendance</Text>
          </View>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#FEF3C7', color: '#92400E' }]}>H/P</Text>
            <Text style={styles.notationText}>HOLIDAY PRESENT — Worked on holiday (1.5x)</Text>
          </View>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#DBEAFE', color: '#1D4ED8' }]}>W/P</Text>
            <Text style={styles.notationText}>WEEKEND PRESENT — Worked on week off (1.5x)</Text>
          </View>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#CCFBF1', color: '#0D9488' }]}>WH</Text>
            <Text style={styles.notationText}>WORK FROM HOME — Remote working day</Text>
          </View>
        </View>

        {/* Column 2 */}
        <View style={styles.notationCol}>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#EDE9FE', color: '#9333EA' }]}>SL</Text>
            <Text style={styles.notationText}>SICK LEAVE — Medical leave</Text>
          </View>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#E0E7FF', color: '#4F46E5' }]}>EL</Text>
            <Text style={styles.notationText}>EARNED LEAVE — Accrued paid leave</Text>
          </View>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#EDE9FE', color: '#7C3AED' }]}>CL</Text>
            <Text style={styles.notationText}>CASUAL LEAVE — Short-notice leave</Text>
          </View>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#CFFAFE', color: '#0891B2' }]}>C/O</Text>
            <Text style={styles.notationText}>COMP OFF — Compensatory off day</Text>
          </View>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#DBEAFE', color: '#1D4ED8' }]}>B/L</Text>
            <Text style={styles.notationText}>BLUE LEAVE — 3rd Saturday (male)</Text>
          </View>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#FCE7F3', color: '#DB2777' }]}>P/L</Text>
            <Text style={styles.notationText}>PINK LEAVE — Female recurring holiday</Text>
          </View>
        </View>

        {/* Column 3 */}
        <View style={styles.notationCol}>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#FEE2E2', color: '#DC2626' }]}>A</Text>
            <Text style={styles.notationText}>ABSENT — No attendance recorded</Text>
          </View>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#FEE2E2', color: '#DC2626' }]}>LOP</Text>
            <Text style={styles.notationText}>LOSS OF PAY — Unpaid absence</Text>
          </View>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#F1F5F9', color: '#6B7280' }]}>W/O</Text>
            <Text style={styles.notationText}>WEEKLY OFF — Scheduled day off (Sun)</Text>
          </View>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#FEF9C3', color: '#854D0E' }]}>H</Text>
            <Text style={styles.notationText}>HOLIDAY — Declared public holiday</Text>
          </View>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#E0F2FE', color: '#0284C7' }]}>RP</Text>
            <Text style={styles.notationText}>REQUEST PERMISSION — Late/early permission</Text>
          </View>
          <View style={styles.notationItem}>
            <Text style={[styles.notationBadge, { backgroundColor: '#DCFCE7', color: '#16A34A' }]}>RC</Text>
            <Text style={styles.notationText}>REQUEST CORRECTION — Punch correction</Text>
          </View>
        </View>
      </View>
      <Text style={{ fontSize: 6, color: '#94A3B8', marginTop: 5 }}>
        * Profile 1/2 indicates half-day variant (e.g., 0.5P/L - Half Paid/Earned Leave). H/P and W/P attract 1.5x payable credit.
      </Text>
    </View>
  );
};

export const GMCFormReceiptDocument: React.FC<{ data: any; logoUrl?: string }> = ({ data, logoUrl }) => {
  return (
    <Document>
      <Page size="A4" style={styles.page}>
        {/* Header */}
        <View style={styles.receiptHeader}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 15 }}>
            {logoUrl ? (
              <Image src={logoUrl} style={styles.receiptLogo} />
            ) : (
              <View style={styles.receiptLogo} />
            )}
            <View>
              <Text style={{ fontSize: 24, fontWeight: 'bold' }}>Paradigm Services</Text>
              <Text style={{ fontSize: 10, color: '#006B3F', fontWeight: 'bold', marginTop: 5 }}>CORPORATE HEALTH SERVICES</Text>
            </View>
          </View>
          <View style={{ textAlign: 'right' }}>
            <Text style={{ fontSize: 18, fontWeight: 'bold', color: '#111827' }}>GMC ENROLLMENT RECORD</Text>
            <Text style={{ fontSize: 11, color: '#6B7280', marginTop: 5 }}>Date: {new Date().toLocaleDateString()}</Text>
            <Text style={{ fontSize: 9, color: '#9CA3AF', fontFamily: 'Courier', marginTop: 3 }}>REF: GMC-{Math.random().toString(36).substring(7).toUpperCase()}</Text>
          </View>
        </View>

        {/* Profile Grid */}
        <View style={styles.grid}>
          <View style={styles.gridCol}>
            <View style={{ borderBottomWidth: 1, borderBottomColor: '#F3F4F6', paddingBottom: 5, marginBottom: 15 }}>
              <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#006B3F' }}>EMPLOYEE PROFILE</Text>
            </View>
            <View style={{ gap: 10 }}>
              <View>
                <Text style={styles.label}>FULL NAME</Text>
                <Text style={styles.value}>{data?.employeeName}</Text>
              </View>
              <View>
                <Text style={styles.label}>EMPLOYEE ID</Text>
                <Text style={styles.value}>{data?.employeeId}</Text>
              </View>
              <View>
                <Text style={styles.label}>DESIGNATION</Text>
                <Text style={styles.value}>{data?.designation}</Text>
              </View>
              <View>
                <Text style={styles.label}>JOINING DATE</Text>
                <Text style={styles.value}>{data?.dateOfJoining}</Text>
              </View>
              <View>
                <Text style={styles.label}>COMPANY</Text>
                <Text style={styles.value}>{data?.companyName}</Text>
              </View>
              <View>
                <Text style={styles.label}>WORK SITE</Text>
                <Text style={styles.value}>{data?.siteName}</Text>
              </View>
            </View>
          </View>

          <View style={styles.gridCol}>
            <View style={{ borderBottomWidth: 1, borderBottomColor: '#F3F4F6', paddingBottom: 5, marginBottom: 15 }}>
              <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#006B3F' }}>FAMILY STRUCTURE</Text>
            </View>
            <View style={{ gap: 10 }}>
              <View>
                <Text style={styles.label}>MARITAL STATUS</Text>
                <Text style={styles.value}>{data?.maritalStatus}</Text>
              </View>
              {data?.spouseName && (
                <View>
                  <Text style={styles.label}>SPOUSE</Text>
                  <Text style={styles.value}>{data.spouseName} ({data.spouseGender})</Text>
                </View>
              )}
              <View>
                <Text style={styles.label}>NO. OF CHILDREN</Text>
                <Text style={styles.value}>{data?.children?.length || 0}</Text>
              </View>
            </View>
          </View>
        </View>

        {/* Children Details */}
        {data?.children && data.children.length > 0 && (
          <View style={{ marginTop: 30 }}>
            <View style={{ borderBottomWidth: 1, borderBottomColor: '#F3F4F6', paddingBottom: 5, marginBottom: 15 }}>
              <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#006B3F' }}>CHILDREN DETAILS</Text>
            </View>
            <View style={styles.grid}>
              {data.children.map((child: any, idx: number) => (
                <View key={idx} style={[styles.gridCol, { backgroundColor: '#F9FAFB', padding: 10, borderRadius: 8 }]}>
                  <Text style={{ fontSize: 11, fontWeight: 'bold', color: '#1F2937' }}>{child.name}</Text>
                  <Text style={{ fontSize: 9, color: '#6B7280', marginTop: 2 }}>{child.gender} • DOB: {child.dob}</Text>
                </View>
              ))}
            </View>
          </View>
        )}

        {/* Policy Summary */}
        <View style={{ marginTop: 40, backgroundColor: '#ECFDF5', padding: 25, borderRadius: 15, borderWidth: 1, borderColor: '#A7F3D0' }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <View>
              <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#059669', marginBottom: 5 }}>APPROVED INSURANCE POLICY</Text>
              <Text style={{ fontSize: 22, fontWeight: 'bold', color: '#111827' }}>{data?.plan_name}</Text>
              <Text style={{ fontSize: 10, color: '#6B7280', marginTop: 5 }}>Group Medical Cover • Age Based Tier</Text>
            </View>
            <View style={{ textAlign: 'right' }}>
              <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#9CA3AF', marginBottom: 5 }}>TOTAL MONTHLY PREMIUM</Text>
              <Text style={{ fontSize: 32, fontWeight: 'bold', color: '#059669' }}>₹{data?.premium_amount}</Text>
            </View>
          </View>
        </View>

        {/* Signatures */}
        <View style={styles.signatureArea}>
          <View style={styles.signatureBox}>
            <View style={styles.signatureLine} />
            <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#111827' }}>EMPLOYEE SIGNATURE</Text>
            <Text style={{ fontSize: 8, color: '#9CA3AF', marginTop: 3 }}>{data?.employeeName}</Text>
          </View>
          <View style={styles.signatureBox}>
            <View style={styles.signatureLine}>
              <Text style={{ color: '#006B3F', fontSize: 10, marginTop: 15, opacity: 0.5 }}>Paradigm Services</Text>
            </View>
            <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#111827' }}>AUTHORIZED SIGNATORY</Text>
            <Text style={{ fontSize: 8, color: '#9CA3AF', marginTop: 3 }}>Paradigm Services HR</Text>
          </View>
        </View>

        <Text style={{ marginTop: 50, textAlign: 'center', fontSize: 8, color: '#D1D5DB', letterSpacing: 2 }}>SYSTEM GENERATED RECEIPT • NO PHYSICAL SIGNATURE REQUIRED</Text>
      </Page>
    </Document>
  );
};

export const EmployeeOnboardingDocument: React.FC<{ data: any; logoUrl?: string }> = ({ data, logoUrl }) => {
  const d = data;
  const fullName = `${d.personal.firstName} ${d.personal.middleName || ''} ${d.personal.lastName}`.replace(/\s+/g, ' ').trim();
  const fatherName = d.family?.find((f: any) => f.relation === 'Father')?.name || '';
  const spouseName = d.family?.find((f: any) => f.relation === 'Spouse')?.name || '';
  const motherName = d.family?.find((f: any) => f.relation === 'Mother')?.name || '';

  return (
    <Document>
      {/* Page 1: Employee Personal Data */}
      <Page size="A4" style={styles.page}>
        <View style={styles.onboardingBorderBox}>
          <Text style={styles.onboardingHeader}>EMPLOYEE PERSONAL DATA</Text>
          <View style={{ width: 256, alignSelf: 'center', marginVertical: 32 }}>
            {logoUrl && <Image src={logoUrl} style={{ width: '100%' }} />}
          </View>
          <View style={{ marginTop: 'auto', gap: 15 }}>
            <View style={styles.onboardingField}>
              <Text style={styles.onboardingLabel}>EMPLOYEE'S NAME</Text>
              <Text style={styles.onboardingValue}>: {fullName}</Text>
            </View>
            <View style={styles.onboardingField}>
              <Text style={styles.onboardingLabel}>SITE</Text>
              <Text style={styles.onboardingValue}>: {d.organization.organizationName}</Text>
            </View>
            <View style={styles.onboardingField}>
              <Text style={styles.onboardingLabel}>DESIGNATION</Text>
              <Text style={styles.onboardingValue}>: {d.organization.designation}</Text>
            </View>
            <View style={styles.onboardingField}>
              <Text style={styles.onboardingLabel}>EMPLOYEE'S ID NO.</Text>
              <Text style={styles.onboardingValue}>: {d.personal.employeeId}</Text>
            </View>
            <View style={styles.onboardingField}>
              <Text style={styles.onboardingLabel}>PF No.</Text>
              <Text style={styles.onboardingValue}>: {d.uan.pfNumber || d.uan.uanNumber}</Text>
            </View>
            <View style={styles.onboardingField}>
              <Text style={styles.onboardingLabel}>ESI NO.</Text>
              <Text style={styles.onboardingValue}>: {d.esi.esiNumber}</Text>
            </View>
          </View>
        </View>
      </Page>

      {/* Page 2: Personal Data Form */}
      <Page size="A4" style={[styles.page, { fontSize: 10 }]}>
        <View style={{ borderWidth: 2, borderColor: '#000', padding: 16, height: '100%' }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 16 }}>
             <Text style={{ fontWeight: 'bold' }}>EMPLOYEE ID No. : {d.personal.employeeId}</Text>
             <Text style={{ fontSize: 14, fontWeight: 'bold' }}>PERSONAL DATA</Text>
          </View>

          <View style={{ gap: 8 }}>
            <Text>1. Name: {fullName}</Text>
            <Text>2. Father's Name: {fatherName}</Text>
            <Text>3. Mother's Name: {motherName}</Text>
            <Text>4. Reference by: </Text>
            
            <View style={{ flexDirection: 'row' }}>
              <Text style={{ flex: 1 }}>5. Date of Birth: {d.personal.dob}</Text>
              <Text style={{ flex: 1 }}>6. Age: {d.personal.dob ? new Date().getFullYear() - new Date(d.personal.dob).getFullYear() : ''}</Text>
            </View>

            <View style={{ flexDirection: 'row' }}>
              <Text style={{ flex: 1 }}>7. Qualification: {d.education?.[0]?.degree || ''}</Text>
              <Text style={{ flex: 1 }}>8. Experience: </Text>
            </View>

            <View style={{ flexDirection: 'row' }}>
              <Text style={{ flex: 1 }}>9. Designation: {d.organization.designation}</Text>
              <Text style={{ flex: 1 }}>10. Net Salary Offered: {d.personal.salary?.toLocaleString('en-IN')}</Text>
            </View>

            <Text>11. Present Address: {`${d.address.present.line1}, ${d.address.present.city}, ${d.address.present.state} - ${d.address.present.pincode}`}</Text>
            
            <View style={{ flexDirection: 'row' }}>
              <Text style={{ flex: 1 }}>12. Permanent Address: {d.address.sameAsPresent ? 'Same as Present' : `${d.address.permanent.line1}, ${d.address.permanent.city}`}</Text>
              <Text style={{ flex: 1 }}>Ph. No.: {d.personal.mobile}</Text>
            </View>

            <Text>13. Left hand thumb impression</Text>
            <View style={{ flexDirection: 'row', height: 40, borderWidth: 1, borderColor: '#000' }}>
              <View style={{ flex: 1, borderRightWidth: 1, borderRightColor: '#000' }} />
              <View style={{ flex: 1, borderRightWidth: 1, borderRightColor: '#000' }} />
              <View style={{ flex: 1, borderRightWidth: 1, borderRightColor: '#000' }} />
              <View style={{ flex: 1 }} />
            </View>

            <Text>14. Right hand thumb impression</Text>
            <View style={{ flexDirection: 'row', height: 40, borderWidth: 1, borderColor: '#000' }}>
              <View style={{ flex: 1, borderRightWidth: 1, borderRightColor: '#000' }} />
              <View style={{ flex: 1, borderRightWidth: 1, borderRightColor: '#000' }} />
              <View style={{ flex: 1, borderRightWidth: 1, borderRightColor: '#000' }} />
              <View style={{ flex: 1 }} />
            </View>

            <View style={{ flexDirection: 'row' }}>
              <Text style={{ flex: 1 }}>15. Marital Status: {d.personal.maritalStatus}</Text>
              <Text style={{ flex: 1 }}>16. Name of the Spouse: {spouseName}</Text>
            </View>

            <View style={{ flexDirection: 'row' }}>
              <Text style={{ flex: 1 }}>18. Date of Joining: {d.organization.joiningDate}</Text>
              <Text style={{ flex: 1 }}>19. ID Card:</Text>
            </View>

            <View style={{ flexDirection: 'row' }}>
              <Text style={{ flex: 1 }}>20. ESI Number: {d.esi.esiNumber}</Text>
              <Text style={{ flex: 1 }}>21. PF Number: {d.uan.pfNumber || d.uan.uanNumber}</Text>
            </View>

            <View style={{ flexDirection: 'row' }}>
              <Text style={{ flex: 1 }}>24. Name of the Site: {d.organization.organizationName}</Text>
              <Text style={{ flex: 1 }}>25. Site / Estate Manager: </Text>
            </View>

            <Text>29. Emergency Contact Name: {d.personal.emergencyContactName} Ph.: {d.personal.emergencyContactNumber} Blood Group: {d.personal.bloodGroup}</Text>
          </View>

          <View style={{ position: 'absolute', bottom: 16, left: 16, right: 16, flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text>Employee Signature:</Text>
            <Text>Documented by:</Text>
          </View>
        </View>
      </Page>
    </Document>
  );
};

export const InsuranceSummaryDocument: React.FC<{ data: any }> = ({ data }) => {
  const { personal, family, gmc } = data;
  const dependents = family.filter((f: any) => f.dependent);

  return (
    <Document>
      <Page size="A4" style={styles.page}>
        <View style={{ borderBottomWidth: 1, borderBottomColor: '#E5E7EB', paddingBottom: 16, marginBottom: 24, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <View>
            <Text style={{ fontSize: 24, fontWeight: 'bold', color: '#0369A1' }}>Paradigm Inc.</Text>
            <Text style={{ fontSize: 12, color: '#6B7280' }}>Group Medical Insurance Plan</Text>
          </View>
        </View>

        <View style={{ marginBottom: 24 }}>
          <Text style={{ fontSize: 14, fontWeight: 'bold', borderBottomWidth: 1, borderBottomColor: '#E5E7EB', paddingBottom: 4, marginBottom: 12 }}>Employee Details</Text>
          <View style={styles.grid}>
            <View style={styles.gridCol}><Text style={styles.label}>Employee Name:</Text><Text style={styles.value}>{getFullName(personal)}</Text></View>
            <View style={styles.gridCol}><Text style={styles.label}>Employee ID:</Text><Text style={styles.value}>{personal.employeeId}</Text></View>
          </View>
          <View style={styles.grid}>
            <View style={styles.gridCol}><Text style={styles.label}>Date of Birth:</Text><Text style={styles.value}>{personal.dob}</Text></View>
            <View style={styles.gridCol}><Text style={styles.label}>Gender:</Text><Text style={styles.value}>{personal.gender}</Text></View>
          </View>
        </View>

        <View style={{ marginBottom: 24 }}>
          <Text style={{ fontSize: 14, fontWeight: 'bold', borderBottomWidth: 1, borderBottomColor: '#E5E7EB', paddingBottom: 4, marginBottom: 12 }}>Nominee Details</Text>
          <View style={styles.grid}>
            <View style={styles.gridCol}><Text style={styles.label}>Nominee Name:</Text><Text style={styles.value}>{gmc.nomineeName}</Text></View>
            <View style={styles.gridCol}><Text style={styles.label}>Relationship:</Text><Text style={styles.value}>{gmc.nomineeRelation}</Text></View>
          </View>
        </View>

        {gmc.isOptedIn && dependents.length > 0 && (
          <View style={{ marginBottom: 24 }}>
            <Text style={{ fontSize: 14, fontWeight: 'bold', borderBottomWidth: 1, borderBottomColor: '#E5E7EB', paddingBottom: 4, marginBottom: 12 }}>Covered Dependents</Text>
            <View style={{ flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: '#E5E7EB', backgroundColor: '#F9FAFB', padding: 8 }}>
              <Text style={{ flex: 2, fontSize: 10, fontWeight: 'bold' }}>Name</Text>
              <Text style={{ flex: 1, fontSize: 10, fontWeight: 'bold' }}>Relationship</Text>
              <Text style={{ flex: 1, fontSize: 10, fontWeight: 'bold' }}>Date of Birth</Text>
            </View>
            {dependents.map((dep: any, i: number) => (
              <View key={i} style={{ flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: '#F3F4F6', padding: 8 }}>
                <Text style={{ flex: 2, fontSize: 10 }}>{dep.name}</Text>
                <Text style={{ flex: 1, fontSize: 10 }}>{dep.relation}</Text>
                <Text style={{ flex: 1, fontSize: 10 }}>{dep.dob}</Text>
              </View>
            ))}
          </View>
        )}

        <View style={{ marginTop: 40, paddingTop: 16, borderTopWidth: 1, borderTopColor: '#E5E7EB', textAlign: 'center' }}>
          <Text style={{ fontSize: 8, color: '#6B7280', marginBottom: 8 }}>This document confirms your enrollment in the Paradigm Inc. Group Medical Insurance plan. Please keep this for your records. This is a system-generated document and does not require a signature.</Text>
          <Text style={{ fontSize: 10, fontWeight: 'bold' }}>Policy Effective Date: {new Date().toLocaleDateString()}</Text>
        </View>
      </Page>
    </Document>
  );
};

// ── Tax Invoice PDF (Tally-style e-invoice layout) ──
const inv = StyleSheet.create({
  page: { padding: 24, fontFamily: 'Helvetica', fontSize: 8, color: '#000', backgroundColor: '#fff' },
  b: { fontFamily: 'Helvetica-Bold' },
  i: { fontFamily: 'Helvetica-Oblique' },
  bi: { fontFamily: 'Helvetica-BoldOblique' },
  label: { fontSize: 7, color: '#444' },
  box: { borderWidth: 1, borderColor: '#000' },
  row: { flexDirection: 'row' },
  bb: { borderBottomWidth: 1, borderColor: '#000' },
  br: { borderRightWidth: 1, borderColor: '#000' },
  bt: { borderTopWidth: 1, borderColor: '#000' },
  cell: { paddingHorizontal: 3, paddingVertical: 2.5 },
  right: { textAlign: 'right' },
  center: { textAlign: 'center' },
});

// Line-item column widths (must add up to 100%)
const IC = { sl: '5%', part: '35%', hsn: '9%', days: '8%', dep: '11%', rate: '11%', per: '7%', amt: '14%' } as const;

export const InvoiceSummaryDocument: React.FC<{
  invoiceData: any;
  buyer: { legalName: string; address: string; gstin?: string | null };
  calculations: { subTotal: number; serviceCharge: number; grandTotal: number; gst: number; totalTax: number; finalTotal: number };
  adminPercent: number;
  discount: number;
  roundOff: number;
  logoUrl?: string;
}> = ({ invoiceData, buyer, calculations, adminPercent, discount, roundOff, logoUrl }) => {
  const seller = INVOICE_SELLER;
  const dates = getInvoiceDates(invoiceData);
  const buyerState = getStateFromGstin(buyer.gstin);
  const lineItems: any[] = invoiceData.lineItems || [];
  const totalDeployment = lineItems.reduce((a, i) => a + (Number(i.deployment) || 0), 0);

  const Meta = ({ label, value, last = false, left = false }: { label: string; value?: string; last?: boolean; left?: boolean }) => (
    <View style={[{ width: '50%', minHeight: 26 }, inv.cell, last ? {} : inv.bb, left ? inv.br : {}]}>
      <Text style={inv.label}>{label}</Text>
      <Text style={inv.b}>{value || ' '}</Text>
    </View>
  );

  const Party = ({ title, bottomBorder }: { title: string; bottomBorder?: boolean }) => (
    <View style={[{ padding: 4 }, bottomBorder ? inv.bb : {}]}>
      <Text style={inv.label}>{title}</Text>
      <Text style={[inv.b, { fontSize: 9, textTransform: 'uppercase' }]}>{buyer.legalName}</Text>
      <Text>{buyer.address}</Text>
      <View style={inv.row}><Text style={{ width: 62 }}>GSTIN/UIN</Text><Text>: {buyer.gstin || '-'}</Text></View>
      <View style={inv.row}><Text style={{ width: 62 }}>State Name</Text><Text>: {buyerState.name}, Code : {buyerState.code}</Text></View>
    </View>
  );

  const ItemRow = ({ sl = '', part, sub, hsn = '', days = '', dep = '', rate = '', per = '', amt = '', partStyle, amtStyle, rowStyle }: any) => (
    <View style={[inv.row, rowStyle || {}]} wrap={false}>
      <Text style={[{ width: IC.sl }, inv.cell, inv.br, inv.center]}>{sl}</Text>
      <View style={[{ width: IC.part }, inv.cell, inv.br]}>
        {typeof part === 'string' ? <Text style={partStyle || inv.b}>{part}</Text> : part}
        {sub ? <Text style={[inv.i, { fontSize: 7 }]}>{sub}</Text> : null}
      </View>
      <Text style={[{ width: IC.hsn }, inv.cell, inv.br, inv.center]}>{hsn}</Text>
      <Text style={[{ width: IC.days }, inv.cell, inv.br, inv.right]}>{days}</Text>
      <Text style={[{ width: IC.dep }, inv.cell, inv.br, inv.right]}>{dep}</Text>
      <Text style={[{ width: IC.rate }, inv.cell, inv.br, inv.right]}>{rate}</Text>
      <Text style={[{ width: IC.per }, inv.cell, inv.br, inv.center]}>{per}</Text>
      <Text style={[{ width: IC.amt }, inv.cell, inv.right, amtStyle || inv.b]}>{amt}</Text>
    </View>
  );

  let sl = 0;
  const red = { color: '#C00000' };

  return (
    <Document title={`Tax Invoice ${invoiceData.invoiceNumber}`}>
      <Page size="A4" style={inv.page}>
        {/* Title bar */}
        <View style={[inv.row, { alignItems: 'flex-end', marginBottom: 5 }]}>
          <View style={{ width: '33%' }}>
            {logoUrl ? <Image src={logoUrl} style={{ height: 24, width: 156, objectFit: 'contain', objectPosition: 'left' }} /> : null}
          </View>
          <Text style={[inv.b, { width: '34%', textAlign: 'center', fontSize: 13 }]}>Tax Invoice</Text>
          <Text style={[inv.i, { width: '33%', textAlign: 'right', fontSize: 7, color: '#444' }]}>(Original for Recipient)</Text>
        </View>

        <View style={inv.box}>
          {/* Seller + meta */}
          <View style={[inv.row, inv.bb]}>
            <View style={[{ width: '50%', padding: 4 }, inv.br]}>
              <Text style={[inv.b, { fontSize: 9.5 }]}>{seller.name}</Text>
              {seller.addressLines.map(l => <Text key={l}>{l}</Text>)}
              <Text>Ph No: {seller.phone}</Text>
              <Text>UDYAM : {seller.udyam}</Text>
              <Text>GSTIN/UIN: {seller.gstin}</Text>
              <Text>State Name : {seller.stateName}, Code : {seller.stateCode}</Text>
              <Text>CIN: {seller.cin}</Text>
              <Text>E-Mail : {seller.email}</Text>
            </View>
            <View style={[{ width: '50%', flexDirection: 'row', flexWrap: 'wrap' }]}>
              <Meta left label="Invoice No." value={invoiceData.invoiceNumber} />
              <Meta label="Dated" value={dates.invoiceDate} />
              <Meta left label="Billing Period" value={dates.periodLabel} />
              <Meta label="Mode/Terms of Payment" value={`${INVOICE_PAYMENT_TERMS_DAYS} Days`} />
              <Meta left label="Service Period" value={dates.periodRange} />
              <Meta label="Due Date" value={dates.dueDate} />
              <Meta left last label="Buyer's Order No." />
              <Meta last label="Place of Supply" value={`${buyerState.name} (${buyerState.code})`} />
            </View>
          </View>

          {/* Consignee / Buyer */}
          <View style={[inv.row, inv.bb]}>
            <View style={[{ width: '50%' }, inv.br]}>
              <Party title="Consignee (Ship to)" bottomBorder />
              <Party title="Buyer (Bill to)" />
            </View>
            <View style={{ width: '50%', padding: 4 }}>
              <Text style={inv.label}>Terms of Delivery</Text>
              <Text style={{ marginTop: 2 }}>Facility management services rendered at {invoiceData.siteName} for the month of {dates.periodLabel}.</Text>
            </View>
          </View>

          {/* Items header */}
          <View style={[inv.row, inv.bb, inv.b]}>
            {[['Sl No.', IC.sl], ['Particulars', IC.part], ['HSN/SAC', IC.hsn], ['No. of Days', IC.days], ['Deployment', IC.dep], ['Rate', IC.rate], ['per', IC.per], ['Amount', IC.amt]].map(([t, w], idx, arr) => (
              <Text key={t} style={[{ width: w }, inv.cell, inv.center, idx < arr.length - 1 ? inv.br : {}]}>{t}</Text>
            ))}
          </View>

          {lineItems.length === 0 && <ItemRow part="No billable line items found for this period." partStyle={[inv.i, { color: '#666' }]} />}
          {lineItems.map((item: any) => {
            const deduction = isDeductionItem(item.description);
            const special = item.deployment === 0;
            sl += 1;
            return (
              <ItemRow
                key={item.id}
                sl={String(sl)}
                part={item.description}
                partStyle={deduction ? [inv.b, red] : inv.b}
                hsn={INVOICE_HSN_SAC}
                days={special ? '' : String(item.noOfDays)}
                dep={special ? '' : String(item.deployment)}
                rate={special ? '' : formatINR(item.ratePerMonth)}
                per={special ? '' : 'Month'}
                amt={`${deduction ? '-' : ''}${formatINR(item.deployment * item.ratePerMonth)}`}
                amtStyle={deduction ? [inv.b, red] : inv.b}
              />
            );
          })}
          <ItemRow
            sl={String(++sl)}
            part="Admin Charges-FM"
            sub={`Admin, Overheads and Service Charges @ ${formatPercent(adminPercent)}%`}
            hsn={INVOICE_HSN_SAC}
            rate={`${formatPercent(adminPercent)} %`}
            amt={formatINR(calculations.serviceCharge)}
          />
          {discount !== 0 && (
            <ItemRow part={<Text style={[inv.bi, red, inv.right]}>Less : Discount</Text>} amt={`-${formatINR(discount)}`} amtStyle={red} />
          )}
          {/* Spacer keeps column rules running down the page */}
          <ItemRow part=" " rowStyle={{ height: 120 }} />
          {(['CGST', 'SGST'] as const).map(t => (
            <ItemRow key={t} part={<Text style={[inv.bi, inv.right]}>{t} Output @ {GST_RATE}%</Text>} rate={String(GST_RATE)} per="%" amt={formatINR(calculations.gst)} />
          ))}
          {roundOff !== 0 && (
            <ItemRow part={<Text style={[inv.i, inv.right]}>Round Off</Text>} amt={`${roundOff < 0 ? '-' : ''}${formatINR(Math.abs(roundOff))}`} amtStyle={{}} />
          )}
          <ItemRow
            rowStyle={inv.bt}
            part={<Text style={[inv.b, inv.right]}>Total</Text>}
            dep={totalDeployment ? String(totalDeployment) : ''}
            amt={`Rs. ${formatINR(calculations.finalTotal)}`}
            amtStyle={[inv.b, { fontSize: 9 }]}
          />

          {/* Amount in words */}
          <View style={[inv.row, inv.bt, { padding: 4, justifyContent: 'space-between' }]}>
            <View style={{ width: '88%' }}>
              <Text style={inv.label}>Amount Chargeable (in words)</Text>
              <Text style={[inv.b, { fontSize: 8.5 }]}>{amountInWords(calculations.finalTotal)}</Text>
            </View>
            <Text style={[inv.i, { fontSize: 7 }]}>E. &amp; O.E</Text>
          </View>

          {/* HSN tax summary */}
          {(() => {
            const W = ['18%', '18%', '10%', '14%', '10%', '14%', '16%'];
            const SRow = ({ cells, bold, top }: { cells: string[]; bold?: boolean; top?: boolean }) => (
              <View style={[inv.row, top ? inv.bt : {}, bold ? inv.b : {}]}>
                {cells.map((c, idx) => (
                  <Text key={idx} style={[{ width: W[idx] }, inv.cell, idx === 0 ? {} : (idx === 2 || idx === 4 ? inv.center : inv.right), idx < 6 ? inv.br : {}]}>{c}</Text>
                ))}
              </View>
            );
            const g = formatINR(calculations.gst);
            return (
              <View style={inv.bt}>
                <View style={[inv.row, inv.bb, inv.b]}>
                  <Text style={[{ width: W[0] }, inv.cell, inv.br, inv.center]}>HSN/SAC</Text>
                  <Text style={[{ width: W[1] }, inv.cell, inv.br, inv.center]}>Taxable Value</Text>
                  <View style={[{ width: '24%' }, inv.br]}>
                    <Text style={[inv.cell, inv.center, inv.bb]}>Central Tax</Text>
                    <View style={inv.row}><Text style={[{ width: '41.67%' }, inv.cell, inv.center, inv.br]}>Rate</Text><Text style={[{ width: '58.33%' }, inv.cell, inv.center]}>Amount</Text></View>
                  </View>
                  <View style={[{ width: '24%' }, inv.br]}>
                    <Text style={[inv.cell, inv.center, inv.bb]}>State Tax</Text>
                    <View style={inv.row}><Text style={[{ width: '41.67%' }, inv.cell, inv.center, inv.br]}>Rate</Text><Text style={[{ width: '58.33%' }, inv.cell, inv.center]}>Amount</Text></View>
                  </View>
                  <Text style={[{ width: W[6] }, inv.cell, inv.center]}>Total Tax Amount</Text>
                </View>
                <SRow cells={[INVOICE_HSN_SAC, formatINR(calculations.grandTotal), `${GST_RATE}%`, g, `${GST_RATE}%`, g, formatINR(calculations.totalTax)]} />
                <SRow top bold cells={['Total', formatINR(calculations.grandTotal), '', g, '', g, formatINR(calculations.totalTax)]} />
              </View>
            );
          })()}

          <View style={[inv.bt, { padding: 4 }]}>
            <Text>Tax Amount (in words) : <Text style={inv.b}>{amountInWords(calculations.totalTax)}</Text></Text>
          </View>

          {/* Declaration + signatory */}
          <View style={[inv.row, inv.bt]} wrap={false}>
            <View style={[{ width: '50%', padding: 4 }, inv.br]}>
              <Text>Company's PAN : <Text style={inv.b}>{seller.pan}</Text></Text>
              <Text style={{ marginTop: 6, textDecoration: 'underline' }}>Declaration</Text>
              <Text style={{ fontSize: 7 }}>We declare that this invoice shows the actual price of the services described and that all particulars are true and correct.</Text>
            </View>
            <View style={{ width: '50%', padding: 4, minHeight: 60, justifyContent: 'space-between', alignItems: 'flex-end' }}>
              <Text style={inv.b}>for {seller.name}</Text>
              <Text>Authorised Signatory</Text>
            </View>
          </View>
        </View>
        <Text style={{ textAlign: 'center', fontSize: 7, marginTop: 4 }}>This is a Computer Generated Invoice</Text>
      </Page>
    </Document>
  );
};

export const CostAnalysisDocument: React.FC<{ data: any[]; stats: any; range: string }> = ({ data, stats, range }) => {
  return (
    <Document>
      <Page size="A4" style={[styles.page, { padding: 40 }]}>
        <Text style={{ fontSize: 20, fontWeight: 'bold', marginBottom: 10 }}>Verification Cost Analysis Report</Text>
        <Text style={{ fontSize: 12, color: '#6B7280', marginBottom: 20 }}>Period: {range}</Text>

        <View style={{ flexDirection: 'row', gap: 20, marginBottom: 30 }}>
           <View style={{ flex: 1, padding: 15, backgroundColor: '#F3F4F6', borderRadius: 8 }}>
             <Text style={{ fontSize: 10, color: '#6B7280' }}>Total Cost</Text>
             <Text style={{ fontSize: 18, fontWeight: 'bold' }}>₹{stats.totalCost.toLocaleString('en-IN')}</Text>
           </View>
           <View style={{ flex: 1, padding: 15, backgroundColor: '#F3F4F6', borderRadius: 8 }}>
             <Text style={{ fontSize: 10, color: '#6B7280' }}>Verified Employees</Text>
             <Text style={{ fontSize: 18, fontWeight: 'bold' }}>{stats.totalEmployees}</Text>
           </View>
        </View>

        <Text style={{ fontSize: 14, fontWeight: 'bold', marginBottom: 10 }}>Detailed Costing</Text>
        <View style={{ borderBottomWidth: 1, borderBottomColor: '#E5E7EB', padding: 8, flexDirection: 'row', backgroundColor: '#F9FAFB' }}>
           <Text style={{ flex: 2, fontSize: 10, fontWeight: 'bold' }}>Employee</Text>
           <Text style={{ flex: 1, fontSize: 10, fontWeight: 'bold' }}>Date</Text>
           <Text style={{ flex: 2, fontSize: 10, fontWeight: 'bold' }}>Breakdown</Text>
           <Text style={{ flex: 1, fontSize: 10, fontWeight: 'bold', textAlign: 'right' }}>Total</Text>
        </View>
        {data.map((item, i) => (
          <View key={i} style={{ borderBottomWidth: 1, borderBottomColor: '#F3F4F6', padding: 8, flexDirection: 'row' }}>
             <View style={{ flex: 2 }}><Text style={{ fontSize: 10 }}>{item.employeeName}</Text><Text style={{ fontSize: 8, color: '#6B7280' }}>{item.employeeId}</Text></View>
             <Text style={{ flex: 1, fontSize: 10 }}>{item.enrollmentDate}</Text>
             <View style={{ flex: 2 }}>
               {item.breakdown.map((b: any, j: number) => (
                 <Text key={j} style={{ fontSize: 8 }}>• {b.name}: ₹{b.cost}</Text>
               ))}
             </View>
             <Text style={{ flex: 1, fontSize: 10, fontWeight: 'bold', textAlign: 'right' }}>₹{item.totalCost.toFixed(2)}</Text>
          </View>
        ))}
      </Page>
    </Document>
  );
};

export interface BasicReportDataRow {
  sno?: number;
  empCode?: string;
  userName: string;
  date: string;
  status: string;
  checkIn: string;
  checkOut: string;
  breakIn?: string;
  breakOut?: string;
  siteOtIn?: string;
  siteOtOut?: string;
  duration: string;
  locationName?: string;
  isAutoCheckout?: boolean;
  department?: string;
  dept?: string;
  designation?: string;
  shiftCode?: string;
  shiftName?: string;
  lateMinutes?: number | string;
  // Multi-day fields
  totalDays?: number;
  presentDays?: number;
  absentDays?: number;
  woDays?: number;
  totalNetHours?: string;
  totalOtHours?: string;
  lateDays?: number;
  payableDays?: string | number;
  attendanceRate?: number | string;
  shiftCompleted?: boolean;
  pin?: string;
  pout?: string;
  wh?: string;
  leftDate?: string;
  employeeStatus?: string;
}

const basicReportStyles = StyleSheet.create({
  page: {
    paddingTop: 16,
    paddingBottom: 24,
    paddingLeft: 20,
    paddingRight: 20,
    fontFamily: 'Helvetica',
    fontSize: 7,
    color: '#0F172A',
    backgroundColor: '#FFFFFF',
    flexDirection: 'column',
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    borderBottomWidth: 1.5,
    borderBottomColor: '#006B3F',
    paddingBottom: 5,
    marginBottom: 6,
  },
  headerLeft: {
    width: '34%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  brandBadge: {
    width: 26,
    height: 26,
    borderRadius: 6,
    backgroundColor: '#006B3F',
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandBadgeText: {
    color: '#FFFFFF',
    fontWeight: 'black',
    fontSize: 14,
  },
  brandTitle: {
    fontSize: 10.5,
    fontWeight: 'black',
    color: '#0F172A',
    letterSpacing: 0.5,
  },
  brandSubtitle: {
    fontSize: 7,
    fontWeight: 'bold',
    color: '#006B3F',
    marginTop: 1,
  },
  headerRight: {
    width: '34%',
    textAlign: 'right',
    alignItems: 'flex-end',
  },
  title: {
    fontSize: 11,
    fontWeight: 'black',
    color: '#0F172A',
    textTransform: 'uppercase',
  },
  subtitle: {
    fontSize: 7.5,
    color: '#334155',
    marginTop: 1,
    fontWeight: 'bold',
  },
  metaText: {
    fontSize: 6.5,
    color: '#64748B',
    marginTop: 1,
  },
  // KPI Summary
  kpiRow: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 6,
  },
  kpiCard: {
    flex: 1,
    paddingTop: 3.5,
    paddingBottom: 3.5,
    paddingLeft: 6,
    paddingRight: 6,
    borderRadius: 5,
    borderWidth: 0.8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  kpiLabel: {
    fontSize: 5.8,
    fontWeight: 'black',
    letterSpacing: 0.2,
    textTransform: 'uppercase',
    marginBottom: 1,
  },
  kpiValue: {
    fontSize: 10.5,
    fontWeight: 'black',
  },
  kpiSub: {
    fontSize: 5.5,
    color: '#64748B',
    marginTop: 0.5,
  },
  // Table
  table: {
    width: '100%',
    borderStyle: 'solid',
    borderWidth: 0.6,
    borderColor: '#CBD5E1',
    borderRadius: 4,
    overflow: 'hidden',
  },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 15,
  },
  tableHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#006B3F',
    height: 17,
  },
  tableColHeader: {
    borderRightWidth: 0.5,
    borderRightColor: '#005632',
    paddingTop: 2,
    paddingBottom: 2,
    paddingLeft: 2,
    paddingRight: 2,
    justifyContent: 'center',
    alignItems: 'center',
    height: '100%',
  },
  tableCellHeader: {
    fontSize: 6.2,
    fontWeight: 'black',
    color: '#FFFFFF',
    textAlign: 'center',
    textTransform: 'uppercase',
  },
  tableCol: {
    borderRightWidth: 0.5,
    borderRightColor: '#E2E8F0',
    paddingTop: 1.5,
    paddingBottom: 1.5,
    paddingLeft: 2,
    paddingRight: 2,
    justifyContent: 'center',
    alignItems: 'center',
    minHeight: 15,
  },
  tableCell: {
    fontSize: 6,
    color: '#334155',
    textAlign: 'center',
  },
  tableCellLeft: {
    fontSize: 6,
    color: '#0F172A',
    textAlign: 'left',
  },
  badge: {
    paddingVertical: 1,
    paddingHorizontal: 3.5,
    borderRadius: 2.5,
    borderWidth: 0.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    fontSize: 5.2,
    fontWeight: 'bold',
  },
  footer: {
    position: 'absolute',
    bottom: 8,
    left: 20,
    right: 20,
    borderTopWidth: 0.5,
    borderTopColor: '#CBD5E1',
    paddingTop: 2,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  footerText: {
    fontSize: 6.5,
    color: '#64748B',
    fontWeight: 'bold',
  },
});

const getBasicReportBadgeStyle = (status: string) => {
  const s = (status || '').toUpperCase();
  if (s.includes('ON DUTY') || s.includes('COMPLETED') || s === 'P' || s === 'PRESENT') {
    return { bg: '#DCFCE7', text: '#15803D', border: '#86EFAC' };
  }
  if (s.includes('A') || s.includes('ABSENT')) {
    return { bg: '#FEE2E2', text: '#B91C1C', border: '#FCA5A5' };
  }
  if (s.includes('LATE')) {
    return { bg: '#FEF3C7', text: '#B45309', border: '#FCD34D' };
  }
  if (s.includes('W/O') || s.includes('WEEKLY OFF')) {
    return { bg: '#F1F5F9', text: '#475569', border: '#CBD5E1' };
  }
  if (s.includes('HALF')) {
    return { bg: '#FEF9C3', text: '#A16207', border: '#FDE047' };
  }
  return { bg: '#F3F4F6', text: '#374151', border: '#E5E7EB' };
};

export const BasicReportDocument: React.FC<{ 
  data: BasicReportDataRow[]; 
  dateRange: { startDate: Date; endDate: Date }; 
  generatedBy?: string;
  generatedByRole?: string;
  targetUserName?: string;
  targetUserRole?: string;
  logoUrl?: string;
  filters?: AppliedFilters;
  kpiSummary?: {
    totalActive: number | string;
    present: number | string;
    absent: number | string;
    late: number | string;
    avgPresent?: string;
    avgAbsent?: string;
  };
  siteName?: string;
  isDateRangeActive?: boolean;
  reportTitle?: string;
}> = ({ data, dateRange, generatedBy, generatedByRole, targetUserName, targetUserRole, logoUrl, filters, kpiSummary, siteName, isDateRangeActive, reportTitle }) => {
  const isMultiDay = !!isDateRangeActive;

  return (
    <Document>
      <Page size="A4" orientation="landscape" style={basicReportStyles.page}>
        {/* Header */}
        <View style={basicReportStyles.headerRow} fixed>
          <View style={basicReportStyles.headerLeft}>
            <View>
              <Image 
                src={logoUrl || '/paradigm-logo.png'} 
                style={{ height: 26, width: 140, objectFit: 'contain' }} 
              />
              <Text style={[basicReportStyles.brandSubtitle, { marginTop: 3 }]}>
                {(siteName || filters?.site || filters?.company || 'ALL SITES & DEPARTMENTS').toUpperCase()}
              </Text>
            </View>
            {targetUserName && (
              <View style={{ marginTop: 2, marginLeft: 4 }}>
                <Text style={{ fontSize: 8, fontWeight: 'bold', color: '#111827' }}>{targetUserName}</Text>
                {targetUserRole && (
                  <Text style={{ fontSize: 6.5, color: '#6B7280', textTransform: 'uppercase', fontWeight: 'bold' }}>{targetUserRole.replace(/_/g, ' ')}</Text>
                )}
              </View>
            )}
          </View>
          {renderPDFHeaderCenter(filters)}
          <View style={basicReportStyles.headerRight}>
            <Text style={basicReportStyles.title}>{reportTitle || 'Basic Attendance Report'}</Text>
            <Text style={basicReportStyles.subtitle}>
              {(dateRange?.startDate && dateRange?.endDate)
                ? `Period: ${format(dateRange.startDate, 'dd MMM yyyy')}${format(dateRange.startDate, 'yyyy-MM-dd') !== format(dateRange.endDate, 'yyyy-MM-dd') ? ` - ${format(dateRange.endDate, 'dd MMM yyyy')}` : ''}`
                : 'Period: Current'}
            </Text>
            <Text style={basicReportStyles.metaText}>
              Generated: {format(new Date(), 'dd MMM yyyy HH:mm')}
            </Text>
            {generatedBy && (
              <Text style={basicReportStyles.metaText}>Generated by: {generatedBy}{generatedByRole ? ` (${generatedByRole.toUpperCase()})` : ''}</Text>
            )}
          </View>
        </View>

        {/* KPI Summary Banner (if provided) */}
        {kpiSummary && (
          <View style={basicReportStyles.kpiRow} fixed>
            <View style={[basicReportStyles.kpiCard, { backgroundColor: '#F8FAFC', borderColor: '#E2E8F0' }]}>
              <Text style={[basicReportStyles.kpiLabel, { color: '#64748B' }]}>TOTAL ACTIVE</Text>
              <Text style={[basicReportStyles.kpiValue, { color: '#0F172A' }]}>{kpiSummary.totalActive}</Text>
            </View>
            <View style={[basicReportStyles.kpiCard, { backgroundColor: '#F0FDF4', borderColor: '#BBF7D0' }]}>
              <Text style={[basicReportStyles.kpiLabel, { color: '#166534' }]}>{isMultiDay ? 'TOTAL PRESENT MAN-DAYS' : 'PRESENT'}</Text>
              <Text style={[basicReportStyles.kpiValue, { color: '#15803D' }]}>{kpiSummary.present}</Text>
              {kpiSummary.avgPresent ? <Text style={basicReportStyles.kpiSub}>Avg. {kpiSummary.avgPresent}/day</Text> : null}
            </View>
            <View style={[basicReportStyles.kpiCard, { backgroundColor: '#FEF2F2', borderColor: '#FECACA' }]}>
              <Text style={[basicReportStyles.kpiLabel, { color: '#991B1B' }]}>{isMultiDay ? 'TOTAL ABSENT DAYS' : 'ABSENT'}</Text>
              <Text style={[basicReportStyles.kpiValue, { color: '#DC2626' }]}>{kpiSummary.absent}</Text>
              {kpiSummary.avgAbsent ? <Text style={basicReportStyles.kpiSub}>Avg. {kpiSummary.avgAbsent}/day</Text> : null}
            </View>
            <View style={[basicReportStyles.kpiCard, { backgroundColor: '#FFFBEB', borderColor: '#FDE68A' }]}>
              <Text style={[basicReportStyles.kpiLabel, { color: '#92400E' }]}>{isMultiDay ? 'TOTAL OT / LATE' : 'LATE'}</Text>
              <Text style={[basicReportStyles.kpiValue, { color: '#D97706' }]}>{kpiSummary.late}</Text>
            </View>
          </View>
        )}

        {/* Employee Attendance Table */}
        <View style={basicReportStyles.table}>
          {isMultiDay ? (
            /* ── MULTI-DAY DATE RANGE TABLE HEADERS ── */
            <View fixed style={basicReportStyles.tableHeaderRow}>
              <View style={[basicReportStyles.tableColHeader, { width: '3%' }]}><Text style={basicReportStyles.tableCellHeader}>#</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '6%' }]}><Text style={basicReportStyles.tableCellHeader}>Code</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '14%', alignItems: 'flex-start', paddingLeft: 4 }]}><Text style={basicReportStyles.tableCellHeader}>Employee Name</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '12%', alignItems: 'flex-start', paddingLeft: 4 }]}><Text style={basicReportStyles.tableCellHeader}>Dept / Site</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '10%', alignItems: 'flex-start', paddingLeft: 4 }]}><Text style={basicReportStyles.tableCellHeader}>Designation</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '7%' }]}><Text style={basicReportStyles.tableCellHeader}>Shift</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '6%' }]}><Text style={basicReportStyles.tableCellHeader}>Present</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '6%' }]}><Text style={basicReportStyles.tableCellHeader}>Absent</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '5%' }]}><Text style={basicReportStyles.tableCellHeader}>W/O</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '6.5%' }]}><Text style={basicReportStyles.tableCellHeader}>Net Hrs</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '5.5%' }]}><Text style={basicReportStyles.tableCellHeader}>OT Hrs</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '4.5%' }]}><Text style={basicReportStyles.tableCellHeader}>Late</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '5%' }]}><Text style={basicReportStyles.tableCellHeader}>Payable</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '4.5%' }]}><Text style={basicReportStyles.tableCellHeader}>Att %</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '5%', borderRightWidth: 0 }]}><Text style={basicReportStyles.tableCellHeader}>Status</Text></View>
            </View>
          ) : (
            /* ── SINGLE-DAY TABLE HEADERS ── */
            <View fixed style={basicReportStyles.tableHeaderRow}>
              <View style={[basicReportStyles.tableColHeader, { width: '3%' }]}><Text style={basicReportStyles.tableCellHeader}>#</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '6%' }]}><Text style={basicReportStyles.tableCellHeader}>Code</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '14%', alignItems: 'flex-start', paddingLeft: 4 }]}><Text style={basicReportStyles.tableCellHeader}>Employee Name</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '12%', alignItems: 'flex-start', paddingLeft: 4 }]}><Text style={basicReportStyles.tableCellHeader}>Dept / Site</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '10%', alignItems: 'flex-start', paddingLeft: 4 }]}><Text style={basicReportStyles.tableCellHeader}>Designation</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '7.5%' }]}><Text style={basicReportStyles.tableCellHeader}>Shift</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '5%' }]}><Text style={basicReportStyles.tableCellHeader}>In</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '5%' }]}><Text style={basicReportStyles.tableCellHeader}>Out</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '4.5%' }]}><Text style={basicReportStyles.tableCellHeader}>B.In</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '4.5%' }]}><Text style={basicReportStyles.tableCellHeader}>B.Out</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '4.5%' }]}><Text style={basicReportStyles.tableCellHeader}>OT.In</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '4.5%' }]}><Text style={basicReportStyles.tableCellHeader}>OT.Out</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '6%' }]}><Text style={basicReportStyles.tableCellHeader}>Hours</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '4.5%' }]}><Text style={basicReportStyles.tableCellHeader}>Late</Text></View>
              <View style={[basicReportStyles.tableColHeader, { width: '9%', borderRightWidth: 0 }]}><Text style={basicReportStyles.tableCellHeader}>Status</Text></View>
            </View>
          )}

          {/* Rows */}
          {data.map((row, idx) => {
            const badgeStyle = getBasicReportBadgeStyle(row.status);
            const isEven = idx % 2 === 0;
            const rowBg = isEven ? '#FFFFFF' : '#F8FAFC';

            if (isMultiDay) {
              return (
                <View key={idx} wrap={false} style={[basicReportStyles.tableRow, { backgroundColor: rowBg }]}>
                  <View style={[basicReportStyles.tableCol, { width: '3%' }]}><Text style={basicReportStyles.tableCell}>{row.sno || idx + 1}</Text></View>
                  <View style={[basicReportStyles.tableCol, { width: '6%' }]}><Text style={[basicReportStyles.tableCell, { fontWeight: 'bold' }]}>{row.empCode || '-'}</Text></View>
                  <View style={[basicReportStyles.tableCol, { width: '14%', alignItems: 'flex-start', paddingLeft: 4 }]}>
                    <Text style={[basicReportStyles.tableCellLeft, { fontWeight: 'bold' }]}>{row.userName}</Text>
                    {(row.leftDate || row.employeeStatus === 'left') && (
                      <Text style={{ fontSize: 5.5, color: '#DC2626', fontWeight: 'bold' }}>
                        Left{row.leftDate && row.leftDate !== 'Left' ? `: ${row.leftDate}` : ''}
                      </Text>
                    )}
                  </View>
                  <View style={[basicReportStyles.tableCol, { width: '12%', alignItems: 'flex-start', paddingLeft: 4 }]}><Text style={basicReportStyles.tableCellLeft}>{formatDepartment(row.department || row.dept)}</Text></View>
                  <View style={[basicReportStyles.tableCol, { width: '10%', alignItems: 'flex-start', paddingLeft: 4 }]}><Text style={basicReportStyles.tableCellLeft}>{row.designation || '-'}</Text></View>
                  <View style={[basicReportStyles.tableCol, { width: '7%' }]}><Text style={basicReportStyles.tableCell}>{row.shiftCode || row.shiftName || '-'}</Text></View>
                  <View style={[basicReportStyles.tableCol, { width: '6%', backgroundColor: '#F0FDF4' }]}><Text style={[basicReportStyles.tableCell, { fontWeight: 'bold', color: '#15803D' }]}>{row.presentDays ?? '-'}</Text></View>
                  <View style={[basicReportStyles.tableCol, { width: '6%', backgroundColor: '#FEF2F2' }]}><Text style={[basicReportStyles.tableCell, { fontWeight: 'bold', color: '#DC2626' }]}>{row.absentDays ?? '-'}</Text></View>
                  <View style={[basicReportStyles.tableCol, { width: '5%' }]}><Text style={basicReportStyles.tableCell}>{row.woDays ?? '-'}</Text></View>
                  <View style={[basicReportStyles.tableCol, { width: '6.5%' }]}><Text style={[basicReportStyles.tableCell, { fontWeight: 'bold', color: '#0369A1' }]}>{row.totalNetHours || row.duration || '-'}</Text></View>
                  <View style={[basicReportStyles.tableCol, { width: '5.5%' }]}><Text style={[basicReportStyles.tableCell, { color: '#B45309' }]}>{row.totalOtHours || '-'}</Text></View>
                  <View style={[basicReportStyles.tableCol, { width: '4.5%' }]}><Text style={[basicReportStyles.tableCell, { color: '#D97706' }]}>{row.lateDays ? `${row.lateDays}d` : (row.lateMinutes ? `${row.lateMinutes}m` : '-')}</Text></View>
                  <View style={[basicReportStyles.tableCol, { width: '5%' }]}><Text style={[basicReportStyles.tableCell, { fontWeight: 'bold' }]}>{row.payableDays ?? '-'}</Text></View>
                  <View style={[basicReportStyles.tableCol, { width: '4.5%' }]}><Text style={[basicReportStyles.tableCell, { fontWeight: 'bold' }]}>{row.attendanceRate != null ? `${row.attendanceRate}%` : '-'}</Text></View>
                  <View style={[basicReportStyles.tableCol, { width: '5%', borderRightWidth: 0 }]}>
                    <View style={[basicReportStyles.badge, { backgroundColor: badgeStyle.bg, borderColor: badgeStyle.border }]}>
                      <Text style={[basicReportStyles.badgeText, { color: badgeStyle.text }]}>{row.status}</Text>
                    </View>
                  </View>
                </View>
              );
            }

            return (
              <View key={idx} wrap={false} style={[basicReportStyles.tableRow, { backgroundColor: rowBg }]}>
                <View style={[basicReportStyles.tableCol, { width: '3%' }]}><Text style={basicReportStyles.tableCell}>{row.sno || idx + 1}</Text></View>
                <View style={[basicReportStyles.tableCol, { width: '6%' }]}><Text style={[basicReportStyles.tableCell, { fontWeight: 'bold' }]}>{row.empCode || '-'}</Text></View>
                <View style={[basicReportStyles.tableCol, { width: '14%', alignItems: 'flex-start', paddingLeft: 4 }]}>
                  <Text style={[basicReportStyles.tableCellLeft, { fontWeight: 'bold' }]}>{row.userName}</Text>
                  {(row.leftDate || row.employeeStatus === 'left') && (
                    <Text style={{ fontSize: 5.5, color: '#DC2626', fontWeight: 'bold' }}>
                      Left{row.leftDate && row.leftDate !== 'Left' ? `: ${row.leftDate}` : ''}
                    </Text>
                  )}
                </View>
                <View style={[basicReportStyles.tableCol, { width: '12%', alignItems: 'flex-start', paddingLeft: 4 }]}><Text style={basicReportStyles.tableCellLeft}>{formatDepartment(row.department || row.dept)}</Text></View>
                <View style={[basicReportStyles.tableCol, { width: '10%', alignItems: 'flex-start', paddingLeft: 4 }]}><Text style={basicReportStyles.tableCellLeft}>{row.designation || '-'}</Text></View>
                <View style={[basicReportStyles.tableCol, { width: '7.5%' }]}><Text style={basicReportStyles.tableCell}>{row.shiftCode || row.shiftName || '-'}</Text></View>
                <View style={[basicReportStyles.tableCol, { width: '5%' }]}><Text style={[basicReportStyles.tableCell, { color: row.checkIn && row.checkIn !== '-' && row.checkIn !== '—' ? '#15803D' : '#64748B', fontWeight: 'bold' }]}>{row.checkIn || row.pin || '-'}</Text></View>
                <View style={[basicReportStyles.tableCol, { width: '5%' }]}><Text style={basicReportStyles.tableCell}>{row.checkOut || row.pout || '-'}</Text></View>
                <View style={[basicReportStyles.tableCol, { width: '4.5%' }]}><Text style={basicReportStyles.tableCell}>{row.breakIn || '-'}</Text></View>
                <View style={[basicReportStyles.tableCol, { width: '4.5%' }]}><Text style={basicReportStyles.tableCell}>{row.breakOut || '-'}</Text></View>
                <View style={[basicReportStyles.tableCol, { width: '4.5%' }]}><Text style={basicReportStyles.tableCell}>{row.siteOtIn || '-'}</Text></View>
                <View style={[basicReportStyles.tableCol, { width: '4.5%' }]}><Text style={basicReportStyles.tableCell}>{row.siteOtOut || '-'}</Text></View>
                <View style={[basicReportStyles.tableCol, { width: '6%' }]}><Text style={[basicReportStyles.tableCell, { fontWeight: 'bold', color: '#0F172A' }]}>{row.duration || row.wh || '-'}</Text></View>
                <View style={[basicReportStyles.tableCol, { width: '4.5%' }]}><Text style={[basicReportStyles.tableCell, { color: '#D97706', fontWeight: 'bold' }]}>{row.lateMinutes && row.lateMinutes !== 0 && row.lateMinutes !== '0' ? `+${row.lateMinutes}m` : '-'}</Text></View>
                <View style={[basicReportStyles.tableCol, { width: '9%', borderRightWidth: 0 }]}>
                  <View style={[basicReportStyles.badge, { backgroundColor: badgeStyle.bg, borderColor: badgeStyle.border }]}>
                    <Text style={[basicReportStyles.badgeText, { color: badgeStyle.text }]}>{row.status}</Text>
                  </View>
                </View>
              </View>
            );
          })}
        </View>

        {/* Footer */}
        <View style={basicReportStyles.footer} fixed>
          <Text style={basicReportStyles.footerText}>Paradigm Services - Confidential Attendance Report</Text>
          <Text style={basicReportStyles.footerText} render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
};

export interface MonthlyReportRow {
  userName: string;
  role?: string;
  gender?: string;
  employeeId?: string;
  userId?: string;
  workedWeekOffDays?: number;
  statuses: string[];
  presentDays: number;
  halfDays: number;
  absentDays: number;
  weekOffs: number;
  holidays: number;
  weekendPresents: number;
  holidayPresents: number;
  totalPayableDays: number;
  sickLeaves: number;
  earnedLeaves: number;
  floatingHolidays: number;
  blueLeaves?: number;
  pinkLeaves?: number;
  compOffs: number;
  lossOfPays: number;
  workFromHomeDays: number;
  overtimeDays: number;
  dailyData?: any[];
}

export const MonthlyReportDocument: React.FC<{
  data: any[];
  dateRange: { startDate: Date; endDate: Date };
  generatedBy?: string;
  generatedByRole?: string;
  targetUserName?: string;
  targetUserRole?: string;
  logoUrl?: string;
  days: Date[];
  filters?: AppliedFilters;
}> = ({ data, dateRange, generatedBy, generatedByRole, targetUserName, targetUserRole, logoUrl, days, filters }) => {
  const getStatusColor = (s: string) => {
    if (s.includes('+')) return '#0D9488';
    if (s === 'P' || s === 'Present' || s === 'H/P' || s === 'W/P' || s === 'W/H' || s === 'WH' || s === 'WFH' || s === 'BL/P' || s === 'PL/P') return '#059669';
    if (s === 'A' || s === 'Absent') return '#DC2626';
    if (s === 'W/O' || s === 'Weekly Off') return '#64748B';
    if (s === 'H' || s === 'Holiday') return '#4F46E5';
    if (s.includes('F/H')) return '#CA8A04';
    if (s.includes('S/L') || s.includes('E/L') || s.includes('C/O')) return '#7C3AED';
    if (s.includes('LOP')) return '#DC2626';
    return '#475569';
  };

  const getStatusBg = (s: string) => {
    if (s.includes('+')) return '#F0FDFA';
    if (s === 'P' || s === 'Present' || s === 'H/P' || s === 'W/P' || s === 'W/H' || s === 'WH' || s === 'WFH' || s === 'BL/P' || s === 'PL/P') return '#ECFDF5';
    if (s === 'A' || s === 'Absent') return '#FEF2F2';
    if (s === 'W/O' || s === 'Weekly Off') return '#F8FAFC';
    if (s === 'H' || s === 'Holiday') return '#EEF2FF';
    if (s.includes('F/H')) return '#FEF9C3';
    return '#FFFFFF';
  };

  return (
    <Document>
      {data.map((employee, empIdx) => (
        <Page key={empIdx} size="A3" orientation="landscape" style={[styles.page, { padding: '30 20' }]}>
          {/* Header — Premium Paradigm Green Theme */}
          <View style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            borderBottomWidth: 2,
            borderBottomColor: '#006B3F',
            paddingBottom: 10,
            marginBottom: 15
          }}>
            {/* Left — Logo + Branding */}
            <View style={{ width: '30%' }}>
              {logoUrl && <Image src={logoUrl} style={{ height: 34, width: 'auto', marginBottom: 4 }} />}
              <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#006B3F', letterSpacing: 0.5 }}>PARADIGM SERVICES™</Text>
              {targetUserName && (
                <View style={{ marginTop: 3 }}>
                  <Text style={{ fontSize: 9, fontWeight: 'bold', color: '#0F172A' }}>{targetUserName}</Text>
                  {targetUserRole && (
                    <Text style={{ fontSize: 7, color: '#64748B', textTransform: 'uppercase', fontWeight: 'bold', marginTop: 2 }}>{targetUserRole.replace(/_/g, ' ')}</Text>
                  )}
                </View>
              )}
            </View>
            {/* Center — Filter / Site badge */}
            <View style={{ width: '34%', alignItems: 'center', justifyContent: 'center' }}>
              {renderPDFHeaderCenter(filters)}
            </View>
            {/* Right — Title + Dates + Meta */}
            <View style={{ width: '36%', alignItems: 'flex-end' }}>
              <Text style={{ fontSize: 15, fontWeight: 'bold', color: '#0F172A', textAlign: 'right', textTransform: 'uppercase' }}>Work Hours</Text>
              <Text style={{ fontSize: 8.5, fontWeight: 'bold', color: '#006B3F', textAlign: 'right' }}>Attendance Report</Text>
              <View style={{ marginTop: 3, paddingTop: 3, borderTopWidth: 0.5, borderTopColor: '#E2E8F0', width: '100%', alignItems: 'flex-end' }}>
                <Text style={{ fontSize: 7.5, color: '#374151', fontWeight: 'bold', textAlign: 'right' }}>
                  Billing Cycle: {format(dateRange.startDate, 'dd MMM yyyy')} – {format(dateRange.endDate, 'dd MMM yyyy')}
                </Text>
                {generatedBy && (
                  <Text style={{ fontSize: 6.5, color: '#94A3B8', marginTop: 2, textAlign: 'right' }}>
                    By: {generatedBy}{generatedByRole ? ` (${generatedByRole.toUpperCase()})` : ''}  ·  {format(new Date(), 'dd MMM yyyy')}
                  </Text>
                )}
              </View>
            </View>
          </View>

          {/* Employee Info & Metrics Row */}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 15 }}>
            <View>
              <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#0F172A' }}>{employee.userName || employee.employeeName}</Text>
              <Text style={{ fontSize: 9, color: '#64748B' }}>Role: {employee.role?.replace(/_/g, ' ') || 'N/A'}</Text>
            </View>

            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={styles.metricCard}>
                <Text style={styles.metricLabel}>Net Work</Text>
                <Text style={styles.metricValue}>{(employee.totalNetWorkDuration || 0).toFixed(2)} Hrs</Text>
              </View>
              <View style={styles.metricCard}>
                <Text style={styles.metricLabel}>Total OT</Text>
                <Text style={styles.metricValue}>{(employee.totalOT || 0).toFixed(2)} Hrs</Text>
              </View>
              <View style={styles.metricCard}>
                <Text style={styles.metricLabel}>Avg Hrs/Day</Text>
                <Text style={styles.metricValue}>{(employee.averageWorkingHrs || 0).toFixed(2)} Hrs</Text>
              </View>
              <View style={styles.payableDaysCard}>
                <Text style={styles.payableDaysLabel}>Payable Days</Text>
                <Text style={styles.payableDaysValue}>{employee.totalPayableDays}</Text>
              </View>
            </View>
          </View>

          {/* Attendance Distribution */}
          <View style={{ flexDirection: 'row', gap: 6, marginBottom: 15, flexWrap: 'wrap' }}>
            <View style={[styles.attendanceBadge, { backgroundColor: '#ECFDF5', borderColor: '#10B981', color: '#065F46' }]}>
              <Text>Present {employee.presentDays}</Text>
            </View>
            <View style={[styles.attendanceBadge, { backgroundColor: '#FEF2F2', borderColor: '#EF4444', color: '#991B1B' }]}>
              <Text>Absent {employee.absentDays}</Text>
            </View>
            <View style={[styles.attendanceBadge, { backgroundColor: '#F8FAFC', borderColor: '#94A3B8', color: '#1E293B' }]}>
              <Text>W/O {employee.weekOffs}</Text>
            </View>
            <View style={[styles.attendanceBadge, { backgroundColor: '#EEF2FF', borderColor: '#6366F1', color: '#3730A3' }]}>
              <Text>Holiday {employee.holidays}</Text>
            </View>
            <View style={[styles.attendanceBadge, { backgroundColor: '#F5F3FF', borderColor: '#8B5CF6', color: '#4C1D95' }]}>
              <Text>Leave {employee.leaves}</Text>
            </View>
            {employee.lossOfPays > 0 && (
              <View style={[styles.attendanceBadge, { backgroundColor: '#FFF1F2', borderColor: '#F43F5E', color: '#881337' }]}>
                <Text>LOP {employee.lossOfPays}</Text>
              </View>
            )}
            {employee.floatingHolidays > 0 && (
              <View style={[styles.attendanceBadge, { backgroundColor: '#FEF9C3', borderColor: '#EAB308', color: '#854D0E' }]}>
                <Text>F/H {employee.floatingHolidays}</Text>
              </View>
            )}
          </View>

          {/* Detailed Matrix Table */}
          <View style={{ borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 4, overflow: 'hidden' }}>
            {/* Table Header - Day Numbers */}
            <View style={{ flexDirection: 'row', backgroundColor: '#F8FAFC', borderBottomWidth: 1, borderBottomColor: '#E2E8F0' }}>
              <View style={[styles.matrixRowLabel, { backgroundColor: '#F1F5F9' }]}><Text>Date</Text></View>
              {days.map((d, i) => (
                <View key={i} style={styles.matrixCell}><Text style={{ fontWeight: 'bold' }}>{format(d, 'd')}</Text></View>
              ))}
            </View>

            {/* Row: Status */}
            <View style={{ flexDirection: 'row' }}>
              <View style={styles.matrixRowLabel}><Text>Status</Text></View>
              {employee.dailyData?.map((d: any, i: number) => (
                <View key={i} style={[styles.matrixCell, { backgroundColor: getStatusBg(d.status) }]}>
                  <Text style={{ color: getStatusColor(d.status), fontWeight: 'bold' }}>{d.status}</Text>
                </View>
              )) || days.map((_, i) => <View key={i} style={styles.matrixCell}><Text>-</Text></View>)}
            </View>

            {/* Row: In Time */}
            <View style={{ flexDirection: 'row' }}>
              <View style={styles.matrixRowLabel}><Text>In Time</Text></View>
              {employee.dailyData?.map((d: any, i: number) => (
                <View key={i} style={styles.matrixCell}><Text>{d.inTime || '-'}</Text></View>
              )) || days.map((_, i) => <View key={i} style={styles.matrixCell}><Text>-</Text></View>)}
            </View>

            {/* Row: Out Time */}
            <View style={{ flexDirection: 'row' }}>
              <View style={styles.matrixRowLabel}><Text>Out Time</Text></View>
              {employee.dailyData?.map((d: any, i: number) => (
                <View key={i} style={styles.matrixCell}><Text>{d.outTime || '-'}</Text></View>
              )) || days.map((_, i) => <View key={i} style={styles.matrixCell}><Text>-</Text></View>)}
            </View>

            {/* Row: Perm Dur */}
            <View style={{ flexDirection: 'row' }}>
              <View style={styles.matrixRowLabel}><Text>Perm Dur</Text></View>
              {employee.dailyData?.map((d: any, i: number) => (
                <View key={i} style={styles.matrixCell}><Text>{d.permDuration || '-'}</Text></View>
              )) || days.map((_, i) => <View key={i} style={styles.matrixCell}><Text>-</Text></View>)}
            </View>

            {/* Row: Gross Dur */}
            <View style={{ flexDirection: 'row' }}>
              <View style={styles.matrixRowLabel}><Text>Gross Dur</Text></View>
              {employee.dailyData?.map((d: any, i: number) => (
                <View key={i} style={styles.matrixCell}><Text>{d.grossDuration || '-'}</Text></View>
              )) || days.map((_, i) => <View key={i} style={styles.matrixCell}><Text>-</Text></View>)}
            </View>

            {/* Row: Net Worked */}
            <View style={{ flexDirection: 'row' }}>
              <View style={styles.matrixRowLabel}><Text>Net Worked</Text></View>
              {employee.dailyData?.map((d: any, i: number) => (
                <View key={i} style={styles.matrixCell}><Text style={{ fontWeight: 'bold' }}>{d.netWorkedHours || '-'}</Text></View>
              )) || days.map((_, i) => <View key={i} style={styles.matrixCell}><Text>-</Text></View>)}
            </View>

            {/* Row: OT */}
            <View style={{ flexDirection: 'row' }}>
              <View style={styles.matrixRowLabel}><Text>OT</Text></View>
              {employee.dailyData?.map((d: any, i: number) => (
                <View key={i} style={styles.matrixCell}><Text style={{ color: d.ot && d.ot !== '-' ? '#2563EB' : '#64748B' }}>{d.ot || '-'}</Text></View>
              )) || days.map((_, i) => <View key={i} style={styles.matrixCell}><Text>-</Text></View>)}
            </View>

            {/* Row: Shift */}
            <View style={{ flexDirection: 'row' }}>
              <View style={[styles.matrixRowLabel, { borderBottomWidth: 0 }]}><Text>Shift</Text></View>
              {employee.dailyData?.map((d: any, i: number) => (
                <View key={i} style={[styles.matrixCell, { borderBottomWidth: 0 }]}><Text>{d.shift || '-'}</Text></View>
              )) || days.map((_, i) => <View key={i} style={[styles.matrixCell, { borderBottomWidth: 0 }]}><Text>-</Text></View>)}
            </View>
          </View>

          {renderPDFNotationReference()}

          {/* Footer Metadata */}
          <View style={{ marginTop: 15, flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: '#F1F5F9', paddingTop: 8 }}>
            <View style={{ flexDirection: 'row', gap: 15 }}>
              <Text style={{ fontSize: 7, color: '#94A3B8' }}>AVG WORKING HOURS: {employee.averageWorkingHrs?.toFixed(1) || 0}H</Text>
              <Text style={{ fontSize: 7, color: '#94A3B8' }}>
                GENERATED BY: {generatedBy?.toUpperCase() || 'SYSTEM'} 
                {generatedByRole ? ` (${generatedByRole.toUpperCase()})` : ''}
              </Text>
            </View>
            <Text style={{ fontSize: 7, color: '#94A3B8' }}>Page {empIdx + 1} of {data.length}</Text>
          </View>
        </Page>
      ))}
    </Document>
  );
};

export const FieldReportDocument: React.FC<{
  report: any;
  template: any;
  logoUrl?: string;
}> = ({ report, template, logoUrl }) => {
  return (
    <Document>
      <Page size="A4" style={styles.page}>
        <View style={styles.gmcHeader}>
          <View>
            <Text style={styles.gmcTitle}>Field Report</Text>
            <Text style={styles.metaText}>Paradigm Office Services • Digital Audit Record</Text>
          </View>
          <View style={{ textAlign: 'right' }}>
            <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#006B3F' }}>ID: {report.id.substring(0, 8).toUpperCase()}</Text>
            <Text style={styles.metaText}>Date: {format(new Date(report.createdAt), 'PPPP')}</Text>
          </View>
        </View>

        <View style={styles.detailBlock}>
          <View style={styles.detailItem}>
            <Text style={styles.detailLabel}>Submitter</Text>
            <Text style={styles.detailValue}>{report.userName}</Text>
            <Text style={styles.metaText}>Visit: {format(new Date(report.visitStartTime), 'HH:mm')} - {format(new Date(report.visitEndTime), 'HH:mm')}</Text>
          </View>
          <View style={styles.detailItem}>
            <Text style={styles.detailLabel}>Site Context</Text>
            <Text style={styles.detailValue}>{report.siteName}</Text>
            <Text style={styles.metaText}>{report.jobType} | {report.assetArea}</Text>
          </View>
        </View>

        <Text style={[styles.title, { fontSize: 14, marginBottom: 10, borderLeft: '4 solid #006B3F', paddingLeft: 10 }]}>Checklist Summary</Text>

        {template?.sections.map((section: any) => (
          <View key={section.id} wrap={false} style={{ marginBottom: 15 }}>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>{section.title}</Text>
            </View>
            {section.items.map((item: any) => {
              const resp = report.responses[item.id];
              const isNo = resp?.value === 'No';
              const isYes = resp?.value === 'Yes';
              const color = isNo ? '#DC2626' : isYes ? '#059669' : '#6B7280';
              const bg = isNo ? '#FEF2F2' : isYes ? '#ECFDF5' : '#F9FAFB';

              return (
                <View key={item.id} style={{ marginBottom: 5 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: '#E5E7EB', paddingBottom: 5 }}>
                    <Text style={{ fontSize: 10, color: '#4B5563', flex: 1 }}>{item.label}</Text>
                    <View style={{ backgroundColor: bg, padding: '2 6', borderRadius: 4 }}>
                      <Text style={{ fontSize: 9, fontWeight: 'bold', color: color }}>{String(resp?.value || 'N/A').toUpperCase()}</Text>
                    </View>
                  </View>
                  {resp?.remarks && (
                    <View style={styles.noteBlock}>
                      <Text style={styles.noteText}><Text style={{ fontWeight: 'bold' }}>Note:</Text> {resp.remarks}</Text>
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        ))}

        <View wrap={false} style={{ marginTop: 20 }}>
          <Text style={[styles.title, { fontSize: 14, marginBottom: 10, borderLeft: '4 solid #006B3F', paddingLeft: 10 }]}>Management Review</Text>
          <View style={[styles.detailItem, { backgroundColor: '#F9FAFB', borderWidth: 1, borderColor: '#E5E7EB' }]}>
            <Text style={{ fontSize: 11, lineHeight: 1.5, color: '#374151' }}>{report.summary}</Text>
            {report.userRemarks && (
              <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#D1D5DB', borderTopStyle: 'dashed' }}>
                <Text style={{ fontSize: 8, fontWeight: 'bold', color: '#006B3F', textTransform: 'uppercase' }}>Staff Final Remarks</Text>
                <Text style={{ fontSize: 10, color: '#111827', marginTop: 3 }}>{report.userRemarks}</Text>
              </View>
            )}
          </View>
        </View>

        <Text style={styles.footer} render={({ pageNumber, totalPages }) => (
          `Paradigm Services - Field Report - Page ${pageNumber} of ${totalPages}`
        )} fixed />
      </Page>
    </Document>
  );
};

export const GMCSubmissionDocument: React.FC<{
  sub: any;
}> = ({ sub }) => {
  return (
    <Document>
      <Page size="A4" style={styles.page}>
        <View style={styles.gmcHeader}>
          <View>
            <Text style={styles.gmcTitle}>GMC Enrollment Receipt</Text>
            <Text style={styles.metaText}>PARADIGM SERVICES - SECURE SUBMISSION</Text>
          </View>
          <View style={{ textAlign: 'right' }}>
            <Text style={styles.metaText}>SUBMISSION ID</Text>
            <Text style={{ fontSize: 12, fontWeight: 'bold' }}>#{sub.id.substring(0, 8).toUpperCase()}</Text>
          </View>
        </View>

        <View style={styles.detailBlock}>
          <View style={{ flex: 1 }}>
            <Text style={styles.detailLabel}>Member Identity</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
               <View style={{ width: '100%', marginBottom: 5 }}>
                  <Text style={styles.metaText}>FULL NAME</Text>
                  <Text style={{ fontSize: 14, fontWeight: 'bold' }}>{sub.employeeName}</Text>
               </View>
               <View style={{ width: '45%' }}>
                  <Text style={styles.metaText}>EMPLOYEE ID</Text>
                  <Text style={styles.detailValue}>{sub.employeeId}</Text>
               </View>
               <View style={{ width: '45%' }}>
                  <Text style={styles.metaText}>DESIGNATION</Text>
                  <Text style={styles.detailValue}>{sub.designation}</Text>
               </View>
               <View style={{ width: '45%' }}>
                  <Text style={styles.metaText}>DOB</Text>
                  <Text style={styles.detailValue}>{sub.dob}</Text>
               </View>
               <View style={{ width: '45%' }}>
                  <Text style={styles.metaText}>GENDER</Text>
                  <Text style={styles.detailValue}>{sub.gender}</Text>
               </View>
            </View>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.detailLabel}>Assignment Details</Text>
            <View style={{ gap: 8 }}>
               <View>
                  <Text style={styles.metaText}>COMPANY/ORG</Text>
                  <Text style={{ fontSize: 14, fontWeight: 'bold' }}>{sub.companyName}</Text>
               </View>
               <View>
                  <Text style={styles.metaText}>PRIMARY SITE</Text>
                  <Text style={{ fontSize: 14, fontWeight: 'bold' }}>{sub.siteName}</Text>
               </View>
               <View>
                  <Text style={styles.metaText}>MARITAL STATUS</Text>
                  <Text style={styles.detailValue}>{sub.maritalStatus}</Text>
               </View>
            </View>
          </View>
        </View>

        <View style={styles.planBox}>
          <View>
            <Text style={[styles.metaText, { color: '#006B3F' }]}>COVERAGE TIER</Text>
            <Text style={{ fontSize: 20, fontWeight: 'bold', color: '#006B3F' }}>{sub.planName}</Text>
          </View>
          <View style={{ borderLeftWidth: 1, borderLeftColor: '#006B3F', paddingLeft: 20, flex: 1, marginLeft: 20 }}>
            <Text style={styles.metaText}>MONTHLY PREMIUM</Text>
            <Text style={{ fontSize: 20, fontWeight: 'bold' }}>₹{sub.premiumAmount}</Text>
          </View>
        </View>

        {(sub.maritalStatus === 'Married' || (sub.children && sub.children.length > 0)) && (
          <View style={{ marginBottom: 20 }}>
            <Text style={styles.detailLabel}>Family Declarations</Text>
            <View style={styles.table}>
              <View style={[styles.tableRow, { backgroundColor: '#f2f2f2' }]}>
                <View style={[styles.tableColHeader, { flex: 1 }]}><Text style={styles.tableCellHeader}>Relation</Text></View>
                <View style={[styles.tableColHeader, { flex: 2 }]}><Text style={styles.tableCellHeader}>Name</Text></View>
                <View style={[styles.tableColHeader, { flex: 1 }]}><Text style={styles.tableCellHeader}>DOB</Text></View>
              </View>
              {sub.maritalStatus === 'Married' && sub.spouseName && (
                <View style={styles.tableRow}>
                  <View style={[styles.tableCol, { flex: 1 }]}><Text style={styles.tableCell}>Spouse</Text></View>
                  <View style={[styles.tableCol, { flex: 2 }]}><Text style={styles.tableCell}>{sub.spouseName} ({sub.spouseGender})</Text></View>
                  <View style={[styles.tableCol, { flex: 1 }]}><Text style={styles.tableCell}>{sub.spouseDob}</Text></View>
                </View>
              )}
              {sub.children?.map((child: any, idx: number) => (
                <View key={idx} style={styles.tableRow}>
                  <View style={[styles.tableCol, { flex: 1 }]}><Text style={styles.tableCell}>Child {idx + 1}</Text></View>
                  <View style={[styles.tableCol, { flex: 2 }]}><Text style={styles.tableCell}>{child.name} ({child.gender})</Text></View>
                  <View style={[styles.tableCol, { flex: 1 }]}><Text style={styles.tableCell}>{child.dob}</Text></View>
                </View>
              ))}
            </View>
          </View>
        )}

        {(sub.fatherName || sub.motherName) && (
          <View style={{ marginBottom: 20 }}>
            <Text style={styles.detailLabel}>Parental Declarations</Text>
            <View style={{ flexDirection: 'row', gap: 10 }}>
               {sub.fatherName && (
                 <View style={[styles.detailItem, { backgroundColor: '#F9FAFB' }]}>
                    <Text style={styles.metaText}>FATHER'S NAME</Text>
                    <Text style={styles.detailValue}>{sub.fatherName} ({sub.fatherGender})</Text>
                    <Text style={styles.metaText}>DOB: {sub.fatherDob || '—'}</Text>
                 </View>
               )}
               {sub.motherName && (
                 <View style={[styles.detailItem, { backgroundColor: '#F9FAFB' }]}>
                    <Text style={styles.metaText}>MOTHER'S NAME</Text>
                    <Text style={styles.detailValue}>{sub.motherName} ({sub.motherGender})</Text>
                    <Text style={styles.metaText}>DOB: {sub.motherDob || '—'}</Text>
                 </View>
               )}
            </View>
          </View>
        )}

        <View style={{ marginTop: 'auto', textAlign: 'center', borderTopWidth: 1, borderTopColor: '#E5E7EB', paddingTop: 20 }}>
          <Text style={{ fontSize: 9, color: '#9CA3AF', marginBottom: 5 }}>Verified Enrollment Receipt • Digitally Generated</Text>
          <Text style={{ fontSize: 8, color: '#9CA3AF' }}>Submission ID: {sub.id}</Text>
        </View>
      </Page>
    </Document>
  );
};
export interface SiteOtDataRow {
  userName: string;
  date: string;
  siteOtIn: string | null;
  siteOtOut: string | null;
  duration: string | null;
  locationName?: string;
}

export const SiteOtReportDocument: React.FC<{ 
  data: SiteOtDataRow[]; 
  dateRange: { startDate: Date; endDate: Date }; 
  generatedBy?: string;
  generatedByRole?: string;
  targetUserName?: string;
  targetUserRole?: string;
  logoUrl?: string;
  filters?: AppliedFilters;
}> = ({ data, dateRange, generatedBy, generatedByRole, targetUserName, targetUserRole, logoUrl, filters }) => {
  const rowsPerPage = 14;
  const pages: SiteOtDataRow[][] = [];
  for (let i = 0; i < data.length; i += rowsPerPage) {
    pages.push(data.slice(i, i + rowsPerPage));
  }

  return (
    <Document>
      {pages.map((pageData, pageIndex) => (
        <Page key={pageIndex} size="A4" orientation="landscape" style={[styles.page, { padding: '28 32' }]}>
          {/* Header */}
          <View style={[styles.header, { marginBottom: 12, paddingBottom: 8 }]} fixed>
            <View style={styles.headerLeft}>
              {logoUrl ? <Image src={logoUrl} style={styles.logo} /> : null}
              {targetUserName && (
                <View style={{ marginTop: 8 }}>
                  <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#111827' }}>{targetUserName}</Text>
                  {targetUserRole && (
                    <Text style={{ fontSize: 8, color: '#6B7280', textTransform: 'uppercase', fontWeight: 'bold', marginTop: 2 }}>{targetUserRole.replace(/_/g, ' ')}</Text>
                  )}
                </View>
              )}
            </View>
            {renderPDFHeaderCenter(filters)}
            <View style={styles.headerRight}>
              <Text style={styles.title}>Site OT Attendance Report</Text>
              <Text style={styles.subtitle}>
                {(dateRange?.startDate && dateRange?.endDate) ? `Billing Cycle: ${format(dateRange.startDate, 'dd MMM yyyy')} - ${format(dateRange.endDate, 'dd MMM yyyy')}` : 'Billing Cycle: Not Specified'}
              </Text>
              <Text style={styles.metaText}>
                Generated: {format(new Date(), 'dd MMM yyyy HH:mm')}
              </Text>
              {generatedBy && (
                <View style={{ marginTop: 4 }}>
                  <Text style={styles.metaText}>Generated by: {generatedBy}</Text>
                  {generatedByRole && (
                    <Text style={[styles.metaText, { fontSize: 8, textTransform: 'uppercase' }]}>{generatedByRole}</Text>
                  )}
                </View>
              )}
            </View>
          </View>

          {/* Table */}
          <View style={styles.table}>
            <View fixed style={[styles.tableRow, { backgroundColor: '#f2f2f2' }]}>
              <View style={[styles.tableColHeader, { width: '25%' }]}><Text style={styles.tableCellHeader}>Employee Name</Text></View>
              <View style={[styles.tableColHeader, { width: '15%' }]}><Text style={styles.tableCellHeader}>Date</Text></View>
              <View style={[styles.tableColHeader, { width: '15%' }]}><Text style={styles.tableCellHeader}>Site OT In</Text></View>
              <View style={[styles.tableColHeader, { width: '15%' }]}><Text style={styles.tableCellHeader}>Site OT Out</Text></View>
              <View style={[styles.tableColHeader, { width: '15%' }]}><Text style={styles.tableCellHeader}>Duration</Text></View>
              <View style={[styles.tableColHeader, { width: '15%' }]}><Text style={styles.tableCellHeader}>Location</Text></View>
            </View>
            {pageData.map((row, idx) => (
              <View key={idx} wrap={false} style={[styles.tableRow, { backgroundColor: idx % 2 === 0 ? '#fff' : '#fafafa' }]}>
                <View style={[styles.tableCol, { width: '25%' }]}><Text style={styles.tableCell}>{row.userName}</Text></View>
                <View style={[styles.tableCol, { width: '15%' }]}><Text style={styles.tableCell}>{format(new Date(row.date.replace(/-/g, '/')), 'dd MMM yyyy')}</Text></View>
                <View style={[styles.tableCol, { width: '15%' }]}><Text style={styles.tableCell}>{row.siteOtIn || '-'}</Text></View>
                <View style={[styles.tableCol, { width: '15%' }]}><Text style={styles.tableCell}>{row.siteOtOut || '-'}</Text></View>
                <View style={[styles.tableCol, { width: '15%' }]}><Text style={styles.tableCell}>{row.duration || '-'}</Text></View>
                <View style={[styles.tableCol, { width: '15%' }]}><Text style={styles.tableCell}>{row.locationName || '-'}</Text></View>
              </View>
            ))}
          </View>

          {/* Footer */}
          <Text style={styles.footer} render={({ pageNumber, totalPages }) => (
            `Paradigm Services - Confidential Report - Page ${pageNumber} of ${totalPages}`
          )} fixed />
        </Page>
      ))}
    </Document>
  );
};

export interface AttendanceLogDataRow {
  userName: string;
  date: string;
  time: string;
  type: string;
  locationName: string;
  device?: string;
  photoUrl?: string;
  isCached?: boolean;
  cachedAt?: string;
  isAutoCheckout?: boolean;
}

export const AttendanceLogDocument: React.FC<{
  data: AttendanceLogDataRow[];
  dateRange: { startDate: Date; endDate: Date };
  generatedBy?: string;
  generatedByRole?: string;
  targetUserName?: string;
  targetUserRole?: string;
  logoUrl?: string;
  filters?: AppliedFilters;
}> = ({ data, dateRange, generatedBy, generatedByRole, targetUserName, targetUserRole, logoUrl, filters }) => {
  const rowsPerPage = 14;
  const pages: AttendanceLogDataRow[][] = [];
  for (let i = 0; i < data.length; i += rowsPerPage) {
    pages.push(data.slice(i, i + rowsPerPage));
  }

  return (
    <Document>
      {pages.map((pageData, pageIndex) => (
        <Page key={pageIndex} size="A4" orientation="landscape" style={[styles.page, { padding: '28 32' }]}>
          <View style={[styles.header, { marginBottom: 12, paddingBottom: 8 }]} fixed>
            <View style={styles.headerLeft}>
              {logoUrl && <Image src={logoUrl} style={styles.logo} />}
              {targetUserName && (
                <View style={{ marginTop: 8 }}>
                  <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#111827' }}>{targetUserName}</Text>
                  {targetUserRole && (
                    <Text style={{ fontSize: 8, color: '#6B7280', textTransform: 'uppercase', fontWeight: 'bold', marginTop: 2 }}>{targetUserRole.replace(/_/g, ' ')}</Text>
                  )}
                </View>
              )}
            </View>
            {renderPDFHeaderCenter(filters)}
            <View style={styles.headerRight}>
              <Text style={styles.title}>Detailed Attendance Log</Text>
              <Text style={styles.subtitle}>
                {(dateRange?.startDate && dateRange?.endDate) ? `Billing Cycle: ${format(dateRange.startDate, 'dd MMM yyyy')} - ${format(dateRange.endDate, 'dd MMM yyyy')}` : 'Billing Cycle: Not Specified'}
              </Text>
              <Text style={styles.metaText}>Generated: {format(new Date(), 'dd MMM yyyy HH:mm')}</Text>
              {generatedBy && (
                <View style={{ marginTop: 4 }}>
                  <Text style={styles.metaText}>By: {generatedBy}</Text>
                  {generatedByRole && (
                    <Text style={[styles.metaText, { fontSize: 8, textTransform: 'uppercase' }]}>{generatedByRole}</Text>
                  )}
                </View>
              )}
            </View>
          </View>

          <View style={styles.table}>
            <View fixed style={[styles.tableRow, { backgroundColor: '#f2f2f2' }]}>
              <View style={[styles.tableColHeader, { width: '20%' }]}><Text style={styles.tableCellHeader}>Employee</Text></View>
              <View style={[styles.tableColHeader, { width: '12%' }]}><Text style={styles.tableCellHeader}>Date</Text></View>
              <View style={[styles.tableColHeader, { width: '10%' }]}><Text style={styles.tableCellHeader}>Time</Text></View>
              <View style={[styles.tableColHeader, { width: '10%' }]}><Text style={styles.tableCellHeader}>Type</Text></View>
              <View style={[styles.tableColHeader, { width: '28%' }]}><Text style={styles.tableCellHeader}>Location</Text></View>
              <View style={[styles.tableColHeader, { width: '20%' }]}><Text style={styles.tableCellHeader}>Device Info</Text></View>
            </View>
            {pageData.map((row, idx) => (
              <View key={idx} wrap={false} style={[styles.tableRow, { backgroundColor: idx % 2 === 0 ? '#fff' : '#fafafa' }]}>
                <View style={[styles.tableCol, { width: '20%' }]}><Text style={styles.tableCellLeft}>{row.userName}</Text></View>
                <View style={[styles.tableCol, { width: '12%' }]}><Text style={styles.tableCell}>{row.date}</Text></View>
                <View style={[styles.tableCol, { width: '10%' }]}><Text style={styles.tableCell}>{row.time}</Text></View>
                <View style={[styles.tableCol, { width: '10%' }]}><Text style={[styles.tableCell, { fontWeight: 'bold' }]}>{row.type.toUpperCase()}</Text></View>
                <View style={[styles.tableCol, { width: '28%' }]}><Text style={styles.tableCellLeft}>{row.locationName}</Text></View>
                <View style={[styles.tableCol, { width: '20%' }]}><Text style={styles.tableCell}>{row.device || '-'}</Text></View>
              </View>
            ))}
          </View>

          <Text style={styles.footer} render={({ pageNumber, totalPages }) => (
            `Paradigm Services - Detailed Logs - Page ${pageNumber} of ${totalPages}`
          )} fixed />
        </Page>
      ))}
    </Document>
  );
};

export interface WorkHoursReportDataRow {
  userName: string;
  department: string;
  totalDays: number;
  presentDays: number;
  totalWorkingHours: number;
  avgWorkingHours: number;
  otHours: number;
}

export const WorkHoursReportDocument: React.FC<{
  data: WorkHoursReportDataRow[];
  dateRange: { startDate: Date; endDate: Date };
  generatedBy?: string;
  generatedByRole?: string;
  targetUserName?: string;
  targetUserRole?: string;
  logoUrl?: string;
  filters?: AppliedFilters;
}> = ({ data, dateRange, generatedBy, generatedByRole, targetUserName, targetUserRole, logoUrl, filters }) => {
  const rowsPerPage = 20;
  const pages: WorkHoursReportDataRow[][] = [];
  for (let i = 0; i < data.length; i += rowsPerPage) {
    pages.push(data.slice(i, i + rowsPerPage));
  }

  return (
    <Document>
      {pages.map((pageData, pageIndex) => (
        <Page key={pageIndex} size="A4" style={styles.page}>
          <View style={styles.header} fixed>
            <View style={styles.headerLeft}>
              {logoUrl && <Image src={logoUrl} style={styles.logo} />}
              {targetUserName && (
                <View style={{ marginTop: 8 }}>
                  <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#111827' }}>{targetUserName}</Text>
                  {targetUserRole && (
                    <Text style={{ fontSize: 8, color: '#6B7280', textTransform: 'uppercase', fontWeight: 'bold', marginTop: 2 }}>{targetUserRole.replace(/_/g, ' ')}</Text>
                  )}
                </View>
              )}
            </View>
            {renderPDFHeaderCenter(filters)}
            <View style={styles.headerRight}>
              <Text style={styles.title}>Monthly Work Hours Report</Text>
              <Text style={styles.subtitle}>
                {(dateRange?.startDate && dateRange?.endDate) ? `Billing Cycle: ${format(dateRange.startDate, 'dd MMM yyyy')} - ${format(dateRange.endDate, 'dd MMM yyyy')}` : 'Billing Cycle: Not Specified'}
              </Text>
              <Text style={styles.metaText}>Generated: {format(new Date(), 'dd MMM yyyy HH:mm')}</Text>
              {generatedBy && (
                <View style={{ marginTop: 4 }}>
                  <Text style={styles.metaText}>Generated by: {generatedBy}</Text>
                  {generatedByRole && (
                    <Text style={[styles.metaText, { fontSize: 8, textTransform: 'uppercase' }]}>{generatedByRole}</Text>
                  )}
                </View>
              )}
            </View>
          </View>

          <View style={styles.table}>
            <View style={[styles.tableRow, { backgroundColor: '#f2f2f2' }]}>
              <View style={[styles.tableColHeader, { width: '25%' }]}><Text style={styles.tableCellHeader}>Employee</Text></View>
              <View style={[styles.tableColHeader, { width: '15%' }]}><Text style={styles.tableCellHeader}>Dept</Text></View>
              <View style={[styles.tableColHeader, { width: '15%' }]}><Text style={styles.tableCellHeader}>P-Days</Text></View>
              <View style={[styles.tableColHeader, { width: '15%' }]}><Text style={styles.tableCellHeader}>Total Hrs</Text></View>
              <View style={[styles.tableColHeader, { width: '15%' }]}><Text style={styles.tableCellHeader}>Avg Hrs</Text></View>
              <View style={[styles.tableColHeader, { width: '15%' }]}><Text style={styles.tableCellHeader}>OT Hrs</Text></View>
            </View>
            {pageData.map((row, idx) => (
              <View key={idx} style={[styles.tableRow, { backgroundColor: idx % 2 === 0 ? '#fff' : '#fafafa' }]}>
                <View style={[styles.tableCol, { width: '25%' }]}><Text style={styles.tableCellLeft}>{row.userName}</Text></View>
                <View style={[styles.tableCol, { width: '15%' }]}><Text style={styles.tableCell}>{row.department}</Text></View>
                <View style={[styles.tableCol, { width: '15%' }]}><Text style={styles.tableCell}>{row.presentDays}</Text></View>
                <View style={[styles.tableCol, { width: '15%' }]}><Text style={styles.tableCell}>{row.totalWorkingHours.toFixed(1)}h</Text></View>
                <View style={[styles.tableCol, { width: '15%' }]}><Text style={styles.tableCell}>{row.avgWorkingHours.toFixed(1)}h</Text></View>
                <View style={[styles.tableCol, { width: '15%' }]}><Text style={styles.tableCell}>{row.otHours.toFixed(1)}h</Text></View>
              </View>
            ))}
          </View>

          <Text style={styles.footer} render={({ pageNumber, totalPages }) => (
            `Paradigm Services - Productivity Report - Page ${pageNumber} of ${totalPages}`
          )} fixed />
        </Page>
      ))}
    </Document>
  );
};

export interface AuditLogDataRow {
  dateTime: string;
  action: string;
  performer_name: string;
  target_name: string;
  detailsStr: string;
}

export const AuditLogDocument: React.FC<{ 
  data: AuditLogDataRow[]; 
  dateRange: { startDate: Date; endDate: Date }; 
  generatedBy?: string;
  generatedByRole?: string;
  targetUserName?: string;
  targetUserRole?: string;
  logoUrl?: string;
  filters?: AppliedFilters;
}> = ({ data, dateRange, generatedBy, generatedByRole, targetUserName, targetUserRole, logoUrl, filters }) => {
  const rowsPerPage = 12;
  const pages: AuditLogDataRow[][] = [];
  for (let i = 0; i < data.length; i += rowsPerPage) {
    pages.push(data.slice(i, i + rowsPerPage));
  }

  return (
    <Document>
      {pages.map((pageData, pageIndex) => (
        <Page key={pageIndex} size="A4" orientation="landscape" style={[styles.page, { padding: '28 32' }]}>
          <View style={[styles.header, { marginBottom: 12, paddingBottom: 8 }]} fixed>
            <View style={styles.headerLeft}>
              {logoUrl && <Image src={logoUrl} style={styles.logo} />}
              {targetUserName && (
                <View style={{ marginTop: 8 }}>
                  <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#111827' }}>{targetUserName}</Text>
                  {targetUserRole && (
                    <Text style={{ fontSize: 8, color: '#6B7280', textTransform: 'uppercase', fontWeight: 'bold', marginTop: 2 }}>{targetUserRole.replace(/_/g, ' ')}</Text>
                  )}
                </View>
              )}
            </View>
            {renderPDFHeaderCenter(filters)}
            <View style={styles.headerRight}>
              <Text style={styles.title}>Audit Log Report</Text>
              <Text style={styles.subtitle}>
                {(dateRange?.startDate && dateRange?.endDate) ? `Billing Cycle: ${format(dateRange.startDate, 'dd MMM yyyy')} - ${format(dateRange.endDate, 'dd MMM yyyy')}` : 'Billing Cycle: Not Specified'}
              </Text>
              <Text style={styles.metaText}>
                Generated: {format(new Date(), 'dd MMM yyyy HH:mm')}
              </Text>
              {generatedBy && (
                <View style={{ marginTop: 4 }}>
                  <Text style={styles.metaText}>Generated by: {generatedBy}</Text>
                  {generatedByRole && (
                    <Text style={[styles.metaText, { fontSize: 8, textTransform: 'uppercase' }]}>{generatedByRole}</Text>
                  )}
                </View>
              )}
            </View>
          </View>

          <View style={styles.table}>
            <View fixed style={[styles.tableRow, { backgroundColor: '#f2f2f2' }]}>
              <View style={[styles.tableColHeader, { width: '15%' }]}><Text style={styles.tableCellHeader}>Date & Time</Text></View>
              <View style={[styles.tableColHeader, { width: '15%' }]}><Text style={styles.tableCellHeader}>Action</Text></View>
              <View style={[styles.tableColHeader, { width: '20%' }]}><Text style={styles.tableCellHeader}>Performed By</Text></View>
              <View style={[styles.tableColHeader, { width: '20%' }]}><Text style={styles.tableCellHeader}>Target Employee</Text></View>
              <View style={[styles.tableColHeader, { width: '30%' }]}><Text style={styles.tableCellHeader}>Details</Text></View>
            </View>
            {pageData.map((row, idx) => (
              <View key={idx} wrap={false} style={[styles.tableRow, { backgroundColor: idx % 2 === 0 ? '#fff' : '#fafafa' }]}>
                <View style={[styles.tableCol, { width: '15%' }]}><Text style={styles.tableCell}>{row.dateTime}</Text></View>
                <View style={[styles.tableCol, { width: '15%' }]}><Text style={styles.tableCell}>{row.action}</Text></View>
                <View style={[styles.tableCol, { width: '20%' }]}><Text style={styles.tableCell}>{row.performer_name}</Text></View>
                <View style={[styles.tableCol, { width: '20%' }]}><Text style={styles.tableCell}>{row.target_name}</Text></View>
                <View style={[styles.tableCol, { width: '30%' }]}><Text style={styles.tableCell}>{row.detailsStr}</Text></View>
              </View>
            ))}
          </View>

          <Text style={styles.footer} render={({ pageNumber, totalPages }) => (
            `Paradigm Services - Audit Report - Page ${pageNumber} of ${totalPages}`
          )} fixed />
        </Page>
      ))}
    </Document>
  );
};


export const MonthlyMatrixReportDocument: React.FC<{
  monthlyData: Record<string, any[]>;
  generatedBy?: string;
  generatedByRole?: string;
  targetUserName?: string;
  targetUserRole?: string;
  logoUrl?: string;
  globalDateRange: { startDate: Date; endDate: Date };
  filters?: AppliedFilters;
  userHolidaysPool?: any[];
}> = ({ monthlyData, generatedBy, generatedByRole, targetUserName, targetUserRole, logoUrl, globalDateRange, filters, userHolidaysPool }) => {
  const getStatusColor = (s: string) => {
    if (s.includes('+')) return '#0D9488';
    if (s.startsWith('W/P') || s.startsWith('H/P')) return '#059669';
    if (s === 'P' || s === 'Present' || s === 'H/P' || s === 'W/P' || s === 'BL/P' || s === 'PL/P' || s === 'B/L/P' || s === 'P/L/P') return '#059669';
    if (s === 'A' || s === 'Absent') return '#DC2626';
    if (s === 'W/O' || s === 'Weekly Off') return '#64748B';
    if (s === 'H' || s === 'Holiday') return '#EA580C';
    if (s.includes('0.5')) return '#2563EB';
    if (s.includes('OT')) return '#0D9488';
    if (s.includes('C/O')) return '#0891B2';
    if (s.includes('S/L') || s.includes('SL')) return '#9333EA';
    if (s.includes('E/L') || s.includes('EL')) return '#4F46E5';
    if (s.includes('BL') || s.includes('B/L') || s.includes('F/H')) return '#1D4ED8';
    if (s.includes('PL') || s.includes('P/L')) return '#DB2777';
    if (s === 'W/H' || s === 'WH') return '#0D9488';
    return '#475569';
  };

  const getStatusBg = (s: string) => {
    if (s.includes('+')) return '#F0FDFA';
    if (s.startsWith('W/P') || s.startsWith('H/P')) return '#DCFCE7';
    if (s === 'P' || s === 'Present' || s === 'H/P' || s === 'W/P' || s === 'BL/P' || s === 'PL/P' || s === 'B/L/P' || s === 'P/L/P') return '#ECFDF5';
    if (s === 'A' || s === 'Absent') return '#FEF2F2';
    if (s === 'W/O' || s === 'Weekly Off') return '#F8FAFC';
    if (s === 'H' || s === 'Holiday') return '#FFF7ED';
    if (s.includes('0.5')) return '#EFF6FF';
    if (s.includes('OT')) return '#F0FDFA';
    if (s.includes('C/O')) return '#ECFEFF';
    if (s.includes('S/L') || s.includes('SL')) return '#FAF5FF';
    if (s.includes('E/L') || s.includes('EL')) return '#EEF2FF';
    if (s.includes('BL') || s.includes('B/L') || s.includes('F/H')) return '#EFF6FF';
    if (s.includes('PL') || s.includes('P/L')) return '#FDF2F8';
    if (s === 'W/H' || s === 'WH') return '#F0FDFA';
    return '#FFFFFF';
  };

  const rowsPerPage = 18;
  const sortedMonthKeys = Object.keys(monthlyData).sort();

  // Mathematical column layout on A3 Landscape (1150 pt printable width)
  const snoWidth = 24;
  const empColWidth = 196;
  const totalAvailableWidth = 1150; // A3 width 1190.55 - 40 padding

  return (
    <Document>
      {sortedMonthKeys.map((monthKey) => {
        const monthData = monthlyData[monthKey];
        const monthDate = new Date(monthKey + '-01');
        
        // Calculate days for this month within the global range
        const monthStart = startOfMonth(monthDate);
        const monthEnd = endOfMonth(monthDate);
        const displayStart = monthStart > globalDateRange.startDate ? monthStart : globalDateRange.startDate;
        const displayEnd = monthEnd < globalDateRange.endDate ? monthEnd : globalDateRange.endDate;
        if (displayStart > displayEnd) {
          return null;
        }
        const monthDays = eachDayOfInterval({ start: displayStart, end: displayEnd });
        const numDays = monthDays.length || 1;

        const recalculatedMonthData = monthData.map((emp: any) => ({
          ...emp,
          ...calculateStatsForDateRange(emp.statuses || [], monthDays)
        }));

        // Role-based summary columns:
        // Admin / HR roles have EL, C/O, S/L, WH.
        // Roles below Admin (site staff, technicians, security, HK) have P, 0.5P, W/P, W/O, H, A, Pay.
        const hasAdminEmployees = recalculatedMonthData.some((emp: any) => {
          const roleStr = String(emp.role || emp.designation || '').toLowerCase();
          const isAdm = /admin|super_admin|management|director|hr/i.test(roleStr);
          const hasAdminLeaves = (emp.earnedLeaves > 0) || (emp.compOffs > 0) || (emp.sickLeaves > 0) || (emp.workFromHomeDays > 0) || ((emp.blueLeaves || 0) > 0);
          return isAdm || hasAdminLeaves;
        });

        const summaryCols = hasAdminEmployees ? [
          { key: 'P', label: 'P', sub: 'DAYS', prop: 'presentDays', width: 24, color: '#059669', bg: '#ECFDF5', cellBg: '#F0FDF4' },
          { key: '0.5P', label: '0.5P', sub: 'HALF', prop: 'halfDays', width: 26, color: '#2563EB', bg: '#EFF6FF', cellBg: 'transparent' },
          { key: 'W/P', label: 'W/P', sub: 'W/O', prop: 'workedWeekOffDays', width: 24, color: '#15803D', bg: '#DCFCE7', cellBg: '#F0FDF4' },
          { key: 'WH', label: 'WH', sub: 'WFH', prop: 'workFromHomeDays', width: 22, color: '#0D9488', bg: '#F0FDFA', cellBg: 'transparent' },
          { key: 'OT', label: 'OT', sub: 'HRS', prop: 'overtimeDays', width: 22, color: '#0D9488', bg: '#F0FDFA', cellBg: 'transparent' },
          { key: 'C/O', label: 'C/O', sub: 'OFF', prop: 'compOffs', width: 24, color: '#0891B2', bg: '#ECFEFF', cellBg: 'transparent' },
          { key: 'E/L', label: 'E/L', sub: 'EARN', prop: 'earnedLeaves', width: 22, color: '#4F46E5', bg: '#EEF2FF', cellBg: 'transparent' },
          { key: 'S/L', label: 'S/L', sub: 'SICK', prop: 'sickLeaves', width: 22, color: '#9333EA', bg: '#FAF5FF', cellBg: 'transparent' },
          { key: 'B/L', label: 'B/L', sub: 'BLUE', prop: 'blueLeaves', width: 22, color: '#1D4ED8', bg: '#EFF6FF', cellBg: 'transparent' },
          { key: 'A', label: 'A', sub: 'ABS', prop: 'absentDays', width: 22, color: '#DC2626', bg: '#FEF2F2', cellBg: '#FEF2F2' },
          { key: 'W/O', label: 'W/O', sub: 'OFF', prop: 'weekOffs', width: 24, color: '#64748B', bg: '#F8FAFC', cellBg: 'transparent' },
          { key: 'H', label: 'H', sub: 'HOL', prop: 'holidays', width: 22, color: '#EA580C', bg: '#FFF7ED', cellBg: 'transparent' },
          { key: 'Pay', label: 'Pay', sub: 'TOT', prop: 'totalPayableDays', width: 28, color: '#065F46', bg: '#D1FAE5', cellBg: '#ECFDF5' },
        ] : [
          { key: 'P', label: 'P', sub: 'DAYS', prop: 'presentDays', width: 26, color: '#059669', bg: '#ECFDF5', cellBg: '#F0FDF4' },
          { key: '0.5P', label: '0.5P', sub: 'HALF', prop: 'halfDays', width: 26, color: '#2563EB', bg: '#EFF6FF', cellBg: 'transparent' },
          { key: 'W/P', label: 'W/P', sub: 'W/O', prop: 'workedWeekOffDays', width: 26, color: '#15803D', bg: '#DCFCE7', cellBg: '#F0FDF4' },
          { key: 'W/O', label: 'W/O', sub: 'OFF', prop: 'weekOffs', width: 26, color: '#64748B', bg: '#F8FAFC', cellBg: 'transparent' },
          { key: 'H', label: 'H', sub: 'HOL', prop: 'holidays', width: 24, color: '#EA580C', bg: '#FFF7ED', cellBg: 'transparent' },
          { key: 'A', label: 'A', sub: 'ABS', prop: 'absentDays', width: 24, color: '#DC2626', bg: '#FEF2F2', cellBg: '#FEF2F2' },
          { key: 'Pay', label: 'Pay', sub: 'TOT', prop: 'totalPayableDays', width: 30, color: '#065F46', bg: '#D1FAE5', cellBg: '#ECFDF5' },
        ];

        const totalSummaryWidth = summaryCols.reduce((sum, c) => sum + c.width, 0);
        const remainingForDays = totalAvailableWidth - snoWidth - empColWidth - totalSummaryWidth;
        const dayColWidth = Number((remainingForDays / numDays).toFixed(2));

        // Resolve exact holidays using shared algorithm (guarantees 100% match with HTML view)
        const dayHeaders = resolveMonthlyDayHeaders(monthDays, userHolidaysPool);
        const holidaysInPeriod = dayHeaders.filter(dh => dh.isHoliday);

        // Calculate Metric Summary Statistics
        const totalPresence = recalculatedMonthData.reduce((acc: number, curr: any) => acc + (curr.presentDays || 0) + (curr.halfDays || 0) * 0.5, 0);
        const maxPossibleDays = recalculatedMonthData.length * (monthDays.length || 30) || 1;
        const monthlyPresencePct = Math.round((totalPresence / maxPossibleDays) * 100);
        const totalPunches = Number(recalculatedMonthData.reduce((acc: number, curr: any) => acc + (curr.presentDays || 0), 0).toFixed(2));
        const activeStaff = recalculatedMonthData.length;

        const pages: any[][] = [];
        for (let i = 0; i < recalculatedMonthData.length; i += rowsPerPage) {
          pages.push(recalculatedMonthData.slice(i, i + rowsPerPage));
        }
        if (pages.length === 0) pages.push([]);

        return pages.map((pageData, pageIdx) => (
          <Page key={`${monthKey}-${pageIdx}`} size="A3" orientation="landscape" style={[styles.page, { padding: '20 20' }]}>
            {/* Header — Premium Paradigm Green Theme */}
            <View style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              borderBottomWidth: 2,
              borderBottomColor: '#006B3F',
              paddingBottom: 8,
              marginBottom: 8
            }}>
              {/* Left — Logo + Company + Employee Filter */}
              <View style={{ width: '30%' }}>
                {logoUrl ? (
                  <Image src={logoUrl} style={{ height: 32, width: 'auto', marginBottom: 2 }} />
                ) : (
                  <Text style={{ fontSize: 11, fontWeight: 'bold', color: '#006B3F', letterSpacing: 0.5 }}>PARADIGM SERVICES™</Text>
                )}
                <Text style={{ fontSize: 7.5, color: '#006B3F', fontWeight: 'bold', letterSpacing: 0.5, marginTop: 2 }}>
                  {targetUserName ? targetUserName.toUpperCase() : 'ALL EMPLOYEES'}
                </Text>
                {targetUserRole && (
                  <Text style={{ fontSize: 6.5, color: '#64748B', fontWeight: 'bold', textTransform: 'uppercase' }}>
                    {targetUserRole.replace(/_/g, ' ')}
                  </Text>
                )}
              </View>

              {/* Center — Month label & Office Staff badge */}
              <View style={{ width: '40%', alignItems: 'center', justifyContent: 'center' }}>
                <Text style={{ fontSize: 8, fontWeight: 'bold', color: '#64748B', letterSpacing: 1.5, marginBottom: 3, textTransform: 'uppercase' }}>
                  {format(monthDate, 'MMMM yyyy')}
                </Text>
                <View style={{ backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#A7F3D0', padding: '3 12', borderRadius: 12 }}>
                  <Text style={{ fontSize: 8, fontWeight: 'bold', color: '#006B3F', letterSpacing: 0.8 }}>
                    {filters?.site ? filters.site.toUpperCase() : 'OFFICE STAFF'}
                  </Text>
                </View>
              </View>

              {/* Right — Report title + billing cycle + metadata */}
              <View style={{ width: '30%', alignItems: 'flex-end' }}>
                <Text style={{ fontSize: 13, fontWeight: 'bold', color: '#0F172A', textAlign: 'right', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                  MONTHLY ATTENDANCE REPORT
                </Text>
                <Text style={{ fontSize: 7.5, color: '#374151', fontWeight: 'bold', textAlign: 'right', marginTop: 2 }}>
                  Billing Cycle: {format(displayStart, 'dd MMM yyyy')} – {format(displayEnd, 'dd MMM yyyy')}
                </Text>
                <Text style={{ fontSize: 6.5, color: '#64748B', textAlign: 'right', marginTop: 2 }}>
                  Generated: {format(new Date(), 'dd MMM yyyy HH:mm')}{generatedBy ? ` · By: ${generatedBy}${generatedByRole ? ` (${generatedByRole.toUpperCase()})` : ''}` : ''}
                </Text>
              </View>
            </View>

            {/* Stats Summary Cards (Page 1 only) */}
            {pageIdx === 0 && (
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 }}>
                <View style={{ width: '32%', padding: '6 12', backgroundColor: '#F0FDF4', borderRadius: 6, borderWidth: 1, borderColor: '#BBF7D0' }}>
                  <Text style={{ fontSize: 7, fontWeight: 'bold', color: '#065F46', textTransform: 'uppercase', letterSpacing: 0.5 }}>Monthly Presence</Text>
                  <Text style={{ fontSize: 15, fontWeight: 'bold', color: '#059669', marginTop: 2 }}>{monthlyPresencePct}%</Text>
                </View>
                <View style={{ width: '32%', padding: '6 12', backgroundColor: '#EFF6FF', borderRadius: 6, borderWidth: 1, borderColor: '#BFDBFE' }}>
                  <Text style={{ fontSize: 7, fontWeight: 'bold', color: '#1E40AF', textTransform: 'uppercase', letterSpacing: 0.5 }}>Total Punches</Text>
                  <Text style={{ fontSize: 15, fontWeight: 'bold', color: '#2563EB', marginTop: 2 }}>{totalPunches}</Text>
                </View>
                <View style={{ width: '32%', padding: '6 12', backgroundColor: '#F8FAFC', borderRadius: 6, borderWidth: 1, borderColor: '#E2E8F0' }}>
                  <Text style={{ fontSize: 7, fontWeight: 'bold', color: '#374151', textTransform: 'uppercase', letterSpacing: 0.5 }}>Active Staff</Text>
                  <Text style={{ fontSize: 15, fontWeight: 'bold', color: '#111827', marginTop: 2 }}>{activeStaff}</Text>
                </View>
              </View>
            )}

            {/* Company & Fixed Holidays Banner (Page 1 only) */}
            {pageIdx === 0 && holidaysInPeriod.length > 0 && (
              <View style={{ backgroundColor: '#FFF1F2', borderWidth: 1, borderColor: '#FECDD3', borderRadius: 6, padding: 5, marginBottom: 8 }}>
                <Text style={{ fontSize: 8, fontWeight: 'bold', color: '#881337', marginBottom: 2 }}>
                  COMPANY & FIXED HOLIDAYS ({holidaysInPeriod.length}):
                </Text>
                <Text style={{ fontSize: 7, color: '#9F1239' }}>
                  {holidaysInPeriod.map(h => `• ${h.dayNumber} ${format(h.dateObj, 'MMM')} (${h.dayOfWeek}): ${h.holidayName}${h.isFixed ? ' [FIXED]' : ''}`).join('    ')}
                </Text>
              </View>
            )}

            {/* Table with Crisp Borders and 100% Mathematical Alignment */}
            <View style={{
              borderWidth: 1,
              borderColor: '#CBD5E1',
              borderRadius: 4,
              overflow: 'hidden',
              marginBottom: 6,
              backgroundColor: '#FFFFFF'
            }}>
              {/* Header Row 1: Date Numbers */}
              <View style={{
                flexDirection: 'row',
                backgroundColor: '#F1F5F9',
                borderBottomWidth: 1,
                borderBottomColor: '#CBD5E1',
                alignItems: 'stretch',
                minHeight: 18
              }}>
                <View style={{ width: snoWidth, justifyContent: 'center', alignItems: 'center', borderRightWidth: 1, borderRightColor: '#CBD5E1', paddingVertical: 2.5 }}>
                  <Text style={{ fontSize: 7, fontWeight: 'bold', color: '#475569' }}>#</Text>
                </View>
                <View style={{ width: empColWidth, justifyContent: 'center', alignItems: 'flex-start', borderRightWidth: 1, borderRightColor: '#CBD5E1', paddingLeft: 6, paddingVertical: 2.5 }}>
                  <Text style={{ fontSize: 7.5, fontWeight: 'bold', color: '#0F172A', textTransform: 'uppercase' }}>Employee</Text>
                </View>
                {dayHeaders.map((dh, i) => {
                  const bg = dh.isHoliday ? '#FFE4E6' : dh.isSunday ? '#FFF1F2' : 'transparent';
                  const textColor = dh.isHoliday ? '#881337' : dh.isSunday ? '#E11D48' : '#0F172A';
                  return (
                    <View key={i} style={{ width: dayColWidth, justifyContent: 'center', alignItems: 'center', backgroundColor: bg, borderRightWidth: 1, borderRightColor: '#CBD5E1', paddingVertical: 2.5 }}>
                      <Text style={{ fontSize: 7.5, fontWeight: 'bold', color: textColor }}>{dh.dayNumber}</Text>
                    </View>
                  );
                })}
                {summaryCols.map((c, i) => (
                  <View key={i} style={{ width: c.width, justifyContent: 'center', alignItems: 'center', backgroundColor: c.bg, borderRightWidth: i === summaryCols.length - 1 ? 0 : 1, borderRightColor: '#CBD5E1', paddingVertical: 2.5 }}>
                    <Text style={{ fontSize: 7, fontWeight: 'bold', color: c.color }}>{c.label}</Text>
                  </View>
                ))}
              </View>

              {/* Header Row 2: Day of Week (Sun, Mon, Tue...) */}
              <View style={{
                flexDirection: 'row',
                backgroundColor: '#F8FAFC',
                borderBottomWidth: 1.5,
                borderBottomColor: '#94A3B8',
                alignItems: 'stretch',
                minHeight: 14
              }}>
                <View style={{ width: snoWidth, justifyContent: 'center', alignItems: 'center', borderRightWidth: 1, borderRightColor: '#CBD5E1' }} />
                <View style={{ width: empColWidth, justifyContent: 'center', alignItems: 'flex-start', borderRightWidth: 1, borderRightColor: '#CBD5E1', paddingLeft: 6 }}>
                  <Text style={{ fontSize: 5.5, color: '#64748B', fontWeight: 'bold' }}>ROLE / DESIGNATION</Text>
                </View>
                {dayHeaders.map((dh, i) => {
                  const bg = dh.isHoliday ? '#FECDD3' : dh.isSunday ? '#FFE4E6' : 'transparent';
                  const textColor = dh.isHoliday ? '#9F1239' : dh.isSunday ? '#E11D48' : '#64748B';
                  return (
                    <View key={i} style={{ width: dayColWidth, justifyContent: 'center', alignItems: 'center', backgroundColor: bg, borderRightWidth: 1, borderRightColor: '#CBD5E1', paddingVertical: 1.5 }}>
                      <Text style={{ fontSize: 6, fontWeight: (dh.isHoliday || dh.isSunday) ? 'bold' : 'normal', color: textColor }}>
                        {dh.dayOfWeek}
                      </Text>
                    </View>
                  );
                })}
                {summaryCols.map((c, i) => (
                  <View key={i} style={{ width: c.width, justifyContent: 'center', alignItems: 'center', backgroundColor: c.bg, borderRightWidth: i === summaryCols.length - 1 ? 0 : 1, borderRightColor: '#CBD5E1', paddingVertical: 1.5 }}>
                    <Text style={{ fontSize: 5, color: c.color, fontWeight: 'bold' }}>{c.sub}</Text>
                  </View>
                ))}
              </View>

              {/* Body Data Rows */}
              {pageData.map((emp: any, empIdx: number) => {
                const statuses = emp.statuses || [];
                const isEven = empIdx % 2 === 0;
                const rowBg = isEven ? '#FFFFFF' : '#F8FAFC';
                const globalIdx = (pageIdx * rowsPerPage) + empIdx + 1;

                return (
                  <View key={empIdx} style={{
                    flexDirection: 'row',
                    backgroundColor: rowBg,
                    borderBottomWidth: 1,
                    borderBottomColor: '#E2E8F0',
                    alignItems: 'stretch',
                    minHeight: 18
                  }}>
                    {/* S.No */}
                    <View style={{ width: snoWidth, justifyContent: 'center', alignItems: 'center', borderRightWidth: 1, borderRightColor: '#E2E8F0', paddingVertical: 2 }}>
                      <Text style={{ fontSize: 6.5, color: '#64748B' }}>{globalIdx}</Text>
                    </View>
                    {/* Employee Name & Role */}
                    <View style={{ width: empColWidth, justifyContent: 'center', alignItems: 'flex-start', borderRightWidth: 1, borderRightColor: '#CBD5E1', paddingLeft: 6, paddingRight: 4, paddingVertical: 2 }}>
                      <Text style={{ fontSize: 7.5, fontWeight: 'bold', color: '#0F172A' }}>{emp.userName || emp.employeeName}</Text>
                      {emp.role && (
                        <Text style={{ fontSize: 5.8, color: '#64748B', marginTop: 1, textTransform: 'uppercase' }}>
                          {emp.role.replace(/_/g, ' ')}
                        </Text>
                      )}
                    </View>
                    {/* Days */}
                    {monthDays.map((d, i) => {
                      let status = statuses[d.getDate() - 1] || '-';
                      const dh = dayHeaders[i];
                      const isHol = dh?.isHoliday;
                      const isSun = dh?.isSunday;

                      const isRecurringOffCol = Boolean(dh?.isRecurring) || 
                        Boolean(dh?.holidayName?.toLowerCase().includes('recurring off') || 
                                dh?.holidayName?.toLowerCase().includes('3rd saturday') || 
                                dh?.holidayName?.toLowerCase().includes('blue leave') ||
                                dh?.holidayName?.toLowerCase().includes('pink leave')) ||
                        Boolean(dh?.isSaturday && Math.ceil((dh?.dayNumber || 0) / 7) === 3);

                      const hasPresenceFromTotals = ((emp.presentDays || 0) > 0) || ((emp.halfDays || 0) > 0) || (((emp as any).workedWeekOffDays || 0) > 0) || (((emp as any).sickLeaves || 0) > 0) || (((emp as any).earnedLeaves || 0) > 0) || (((emp as any).compOffs || 0) > 0) || (((emp as any).workFromHomeDays || 0) > 0);
                      const hasPresenceFromStatuses = (statuses || []).some(s => {
                        if (!s) return false;
                        const clean = s.trim().toUpperCase();
                        return clean !== '-' && clean !== 'A' && clean !== 'LOP' && clean !== '0' && clean !== 'W/O' && clean !== 'WO' && clean !== 'BL' && clean !== 'B/L' && clean !== 'PL' && clean !== 'P/L' && clean !== 'FH' && clean !== 'F/H';
                      });
                      const isAllAbsent = !hasPresenceFromTotals && !hasPresenceFromStatuses;

                      if (isRecurringOffCol) {
                        const gender = String(emp.gender || '').toLowerCase();
                        const isFemale = ['female', 'ladies', 'f', 'women', 'woman'].includes(gender);
                        if (!isFemale && !isAllAbsent) {
                          const isWorked = status === 'P' || status === 'Present' || status === 'H/P' || status === 'HP' || status === 'W/P' || status.includes('0.5');
                          status = isWorked ? 'B/L/P' : 'B/L';
                        } else if (isAllAbsent && (status === 'BL' || status === 'B/L')) {
                          status = 'A';
                        }
                        // Female employees or all-absent employees: retain actual evaluated status (P, A, W/O, H, etc.)
                      }

                      // Sunday / Weekly Off eligibility:
                      // Must have at least 1 actual physically worked day in that Monday–Saturday week.
                      // If 0 worked days (only C/O, E/L, B/L, S/L, etc.), the Weekly Off resolves to 'A'.
                      if ((isSun || d.getDay() === 0 || status === 'W/O' || status === 'WO') && (status === 'W/O' || status === 'WO')) {
                        let workedDaysInThisWeek = 0;
                        for (let k = i - 1; k >= 0; k--) {
                          const prevD = monthDays[k];
                          if (prevD.getDay() === 0) break;
                          const prevStat = statuses[k] || '';
                          const sClean = prevStat.trim().toUpperCase();
                          const isWorked = (
                            sClean === 'P' || 
                            sClean === 'PRESENT' || 
                            sClean === 'W/P' || 
                            sClean === 'WP' || 
                            sClean === 'H/P' || 
                            sClean === 'HP' || 
                            sClean === 'B/L/P' || 
                            sClean === 'BL/P' || 
                            sClean === 'P/L/P' || 
                            sClean === 'PL/P' ||
                            sClean === 'WH' || 
                            sClean === 'W/H' ||
                            sClean.includes('0.5W/P') || 
                            sClean.includes('0.5H/P') || 
                            sClean.includes('0.5P') ||
                            (sClean.includes('P') && !sClean.includes('LOP') && !sClean.includes('SL') && !sClean.includes('EL') && !sClean.includes('CL') && !sClean.includes('BL') && !sClean.includes('PL') && !sClean.includes('CO'))
                          );
                          if (isWorked) {
                            workedDaysInThisWeek++;
                          }
                        }
                        if (workedDaysInThisWeek === 0) {
                          status = 'A';
                        }
                      }

                      const defaultBg = getStatusBg(status);
                      const cellBg = isHol ? '#FFF1F2' : (defaultBg === '#FFFFFF' || defaultBg === '#F8FAFC' || !defaultBg) && isSun ? '#FFF5F5' : defaultBg;
                      const textColor = getStatusColor(status);
                      const isLong = status.length > 4;

                      return (
                        <View key={i} style={{
                          width: dayColWidth,
                          justifyContent: 'center',
                          alignItems: 'center',
                          backgroundColor: cellBg,
                          borderRightWidth: 1,
                          borderRightColor: '#E2E8F0',
                          paddingHorizontal: 1,
                          paddingVertical: 2
                        }}>
                          <Text style={{
                            color: textColor,
                            fontWeight: 'bold',
                            fontSize: isLong ? 5.5 : 7,
                            textAlign: 'center'
                          }}>
                            {status}
                          </Text>
                        </View>
                      );
                    })}
                    {/* Summary Columns */}
                    {summaryCols.map((c, i) => {
                      const val = emp[c.prop] ?? 0;
                      return (
                        <View key={i} style={{
                          width: c.width,
                          justifyContent: 'center',
                          alignItems: 'center',
                          backgroundColor: c.cellBg,
                          borderRightWidth: i === summaryCols.length - 1 ? 0 : 1,
                          borderRightColor: '#E2E8F0',
                          paddingVertical: 2
                        }}>
                          <Text style={{
                            fontWeight: 'bold',
                            fontSize: 7,
                            color: c.color,
                            textAlign: 'center'
                          }}>
                            {val}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                );
              })}
            </View>

            {holidaysInPeriod.length > 0 && (
              <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 4, paddingHorizontal: 4 }}>
                <Text style={{ fontSize: 6.5, color: '#881337', fontWeight: 'bold' }}>
                  ROSE HIGHLIGHTED COLUMNS = Declared Company Holidays ({holidaysInPeriod.map(h => `${h.dayNumber} ${format(h.dateObj, 'MMM')}: ${h.holidayName}`).join(' • ')})
                </Text>
              </View>
            )}

            {renderPDFNotationReference()}
            
            <Text style={styles.footer} fixed>
              Paradigm Services - {format(monthDate, 'MMMM yyyy')} - Page {pageIdx + 1} of {pages.length}
            </Text>
          </Page>
        ));
      })}
    </Document>
  );
};

export const LeaveBalanceTrackerDocument: React.FC<{
  data: any[];
  dateRange: { startDate: Date; endDate: Date };
  generatedBy?: string;
  generatedByRole?: string;
  targetUserName?: string;
  targetUserRole?: string;
  logoUrl?: string;
  filters?: AppliedFilters;
}> = ({ data, dateRange, generatedBy, generatedByRole, targetUserName, targetUserRole, logoUrl, filters }) => {
  const rowsPerPage = 14; 
  const pages: any[][] = [];
  for (let i = 0; i < data.length; i += rowsPerPage) {
    pages.push(data.slice(i, i + rowsPerPage));
  }

  return (
    <Document>
      {pages.map((pageData, pageIndex) => (
        <Page key={pageIndex} size="A4" orientation="landscape" style={[styles.page, { padding: '28 32' }]}>
          <View style={[styles.header, { marginBottom: 12, paddingBottom: 8 }]} fixed>
            <View style={styles.headerLeft}>
              {logoUrl && <Image src={logoUrl} style={styles.logo} />}
              {targetUserName && (
                <View style={{ marginTop: 8 }}>
                  <Text style={{ fontSize: 10, fontWeight: 'bold', color: '#111827' }}>{targetUserName}</Text>
                  {targetUserRole && (
                    <Text style={{ fontSize: 8, color: '#6B7280', textTransform: 'uppercase', fontWeight: 'bold', marginTop: 2 }}>{targetUserRole.replace(/_/g, ' ')}</Text>
                  )}
                </View>
              )}
            </View>
            {renderPDFHeaderCenter(filters)}
            <View style={styles.headerRight}>
              <Text style={styles.title}>Leave Balance Tracker</Text>
              <Text style={styles.subtitle}>
                {(dateRange?.startDate && dateRange?.endDate) ? `As of Date: ${format(dateRange.endDate, 'dd MMM yyyy')}` : 'As of Date: Not Specified'}
              </Text>
              <Text style={styles.metaText}>
                Generated: {format(new Date(), 'dd MMM yyyy HH:mm')}
              </Text>
              {generatedBy && (
                <View style={{ marginTop: 4 }}>
                  <Text style={styles.metaText}>Generated by: {generatedBy}</Text>
                  {generatedByRole && (
                    <Text style={[styles.metaText, { fontSize: 8, textTransform: 'uppercase' }]}>{generatedByRole}</Text>
                  )}
                </View>
              )}
            </View>
          </View>

          <View style={styles.table}>
            <View fixed style={[styles.tableRow, { backgroundColor: '#f3f4f6' }]}>
              <View style={[styles.tableColHeader, { width: '16%' }]}><Text style={styles.tableCellHeader}>Employee</Text></View>
              <View style={[styles.tableColHeader, { width: '14%' }]}><Text style={styles.tableCellHeader}>Role / Dept</Text></View>
              <View style={[styles.tableColHeader, { width: '10%', backgroundColor: '#ecfdf5' }]}><Text style={[styles.tableCellHeader, { color: '#047857' }]}>EL (Earn/Bal)</Text></View>
              <View style={[styles.tableColHeader, { width: '10%', backgroundColor: '#eff6ff' }]}><Text style={[styles.tableCellHeader, { color: '#1d4ed8' }]}>SL (Earn/Bal)</Text></View>
              <View style={[styles.tableColHeader, { width: '10%', backgroundColor: '#f0fdfa' }]}><Text style={[styles.tableCellHeader, { color: '#0f766e' }]}>CO (Earn/Bal)</Text></View>
              <View style={[styles.tableColHeader, { width: '10%', backgroundColor: '#fffbeb' }]}><Text style={[styles.tableCellHeader, { color: '#b45309' }]}>FH (Earn/Bal)</Text></View>
              <View style={[styles.tableColHeader, { width: '10%', backgroundColor: '#fdf2f8' }]}><Text style={[styles.tableCellHeader, { color: '#be185d' }]}>PL (Earn/Bal)</Text></View>
              <View style={[styles.tableColHeader, { width: '10%', backgroundColor: '#ecfeff' }]}><Text style={[styles.tableCellHeader, { color: '#0e7490' }]}>CC (Earn/Bal)</Text></View>
              <View style={[styles.tableColHeader, { width: '10%', backgroundColor: '#fff1f2' }]}><Text style={[styles.tableCellHeader, { color: '#be123c' }]}>ML (Earn/Bal)</Text></View>
            </View>

            {pageData.map((row, idx) => {
              const b = row.balances || {};
              const elBal = (b.earnedTotal || 0) - (b.earnedUsed || 0) - (b.earnedPending || 0);
              const slBal = (b.sickTotal || 0) - (b.sickUsed || 0) - (b.sickPending || 0);
              const coBal = (b.compOffTotal || 0) - (b.compOffUsed || 0) - (b.compOffPending || 0);
              const fhBal = (b.floatingTotal || 0) - (b.floatingUsed || 0) - (b.floatingPending || 0);
              const plBal = (b.pinkTotal || 0) - (b.pinkUsed || 0) - (b.pinkPending || 0);
              const ccBal = (b.childCareTotal || 0) - (b.childCareUsed || 0) - (b.childCarePending || 0);
              const mlBal = (b.maternityTotal || 0) - (b.maternityUsed || 0) - (b.maternityPending || 0);

              return (
                <View key={idx} wrap={false} style={[styles.tableRow, { backgroundColor: idx % 2 === 0 ? '#fff' : '#fafafa' }]}>
                  <View style={[styles.tableCol, { width: '16%' }]}><Text style={styles.tableCellLeft}>{row.userName}</Text></View>
                  <View style={[styles.tableCol, { width: '14%' }]}><Text style={styles.tableCellLeft}>{String(row.role || row.department || 'Staff').replace(/_/g, ' ')}</Text></View>
                  
                  {/* EL */}
                  <View style={[styles.tableCol, { width: '10%', backgroundColor: '#f9fbf9' }]}>
                    <Text style={styles.tableCell}>{(b.earnedTotal || 0).toFixed(1)} / {elBal.toFixed(1)}</Text>
                  </View>
                  
                  {/* SL */}
                  <View style={[styles.tableCol, { width: '10%', backgroundColor: '#f8fafc' }]}>
                    <Text style={styles.tableCell}>{(b.sickTotal || 0).toFixed(1)} / {slBal.toFixed(1)}</Text>
                  </View>

                  {/* CO */}
                  <View style={[styles.tableCol, { width: '10%', backgroundColor: '#f9fafb' }]}>
                    <Text style={styles.tableCell}>{(b.compOffTotal || 0).toFixed(1)} / {coBal.toFixed(1)}</Text>
                  </View>

                  {/* FH */}
                  <View style={[styles.tableCol, { width: '10%', backgroundColor: '#fffdf9' }]}>
                    <Text style={styles.tableCell}>{(b.floatingTotal || 0).toFixed(1)} / {fhBal.toFixed(1)}</Text>
                  </View>

                  {/* PL */}
                  <View style={[styles.tableCol, { width: '10%', backgroundColor: '#fffbfa' }]}>
                    <Text style={styles.tableCell}>{(b.pinkTotal || 0).toFixed(1)} / {plBal.toFixed(1)}</Text>
                  </View>

                  {/* CC */}
                  <View style={[styles.tableCol, { width: '10%', backgroundColor: '#fbfcff' }]}>
                    <Text style={styles.tableCell}>{(b.childCareTotal || 0).toFixed(1)} / {ccBal.toFixed(1)}</Text>
                  </View>

                  {/* ML */}
                  <View style={[styles.tableCol, { width: '10%', backgroundColor: '#fffbfb' }]}>
                    <Text style={styles.tableCell}>{(b.maternityTotal || 0).toFixed(1)} / {mlBal.toFixed(1)}</Text>
                  </View>
                </View>
              );
            })}
          </View>
          <Text style={styles.footer} fixed>
            Paradigm Services - Page {pageIndex + 1} of {pages.length}
          </Text>
        </Page>
      ))}
    </Document>
  );
};

// ── Detailed Audit 31-Day Attendance Report PDF Document (Matching Image 2 Layout) ──

export interface DetailedAuditPdfDataRow {
  dayNum: number;
  status: string;
  inTime: string;
  outTime: string;
  permDuration?: string;
  grossDur: string;
  breakIn?: string;
  breakOut?: string;
  breakDur: string;
  netWorked: string;
  travelKm?: string;
  lateBy: string;
  ot: string;
  shortfall?: string;
  shift: string;
}

export interface DetailedAuditPdfEmployee {
  empCode: string;
  empName: string;
  designation: string;
  department: string;
  billingPeriod: string;
  netWorkHrs: string;
  totalOtHrs: string;
  avgHrsPerDay: string;
  grossHrs: string;
  breakHrs: string;
  paidDays: string;
  absentDays: string;
  weeklyOffs: string;
  payableDays: string;
  presenceScorePct: number;
  shiftGsCount: number;
  shiftNsCount: number;
  dailyData: DetailedAuditPdfDataRow[];
}

const matrixStyles = StyleSheet.create({
  page: {
    paddingVertical: 10,
    paddingHorizontal: 10,
    fontSize: 7,
    fontFamily: 'Helvetica',
    backgroundColor: '#ffffff',
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
    borderBottomWidth: 1.5,
    borderBottomColor: '#006B3F',
    paddingBottom: 4,
  },
  title: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#006B3F',
  },
  subtitle: {
    fontSize: 8,
    color: '#475569',
  },
  cardContainer: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    padding: 6,
    marginBottom: 8,
  },
  empHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 6,
    borderBottomWidth: 0.5,
    borderBottomColor: '#e2e8f0',
    paddingBottom: 4,
  },
  empName: {
    fontSize: 10,
    fontWeight: 'bold',
    color: '#006B3F',
  },
  metaText: {
    fontSize: 7,
    color: '#475569',
  },
  kpiRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 6,
    gap: 4,
  },
  kpiBox: {
    flex: 1,
    padding: 4,
    borderRadius: 4,
    borderWidth: 0.5,
    borderColor: '#e2e8f0',
    backgroundColor: '#f8fafc',
    alignItems: 'center',
  },
  kpiLabel: {
    fontSize: 6,
    fontWeight: 'bold',
    color: '#64748b',
    textTransform: 'uppercase',
  },
  kpiVal: {
    fontSize: 9,
    fontWeight: 'bold',
    color: '#0f172a',
    marginTop: 1,
  },
  gridTable: {
    borderWidth: 0.5,
    borderColor: '#cbd5e1',
    marginTop: 4,
    marginBottom: 4,
  },
  gridRow: {
    flexDirection: 'row',
    borderBottomWidth: 0.5,
    borderBottomColor: '#e2e8f0',
    minHeight: 12,
    alignItems: 'center',
  },
  labelCell: {
    width: 58,
    paddingLeft: 3,
    fontSize: 5.5,
    fontWeight: 'bold',
    color: '#334155',
    backgroundColor: '#f1f5f9',
    borderRightWidth: 0.5,
    borderRightColor: '#cbd5e1',
  },
  dayCell: {
    flex: 1,
    textAlign: 'center',
    fontSize: 5,
    color: '#1e293b',
    borderRightWidth: 0.5,
    borderRightColor: '#e2e8f0',
    paddingHorizontal: 0.5,
  },
  inTimeCell: {
    flex: 1,
    textAlign: 'center',
    fontSize: 4.8,
    fontWeight: 'bold',
    color: '#166534',
    borderRightWidth: 0.5,
    borderRightColor: '#e2e8f0',
    paddingHorizontal: 0.5,
  },
  outTimeCell: {
    flex: 1,
    textAlign: 'center',
    fontSize: 4.8,
    fontWeight: 'bold',
    color: '#1e3a8a',
    borderRightWidth: 0.5,
    borderRightColor: '#e2e8f0',
    paddingHorizontal: 0.5,
  },
  timingCell: {
    flex: 1,
    textAlign: 'center',
    fontSize: 4.8,
    color: '#334155',
    borderRightWidth: 0.5,
    borderRightColor: '#e2e8f0',
    paddingHorizontal: 0.5,
  },
  netWorkedCell: {
    flex: 1,
    textAlign: 'center',
    fontSize: 4.8,
    fontWeight: 'bold',
    color: '#15803d',
    borderRightWidth: 0.5,
    borderRightColor: '#e2e8f0',
    paddingHorizontal: 0.5,
  },
  otCell: {
    flex: 1,
    textAlign: 'center',
    fontSize: 4.8,
    fontWeight: 'bold',
    color: '#b45309',
    borderRightWidth: 0.5,
    borderRightColor: '#e2e8f0',
    paddingHorizontal: 0.5,
  },
  shiftCell: {
    flex: 1,
    textAlign: 'center',
    fontSize: 4.5,
    fontWeight: 'bold',
    color: '#475569',
    borderRightWidth: 0.5,
    borderRightColor: '#e2e8f0',
    paddingHorizontal: 0.5,
  },
  statsBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingTop: 4,
    borderTopWidth: 0.5,
    borderTopColor: '#e2e8f0',
    fontSize: 6.5,
    fontWeight: 'bold',
    color: '#334155',
  },
  legendRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
    marginTop: 6,
    paddingTop: 4,
    borderTopWidth: 0.5,
    borderTopColor: '#e2e8f0',
  },
  legendBadge: {
    paddingHorizontal: 3,
    paddingVertical: 1,
    borderRadius: 2,
    fontSize: 5.5,
    fontWeight: 'bold',
  },
});

/**
 * Format punch time cleanly to HH:mm (24-hour) for PDF grid so it never overlaps or touches cell borders.
 */
export const formatGridTime = (timeStr: string | null | undefined): string => {
  if (!timeStr || timeStr === '-' || timeStr === '—' || timeStr === 'null' || timeStr.trim() === '') return '-';
  const clean = timeStr.trim().replace(/[\u2013\u2014]/g, '-');
  if (clean === '-' || clean === '—') return '-';
  
  // 12-hr with AM/PM (e.g. 07:59 am, 07:40 pm, 7:59 PM, 07:59am)
  const m12 = clean.match(/^(\d{1,2}):(\d{2})\s*(am|pm)$/i);
  if (m12) {
    let h = parseInt(m12[1], 10);
    const m = m12[2];
    const isPM = m12[3].toLowerCase() === 'pm';
    if (isPM && h < 12) h += 12;
    if (!isPM && h === 12) h = 0;
    return `${String(h).padStart(2, '0')}:${m}`;
  }

  // 24-hr (e.g. 09:55, 19:48, 9:55)
  const m24 = clean.match(/^(\d{1,2}):(\d{2})$/);
  if (m24) {
    return `${m24[1].padStart(2, '0')}:${m24[2]}`;
  }
  
  return clean;
};

/**
 * Format durations cleanly to H:MM so text fits comfortably without clipping or encoding issues.
 */
export const formatGridDuration = (durStr: string | null | undefined): string => {
  if (!durStr || durStr === '-' || durStr === '—' || durStr === 'null' || durStr.trim() === '') return '-';
  const clean = durStr.trim().replace(/[\u2013\u2014]/g, '-');
  if (clean === '-' || clean === '—') return '-';
  
  // E.g. "11h 41m" -> "11:41"
  const hmMatch = clean.match(/^(\d+)\s*h\s*(\d+)?\s*m?$/i);
  if (hmMatch) {
    const h = hmMatch[1];
    const m = hmMatch[2] ? hmMatch[2].padStart(2, '0') : '00';
    return `${h}:${m}`;
  }
  
  return clean;
};

/**
 * Format Shift name to a concise code (max 4 chars) so it never spills into neighboring columns.
 */
export const formatGridShift = (shiftStr: string | null | undefined): string => {
  if (!shiftStr || shiftStr === '-' || shiftStr === '—' || shiftStr.trim() === '') return '-';
  const clean = shiftStr.trim().replace(/[\u2013\u2014]/g, '-');
  if (clean.length <= 4) return clean;
  if (/night.*12/i.test(clean)) return 'NS12';
  if (/day.*12/i.test(clean)) return 'DS12';
  if (/general/i.test(clean)) return 'GS';
  if (/night/i.test(clean)) return 'NS';
  if (/morning/i.test(clean)) return 'MS';
  if (/evening/i.test(clean)) return 'ES';
  return clean.slice(0, 4).toUpperCase();
};

export const DetailedAuditPdfDocument: React.FC<{
  employees: DetailedAuditPdfEmployee[];
  generatedBy?: string;
  periodLabel?: string;
}> = ({ employees, generatedBy, periodLabel }) => {
  const daysArray = Array.from({ length: 31 }, (_, i) => i + 1);

  return (
    <Document>
      {employees.map((emp, empIdx) => {
        const isSecurity = isSecurityEmployee(emp);
        const companyTitle = isSecurity ? 'SOUTHWALL SECURITY LLP' : 'PARADIGM SERVICES™';
        const companyLogo = isSecurity ? '/South-Wall-Logo.png' : '/paradigm-logo.png';
        const brandColor = isSecurity ? '#0f2942' : '#006B3F';

        return (
          <Page key={`${emp.empCode}-${empIdx}`} size="A4" orientation="landscape" style={matrixStyles.page}>
            {/* Header */}
            <View style={matrixStyles.headerRow} fixed>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Image src={companyLogo} style={{ height: 26, width: 85, objectFit: 'contain' }} />
                <View>
                  <Text style={[matrixStyles.title, { color: brandColor }]}>{companyTitle}</Text>
                  <Text style={matrixStyles.subtitle}>Detailed Audit Attendance Report (31-Day) · Site: {emp.department}</Text>
                </View>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={matrixStyles.subtitle}>Billing Cycle: {periodLabel || emp.billingPeriod}</Text>
                <Text style={{ fontSize: 6, color: '#94a3b8' }}>Generated by: {generatedBy || 'admin@paradigmfms.com'}</Text>
              </View>
            </View>

            {/* Main Card */}
            <View style={matrixStyles.cardContainer}>
              {/* Employee Header */}
              <View style={matrixStyles.empHeader}>
                <View>
                  <Text style={matrixStyles.empName}>Name : {emp.empName} ({emp.empCode})</Text>
                  <Text style={matrixStyles.metaText}>Role: {emp.designation} | Billing Cycle: {emp.billingPeriod}</Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={[matrixStyles.metaText, { fontWeight: 'bold', color: brandColor }]}>
                    ORG: {companyTitle}  |  SITE: {emp.department.toUpperCase()}
                  </Text>
                </View>
              </View>

            {/* Top 5 KPI Cards */}
            <View style={matrixStyles.kpiRow}>
              <View style={[matrixStyles.kpiBox, { backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }]}>
                <Text style={[matrixStyles.kpiLabel, { color: '#166534' }]}>NET WORK</Text>
                <Text style={[matrixStyles.kpiVal, { color: '#15803d' }]}>{emp.netWorkHrs} Hrs</Text>
              </View>
              <View style={[matrixStyles.kpiBox, { backgroundColor: '#ecfdf5', borderColor: '#a7f3d0' }]}>
                <Text style={[matrixStyles.kpiLabel, { color: '#047857' }]}>TOTAL OT</Text>
                <Text style={[matrixStyles.kpiVal, { color: '#059669' }]}>{emp.totalOtHrs} Hrs</Text>
              </View>
              <View style={[matrixStyles.kpiBox, { backgroundColor: '#fefce8', borderColor: '#fef08a' }]}>
                <Text style={[matrixStyles.kpiLabel, { color: '#854d0e' }]}>AVG HRS/DAY</Text>
                <Text style={[matrixStyles.kpiVal, { color: '#a16207' }]}>{emp.avgHrsPerDay} Hrs</Text>
              </View>
              <View style={matrixStyles.kpiBox}>
                <Text style={matrixStyles.kpiLabel}>GROSS / BREAK</Text>
                <Text style={matrixStyles.kpiVal}>GROSS: {emp.grossHrs}h / BREAK: {emp.breakHrs}h</Text>
              </View>
              <View style={[matrixStyles.kpiBox, { backgroundColor: '#f8fafc' }]}>
                <Text style={matrixStyles.kpiLabel}>ATTENDANCE DISTRIBUTION</Text>
                <Text style={{ fontSize: 7, color: '#334155', marginTop: 2 }}>
                  Paid: <Text style={{ fontWeight: 'bold', color: '#16a34a' }}>{emp.paidDays}</Text> | Absent: <Text style={{ fontWeight: 'bold', color: '#dc2626' }}>{emp.absentDays}</Text> | W/O: <Text style={{ fontWeight: 'bold' }}>{emp.weeklyOffs}</Text> | Payable: <Text style={{ fontWeight: 'bold', color: '#006B3F' }}>{emp.payableDays}</Text>
                </Text>
              </View>
            </View>

            {/* 31-Day Matrix Grid Table */}
            <View style={matrixStyles.gridTable}>
              {/* Header Row: Date */}
              <View style={[matrixStyles.gridRow, { backgroundColor: '#f8fafc' }]}>
                <Text style={matrixStyles.labelCell}>Date</Text>
                {daysArray.map(d => (
                  <Text key={d} style={[matrixStyles.dayCell, { fontWeight: 'bold' }]}>{d}</Text>
                ))}
              </View>

              {/* Status Row */}
              <View style={matrixStyles.gridRow}>
                <Text style={matrixStyles.labelCell}>Status</Text>
                {emp.dailyData.map(d => (
                  <Text key={d.dayNum} style={[matrixStyles.dayCell, { fontWeight: 'bold', color: d.status === 'P' ? '#16a34a' : d.status === 'W/O' ? '#0284c7' : d.status === 'A' ? '#dc2626' : d.status === 'H' ? '#1d4ed8' : '#64748b' }]}>
                    {d.status}
                  </Text>
                ))}
              </View>

              {/* InTime Row */}
              <View style={matrixStyles.gridRow}>
                <Text style={matrixStyles.labelCell}>InTime</Text>
                {emp.dailyData.map(d => (
                  <Text key={d.dayNum} style={matrixStyles.inTimeCell}>{formatGridTime(d.inTime)}</Text>
                ))}
              </View>

              {/* OutTime Row */}
              <View style={matrixStyles.gridRow}>
                <Text style={matrixStyles.labelCell}>OutTime</Text>
                {emp.dailyData.map(d => (
                  <Text key={d.dayNum} style={matrixStyles.outTimeCell}>{formatGridTime(d.outTime)}</Text>
                ))}
              </View>

              {/* Gross Dur Row */}
              <View style={matrixStyles.gridRow}>
                <Text style={matrixStyles.labelCell}>Gross Dur</Text>
                {emp.dailyData.map(d => (
                  <Text key={d.dayNum} style={matrixStyles.timingCell}>{formatGridDuration(d.grossDur)}</Text>
                ))}
              </View>

              {/* Break In Row */}
              <View style={matrixStyles.gridRow}>
                <Text style={matrixStyles.labelCell}>Break In</Text>
                {emp.dailyData.map(d => (
                  <Text key={d.dayNum} style={matrixStyles.timingCell}>{formatGridTime(d.breakIn)}</Text>
                ))}
              </View>

              {/* Break Out Row */}
              <View style={matrixStyles.gridRow}>
                <Text style={matrixStyles.labelCell}>Break Out</Text>
                {emp.dailyData.map(d => (
                  <Text key={d.dayNum} style={matrixStyles.timingCell}>{formatGridTime(d.breakOut)}</Text>
                ))}
              </View>

              {/* Break Dur Row */}
              <View style={matrixStyles.gridRow}>
                <Text style={matrixStyles.labelCell}>Break Dur</Text>
                {emp.dailyData.map(d => (
                  <Text key={d.dayNum} style={matrixStyles.timingCell}>{formatGridDuration(d.breakDur)}</Text>
                ))}
              </View>

              {/* Net Worked Row */}
              <View style={[matrixStyles.gridRow, { backgroundColor: '#f0fdf4' }]}>
                <Text style={[matrixStyles.labelCell, { backgroundColor: '#dcfce7', color: '#14532d' }]}>Net worked</Text>
                {emp.dailyData.map(d => (
                  <Text key={d.dayNum} style={matrixStyles.netWorkedCell}>{formatGridDuration(d.netWorked)}</Text>
                ))}
              </View>

              {/* Late By Row */}
              <View style={matrixStyles.gridRow}>
                <Text style={matrixStyles.labelCell}>Late By</Text>
                {emp.dailyData.map(d => {
                  const lateVal = formatGridDuration(d.lateBy);
                  const isLate = lateVal !== '-' && lateVal !== '00:00' && lateVal !== '0:00';
                  return (
                    <Text key={d.dayNum} style={[matrixStyles.timingCell, { color: isLate ? '#dc2626' : '#94a3b8', fontWeight: isLate ? 'bold' : 'normal' }]}>
                      {lateVal}
                    </Text>
                  );
                })}
              </View>

              {/* OT Row */}
              <View style={[matrixStyles.gridRow, { backgroundColor: '#fffbeb' }]}>
                <Text style={[matrixStyles.labelCell, { backgroundColor: '#fef3c7', color: '#78350f' }]}>OT</Text>
                {emp.dailyData.map(d => (
                  <Text key={d.dayNum} style={matrixStyles.otCell}>{formatGridDuration(d.ot)}</Text>
                ))}
              </View>

              {/* Shift Row */}
              <View style={[matrixStyles.gridRow, { backgroundColor: '#f1f5f9' }]}>
                <Text style={matrixStyles.labelCell}>Shift</Text>
                {emp.dailyData.map(d => (
                  <Text key={d.dayNum} style={matrixStyles.shiftCell}>{formatGridShift(d.shift)}</Text>
                ))}
              </View>
            </View>

            {/* Bottom Stats Bar */}
            <View style={matrixStyles.statsBar}>
              <Text>AVG WORKING HOURS: {emp.avgHrsPerDay}H</Text>
              <Text>SITE PRESENCE SCORE: {emp.presenceScorePct}%</Text>
              <Text>SHIFT DISTRIBUTION: Shift GS({emp.shiftGsCount}) Shift NS({emp.shiftNsCount})</Text>
            </View>

            {/* Notation Reference Footer */}
            <View style={matrixStyles.legendRow}>
              <Text style={[matrixStyles.legendBadge, { backgroundColor: '#dcfce7', color: '#15803d' }]}>P Present</Text>
              <Text style={[matrixStyles.legendBadge, { backgroundColor: '#e0e7ff', color: '#4338ca' }]}>0.5P Half Day</Text>
              <Text style={[matrixStyles.legendBadge, { backgroundColor: '#ccfbf1', color: '#0f766e' }]}>0.75P Three Quarter Day</Text>
              <Text style={[matrixStyles.legendBadge, { backgroundColor: '#fee2e2', color: '#b91c1c' }]}>A Absent</Text>
              <Text style={[matrixStyles.legendBadge, { backgroundColor: '#ffedd5', color: '#c2410c' }]}>LOP Loss of Pay</Text>
              <Text style={[matrixStyles.legendBadge, { backgroundColor: '#e0f2fe', color: '#0369a1' }]}>W/O Weekly Off</Text>
              <Text style={[matrixStyles.legendBadge, { backgroundColor: '#dbeafe', color: '#1d4ed8' }]}>H Public Holiday</Text>
              <Text style={[matrixStyles.legendBadge, { backgroundColor: '#fef3c7', color: '#b45309' }]}>H/P Holiday Present</Text>
              <Text style={[matrixStyles.legendBadge, { backgroundColor: '#fae8ff', color: '#a21caf' }]}>SL Sick Leave</Text>
              <Text style={[matrixStyles.legendBadge, { backgroundColor: '#f3e8ff', color: '#7e22ce' }]}>EL Earned Leave</Text>
            </View>
          </View>
        </Page>
        );
      })}

    </Document>
  );
};

