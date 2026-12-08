/**
 * Shared Ethiopian civil-calendar and BQQU fiscal-period primitives.
 *
 * Storage remains Gregorian/UTC and unambiguous. Ethiopian dates are display and
 * period coordinates. Fiscal-year boundary authority remains DEC-001; this
 * implementation uses the project fixture convention Hamle 1 through Sene 30.
 * Working-day/public-holiday exclusions remain blocked pending DEC-006.
 */

import type { ReportingPeriod } from '../types/bqqu';

export type SupportedCalendarLanguage = 'en' | 'om' | 'am';

export interface EthiopianDate {
  year: number;
  month: number;
  day: number;
}

export interface GregorianDate {
  year: number;
  month: number;
  day: number;
}

export type FiscalQuarter = 'Q1' | 'Q2' | 'Q3' | 'Q4';

export interface FiscalPeriod {
  fiscalYearEfy: number;
  quarter: FiscalQuarter;
  ethiopianMonth: number;
  ethiopianYear: number;
}

export interface FiscalYearRange {
  fiscalYearEfy: number;
  start: GregorianDate;
  end: GregorianDate;
  startIso: string;
  endIso: string;
  timezone: 'Africa/Addis_Ababa';
  boundaryStatus: 'IMPLEMENTATION_FIXTURE_PENDING_DEC_001';
}

export interface EfyPeriodScheduleItem {
  id: string;
  periodCode: string;
  label: string;
  frequency: 'ANNUAL' | 'QUARTERLY' | 'MONTHLY';
  fiscalYearEfy: number;
  quarter?: FiscalQuarter;
  ethiopianMonth?: number;
  startIso: string;
  endIso: string;
  submissionDeadlineIso: string;
  approvalDeadlineIso: string;
  boundaryStatus: 'IMPLEMENTATION_FIXTURE_PENDING_DEC_001';
}

// Ethiopian epoch expressed as the Julian day number for EC 1-1-1.
const ETHIOPIAN_EPOCH_JDN = 1724221;

const MONTH_LABELS_EN = [
  '',
  'Meskerem',
  'Tikimt',
  'Hidar',
  'Tahsas',
  'Tir',
  'Yekatit',
  'Megabit',
  'Miyazya',
  'Ginbot',
  'Sene',
  'Hamle',
  'Nehase',
  'Pagume',
] as const;

const MONTH_LABELS_OM = [
  '',
  'Fuulbaana',
  'Onkololeessa',
  'Sadaasa',
  'Muddee',
  'Amajjii',
  'Guraandhala',
  'Bitootessa',
  'Ebla',
  'Caamsaa',
  'Waxabajjii',
  'Adoolessa',
  'Hagayya',
  'Qaammee',
] as const;

export const ETHIOPIAN_MONTH_LABELS: Record<SupportedCalendarLanguage, readonly string[]> = {
  // Localized labels are configuration data. English transliteration is controlled fallback
  // for am; Oromo uses Afaan Oromo month labels from the BQQU operational calendar.
  en: MONTH_LABELS_EN,
  om: MONTH_LABELS_OM,
  am: MONTH_LABELS_EN,
};

export function isEthiopianLeapYear(year: number): boolean {
  return year % 4 === 3;
}

export function daysInEthiopianMonth(year: number, month: number): number {
  if (!Number.isInteger(year) || year < 1 || !Number.isInteger(month) || month < 1 || month > 13) {
    throw new RangeError('Ethiopian year must be positive and month must be 1..13.');
  }
  if (month <= 12) return 30;
  return isEthiopianLeapYear(year) ? 6 : 5;
}

export function assertEthiopianDate(value: EthiopianDate): EthiopianDate {
  const max = daysInEthiopianMonth(value.year, value.month);
  if (!Number.isInteger(value.day) || value.day < 1 || value.day > max) {
    throw new RangeError(`Invalid Ethiopian date ${value.year}-${value.month}-${value.day}.`);
  }
  return value;
}

