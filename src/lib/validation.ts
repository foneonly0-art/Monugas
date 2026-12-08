import type {
  DocumentRecord,
  IndicatorRecord,
  ModuleCode,
  OperationalRecord,
} from '../types/bqqu';

export interface ValidationOutcome {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export interface StockBalanceSummary {
  key: string;
  itemSku: string;
  itemName: string;
  warehouse: string;
  lotNumber: string;
  balance: number;
  unit: string;
  totalValuationEtb: number;
  lowStock: boolean;
}

export const MODULE_METADATA: Record<
  ModuleCode,
  { code: ModuleCode; name: string; shortName: string; category: string; route: string }
> = {
  M01: { code: 'M01', name: 'Farmer Registry & Cadastre', shortName: 'Farmer Registry', category: 'Field & Cadastre', route: 'm01' },
  M02: { code: 'M02', name: 'Extension & GIS Visits', shortName: 'Extension & GIS', category: 'Field & Cadastre', route: 'm02' },
  M03: { code: 'M03', name: 'Training & Adoption', shortName: 'Training & Adoption', category: 'Capacity & Inputs', route: 'm03' },
  M04: { code: 'M04', name: 'Input Stock Ledger', shortName: 'Input Stock', category: 'Capacity & Inputs', route: 'm04' },
  M05: { code: 'M05', name: 'Irrigation Design & Gates', shortName: 'Irrigation Gates', category: 'Irrigation & Infra', route: 'm05' },
  M06: { code: 'M06', name: 'Construction & Payments', shortName: 'Construction IPC', category: 'Irrigation & Infra', route: 'm06' },
  M07: { code: 'M07', name: 'WUA & O&M Governance', shortName: 'WUA / O&M', category: 'Irrigation & Infra', route: 'm07' },
  M08: { code: 'M08', name: 'Watershed & Terracing', shortName: 'Watershed', category: 'Natural Resources', route: 'm08' },
  M09: { code: 'M09', name: 'Forestry & Nurseries', shortName: 'Forestry', category: 'Natural Resources', route: 'm09' },
  M10: { code: 'M10', name: 'Crop Harvest & Aggregation', shortName: 'Crop Harvest', category: 'Value Chain', route: 'm10' },
  M11: { code: 'M11', name: 'Value Chain QR Traceability', shortName: 'QR Traceability', category: 'Value Chain', route: 'm11' },
  M12: { code: 'M12', name: 'Livestock & Herds', shortName: 'Livestock', category: 'Livestock & PSNP', route: 'm12' },
  M13: { code: 'M13', name: 'Food Security / PSNP', shortName: 'Food Security PSNP', category: 'Livestock & PSNP', route: 'm13' },
  M14: { code: 'M14', name: 'Monitoring & Evaluation', shortName: 'M&E Indicators', category: 'Governance & M&E', route: 'm14' },
  M15: { code: 'M15', name: 'Confidential Grievance', shortName: 'Confidential M15', category: 'Safeguards', route: 'm15' },
};

/**
 * Computes net stock balances per (SKU + Warehouse + Lot) from M04 records.
 */
export function computeM04StockBalances(
  records: OperationalRecord[],
  minThreshold = 200,
  options?: { includePending?: boolean }
): StockBalanceSummary[] {
  const includePending = Boolean(options?.includePending);
  const map = new Map<string, StockBalanceSummary>();

  for (const r of records) {
    if (r.module !== 'M04') continue;
    // P1-01: Only APPROVED stock movements mutate live available balances unless explicitly opted in.
    if (!includePending && r.status !== 'APPROVED') continue;
    const sku = (r.itemSku || 'SKU-UNSPECIFIED').trim();
    const warehouse = (r.warehouse || 'Main Store').trim();
    const lot = (r.lotNumber || 'LOT-STD').trim();
    const qty = Number(r.quantity || 0);
    const unitCost = Number(r.unitCostEtb || 0);
    const key = `${sku}::${warehouse}::${lot}`;

    const current = map.get(key) || {
      key,
      itemSku: sku,
      itemName: r.itemName || sku,
      warehouse,
      lotNumber: lot,
      balance: 0,
      unit: r.unit || 'kg',
      totalValuationEtb: 0,
      lowStock: false,
    };

    const mov = r.movementType || 'RECEIPT';
    if (mov === 'RECEIPT' || mov === 'RETURN') {
      current.balance += qty;
      current.totalValuationEtb += qty * unitCost;
    } else if (mov === 'ISSUE' || mov === 'TRANSFER') {
      current.balance -= qty;
      current.totalValuationEtb -= qty * unitCost;
    } else if (mov === 'ADJUSTMENT') {
      current.balance += qty;
      current.totalValuationEtb += qty * unitCost;
    }
    current.lowStock = current.balance < minThreshold;
    map.set(key, current);

    // Handle inbound transfer target warehouse (P1-02: skip invalid self-transfers)
    const trimmedTarget = (r.targetWarehouse || '').trim();
    if (mov === 'TRANSFER' && trimmedTarget && trimmedTarget.toLowerCase() !== warehouse.toLowerCase()) {
      const targetKey = `${sku}::${trimmedTarget}::${lot}`;
      const targetCur = map.get(targetKey) || {
        key: targetKey,
        itemSku: sku,
        itemName: r.itemName || sku,
        warehouse: trimmedTarget,
        lotNumber: lot,
        balance: 0,
        unit: r.unit || 'kg',
        totalValuationEtb: 0,
        lowStock: false,
      };
      targetCur.balance += qty;
      targetCur.totalValuationEtb += qty * unitCost;
      targetCur.lowStock = targetCur.balance < minThreshold;
      map.set(targetKey, targetCur);
    }
  }

  return Array.from(map.values()).sort((a, b) => a.itemSku.localeCompare(b.itemSku));
}

export function validateOperationalRecord(
  candidate: OperationalRecord,
  existingRecords: OperationalRecord[],
  minStockThreshold = 200
): ValidationOutcome {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!candidate.title || candidate.title.trim().length < 3) {
    errors.push('Record title must be at least 3 characters.');
  }
  if (!candidate.locationId) {
    errors.push('Administrative location (Region/Zone/Woreda/Kebele) is required.');
  }
  if (!candidate.reportingPeriod) {
    errors.push('Reporting period is required.');
  }

