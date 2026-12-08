export type SupportedLanguage = 'en' | 'om' | 'am';

export const LANGUAGE_META: Record<
  SupportedLanguage,
  { code: SupportedLanguage; nativeName: string; shortLabel: string; dir: 'ltr' }
> = {
  en: { code: 'en', nativeName: 'English', shortLabel: 'EN', dir: 'ltr' },
  om: { code: 'om', nativeName: 'Afaan Oromoo', shortLabel: 'OM', dir: 'ltr' },
  am: { code: 'am', nativeName: 'አማርኛ (Amharic)', shortLabel: 'AM', dir: 'ltr' },
};

export interface InstitutionalTranslationCatalog {
  'app.name': string;
  'app.tagline': string;
  'app.skipToContent': string;
  'nav.primarySectionsAria': string;
  'nav.dest.home': string;
  'nav.dest.activities': string;
  'nav.dest.planningReports': string;
  'nav.dest.approvals': string;
  'nav.dest.performance': string;
  'nav.mobile.home': string;
  'nav.mobile.activities': string;
  'nav.mobile.planningReports': string;
  'nav.mobile.approvals': string;
  'nav.mobile.performance': string;
  'nav.adminEntry': string;
  'nav.restrictedAdmin': string;
  'nav.systemStorage': string;
  'nav.documents': string;
  'nav.search': string;
  'nav.alerts': string;
  'nav.lockSession': string;
  'nav.roleMatrix': string;
  'nav.navigationHeader': string;
  'nav.contextTabs.modules': string;
  'nav.contextTabs.tasks': string;
  'nav.contextTabs.agtools': string;
  'nav.contextTabs.reports': string;
  'nav.contextTabs.planning': string;
  'nav.contextTabs.documents': string;
  'nav.contextTabs.dashboard': string;
  'nav.contextTabs.m14': string;
  'nav.contextTabs.gis': string;

  'a11y.languageLabel': string;
  'a11y.textSizeStandard': string;
  'a11y.textSizeLarge': string;
  'a11y.contrastStandard': string;
  'a11y.contrastHigh': string;
  'a11y.displaySettings': string;

  'area.FA-01': string;
  'area.FA-02': string;
  'area.FA-03': string;
  'area.FA-04': string;
  'area.FA-05': string;
  'area.FA-06': string;

  'profile.PROFILE_A_FIELD_EXPERT': string;
  'profile.PROFILE_B_TEAM_MANAGER': string;
  'profile.PROFILE_C_DEPT_LEADERSHIP': string;
  'profile.PROFILE_D_SYSTEM_ADMIN': string;

  'home.title': string;
  'home.operatorLabel': string;
  'home.jurisdictionLabel': string;
  'home.periodLabel': string;
  'home.allPeriods': string;
  'home.analyticsBtn': string;
  'home.quickActions': string;
  'home.contextDepartment': string;
  'home.contextActivity': string;
  'home.allDepartments': string;
  'home.allActivities': string;
  'home.journeyTitle': string;
  'home.journeySubtitle': string;

  'periodTier.ANNUAL': string;
  'periodTier.QUARTERLY': string;
  'periodTier.MONTHLY': string;
  'periodTier.WEEKLY': string;

  'common.loading': string;
  'common.emptyTitle': string;
  'common.errorTitle': string;
  'common.retry': string;
  'common.dismiss': string;
  'common.save': string;
  'common.submit': string;
  'common.cancel': string;
  'common.confirm': string;
  'common.previous': string;
  'common.next': string;
  'common.pageOf': string;
  'common.showingRows': string;
  'common.rowsPerPage': string;
  'common.unresolvedTermNote': string;
  'common.offlineBanner': string;
  'common.onlineBanner': string;
}