function gregorianToJdn(value: GregorianDate): number {
  if (!Number.isInteger(value.year) || value.year < 1 || !Number.isInteger(value.month) || value.month < 1 || value.month > 12) {
    throw new RangeError('Gregorian date has invalid year or month.');
  }
  const utc = new Date(Date.UTC(value.year, value.month - 1, value.day));
  if (utc.getUTCFullYear() !== value.year || utc.getUTCMonth() !== value.month - 1 || utc.getUTCDate() !== value.day) {
    throw new RangeError(`Invalid Gregorian date ${value.year}-${value.month}-${value.day}.`);
  }
  const a = Math.floor((14 - value.month) / 12);
  const y = value.year + 4800 - a;
  const m = value.month + 12 * a - 3;
  return (
    value.day +
    Math.floor((153 * m + 2) / 5) +
    365 * y +
    Math.floor(y / 4) -
    Math.floor(y / 100) +
    Math.floor(y / 400) -
    32045
  );
}

function jdnToGregorian(jdn: number): GregorianDate {
  const a = jdn + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  const c = a - Math.floor((146097 * b) / 4);
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor((1461 * d) / 4);
  const m = Math.floor((5 * e + 2) / 153);
  return {
    year: 100 * b + d - 4800 + Math.floor(m / 10),
    month: m + 3 - 12 * Math.floor(m / 10),
    day: e - Math.floor((153 * m + 2) / 5) + 1,
  };
}

export function ethiopianToGregorian(value: EthiopianDate): GregorianDate {
  assertEthiopianDate(value);
  const jdn =
    ETHIOPIAN_EPOCH_JDN +
    365 * (value.year - 1) +
    Math.floor(value.year / 4) +
    30 * (value.month - 1) +
    value.day -
    1;
  return jdnToGregorian(jdn);
}

export function gregorianToEthiopian(value: GregorianDate): EthiopianDate {
  const jdn = gregorianToJdn(value);
  const year = Math.floor((4 * (jdn - ETHIOPIAN_EPOCH_JDN) + 1463) / 1461);
  const firstDay = ETHIOPIAN_EPOCH_JDN + 365 * (year - 1) + Math.floor(year / 4);
  const dayOfYear = jdn - firstDay;
  const result = { year, month: Math.floor(dayOfYear / 30) + 1, day: (dayOfYear % 30) + 1 };
  return assertEthiopianDate(result);
}

function parseIsoDate(isoDate: string): GregorianDate {
  const match = /^(\d{4,})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) throw new RangeError(`Expected Gregorian ISO date YYYY-MM-DD, received ${isoDate}.`);
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

export function toIsoDate(value: GregorianDate): string {
  gregorianToJdn(value);
  return `${String(value.year).padStart(4, '0')}-${String(value.month).padStart(2, '0')}-${String(value.day).padStart(2, '0')}`;
}

export function ethiopianToIsoDate(value: EthiopianDate): string {
  return toIsoDate(ethiopianToGregorian(value));
}

export function isoDateToEthiopian(isoDate: string): EthiopianDate {
  return gregorianToEthiopian(parseIsoDate(isoDate));
}

function addDaysIso(isoDate: string, days: number): string {
  const jdn = gregorianToJdn(parseIsoDate(isoDate));
  return toIsoDate(jdnToGregorian(jdn + days));
}

/**
 * BQQU EFY fixture rule: EFY N starts at Hamle 1 of EC N-1 and ends at Sene
 * 30 of EC N. This yields EFY 2019 = 2026-07-08..2027-07-07 and EFY 2020 =
 * 2027-07-08..2028-07-07. DEC-001 still controls institutional activation.
 */
export function fiscalYearRange(fiscalYearEfy: number): FiscalYearRange {
  if (!Number.isInteger(fiscalYearEfy) || fiscalYearEfy < 1) {
    throw new RangeError('EFY must be a positive integer.');
  }
  const start = ethiopianToGregorian({ year: fiscalYearEfy - 1, month: 11, day: 1 });
  const end = ethiopianToGregorian({ year: fiscalYearEfy, month: 10, day: 30 });
  return {
    fiscalYearEfy,
    start,
    end,
    startIso: toIsoDate(start),
    endIso: toIsoDate(end),
    timezone: 'Africa/Addis_Ababa',
    boundaryStatus: 'IMPLEMENTATION_FIXTURE_PENDING_DEC_001',
  };
}