  if (candidate.module === 'M01') {
    if (!candidate.farmerId || candidate.farmerId.trim().length < 3) {
      errors.push('Farmer / Household ID is required.');
    } else {
      const dup = existingRecords.find(
        (r) =>
          r.id !== candidate.id &&
          r.module === 'M01' &&
          r.farmerId?.trim().toLowerCase() === candidate.farmerId?.trim().toLowerCase()
      );
      if (dup) {
        warnings.push(`Potential duplicate Farmer ID "${candidate.farmerId}" already exists (${dup.title}).`);
      }
    }
    if (candidate.farmerPhone && !/^(\+251|0)?9\d{8}$/.test(candidate.farmerPhone.replace(/[\s-]/g, ''))) {
      warnings.push('Phone format does not match standard Ethiopian mobile pattern (+2519XXXXXXXX / 09XXXXXXXX).');
    }
  }

  if (candidate.module === 'M04') {
    if (!candidate.itemSku || !candidate.warehouse) {
      errors.push('SKU and Warehouse are required for M04 stock ledger movements.');
    }
    if (typeof candidate.unitCostEtb === 'number' && candidate.unitCostEtb < 0) {
      errors.push('M04 unit cost (ETB) cannot be negative.');
    }
    const qty = Number(candidate.quantity || 0);
    if (candidate.movementType !== 'ADJUSTMENT' && qty <= 0) {
      errors.push('Stock movement quantity must be greater than zero.');
    }
    if (candidate.movementType === 'TRANSFER') {
      const srcWh = (candidate.warehouse || '').trim();
      const dstWh = (candidate.targetWarehouse || '').trim();
      if (!dstWh) {
        errors.push('Destination (target) warehouse is required for M04 stock transfers.');
      } else if (srcWh && dstWh.toLowerCase() === srcWh.toLowerCase()) {
        errors.push('Transfer destination warehouse must be different from the source warehouse.');
      }
    }
    if (candidate.movementType === 'ISSUE' || candidate.movementType === 'TRANSFER') {
      const otherRecords = existingRecords.filter((r) => r.id !== candidate.id);
      const balances = computeM04StockBalances(otherRecords, minStockThreshold);
      const matched = balances.find(
        (b) =>
          b.itemSku.toLowerCase() === (candidate.itemSku || '').trim().toLowerCase() &&
          b.warehouse.toLowerCase() === (candidate.warehouse || '').trim().toLowerCase() &&
          b.lotNumber.toLowerCase() === (candidate.lotNumber || 'LOT-STD').trim().toLowerCase()
      );
      const available = matched ? matched.balance : 0;
      if (available - qty < 0) {
        errors.push(
          `Negative stock prevented: Available balance in ${candidate.warehouse} (${candidate.itemSku}) is ${available} ${candidate.unit || 'units'}, cannot issue ${qty}.`
        );
      } else if (available - qty < minStockThreshold) {
        warnings.push(
          `Low-stock alert: Remaining balance (${available - qty}) falls below threshold (${minStockThreshold}).`
        );
      }
    }
  }

