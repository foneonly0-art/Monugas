import type { CentralAppState, DocumentRecord, HrStaffRecord, OperationalRecord } from '../types/bqqu';

/**
 * Cryptographic vault & offline credential engine for BQQU Smart.
 * Uses Web Crypto API (AES-GCM-256 + PBKDF2-SHA-256 / SHA-256).
 * Fails closed: zero PLAIN_B64, FNV, Math.random(), or hardcoded key fallbacks.
 */

const VAULT_SECRET_KEY = 'BQQU_SMART_VAULT_KEY_V1';
const VAULT_EPOCH_KEY = 'BQQU_SMART_VAULT_EPOCH_V1';

export const SEALED_M15_PLACEHOLDER = '[CONFIDENTIAL M15 — SEALED]';
export const SEALED_M15_CONTENT_PLACEHOLDER = '[SEALED IN AES-GCM VAULT]';
export const SEALED_HR_PLACEHOLDER = '[CONFIDENTIAL HR — SEALED]';

let inMemoryNativeMasterKey: string | null = null;
let inMemoryEpoch = 1;
let ephemeralSessionSecret: string | null = null;

export interface VaultKeyStatus {
  backing: 'ANDROID_KEYSTORE_SECURESTORE' | 'BROWSER_LOCAL_KEY' | 'EPHEMERAL_MEMORY';
  epoch: number;
  hasActiveKey: boolean;
}

export function setNativeVaultMasterKey(keyMaterial: string, epoch = 1): void {
  if (keyMaterial && keyMaterial.trim().length >= 16) {
    inMemoryNativeMasterKey = keyMaterial.trim();
    inMemoryEpoch = Math.max(1, epoch);
  }
}

export function getVaultKeyStatus(): VaultKeyStatus {
  if (inMemoryNativeMasterKey) {
    return {
      backing: 'ANDROID_KEYSTORE_SECURESTORE',
      epoch: inMemoryEpoch,
      hasActiveKey: true,
    };
  }
  try {
    const existing = localStorage.getItem(VAULT_SECRET_KEY);
    const epochStr = localStorage.getItem(VAULT_EPOCH_KEY);
    const parsedEpoch = epochStr ? Number(epochStr) || 1 : 1;
    if (existing && existing.length >= 16) {
      return {
        backing: 'BROWSER_LOCAL_KEY',
        epoch: parsedEpoch,
        hasActiveKey: true,
      };
    }
  } catch {
    // Ignore storage restriction
  }
  return {
    backing: 'EPHEMERAL_MEMORY',
    epoch: inMemoryEpoch,
    hasActiveKey: Boolean(ephemeralSessionSecret),
  };
}

function getCryptoSubtle(): SubtleCrypto | null {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) {
    return globalThis.crypto.subtle;
  }
  return null;
}

function requireCsprng(byteLen: number): Uint8Array {
  if (typeof globalThis === 'undefined' || !globalThis.crypto?.getRandomValues) {
    throw new Error('Cryptographically secure random number generator (CSPRNG) is required.');
  }
  const buf = new Uint8Array(byteLen);
  globalThis.crypto.getRandomValues(buf);
  return buf;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function generateRandomKeyMaterial(): string {
  return bytesToBase64(requireCsprng(32));
}

export async function sha256Hex(input: string): Promise<string> {
  const subtle = getCryptoSubtle();
  if (!subtle) {
    throw new Error('SHA-256 requires Web Crypto SubtleCrypto support.');
  }
  const encoded = new TextEncoder().encode(input);
  const digest = await subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function getOrCreateDeviceSecret(): string {
  if (inMemoryNativeMasterKey) {
    return inMemoryNativeMasterKey;
  }
  try {
    const existing = localStorage.getItem(VAULT_SECRET_KEY);
    if (existing && existing.length >= 16) return existing;
    const created = generateRandomKeyMaterial();
    localStorage.setItem(VAULT_SECRET_KEY, created);
    if (!localStorage.getItem(VAULT_EPOCH_KEY)) {
      localStorage.setItem(VAULT_EPOCH_KEY, '1');
    }
    return created;
  } catch {
    if (!ephemeralSessionSecret) {
      ephemeralSessionSecret = generateRandomKeyMaterial();
    }
    return ephemeralSessionSecret;
  }
}

async function deriveAesKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const subtle = getCryptoSubtle();
  if (!subtle) {
    throw new Error('Web Crypto Subtle API unavailable in current runtime.');
  }
  const rawKey = await subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations: 60000,
      hash: 'SHA-256',
    },
    rawKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

// ---------- Offline Salted PBKDF2 Credential Hashing (DEF-01) ----------

export async function hashPasscodeWithSalt(passcode: string, saltB64: string): Promise<string> {
  const subtle = getCryptoSubtle();
  if (!subtle) {
    throw new Error('Web Crypto Subtle API is required for passcode verification.');
  }
  const rawKey = await subtle.importKey(
    'raw',
    new TextEncoder().encode(passcode),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: base64ToBytes(saltB64) as BufferSource,
      iterations: 100000,
      hash: 'SHA-256',
    },
    rawKey,
    256
  );
  return bytesToBase64(new Uint8Array(bits));
}