export function fiscalPeriodForEthiopianDate(value: EthiopianDate): FiscalPeriod {
  assertEthiopianDate(value);
  const fiscalYearEfy = value.month >= 11 ? value.year + 1 : value.year;
  const quarter: FiscalQuarter =
    value.month === 11 || value.month === 12 || value.month === 1
      ? 'Q1'
      : value.month >= 2 && value.month <= 4
        ? 'Q2'
        : value.month >= 5 && value.month <= 7
          ? 'Q3'
          : 'Q4';
  return { fiscalYearEfy, quarter, ethiopianMonth: value.month, ethiopianYear: value.year };
}

export function fiscalPeriodForIsoDate(isoDate: string): FiscalPeriod {
  return fiscalPeriodForEthiopianDate(isoDateToEthiopian(isoDate));
}

export function localizedEthiopianMonthLabel(
  month: number,
  language: SupportedCalendarLanguage = 'en'
): string {
  if (!Number.isInteger(month) || month < 1 || month > 13) {
    throw new RangeError('Ethiopian month must be 1..13.');
  }
  return ETHIOPIAN_MONTH_LABELS[language][month];
}

/**
 * Generates deterministic EFY Annual, Quarterly (Q1-Q4), and Monthly (Hamle-Sene)
 * schedule fixtures anchored to Africa/Addis_Ababa. No holidays or working-day
 * exemptions are invented (DEC-006).
 */
export function generateEfyFixtureSchedule(fiscalYearEfy: number): EfyPeriodScheduleItem[] {
  const fy = fiscalYearRange(fiscalYearEfy);
  const items: EfyPeriodScheduleItem[] = [
    {
      id: `per-efy${fiscalYearEfy}-annual`,
      periodCode: `EFY-${fiscalYearEfy}`,
      label: `EFY ${fiscalYearEfy} Annual Plan & Reporting Cycle`,
      frequency: 'ANNUAL',
      fiscalYearEfy,
      startIso: fy.startIso,
      endIso: fy.endIso,
      submissionDeadlineIso: addDaysIso(fy.endIso, 15),
      approvalDeadlineIso: addDaysIso(fy.endIso, 30),
      boundaryStatus: 'IMPLEMENTATION_FIXTURE_PENDING_DEC_001',
    },
  ];

  // Q1: Hamle(11)-Meskerem(1); Q2: Tikimt(2)-Tahsas(4); Q3: Tir(5)-Megabit(7); Q4: Miyazya(8)-Sene(10)
  const quarters: Array<{
    q: FiscalQuarter;
    startEc: EthiopianDate;
    endEc: EthiopianDate;
  }> = [
    { q: 'Q1', startEc: { year: fiscalYearEfy - 1, month: 11, day: 1 }, endEc: { year: fiscalYearEfy, month: 1, day: 30 } },
    { q: 'Q2', startEc: { year: fiscalYearEfy, month: 2, day: 1 }, endEc: { year: fiscalYearEfy, month: 4, day: 30 } },
    { q: 'Q3', startEc: { year: fiscalYearEfy, month: 5, day: 1 }, endEc: { year: fiscalYearEfy, month: 7, day: 30 } },
    { q: 'Q4', startEc: { year: fiscalYearEfy, month: 8, day: 1 }, endEc: { year: fiscalYearEfy, month: 10, day: 30 } },
  ];

  for (const qDef of quarters) {
    const startIso = ethiopianToIsoDate(qDef.startEc);
    const endIso = ethiopianToIsoDate(qDef.endEc);
    items.push({
      id: `per-efy${fiscalYearEfy}-${qDef.q.toLowerCase()}`,
      periodCode: `EFY-${fiscalYearEfy}-${qDef.q}`,
      label: `EFY ${fiscalYearEfy} ${qDef.q} (${localizedEthiopianMonthLabel(qDef.startEc.month)}–${localizedEthiopianMonthLabel(qDef.endEc.month)})`,
      frequency: 'QUARTERLY',
      fiscalYearEfy,
      quarter: qDef.q,
      startIso,
      endIso,
      submissionDeadlineIso: addDaysIso(endIso, 10),
      approvalDeadlineIso: addDaysIso(endIso, 20),
      boundaryStatus: 'IMPLEMENTATION_FIXTURE_PENDING_DEC_001',
    });
  }

  // Monthly periods along fiscal sequence M01 (Hamle) .. M12 (Sene)
  const fiscalMonths = [
    { idx: 1, ecYear: fiscalYearEfy - 1, ecMonth: 11, q: 'Q1' as const },
    { idx: 2, ecYear: fiscalYearEfy - 1, ecMonth: 12, q: 'Q1' as const },
    { idx: 3, ecYear: fiscalYearEfy, ecMonth: 1, q: 'Q1' as const },
    { idx: 4, ecYear: fiscalYearEfy, ecMonth: 2, q: 'Q2' as const },
    { idx: 5, ecYear: fiscalYearEfy, ecMonth: 3, q: 'Q2' as const },
    { idx: 6, ecYear: fiscalYearEfy, ecMonth: 4, q: 'Q2' as const },
    { idx: 7, ecYear: fiscalYearEfy, ecMonth: 5, q: 'Q3' as const },
    { idx: 8, ecYear: fiscalYearEfy, ecMonth: 6, q: 'Q3' as const },
    { idx: 9, ecYear: fiscalYearEfy, ecMonth: 7, q: 'Q3' as const },
    { idx: 10, ecYear: fiscalYearEfy, ecMonth: 8, q: 'Q4' as const },
    { idx: 11, ecYear: fiscalYearEfy, ecMonth: 9, q: 'Q4' as const },
    { idx: 12, ecYear: fiscalYearEfy, ecMonth: 10, q: 'Q4' as const },
  ];

  for (const m of fiscalMonths) {
    const mStartIso = ethiopianToIsoDate({ year: m.ecYear, month: m.ecMonth, day: 1 });
    // Note: Nehase (month 12) flows seamlessly through Pagume inside Q1; last day of M02 calendar span
    const endEcMonthDay = m.ecMonth === 12 ? daysInEthiopianMonth(m.ecYear, 13) : 30;
    const endEcMonth = m.ecMonth === 12 ? 13 : m.ecMonth;
    const mEndIso = ethiopianToIsoDate({ year: m.ecYear, month: endEcMonth, day: endEcMonthDay });
    items.push({
      id: `per-efy${fiscalYearEfy}-m${String(m.idx).padStart(2, '0')}`,
      periodCode: `EFY-${fiscalYearEfy}-M${String(m.idx).padStart(2, '0')}`,
      label: `EFY ${fiscalYearEfy} M${String(m.idx).padStart(2, '0')} (${localizedEthiopianMonthLabel(m.ecMonth, 'en')} / ${localizedEthiopianMonthLabel(m.ecMonth, 'om')})`,
      frequency: 'MONTHLY',
      fiscalYearEfy,
      quarter: m.q,
      ethiopianMonth: m.ecMonth,
      startIso: mStartIso,
      endIso: mEndIso,
      submissionDeadlineIso: addDaysIso(mEndIso, 5),
      approvalDeadlineIso: addDaysIso(mEndIso, 10),
      boundaryStatus: 'IMPLEMENTATION_FIXTURE_PENDING_DEC_001',
    });
  }

  return items;
}