  if (typeof candidate.latitude === 'number' && (candidate.latitude < -90 || candidate.latitude > 90)) {
    errors.push('Latitude must be between -90 and 90 degrees.');
  }
  if (typeof candidate.longitude === 'number' && (candidate.longitude < -180 || candidate.longitude > 180)) {
    errors.push('Longitude must be between -180 and 180 degrees.');
  }
  if (typeof candidate.financialAmountEtb === 'number' && candidate.financialAmountEtb < 0) {
    errors.push('Financial amount (ETB) cannot be negative.');
  }
  if (candidate.module === 'M01') {
    if (typeof candidate.landSizeHa === 'number' && candidate.landSizeHa < 0) {
      errors.push('Land size (ha) cannot be negative.');
    }
    if (typeof candidate.householdSize === 'number' && candidate.householdSize < 0) {
      errors.push('Household size cannot be negative.');
    }
  }
  if (candidate.module === 'M03') {
    if (typeof candidate.femaleParticipants === 'number' && candidate.femaleParticipants < 0) {
      errors.push('Female participant count cannot be negative.');
    }
    if (typeof candidate.maleParticipants === 'number' && candidate.maleParticipants < 0) {
      errors.push('Male participant count cannot be negative.');
    }
    if (typeof candidate.adoptionRatePct === 'number' && (candidate.adoptionRatePct < 0 || candidate.adoptionRatePct > 100)) {
      errors.push('Adoption rate percentage must be between 0% and 100%.');
    }
  }
  if (candidate.module === 'M05') {
    if (typeof candidate.commandAreaHa === 'number' && candidate.commandAreaHa < 0) {
      errors.push('Irrigation command area (ha) cannot be negative.');
    }
    if (typeof candidate.canalKm === 'number' && candidate.canalKm < 0) {
      errors.push('Canal length (km) cannot be negative.');
    }
    if (typeof candidate.flowRateLs === 'number' && candidate.flowRateLs < 0) {
      errors.push('Gate flow rate (L/s) cannot be negative.');
    }
  }
  if (candidate.module === 'M06') {
    if (
      typeof candidate.completionPct === 'number' &&
      (candidate.completionPct < 0 || candidate.completionPct > 100)
    ) {
      errors.push('Construction completion percentage must be between 0% and 100%.');
    }
    if (candidate.status !== 'DRAFT' && !candidate.ipcNumber?.trim()) {
      warnings.push('IPC reference number is recommended before submitting construction payment certificates.');
    }
    if (candidate.status !== 'DRAFT' && !candidate.contractorRef?.trim()) {
      warnings.push('Contractor / executing unit name is recommended for M06 records.');
    }
  }
  if (candidate.module === 'M07') {
    if (typeof candidate.wuaMembersCount === 'number' && candidate.wuaMembersCount < 0) {
      errors.push('WUA member count cannot be negative.');
    }
    if (typeof candidate.feeCollectionPct === 'number' && (candidate.feeCollectionPct < 0 || candidate.feeCollectionPct > 100)) {
      errors.push('WUA fee collection percentage must be between 0% and 100%.');
    }
  }
  if ((candidate.module === 'M08' || candidate.module === 'M09' || candidate.module === 'M10' || candidate.module === 'M11' || candidate.module === 'M12' || candidate.module === 'M13') && typeof candidate.quantity === 'number' && candidate.quantity < 0) {
    errors.push(`${candidate.module} quantity cannot be negative.`);
  }
  if (candidate.module === 'M11' && candidate.status !== 'DRAFT' && !candidate.lotNumber?.trim()) {
    warnings.push('Batch / lot number is recommended for M11 QR traceability.');
  }