export const TRANSLATION_CATALOG: Record<SupportedLanguage, InstitutionalTranslationCatalog> = {
  en: {
    'app.name': 'BQQU Smart',
    'app.tagline': 'Unified Institutional Workspace',
    'app.skipToContent': 'Skip to main workspace content',
    'nav.primarySectionsAria': 'Primary sections',
    'nav.dest.home': 'Home',
    'nav.dest.activities': 'My Activities',
    'nav.dest.planningReports': 'Planning & Reports',
    'nav.dest.approvals': 'Approvals',
    'nav.dest.performance': 'Performance',
    'nav.mobile.home': 'Home',
    'nav.mobile.activities': 'Activities',
    'nav.mobile.planningReports': 'Plan & Rpt',
    'nav.mobile.approvals': 'Approvals',
    'nav.mobile.performance': 'Perform.',
    'nav.adminEntry': 'Admin',
    'nav.restrictedAdmin': 'Restricted Administration',
    'nav.systemStorage': 'System & Offline Storage',
    'nav.documents': 'Documents',
    'nav.search': 'Global search',
    'nav.alerts': 'Alerts and notices',
    'nav.lockSession': 'Lock workspace session',
    'nav.roleMatrix': 'Role Matrix & Credentials →',
    'nav.navigationHeader': 'Navigation',
    'nav.contextTabs.modules': 'Modules M01–M15',
    'nav.contextTabs.tasks': 'Work Tasks Queue',
    'nav.contextTabs.agtools': 'Ag Utilities',
    'nav.contextTabs.reports': 'Standardized & O4 Reports',
    'nav.contextTabs.planning': 'Planning & Budgeting',
    'nav.contextTabs.documents': 'Document Control',
    'nav.contextTabs.dashboard': 'Analytics Dashboard',
    'nav.contextTabs.m14': 'M14 · M&E Indicators',
    'nav.contextTabs.gis': 'Oromia GIS Map',

    'a11y.languageLabel': 'Language',
    'a11y.textSizeStandard': 'Standard Text',
    'a11y.textSizeLarge': 'Large Text',
    'a11y.contrastStandard': 'Standard Contrast',
    'a11y.contrastHigh': 'High Contrast',
    'a11y.displaySettings': 'Display & Accessibility',

    'area.FA-01': 'Agricultural Development',
    'area.FA-02': 'Planning & Budgeting',
    'area.FA-03': 'Implementation Monitoring',
    'area.FA-04': 'Reporting & Evaluation',
    'area.FA-05': 'Approval & Governance',
    'area.FA-06': 'Administration & Analytics',

    'profile.PROFILE_A_FIELD_EXPERT': 'Field Expert Workspace',
    'profile.PROFILE_B_TEAM_MANAGER': 'Team / Section Manager Workspace',
    'profile.PROFILE_C_DEPT_LEADERSHIP': 'Department Leadership & Specialist Oversight',
    'profile.PROFILE_D_SYSTEM_ADMIN': 'System Administrator Command View',

    'home.title': 'Institutional Agricultural Operations Home',
    'home.operatorLabel': 'Operator',
    'home.jurisdictionLabel': 'Jurisdiction',
    'home.periodLabel': 'Period',
    'home.allPeriods': 'All Periods',
    'home.analyticsBtn': 'Institutional Analytics',
    'home.quickActions': 'Quick Actions',
    'home.contextDepartment': 'Active Department (D01–D18)',
    'home.contextActivity': 'Canonical Activity Context',
    'home.allDepartments': 'All Authorized Departments',
    'home.allActivities': 'All Approved Activities',
    'home.journeyTitle': 'End-to-End Institutional Flow',
    'home.journeySubtitle': 'Approved Activity → Plan → Assignment → Implementation → Evidence → Reporting → Review → Performance',

    'periodTier.ANNUAL': 'Annual',
    'periodTier.QUARTERLY': 'Quarterly',
    'periodTier.MONTHLY': 'Monthly',
    'periodTier.WEEKLY': 'Weekly',

    'common.loading': 'Loading authorized institutional records…',
    'common.emptyTitle': 'No records available',
    'common.errorTitle': 'Unable to Complete Operation',
    'common.retry': 'Retry',
    'common.dismiss': 'Dismiss',
    'common.save': 'Save',
    'common.submit': 'Submit',
    'common.cancel': 'Cancel',
    'common.confirm': 'Confirm',
    'common.previous': 'Previous',
    'common.next': 'Next',
    'common.pageOf': 'Page {{page}} of {{totalPages}}',
    'common.showingRows': 'Showing {{start}}–{{end}} of {{total}} rows',
    'common.rowsPerPage': 'Rows',
    'common.unresolvedTermNote': 'Source institutional label preserved verbatim (untranslated/unresolved term)',
    'common.offlineBanner': 'Offline Ready · Saved locally on device',
    'common.onlineBanner': 'Online · Synchronized workspace',
  },
  om: {
    'app.name': 'BQQU Smart',
    'app.tagline': 'Waltajjii Hojii Dhaabbataa Tokkome',
    'app.skipToContent': 'Gara qabiyyee hojii ijoo darbi',
    'nav.primarySectionsAria': 'Kutaalee ijoo',
    'nav.dest.home': 'Mana',
    'nav.dest.activities': 'Hojiiwwan Koo',
    'nav.dest.planningReports': 'Karoora fi Gabaasa',
    'nav.dest.approvals': 'Mirkaneessa',
    'nav.dest.performance': 'Raawwii',
    'nav.mobile.home': 'Mana',
    'nav.mobile.activities': 'Hojiiwwan',
    'nav.mobile.planningReports': 'Karoora',
    'nav.mobile.approvals': 'Mirkaneessa',
    'nav.mobile.performance': 'Raawwii',
    'nav.adminEntry': 'Bulchiinsa',
    'nav.restrictedAdmin': 'Bulchiinsa Daangeffame',
    'nav.systemStorage': 'Sirnaa fi Kuusaa Offline',
    'nav.documents': 'Sanadoota',
    'nav.search': 'Barbaacha waliigalaa',
    'nav.alerts': 'Beeksisawwanii fi ofeeggannoo',
    'nav.lockSession': 'Turtii hojii cufi',
    'nav.roleMatrix': 'Gahee Hojii fi Ragaa Eenyummaa →',
    'nav.navigationHeader': 'Imala Sirnaa',
    'nav.contextTabs.modules': 'Mojuuloota M01–M15',
    'nav.contextTabs.tasks': 'Tarree Hojiiwwanii',
    'nav.contextTabs.agtools': 'Meeshaalee Qonnaa',
    'nav.contextTabs.reports': 'Gabaasa Idilee fi O4',
    'nav.contextTabs.planning': 'Karoora fi Baajata',
    'nav.contextTabs.documents': 'To’annoo Sanadaa',
    'nav.contextTabs.dashboard': 'Daashboordii Xiinxalaa',
    'nav.contextTabs.m14': 'M14 · Agarsiistota M&E',
    'nav.contextTabs.gis': 'Kaartaa GIS Oromiyaa',

    'a11y.languageLabel': 'Afaan',
    'a11y.textSizeStandard': 'Barreeffama Idilee',
    'a11y.textSizeLarge': 'Barreeffama Guddaa',
    'a11y.contrastStandard': 'Ifa Idilee',
    'a11y.contrastHigh': 'Ifa Cimaa',
    'a11y.displaySettings': 'Mul’annaa fi Dhaqqabummaa',

    'area.FA-01': 'Misooma Qonnaa',
    'area.FA-02': 'Karoora fi Baajata',
    'area.FA-03': 'Hordoffii Raawwii',
    'area.FA-04': 'Gabaasa fi Madaallii',
    'area.FA-05': 'Mirkaneessaa fi Bulchiinsa',
    'area.FA-06': 'Bulchiinsaa fi Xiinxala',

    'profile.PROFILE_A_FIELD_EXPERT': 'Waltajjii Ogeessa Dirree',
    'profile.PROFILE_B_TEAM_MANAGER': 'Waltajjii Hogganaa Garee / Kutaa',
    'profile.PROFILE_C_DEPT_LEADERSHIP': 'Hooggansa Kutaa fi Hordoffii Addaa',
    'profile.PROFILE_D_SYSTEM_ADMIN': 'Waltajjii Ajajaa Bulchaa Sirnaa',

    'home.title': 'Mana Hojiiwwan Qonnaa Dhaabbataa',
    'home.operatorLabel': 'Hojjetaa',
    'home.jurisdictionLabel': 'Daangaa Hojii',
    'home.periodLabel': 'Yeroo Gabaasaa',
    'home.allPeriods': 'Yeroo Hunda',
    'home.analyticsBtn': 'Xiinxala Dhaabbataa',
    'home.quickActions': 'Tarkaanfii Ariifataa',
    'home.contextDepartment': 'Kutaa Hojii (D01–D18)',
    'home.contextActivity': 'Haala Hojii Mirkanaa’ee',
    'home.allDepartments': 'Kutaalee Hojii Hayyamaman Hunda',
    'home.allActivities': 'Hojiiwwan Mirkanaa’an Hunda',
    'home.journeyTitle': 'Adeemsa Hojii Dhaabbataa Guutuu',
    'home.journeySubtitle': 'Hojii Mirkanaa’e → Karoora → Ramaddii → Raawwii → Ragaa → Gabaasa → Gamaaggama → Raawwii Waliigalaa',

    'periodTier.ANNUAL': 'Waggaa',
    'periodTier.QUARTERLY': 'Kurmaanaa',
    'periodTier.MONTHLY': 'Ji’aa',
    'periodTier.WEEKLY': 'Torbanii',

    'common.loading': 'Ragaalee hayyamaman fe’aa jira…',
    'common.emptyTitle': 'Ragaan hin argamne',
    'common.errorTitle': 'Rakkoon hojii irratti uumameera',
    'common.retry': 'Irra deebi’i yaali',
    'common.dismiss': 'Haqi',
    'common.save': 'Olkaa’i',
    'common.submit': 'Ergi',
    'common.cancel': 'Haqi',
    'common.confirm': 'Mirkaneessi',
    'common.previous': 'Kan duraa',
    'common.next': 'Kan itti aanu',
    'common.pageOf': 'Fuula {{page}} / {{totalPages}}',
    'common.showingRows': 'Toora {{start}}–{{end}} ({{total}} keessaa)',
    'common.rowsPerPage': 'Toora',
    'common.unresolvedTermNote': 'Jechi madda dhaabbataa osoo hin jijjiiramin akkuma jirutti eegameera',
    'common.offlineBanner': 'Offline Qophii · Meeshaa irratti olkaa’ameera',
    'common.onlineBanner': 'Online · Sirna waliin wal-simeera',
  },
  am: {
    'app.name': 'BQQU Smart',
    'app.tagline': 'የተዋሃደ ተቋማዊ የስራ መድረክ',
    'app.skipToContent': 'ወደ ዋናው የስራ ይዘት እለፍ',
    'nav.primarySectionsAria': 'ዋና ክፍሎች',
    'nav.dest.home': 'መነሻ',
    'nav.dest.activities': 'የእኔ ተግባራት',
    'nav.dest.planningReports': 'ዕቅድ እና ሪፖርት',
    'nav.dest.approvals': 'ማጽደቂያዎች',
    'nav.dest.performance': 'አፈጻጸም',
    'nav.mobile.home': 'መነሻ',
    'nav.mobile.activities': 'ተግባራት',
    'nav.mobile.planningReports': 'ዕቅድ/ሪፖርት',
    'nav.mobile.approvals': 'ማጽደቂያ',
    'nav.mobile.performance': 'አፈጻጸም',
    'nav.adminEntry': 'አስተዳደር',
    'nav.restrictedAdmin': 'የተገደበ አስተዳደር',
    'nav.systemStorage': 'ስርዓት እና ከመስመር ውጭ ማከማቻ',
    'nav.documents': 'ሰነዶች',
    'nav.search': 'አጠቃላይ ፍለጋ',
    'nav.alerts': 'ማሳወቂያዎች እና ማስጠንቀቂያዎች',
    'nav.lockSession': 'ክፍለ-ጊዜን ቆልፍ',
    'nav.roleMatrix': 'የሚና ማትሪክስ እና መለያ →',
    'nav.navigationHeader': 'አሰሳ',
    'nav.contextTabs.modules': 'ሞጁሎች M01–M15',
    'nav.contextTabs.tasks': 'የስራ ተግባራት ወረፋ',
    'nav.contextTabs.agtools': 'የግብርና መሳሪያዎች',
    'nav.contextTabs.reports': 'መደበኛ እና O4 ሪፖርቶች',
    'nav.contextTabs.planning': 'ዕቅድ እና በጀት',
    'nav.contextTabs.documents': 'የሰነድ ቁጥጥር',
    'nav.contextTabs.dashboard': 'የትንታኔ ዳሽቦርድ',
    'nav.contextTabs.m14': 'M14 · የክትትል እና ግምገማ አመልካቾች',
    'nav.contextTabs.gis': 'የኦሮሚያ GIS ካርታ',

    'a11y.languageLabel': 'ቋንቋ',
    'a11y.textSizeStandard': 'መደበኛ ጽሑፍ',
    'a11y.textSizeLarge': 'ትልቅ ጽሑፍ',
    'a11y.contrastStandard': 'መደበኛ ንጽጽር',
    'a11y.contrastHigh': 'ከፍተኛ ንጽጽር',
    'a11y.displaySettings': 'ዕይታ እና ተደራሽነት',

    'area.FA-01': 'የግብርና ልማት',
    'area.FA-02': 'ዕቅድ እና በጀት',
    'area.FA-03': 'የአፈጻጸም ክትትል',
    'area.FA-04': 'ሪፖርት እና ግምገማ',
    'area.FA-05': 'ማጽደቅ እና አስተዳደር',
    'area.FA-06': 'አስተዳደር እና ትንታኔ',

    'profile.PROFILE_A_FIELD_EXPERT': 'የመስክ ባለሙያ የስራ መድረክ',
    'profile.PROFILE_B_TEAM_MANAGER': 'የቡድን / ክፍል ኃላፊ የስራ መድረክ',
    'profile.PROFILE_C_DEPT_LEADERSHIP': 'የመምሪያ አመራር እና ልዩ ቁጥጥር',
    'profile.PROFILE_D_SYSTEM_ADMIN': 'የስርዓት አስተዳዳሪ የቁጥጥር ገጽ',

    'home.title': 'ተቋማዊ የግብርና ስራዎች መነሻ',
    'home.operatorLabel': 'ባለሙያ',
    'home.jurisdictionLabel': 'የስራ ክልል',
    'home.periodLabel': 'የሪፖርት ጊዜ',
    'home.allPeriods': 'ሁሉም ጊዜያት',
    'home.analyticsBtn': 'ተቋማዊ ትንታኔ',
    'home.quickActions': 'ፈጣን ተግባራት',
    'home.contextDepartment': 'ንቁ ክፍል (D01–D18)',
    'home.contextActivity': 'የተረጋገጠ ተግባር አውድ',
    'home.allDepartments': 'ሁሉም የተፈቀዱ ክፍሎች',
    'home.allActivities': 'ሁሉም የጸደቁ ተግባራት',
    'home.journeyTitle': 'ከጫፍ እስከ ጫፍ ተቋማዊ የስራ ሂደት',
    'home.journeySubtitle': 'የጸደቀ ተግባር → ዕቅድ → ምደባ → ትግበራ → ማስረጃ → ሪፖርት → ግምገማ → አፈጻጸም',

    'periodTier.ANNUAL': 'ዓመታዊ',
    'periodTier.QUARTERLY': 'ሩብ ዓመት',
    'periodTier.MONTHLY': 'ወርሃዊ',
    'periodTier.WEEKLY': 'ሳምንታዊ',

    'common.loading': 'የተፈቀዱ ተቋማዊ መዝገቦችን በመጫን ላይ…',
    'common.emptyTitle': 'ምንም መዝገብ አልተገኘም',
    'common.errorTitle': 'ተግባሩን ማጠናቀቅ አልተቻለም',
    'common.retry': 'እንደገና ሞክር',
    'common.dismiss': 'ዝጋ',
    'common.save': 'አስቀምጥ',
    'common.submit': 'አስገባ',
    'common.cancel': 'ሰርዝ',
    'common.confirm': 'አረጋግጥ',
    'common.previous': 'ቀዳሚ',
    'common.next': 'ቀጣይ',
    'common.pageOf': 'ገጽ {{page}} ከ {{totalPages}}',
    'common.showingRows': 'ከ {{total}} መስመሮች {{start}}–{{end}} እየታየ ነው',
    'common.rowsPerPage': 'መስመሮች',
    'common.unresolvedTermNote': 'የምንጭ ተቋማዊ ስያሜ ሳይለወጥ ተጠብቋል',
    'common.offlineBanner': 'ከመስመር ውጭ ዝግጁ · በመሳሪያው ላይ ተቀምጧል',
    'common.onlineBanner': 'በመስመር ላይ · የተመሳሰለ የስራ መድረክ',
  },
};