export async function createPasscodeCredential(passcode: string): Promise<{ hash: string; salt: string }> {
  const trimmed = passcode.trim();
  if (trimmed.length < 6) {
    throw new Error('Passcode must be at least 6 characters long.');
  }
  const salt = bytesToBase64(requireCsprng(16));
  const hash = await hashPasscodeWithSalt(trimmed, salt);
  return { hash, salt };
}

export async function verifyPasscodeCredential(
  passcode: string,
  expectedHash: string,
  saltB64: string
): Promise<boolean> {
  if (!passcode || !expectedHash || !saltB64) return false;
  const candidate = await hashPasscodeWithSalt(passcode.trim(), saltB64);
  if (candidate.length !== expectedHash.length) return false;
  let diff = 0;
  for (let i = 0; i < candidate.length; i += 1) {
    diff |= candidate.charCodeAt(i) ^ expectedHash.charCodeAt(i);
  }
  return diff === 0;
}

// ---------- AES-GCM-256 Encryption / Decryption (DEF-03 Fail-Closed) ----------

export async function encryptConfidentialText(
  plaintext: string,
  customPassphrase?: string
): Promise<string> {
  const subtle = getCryptoSubtle();
  if (!subtle || typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new Error('AES-GCM-256 encryption failed closed: Web Crypto SubtleCrypto is unavailable.');
  }
  const salt = requireCsprng(16);
  const iv = requireCsprng(12);
  const key = await deriveAesKey(customPassphrase || getOrCreateDeviceSecret(), salt);
  const cipherBuffer = await subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    new TextEncoder().encode(plaintext)
  );
  return JSON.stringify({
    v: 1,
    alg: 'AES-GCM-256',
    epoch: getVaultKeyStatus().epoch,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipherBuffer)),
  });
}

export async function decryptConfidentialText(
  cipherEnvelope: string,
  customPassphrase?: string
): Promise<string> {
  if (cipherEnvelope.startsWith('PLAIN_B64:')) {
    throw new Error('Unencrypted legacy PLAIN_B64 payload rejected for security compliance.');
  }
  const subtle = getCryptoSubtle();
  if (!subtle) {
    throw new Error('Web Crypto Subtle API unavailable for decryption.');
  }
  const parsed = JSON.parse(cipherEnvelope) as {
    v: number;
    alg: string;
    salt: string;
    iv: string;
    ct: string;
  };
  if (parsed.v !== 1 || !parsed.salt || !parsed.iv || !parsed.ct) {
    throw new Error('Invalid encrypted vault envelope.');
  }
  const key = await deriveAesKey(
    customPassphrase || getOrCreateDeviceSecret(),
    base64ToBytes(parsed.salt)
  );
  const plainBuf = await subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(parsed.iv) as BufferSource },
    key,
    base64ToBytes(parsed.ct) as BufferSource
  );
  return new TextDecoder().decode(plainBuf);
}

// ---------- M15 & HR PII Redaction & Vault Sealing (Zero Plaintext On Disk) ----------

export function isRecordSealed(r: OperationalRecord): boolean {
  return r.title === SEALED_M15_PLACEHOLDER && r.summary === '' && !r.resolutionSummary;
}