  if (candidate.module === 'M09' && typeof candidate.survivalPct === 'number') {
    if (candidate.survivalPct < 0 || candidate.survivalPct > 100) {
      errors.push('Seedling survival rate must be between 0% and 100%.');
    }
  }

  if (candidate.module === 'M10' && typeof candidate.moisturePct === 'number') {
    if (candidate.moisturePct < 0 || candidate.moisturePct > 45) {
      errors.push('Crop moisture percentage must be between 0% and 45%.');
    }
  }

  if (candidate.module === 'M12' && typeof candidate.coveragePct === 'number') {
    if (candidate.coveragePct < 0 || candidate.coveragePct > 100) {
      errors.push('Vaccination coverage percentage must be between 0% and 100%.');
    }
  }

  if (candidate.module === 'M15' && candidate.confidentiality !== 'CONFIDENTIAL_M15') {
    errors.push('M15 Grievance records must always enforce CONFIDENTIAL_M15 classification.');
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

/**
 * Deterministic safe arithmetic parser for M14 indicator formulas (NO eval/Function).
 * Supports +, -, *, /, parentheses, numeric constants, and variables: actual, target, baseline, previousActual.
 */
export function evaluateM14IndicatorFormula(
  formula: string,
  vars: { actual: number; target: number; baseline: number; previousActual?: number }
): { value: number | null; error?: string } {
  const expr = formula
    .replace(/\bactual\b/gi, String(vars.actual))
    .replace(/\btarget\b/gi, String(vars.target))
    .replace(/\bbaseline\b/gi, String(vars.baseline))
    .replace(/\bpreviousActual\b/gi, String(vars.previousActual ?? vars.baseline))
    .trim();

  if (!expr || !/^[0-9+\-*/().\s]+$/.test(expr)) {
    return { value: null, error: 'Formula contains unsupported tokens. Allowed: actual, target, baseline, +, -, *, /, ( ).' };
  }

  try {
    // Recursive descent parser
    let pos = 0;
    const skipWs = () => {
      while (pos < expr.length && /\s/.test(expr[pos])) pos += 1;
    };

    const parseExpression = (): number => {
      let left = parseTerm();
      skipWs();
      while (pos < expr.length && (expr[pos] === '+' || expr[pos] === '-')) {
        const op = expr[pos];
        pos += 1;
        const right = parseTerm();
        left = op === '+' ? left + right : left - right;
        skipWs();
      }
      return left;
    };

    const parseTerm = (): number => {
      let left = parseFactor();
      skipWs();
      while (pos < expr.length && (expr[pos] === '*' || expr[pos] === '/')) {
        const op = expr[pos];
        pos += 1;
        const right = parseFactor();
        if (op === '/') {
          if (right === 0) throw new Error('Division by zero in formula.');
          left /= right;
        } else {
          left *= right;
        }
        skipWs();
      }
      return left;
    };

    const parseFactor = (): number => {
      skipWs();
      if (expr[pos] === '(') {
        pos += 1;
        const val = parseExpression();
        skipWs();
        if (expr[pos] !== ')') throw new Error('Unmatched parenthesis.');
        pos += 1;
        return val;
      }
      if (expr[pos] === '-') {
        pos += 1;
        return -parseFactor();
      }
      const start = pos;
      while (pos < expr.length && /[0-9.]/.test(expr[pos])) pos += 1;
      if (start === pos) throw new Error('Unexpected character in formula.');
      const num = Number(expr.slice(start, pos));
      if (Number.isNaN(num)) throw new Error('Invalid number literal.');
      return num;
    };

    const result = parseExpression();
    skipWs();
    if (pos !== expr.length) {
      return { value: null, error: 'Malformed formula expression.' };
    }
    if (!Number.isFinite(result)) {
      return { value: null, error: 'Formula evaluated to non-finite number.' };
    }
    return { value: Number(result.toFixed(2)) };
  } catch (err) {
    return { value: null, error: err instanceof Error ? err.message : 'Formula error' };
  }
}

export function validateIndicatorRecord(ind: IndicatorRecord): ValidationOutcome {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!ind.code || ind.code.trim().length < 2) errors.push('Indicator code is required.');
  if (!ind.name || ind.name.trim().length < 3) errors.push('Indicator name is required.');
  if (!ind.locationId) errors.push('Geographic location is required.');
  const formulaEval = evaluateM14IndicatorFormula(ind.formula, {
    actual: ind.actual,
    target: ind.target,
    baseline: ind.baseline,
    previousActual: ind.previousActual,
  });
  if (formulaEval.error) {
    errors.push(formulaEval.error);
  }
  if (!ind.evidenceRef) {
    warnings.push('No evidence reference attached; official M&E verification recommends evidence linkage.');
  }
  return { valid: errors.length === 0, errors, warnings };
}

export function buildM11QrPayload(record: OperationalRecord): string {
  return JSON.stringify({
    sys: 'BQQU_SMART_V4',
    mod: 'M11',
    ref: record.referenceCode,
    batch: record.lotNumber || record.referenceCode,
    crop: record.primaryCrop || record.title,
    origin: record.batchOrigin || record.locationId,
    grade: record.qualityGrade || 'STANDARD',
    qty: `${record.quantity ?? 0} ${record.unit || 'kg'}`,
    period: record.reportingPeriod,
  });
}

export function parseM11QrPayload(raw: string): Record<string, string> | null {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return parsed as Record<string, string>;
  } catch {
    // Allow plain reference code fallback
    if (raw.trim().length >= 3) {
      return { ref: raw.trim(), raw: raw.trim() };
    }
  }
  return null;
}