export function translateKey(
  language: SupportedLanguage,
  key: keyof InstitutionalTranslationCatalog,
  vars?: Record<string, string | number>
): string {
  const dict = TRANSLATION_CATALOG[language] || TRANSLATION_CATALOG.en;
  let text = dict[key] || TRANSLATION_CATALOG.en[key] || key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), String(v));
    }
  }
  return text;
}

/**
 * Governance Rule: Never invent official translations for unresolved institutional
 * terminology. When an English or Afaan Oromoo authoritative label is missing/unresolved,
 * return the exact verbatim source string with an honest transparency flag.
 */
export function formatInstitutionalTerm(params: {
  language: SupportedLanguage;
  oromoLabel?: string | null;
  englishLabel?: string | null;
  amharicLabel?: string | null;
  unresolved?: boolean;
}): { label: string; isUnresolvedFallback: boolean } {
  const cleanOm = params.oromoLabel?.trim();
  const cleanEn = params.englishLabel?.trim();
  const cleanAm = params.amharicLabel?.trim();

  if (params.language === 'om') {
    if (cleanOm) return { label: cleanOm, isUnresolvedFallback: Boolean(params.unresolved) };
    if (cleanEn) return { label: cleanEn, isUnresolvedFallback: true };
  }
  if (params.language === 'am') {
    if (cleanAm) return { label: cleanAm, isUnresolvedFallback: Boolean(params.unresolved) };
    if (cleanEn) return { label: cleanEn, isUnresolvedFallback: true };
    if (cleanOm) return { label: cleanOm, isUnresolvedFallback: true };
  }
  if (cleanEn) return { label: cleanEn, isUnresolvedFallback: Boolean(params.unresolved) };
  if (cleanOm) return { label: cleanOm, isUnresolvedFallback: Boolean(params.unresolved) };
  return { label: cleanAm || '—', isUnresolvedFallback: true };
}