export function isDocumentSealed(d: DocumentRecord): boolean {
  return d.title === SEALED_M15_PLACEHOLDER && d.content === SEALED_M15_CONTENT_PLACEHOLDER;
}

export function isHrRecordSealed(s: HrStaffRecord): boolean {
  return s.fullName === SEALED_HR_PLACEHOLDER && !s.phone && !s.email;
}

export function redactPlaintextConfidentialFields(state: CentralAppState): CentralAppState {
  let changed = false;

  const sourceRecords = Array.isArray(state.records) ? state.records : [];
  const sourceDocs = Array.isArray(state.documents) ? state.documents : [];
  const sourceHr = Array.isArray(state.hrStaff) ? state.hrStaff : [];

  const redactedRecords = sourceRecords.map((r) => {
    if (r.module !== 'M15' && r.confidentiality !== 'CONFIDENTIAL_M15') return r;
    if (isRecordSealed(r) && !r.farmerPhone && !r.grievanceCategory) return r;
    changed = true;
    return {
      ...r,
      title: SEALED_M15_PLACEHOLDER,
      summary: '',
      resolutionSummary: undefined,
      farmerPhone: undefined,
      advisoryNote: undefined,
    };
  });

  const redactedDocs = sourceDocs.map((d) => {
    if (d.module !== 'M15' && d.confidentiality !== 'CONFIDENTIAL_M15') return d;
    if (isDocumentSealed(d) && d.versions.length === 0 && d.recipients.length === 0) return d;
    changed = true;
    return {
      ...d,
      title: SEALED_M15_PLACEHOLDER,
      summary: '',
      content: SEALED_M15_CONTENT_PLACEHOLDER,
      versions: [],
      recipients: [],
    };
  });

  const redactedHr = sourceHr.map((s) => {
    if (isHrRecordSealed(s)) return s;
    changed = true;
    return {
      ...s,
      fullName: SEALED_HR_PLACEHOLDER,
      phone: undefined,
      email: undefined,
    };
  });

  if (!changed) return state;
  return {
    ...state,
    ...(Array.isArray(state.records) ? { records: redactedRecords } : {}),
    ...(Array.isArray(state.documents) ? { documents: redactedDocs } : {}),
    ...(Array.isArray(state.hrStaff) ? { hrStaff: redactedHr } : {}),
  };
}

export async function encryptStateConfidentialVaults(
  state: Pick<CentralAppState, 'records' | 'documents' | 'hrStaff' | 'encryptedVaults'>
): Promise<CentralAppState['encryptedVaults']> {
  const m15Records: OperationalRecord[] = state.records.filter(
    (r) => r.module === 'M15' || r.confidentiality === 'CONFIDENTIAL_M15'
  );
  const m15Docs: DocumentRecord[] = (state.documents || []).filter(
    (d) => d.module === 'M15' || d.confidentiality === 'CONFIDENTIAL_M15'
  );
  const hrRecords: HrStaffRecord[] = state.hrStaff;
  const epoch = getVaultKeyStatus().epoch;

  const hasUnsealedM15Rec = m15Records.some((r) => !isRecordSealed(r));
  const hasUnsealedM15Doc = m15Docs.some((d) => !isDocumentSealed(d));
  const hasUnsealedHr = hrRecords.some((s) => !isHrRecordSealed(s));

  const m15CasesCipher =
    hasUnsealedM15Rec || !state.encryptedVaults?.m15CasesCipher
      ? await encryptConfidentialText(JSON.stringify(m15Records))
      : state.encryptedVaults.m15CasesCipher;

  const m15DocsCipher =
    hasUnsealedM15Doc || !state.encryptedVaults?.m15DocsCipher
      ? await encryptConfidentialText(JSON.stringify(m15Docs))
      : state.encryptedVaults.m15DocsCipher;

  const hrRecordsCipher =
    hasUnsealedHr || !state.encryptedVaults?.hrRecordsCipher
      ? await encryptConfidentialText(JSON.stringify(hrRecords))
      : state.encryptedVaults.hrRecordsCipher;

  return {
    m15CasesCipher,
    m15DocsCipher,
    hrRecordsCipher,
    vaultKeyEpoch: epoch,
  };
}