export function validateDocumentRecord(doc: DocumentRecord): ValidationOutcome {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!doc.docCode || doc.docCode.trim().length < 2) {
    errors.push('Document code must be at least 2 characters.');
  } else if (doc.docCode.trim().length > 48) {
    errors.push('Document code cannot exceed 48 characters.');
  }
  if (!doc.title || doc.title.trim().length < 3) {
    errors.push('Document title must be at least 3 characters.');
  } else if (doc.title.trim().length > 160) {
    errors.push('Document title cannot exceed 160 characters.');
  }
  if (!doc.content || doc.content.trim().length === 0) {
    errors.push('Document body content is required.');
  } else if (doc.content.length > 40000) {
    errors.push('Document body cannot exceed 40,000 characters.');
  }
  if (doc.attachments.length > 15) {
    errors.push('Maximum 15 attachments permitted per document.');
  }
  if (!doc.locationId) {
    errors.push('Location reference is required.');
  }
  if (doc.summary.trim().length === 0) {
    warnings.push('Document executive summary is empty.');
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function cloneDocumentForDuplicate(
  source: DocumentRecord,
  userId: string
): DocumentRecord {
  const now = Date.now();
  const suffix = String(now).slice(-4);
  const newId = `doc-${now}-${Math.random().toString(36).slice(2, 6)}`;
  const newCode = `${source.docCode}-C${suffix}`.slice(0, 48);
  return {
    ...source,
    id: newId,
    docCode: newCode,
    title: `${source.title} (Copy)`,
    status: 'DRAFT',
    approvedByUserId: undefined,
    returnReason: undefined,
    currentVersion: 1,
    versions: [
      {
        versionNumber: 1,
        savedAt: now,
        savedByUserId: userId,
        changeNote: `Duplicated from ${source.docCode}`,
        title: `${source.title} (Copy)`,
        summary: source.summary,
        content: source.content,
      },
    ],
    attachments: [], // Attachments are referenced independently to avoid orphaned blob pointers
    createdByUserId: userId,
    createdAt: now,
    updatedAt: now,
  };
}

export function toCsvString(headers: string[], rows: Array<Array<string | number | boolean | undefined>>): string {
  const escapeCell = (val: string | number | boolean | undefined) => {
    const str = val === undefined || val === null ? '' : String(val);
    if (/[",\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  return [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))].join('\n');
}

export function triggerFileDownload(filename: string, content: string, mimeType = 'text/plain;charset=utf-8'): void {
  if (typeof window !== 'undefined') {
    const rnBridge = (
      window as unknown as { ReactNativeWebView?: { postMessage: (msg: string) => void } }
    ).ReactNativeWebView;
    if (rnBridge && typeof rnBridge.postMessage === 'function') {
      rnBridge.postMessage(
        JSON.stringify({
          type: 'BQQU_SHARE_FILE',
          fileName: filename,
          mimeType,
          title: filename,
          encoding: 'utf8',
          content,
        })
      );
      return;
    }
  }

  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(''));
}

function base64ToUint8Array(b64: string): Uint8Array {
  const clean = b64.replace(/^data:[^;]+;base64,/, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function triggerBinaryDownload(
  filename: string,
  data: Blob | Uint8Array | ArrayBuffer | string,
  mimeType = 'application/octet-stream'
): void {
  const resolvedMime =
    typeof data === 'string' && data.startsWith('data:')
      ? data.slice(5, data.indexOf(';')) || mimeType
      : data instanceof Blob && data.type
        ? data.type
        : mimeType;

  const dispatchNativeBase64 = (base64Content: string) => {
    const rnBridge = (
      window as unknown as { ReactNativeWebView?: { postMessage: (msg: string) => void } }
    ).ReactNativeWebView;
    rnBridge?.postMessage(
      JSON.stringify({
        type: 'BQQU_SHARE_FILE',
        fileName: filename,
        mimeType: resolvedMime,
        title: filename,
        encoding: 'base64',
        content: base64Content,
      })
    );
  };

  if (typeof window !== 'undefined') {
    const rnBridge = (
      window as unknown as { ReactNativeWebView?: { postMessage: (msg: string) => void } }
    ).ReactNativeWebView;
    if (rnBridge && typeof rnBridge.postMessage === 'function') {
      if (typeof data === 'string') {
        const cleanB64 = data.startsWith('data:')
          ? data.replace(/^data:[^;]+;base64,/, '')
          : uint8ArrayToBase64(new TextEncoder().encode(data));
        dispatchNativeBase64(cleanB64);
        return;
      }
      if (data instanceof Uint8Array) {
        dispatchNativeBase64(uint8ArrayToBase64(data));
        return;
      }
      if (data instanceof ArrayBuffer) {
        dispatchNativeBase64(uint8ArrayToBase64(new Uint8Array(data)));
        return;
      }
      if (data instanceof Blob) {
        data
          .arrayBuffer()
          .then((buf) => dispatchNativeBase64(uint8ArrayToBase64(new Uint8Array(buf))))
          .catch(() => {});
        return;
      }
    }
  }

  let blob: Blob;
  if (data instanceof Blob) {
    blob = data;
  } else if (data instanceof Uint8Array) {
    blob = new Blob([data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer], {
      type: resolvedMime,
    });
  } else if (data instanceof ArrayBuffer) {
    blob = new Blob([data], { type: resolvedMime });
  } else if (typeof data === 'string' && data.startsWith('data:')) {
    const bytes = base64ToUint8Array(data);
    blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
      type: resolvedMime,
    });
  } else {
    blob = new Blob([data], { type: resolvedMime });
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Escapes &, <, >, ", ', and / to neutralize HTML/attribute/script XSS payloads.
 */
export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\//g, '&#x2F;');
}