export function validateFiscalPeriodDefinition(
  period: Pick<
    ReportingPeriod,
    'periodCode' | 'startDate' | 'endDate' | 'submissionDeadline' | 'approvalDeadline' | 'status'
  >
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!period.periodCode?.trim()) {
    errors.push('periodCode is required.');
  }
  try {
    parseIsoDate(period.startDate);
    parseIsoDate(period.endDate);
    parseIsoDate(period.submissionDeadline);
    parseIsoDate(period.approvalDeadline);
    if (period.startDate > period.endDate) {
      errors.push(`startDate (${period.startDate}) must not be after endDate (${period.endDate}).`);
    }
    if (period.submissionDeadline < period.endDate) {
      errors.push(`submissionDeadline (${period.submissionDeadline}) cannot precede period endDate (${period.endDate}).`);
    }
    if (period.approvalDeadline < period.submissionDeadline) {
      errors.push(`approvalDeadline (${period.approvalDeadline}) cannot precede submissionDeadline (${period.submissionDeadline}).`);
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : 'Invalid ISO date format.');
  }
  return { valid: errors.length === 0, errors };
}

export function isPeriodClosedStatus(status: ReportingPeriod['status'] | string | undefined): boolean {
  return status === 'CLOSED' || status === 'ARCHIVED';
}