export async function sealStateForStorage(state: CentralAppState): Promise<CentralAppState> {
  const updatedRecords: OperationalRecord[] = [];
  for (const r of state.records) {
    if ((r.module === 'M15' || r.confidentiality === 'CONFIDENTIAL_M15') && !isRecordSealed(r)) {
      const payload = await encryptConfidentialText(
        JSON.stringify({
          title: r.title,
          summary: r.summary,
          resolutionSummary: r.resolutionSummary,
          category: r.grievanceCategory,
          caseStage: r.caseStage,
          assignedOfficerId: r.assignedOfficerId,
        })
      );
      updatedRecords.push({ ...r, encryptedPayload: payload });
    } else {
      updatedRecords.push(r);
    }
  }

  const updatedDocs: DocumentRecord[] = [];
  for (const d of state.documents) {
    if ((d.module === 'M15' || d.confidentiality === 'CONFIDENTIAL_M15') && !isDocumentSealed(d)) {
      const payload = await encryptConfidentialText(
        JSON.stringify({
          title: d.title,
          summary: d.summary,
          content: d.content,
          versions: d.versions,
          recipients: d.recipients,
        })
      );
      updatedDocs.push({ ...d, encryptedPayload: payload });
    } else {
      updatedDocs.push(d);
    }
  }

  const vaults = await encryptStateConfidentialVaults({
    records: updatedRecords,
    documents: updatedDocs,
    hrStaff: state.hrStaff,
    encryptedVaults: state.encryptedVaults,
  });

  return redactPlaintextConfidentialFields({
    ...state,
    records: updatedRecords,
    documents: updatedDocs,
    encryptedVaults: vaults,
  });
}

export async function unsealStateForSession(
  state: CentralAppState,
  canReadM15: boolean,
  canReadHr: boolean
): Promise<CentralAppState> {
  // Always start by scrubbing unauthorized fields so privilege loss or unsealed legacy data never leaks
  let nextRecords = state.records;
  let nextDocs = state.documents;
  let nextHr = state.hrStaff;

  if (canReadM15) {
    let vaultM15Map = new Map<string, OperationalRecord>();
    if (state.encryptedVaults?.m15CasesCipher) {
      try {
        const plainArr = JSON.parse(
          await decryptConfidentialText(state.encryptedVaults.m15CasesCipher)
        ) as OperationalRecord[];
        if (Array.isArray(plainArr)) {
          vaultM15Map = new Map(plainArr.map((r) => [r.id, r]));
        }
      } catch {
        // Ignore if vault cipher uses a rotated/different key; try per-record envelope below
      }
    }

    const unsealedRecords: OperationalRecord[] = [];
    for (const r of state.records) {
      if (r.module !== 'M15' && r.confidentiality !== 'CONFIDENTIAL_M15') {
        unsealedRecords.push(r);
        continue;
      }
      if (!isRecordSealed(r)) {
        unsealedRecords.push(r);
        continue;
      }
      const fromVault = vaultM15Map.get(r.id);
      if (fromVault && !isRecordSealed(fromVault)) {
        unsealedRecords.push({ ...r, ...fromVault });
        continue;
      }
      if (r.encryptedPayload) {
        try {
          const dec = JSON.parse(await decryptConfidentialText(r.encryptedPayload)) as {
            title?: string;
            summary?: string;
            resolutionSummary?: string;
            category?: OperationalRecord['grievanceCategory'];
            caseStage?: OperationalRecord['caseStage'];
            assignedOfficerId?: string;
          };
          unsealedRecords.push({
            ...r,
            title: dec.title || r.title,
            summary: dec.summary ?? r.summary,
            resolutionSummary: dec.resolutionSummary ?? r.resolutionSummary,
            grievanceCategory: dec.category ?? r.grievanceCategory,
            caseStage: dec.caseStage ?? r.caseStage,
            assignedOfficerId: dec.assignedOfficerId ?? r.assignedOfficerId,
          });
          continue;
        } catch {
          // Leave sealed if decryption fails
        }
      }
      unsealedRecords.push(r);
    }
    nextRecords = unsealedRecords;

    let vaultDocMap = new Map<string, DocumentRecord>();
    if (state.encryptedVaults?.m15DocsCipher) {
      try {
        const plainDocs = JSON.parse(
          await decryptConfidentialText(state.encryptedVaults.m15DocsCipher)
        ) as DocumentRecord[];
        if (Array.isArray(plainDocs)) {
          vaultDocMap = new Map(plainDocs.map((d) => [d.id, d]));
        }
      } catch {
        // Fallback to per-document payload
      }
    }

    const unsealedDocs: DocumentRecord[] = [];
    for (const d of state.documents) {
      if (d.module !== 'M15' && d.confidentiality !== 'CONFIDENTIAL_M15') {
        unsealedDocs.push(d);
        continue;
      }
      if (!isDocumentSealed(d)) {
        unsealedDocs.push(d);
        continue;
      }
      const fromVault = vaultDocMap.get(d.id);
      if (fromVault && !isDocumentSealed(fromVault)) {
        unsealedDocs.push({ ...d, ...fromVault });
        continue;
      }
      if (d.encryptedPayload) {
        try {
          const dec = JSON.parse(await decryptConfidentialText(d.encryptedPayload)) as {
            title?: string;
            summary?: string;
            content?: string;
            versions?: DocumentRecord['versions'];
            recipients?: string[];
          };
          unsealedDocs.push({
            ...d,
            title: dec.title || d.title,
            summary: dec.summary ?? d.summary,
            content: dec.content ?? d.content,
            versions: dec.versions ?? d.versions,
            recipients: dec.recipients ?? d.recipients,
          });
          continue;
        } catch {
          // Keep sealed
        }
      }
      unsealedDocs.push(d);
    }
    nextDocs = unsealedDocs;
  }

  if (canReadHr && state.encryptedVaults?.hrRecordsCipher) {
    try {
      const decHr = JSON.parse(
        await decryptConfidentialText(state.encryptedVaults.hrRecordsCipher)
      ) as HrStaffRecord[];
      if (Array.isArray(decHr)) {
        const map = new Map(decHr.map((h) => [h.id, h]));
        nextHr = state.hrStaff.map((s) => {
          const match = map.get(s.id);
          return match && !isHrRecordSealed(match) ? { ...s, ...match } : s;
        });
      }
    } catch {
      // Keep sealed if unable to decrypt
    }
  }

  const hydrated: CentralAppState = {
    ...state,
    records: nextRecords,
    documents: nextDocs,
    hrStaff: nextHr,
  };

  if (!canReadM15 || !canReadHr) {
    // Scrub only what the current session cannot read
    return {
      ...hydrated,
      records: canReadM15
        ? hydrated.records
        : redactPlaintextConfidentialFields({ ...hydrated, documents: [], hrStaff: [] }).records,
      documents: canReadM15
        ? hydrated.documents
        : redactPlaintextConfidentialFields({ ...hydrated, records: [], hrStaff: [] }).documents,
      hrStaff: canReadHr
        ? hydrated.hrStaff
        : redactPlaintextConfidentialFields({ ...hydrated, records: [], documents: [] }).hrStaff,
    };
  }
  return hydrated;
}

/**
 * Rotates the encryption master key, re-encrypting existing M15 & HR encrypted fields and state vaults.
 */
export async function rotateVaultMasterKey(
  state: CentralAppState
): Promise<{
  nextRecords: OperationalRecord[];
  nextHrStaff: HrStaffRecord[];
  nextVaults: CentralAppState['encryptedVaults'];
  newEpoch: number;
}> {
  const oldSecret = getOrCreateDeviceSecret();
  const nextSecret = generateRandomKeyMaterial();
  const nextEpoch = Math.max(getVaultKeyStatus().epoch, state.encryptedVaults?.vaultKeyEpoch || 1) + 1;

  // Unseal vaults first with old key before rotating key material
  let decryptedM15Vault = state.records.filter(
    (r) => r.module === 'M15' || r.confidentiality === 'CONFIDENTIAL_M15'
  );
  if (state.encryptedVaults?.m15CasesCipher) {
    try {
      decryptedM15Vault = JSON.parse(
        await decryptConfidentialText(state.encryptedVaults.m15CasesCipher, oldSecret)
      ) as OperationalRecord[];
    } catch {
      // Fall back to in-memory records
    }
  }

  let decryptedM15Docs = (state.documents || []).filter(
    (d) => d.module === 'M15' || d.confidentiality === 'CONFIDENTIAL_M15'
  );
  if (state.encryptedVaults?.m15DocsCipher) {
    try {
      decryptedM15Docs = JSON.parse(
        await decryptConfidentialText(state.encryptedVaults.m15DocsCipher, oldSecret)
      ) as DocumentRecord[];
    } catch {
      // Fall back to in-memory docs
    }
  }

  let decryptedHrVault = state.hrStaff;
  if (state.encryptedVaults?.hrRecordsCipher) {
    try {
      decryptedHrVault = JSON.parse(
        await decryptConfidentialText(state.encryptedVaults.hrRecordsCipher, oldSecret)
      ) as HrStaffRecord[];
    } catch {
      // Fall back to in-memory hrStaff
    }
  }

  // Re-encrypt per-record M15 encrypted payloads
  const nextRecords: OperationalRecord[] = [];
  for (const r of state.records) {
    if (r.encryptedPayload) {
      let plain = '';
      try {
        plain = await decryptConfidentialText(r.encryptedPayload, oldSecret);
      } catch {
        plain = JSON.stringify({
          title: r.title,
          summary: r.summary,
          resolutionSummary: r.resolutionSummary,
        });
      }
      const reEncrypted = await encryptConfidentialText(plain, nextSecret);
      nextRecords.push({ ...r, encryptedPayload: reEncrypted, updatedAt: Date.now() });
    } else {
      nextRecords.push(r);
    }
  }

  // Re-encrypt HR encrypted notes
  const nextHrStaff: HrStaffRecord[] = [];
  for (const s of state.hrStaff) {
    if (s.encryptedNotes) {
      let plain = '';
      try {
        plain = await decryptConfidentialText(s.encryptedNotes, oldSecret);
      } catch {
        plain = s.encryptedNotes;
      }
      const reEncrypted = await encryptConfidentialText(plain, nextSecret);
      nextHrStaff.push({ ...s, encryptedNotes: reEncrypted, updatedAt: Date.now() });
    } else {
      nextHrStaff.push(s);
    }
  }

  // Commit rotated key in memory / local storage / native SecureStore bridge
  if (inMemoryNativeMasterKey) {
    inMemoryNativeMasterKey = nextSecret;
    inMemoryEpoch = nextEpoch;
    if (typeof window !== 'undefined') {
      const rn = (window as unknown as { ReactNativeWebView?: { postMessage: (msg: string) => void } })
        .ReactNativeWebView;
      rn?.postMessage(
        JSON.stringify({
          type: 'BQQU_KEYSTORE_ROTATE',
          epoch: nextEpoch,
          masterKey: nextSecret,
        })
      );
    }
  } else {
    try {
      localStorage.setItem(VAULT_SECRET_KEY, nextSecret);
      localStorage.setItem(VAULT_EPOCH_KEY, String(nextEpoch));
    } catch {
      inMemoryNativeMasterKey = nextSecret;
      inMemoryEpoch = nextEpoch;
    }
  }

  const nextVaults = await encryptStateConfidentialVaults({
    records: decryptedM15Vault.length > 0 ? decryptedM15Vault : nextRecords,
    documents: decryptedM15Docs,
    hrStaff: decryptedHrVault.length > 0 ? decryptedHrVault : nextHrStaff,
    encryptedVaults: state.encryptedVaults,
  });

  return {
    nextRecords,
    nextHrStaff,
    nextVaults: { ...nextVaults, vaultKeyEpoch: nextEpoch },
    newEpoch: nextEpoch,
  };
}

/**
 * Clears decrypted key material held in JS memory on session lock/logout.
 * Preserves localStorage VAULT_SECRET_KEY in browser standalone mode so the user can unlock again offline,
 * while forcing Android Expo WebView sessions to rehydrate from Keystore/SecureStore upon unlock.
 */
export function clearEphemeralVaultMemoryOnLock(): void {
  inMemoryNativeMasterKey = null;
  ephemeralSessionSecret = null;
}

export function secureClearVaultKeys(): void {
  inMemoryNativeMasterKey = null;
  ephemeralSessionSecret = null;
  try {
    localStorage.removeItem(VAULT_SECRET_KEY);
    localStorage.removeItem(VAULT_EPOCH_KEY);
  } catch {
    // Ignore
  }
}

