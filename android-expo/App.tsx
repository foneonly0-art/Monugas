import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  type AppStateStatus,
  BackHandler,
  SafeAreaView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import * as FileSystem from 'expo-file-system';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import * as Print from 'expo-print';
import * as SQLite from 'expo-sqlite';
import { Asset } from 'expo-asset';

const WEB_STATE_KEY = 'BQQU_SMART_STATE';
const WEB_STATE_LKG_KEY = 'BQQU_SMART_STATE_LKG';
const NATIVE_STATE_KEY = '@bqqu_smart/state';
const NATIVE_STATE_LKG_KEY = '@bqqu_smart/state_lkg';
const NATIVE_QUEUE_KEY = '@bqqu_smart/sync_queue_v2';
const VAULT_KEY_ALIAS = 'bqqu_smart_vault_master_key_v1';
const VAULT_EPOCH_ALIAS = 'bqqu_smart_vault_epoch_v1';
const SQLITE_DB_NAME = 'bqqu_smart.sqlite';
const SQLITE_DIR = `${FileSystem.documentDirectory || ''}SQLite/`;
const SQLITE_DB_FILE = `${SQLITE_DIR}${SQLITE_DB_NAME}`;
const ATTACHMENTS_DIR = `${FileSystem.documentDirectory || ''}bqqu_attachments/`;
const STATE_MIRROR_FILE = `${FileSystem.documentDirectory || ''}bqqu_state_mirror.json`;
const STATE_MIRROR_TMP_FILE = `${FileSystem.documentDirectory || ''}bqqu_state_mirror.json.tmp`;
const QUEUE_MIRROR_FILE = `${FileSystem.documentDirectory || ''}bqqu_sync_queue_mirror.json`;
const QUEUE_MIRROR_TMP_FILE = `${FileSystem.documentDirectory || ''}bqqu_sync_queue_mirror.json.tmp`;

// Bundled offline standalone WebView build and consolidated SQLite seed
// eslint-disable-next-line @typescript-eslint/no-require-imports
const OFFLINE_WEBAPP_ASSET = require('./assets/webapp/index.html');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const BUNDLED_SQLITE_ASSET = require('./assets/db/bqqu_smart.sqlite');

function isAllowedWebViewUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim();
  if (trimmed === 'about:blank') return true;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === 'bqqu.local' &&
      parsed.port === '' &&
      parsed.username === '' &&
      parsed.password === ''
    );
  } catch {
    return false;
  }
}

interface InboundBridgeMessage {
  type: string;
  requestId?: string;
  revision?: number;
  storageKey?: string;
  queueStorageKey?: string;
  state?: unknown;
  syncQueue?: string;
  masterKey?: string;
  epoch?: number;
  id?: string;
  docId?: string;
  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;
  checksum?: string;
  confidential?: boolean;
  payload?: string;
  validIds?: string[];
  title?: string;
  content?: string;
  encoding?: 'utf8' | 'base64';
  html?: string;
  canGoBack?: boolean;
  handled?: boolean;
}

interface ValidatedStateCandidate {
  serialized: string;
  parsed: Record<string, unknown>;
  saveRevision: number;
  lastSavedAt: number;
}

function validateSerializedCandidate(raw: string | null): ValidatedStateCandidate | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    const hasCoreCollection =
      Array.isArray(obj.records) ||
      Array.isArray(obj.locations) ||
      Array.isArray(obj.documents) ||
      Array.isArray(obj.users);
    if (!hasCoreCollection) {
      return null;
    }
    const saveRevision = typeof obj.saveRevision === 'number' && Number.isFinite(obj.saveRevision) ? obj.saveRevision : 0;
    const lastSavedAt = typeof obj.lastSavedAt === 'number' && Number.isFinite(obj.lastSavedAt) ? obj.lastSavedAt : 0;
    return { serialized: raw, parsed: obj, saveRevision, lastSavedAt };
  } catch {
    return null;
  }
}

function computeStateCheckTag(raw: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

async function ensureAndOpenOfflineSqliteDb(): Promise<SQLite.SQLiteDatabase | null> {
  try {
    if (FileSystem.documentDirectory) {
      const dirInfo = await FileSystem.getInfoAsync(SQLITE_DIR);
      if (!dirInfo.exists) {
        await FileSystem.makeDirectoryAsync(SQLITE_DIR, { intermediates: true });
      }
      const targetInfo = await FileSystem.getInfoAsync(SQLITE_DB_FILE);
      if (!targetInfo.exists || (typeof targetInfo.size === 'number' && targetInfo.size === 0)) {
        const dbAsset = Asset.fromModule(BUNDLED_SQLITE_ASSET);
        await dbAsset.downloadAsync();
        const assetUri = dbAsset.localUri || dbAsset.uri;
        if (assetUri) {
          await FileSystem.copyAsync({ from: assetUri, to: SQLITE_DB_FILE });
        }
      }
    }
    const db = await SQLite.openDatabaseAsync(SQLITE_DB_NAME);
    await db.execAsync(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS local_app_state (
        state_key TEXT PRIMARY KEY,
        schema_version INTEGER NOT NULL,
        save_revision INTEGER NOT NULL,
        saved_at INTEGER NOT NULL,
        checksum_sha256 TEXT NOT NULL,
        state_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS local_attachments_meta (
        id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        file_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        checksum_sha256 TEXT NOT NULL,
        confidential INTEGER NOT NULL DEFAULT 0 CHECK (confidential IN (0, 1)),
        local_file_path TEXT,
        saved_at INTEGER NOT NULL
      );
    `);
    return db;
  } catch {
    return null;
  }
}

async function readValidatedNativeState(
  sqliteDb: SQLite.SQLiteDatabase | null
): Promise<ValidatedStateCandidate | null> {
  const candidates: ValidatedStateCandidate[] = [];

  if (sqliteDb) {
    for (const stateKey of ['primary', 'lkg']) {
      try {
        const row = await sqliteDb.getFirstAsync<{ state_json: string }>(
          'SELECT state_json FROM local_app_state WHERE state_key = ?',
          [stateKey]
        );
        const parsed = validateSerializedCandidate(row?.state_json || null);
        if (parsed) candidates.push(parsed);
      } catch {
        // Fallback to mirror/AsyncStorage below
      }
    }
  }

  if (FileSystem.documentDirectory) {
    try {
      const mirrorInfo = await FileSystem.getInfoAsync(STATE_MIRROR_FILE);
      if (mirrorInfo.exists) {
        const mirrorRaw = await FileSystem.readAsStringAsync(STATE_MIRROR_FILE);
        const mirror = validateSerializedCandidate(mirrorRaw);
        if (mirror) candidates.push(mirror);
      }
    } catch {
      // Non-fatal mirror read failure
    }
  }

  try {
    const primaryRaw = await AsyncStorage.getItem(NATIVE_STATE_KEY);
    const primary = validateSerializedCandidate(primaryRaw);
    if (primary) candidates.push(primary);
  } catch {
    // Continue checking LKG
  }

  try {
    const lkgRaw = await AsyncStorage.getItem(NATIVE_STATE_LKG_KEY);
    const lkg = validateSerializedCandidate(lkgRaw);
    if (lkg) candidates.push(lkg);
  } catch {
    // Ignore AsyncStorage LKG read error
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (b.saveRevision !== a.saveRevision) return b.saveRevision - a.saveRevision;
    return b.lastSavedAt - a.lastSavedAt;
  });

  return candidates[0];
}

function generateFallbackRandomHex(byteLen = 32): string {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
    throw new Error('Cryptographically secure random generator (crypto.getRandomValues) is required.');
  }
  const buf = new Uint8Array(byteLen);
  cryptoObj.getRandomValues(buf);
  let out = '';
  for (let i = 0; i < buf.length; i += 1) {
    out += buf[i].toString(16).padStart(2, '0');
  }
  return out;
}

async function getOrCreateKeystoreMasterKey(): Promise<{ masterKey: string; epoch: number }> {
  let masterKey = await SecureStore.getItemAsync(VAULT_KEY_ALIAS);
  const epochRaw = await SecureStore.getItemAsync(VAULT_EPOCH_ALIAS);
  const epoch = epochRaw ? Number(epochRaw) || 1 : 1;

  if (!masterKey || masterKey.length < 16) {
    masterKey = generateFallbackRandomHex(32);
    await SecureStore.setItemAsync(VAULT_KEY_ALIAS, masterKey, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
    await SecureStore.setItemAsync(VAULT_EPOCH_ALIAS, String(epoch));
  }
  return { masterKey, epoch };
}

async function ensureAttachmentsDirectory(): Promise<void> {
  if (!ATTACHMENTS_DIR) return;
  const info = await FileSystem.getInfoAsync(ATTACHMENTS_DIR);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(ATTACHMENTS_DIR, { intermediates: true });
  }
}

function buildPreloadInjectionScript(initialNativeJson: string | null): string {
  const encodedNativeJson = initialNativeJson ? JSON.stringify(initialNativeJson) : 'null';
  return `
    (function() {
      try {
        var nativeJson = ${encodedNativeJson};
        if (nativeJson && typeof nativeJson === 'string') {
          var shouldWrite = false;
          var existingRaw = null;
          try {
            existingRaw = window.localStorage.getItem('${WEB_STATE_KEY}');
          } catch (e) {}

          if (!existingRaw) {
            shouldWrite = true;
          } else {
            try {
              var existingObj = JSON.parse(existingRaw);
              var nativeObj = JSON.parse(nativeJson);
              var webRev = existingObj && typeof existingObj.saveRevision === 'number' ? existingObj.saveRevision : 0;
              var nativeRev = nativeObj && typeof nativeObj.saveRevision === 'number' ? nativeObj.saveRevision : 0;
              var hasWebCore = existingObj && (Array.isArray(existingObj.records) || Array.isArray(existingObj.locations));
              if (!hasWebCore || nativeRev >= webRev) {
                shouldWrite = true;
              }
            } catch (parseErr) {
              // WebView localStorage corrupted; repair immediately from authoritative native snapshot
              shouldWrite = true;
            }
          }

          if (shouldWrite) {
            window.localStorage.setItem('${WEB_STATE_KEY}', nativeJson);
            window.localStorage.setItem('${WEB_STATE_LKG_KEY}', nativeJson);
          }
        }
      } catch (e) {}
    })();
    true;
  `;
}

interface BootPayload {
  html: string;
  initialNativeJson: string | null;
}

export default function App() {
  const webViewRef = useRef<WebView | null>(null);
  const sqliteDbRef = useRef<SQLite.SQLiteDatabase | null>(null);
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const lastPersistedRevRef = useRef<number>(0);
  const spaCanGoBackRef = useRef<boolean>(false);
  const webViewCanGoBackRef = useRef<boolean>(false);
  const [canGoBack, setCanGoBack] = useState(false);
  const [bootPayload, setBootPayload] = useState<BootPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const postToWebView = useCallback((payload: Record<string, unknown>) => {
    const serialized = JSON.stringify(payload);
    const js = `
      (function() {
        try {
          window.dispatchEvent(new MessageEvent('message', { data: ${JSON.stringify(serialized)} }));
        } catch (e) {}
      })();
      true;
    `;
    webViewRef.current?.injectJavaScript(js);
  }, []);

  // Initialize bundled SQLite DB + standalone HTML BEFORE mounting WebView
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const asset = Asset.fromModule(OFFLINE_WEBAPP_ASSET);
        await asset.downloadAsync();
        const localUri = asset.localUri || asset.uri;
        const sqliteDb = await ensureAndOpenOfflineSqliteDb();
        sqliteDbRef.current = sqliteDb;
        const [content, nativeCandidate] = await Promise.all([
          FileSystem.readAsStringAsync(localUri),
          readValidatedNativeState(sqliteDb),
        ]);
        await getOrCreateKeystoreMasterKey();
        if (nativeCandidate) {
          lastPersistedRevRef.current = nativeCandidate.saveRevision;
        }
        if (active) {
          setBootPayload({
            html: content,
            initialNativeJson: nativeCandidate ? nativeCandidate.serialized : null,
          });
        }
      } catch (err) {
        if (active) {
          setLoadError(err instanceof Error ? err.message : 'Failed to initialize offline webapp container.');
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const preLoadScript = useMemo(
    () => buildPreloadInjectionScript(bootPayload?.initialNativeJson || null),
    [bootPayload?.initialNativeJson]
  );

  // Android hardware back button handling (prioritize SPA route stack via BQQU_NAV_BACK)
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (spaCanGoBackRef.current && webViewRef.current) {
        postToWebView({ type: 'BQQU_NAV_BACK' });
        return true;
      }
      if (canGoBack && webViewRef.current) {
        webViewRef.current.goBack();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [canGoBack, postToWebView]);

  // Flush unsaved WebView state whenever the Android app backgrounds or pauses
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      if (nextState === 'background' || nextState === 'inactive') {
        postToWebView({ type: 'BQQU_REQUEST_FLUSH', reason: nextState });
      }
    });
    return () => sub.remove();
  }, [postToWebView]);

  const handleMessage = useCallback(
    async (event: WebViewMessageEvent) => {
      let msg: InboundBridgeMessage;
      try {
        msg = JSON.parse(event.nativeEvent.data) as InboundBridgeMessage;
      } catch {
        return;
      }

      if (msg.type === 'BQQU_NAV_STATE') {
        spaCanGoBackRef.current = Boolean(msg.canGoBack);
        return;
      }

      if (msg.type === 'BQQU_NAV_BACK_ACK') {
        if (!msg.handled) {
          if (webViewCanGoBackRef.current && webViewRef.current) {
            webViewRef.current.goBack();
          } else {
            BackHandler.exitApp();
          }
        }
        return;
      }

      if (msg.type === 'BQQU_WEBVIEW_READY') {
        try {
          if (!sqliteDbRef.current) {
            sqliteDbRef.current = await ensureAndOpenOfflineSqliteDb();
          }
          const sqliteDb = sqliteDbRef.current;
          const nativeCandidate = await readValidatedNativeState(sqliteDb);
          if (nativeCandidate) {
            lastPersistedRevRef.current = Math.max(lastPersistedRevRef.current, nativeCandidate.saveRevision);
          }
          let nativeQueueJson: string | null = null;
          if (sqliteDb) {
            try {
              const qRow = await sqliteDb.getFirstAsync<{ state_json: string }>(
                'SELECT state_json FROM local_app_state WHERE state_key = ?',
                ['sync_queue_v2']
              );
              if (qRow?.state_json && Array.isArray(JSON.parse(qRow.state_json))) {
                nativeQueueJson = qRow.state_json;
              }
            } catch {
              // Check FileSystem & AsyncStorage fallback
            }
          }
          if (!nativeQueueJson && FileSystem.documentDirectory) {
            try {
              const qInfo = await FileSystem.getInfoAsync(QUEUE_MIRROR_FILE);
              if (qInfo.exists) {
                const qFile = await FileSystem.readAsStringAsync(QUEUE_MIRROR_FILE);
                if (Array.isArray(JSON.parse(qFile))) {
                  nativeQueueJson = qFile;
                }
              }
            } catch {
              // Non-fatal mirror fallback read
            }
          }
          if (!nativeQueueJson) {
            try {
              const qRaw = await AsyncStorage.getItem(NATIVE_QUEUE_KEY);
              if (qRaw && Array.isArray(JSON.parse(qRaw))) {
                nativeQueueJson = qRaw;
              }
            } catch {
              // Ignore AsyncStorage queue read failure
            }
          }
          const { masterKey, epoch } = await getOrCreateKeystoreMasterKey();
          postToWebView({
            type: 'BQQU_NATIVE_INIT',
            state: nativeCandidate ? nativeCandidate.parsed : null,
            syncQueue: nativeQueueJson,
            vaultMasterKey: masterKey,
            vaultKeyEpoch: epoch,
          });
        } catch (err) {
          postToWebView({
            type: 'BQQU_STORAGE_ERROR',
            error: err instanceof Error ? err.message : 'Failed to initialize native SQLite storage',
          });
        }
        return;
      }

      if (msg.type === 'persist' || msg.type === 'BQQU_SAVE_STATE') {
        const revision = typeof msg.revision === 'number' ? msg.revision : Date.now();
        postToWebView({
          type: 'BQQU_BRIDGE_RECEIVED',
          revision,
          receivedAt: Date.now(),
        });

        writeQueueRef.current = writeQueueRef.current
          .catch(() => {
            // Keep write queue operational even if a prior write errored
          })
          .then(async () => {
            try {
              const serialized = typeof msg.state === 'string' ? msg.state : JSON.stringify(msg.state);
              const validated = validateSerializedCandidate(serialized);
              if (!validated) {
                postToWebView({
                  type: 'BQQU_STORAGE_ERROR',
                  revision,
                  error: 'Rejected invalid or empty state payload before native write.',
                });
                return;
              }

              let validatedQueueJson: string | null = null;
              if (typeof msg.syncQueue === 'string' && msg.syncQueue.trim().length > 0) {
                const parsedQueue = JSON.parse(msg.syncQueue);
                if (!Array.isArray(parsedQueue)) {
                  postToWebView({
                    type: 'BQQU_STORAGE_ERROR',
                    revision,
                    error: 'Rejected non-array syncQueue payload before native write.',
                  });
                  return;
                }
                validatedQueueJson = msg.syncQueue;
              }

              // Prevent out-of-order stale payloads from overwriting newer state
              if (revision < lastPersistedRevRef.current) {
                postToWebView({
                  type: 'BQQU_SAVE_ACK',
                  revision: lastPersistedRevRef.current,
                  savedAt: Date.now(),
                  nativePersisted: true,
                });
                return;
              }

              let sqliteSaved = false;
              let mirrorSaved = false;
              let asyncSaved = false;
              let queuePersisted = false;
              let lastWriteErr: unknown = null;
              const savedAt = Date.now();

              if (!sqliteDbRef.current) {
                sqliteDbRef.current = await ensureAndOpenOfflineSqliteDb();
              }
              const sqliteDb = sqliteDbRef.current;
              if (sqliteDb) {
                try {
                  const schemaVersion =
                    typeof validated.parsed.schemaVersion === 'number'
                      ? validated.parsed.schemaVersion
                      : 5;
                  const stateDigest = computeStateCheckTag(validated.serialized);
                  await sqliteDb.withTransactionAsync(async () => {
                    await sqliteDb.runAsync(
                      `INSERT OR REPLACE INTO local_app_state
                       (state_key, schema_version, save_revision, saved_at, checksum_sha256, state_json)
                       VALUES (?, ?, ?, ?, ?, ?)`,
                      ['primary', schemaVersion, revision, savedAt, stateDigest, validated.serialized]
                    );
                    await sqliteDb.runAsync(
                      `INSERT OR REPLACE INTO local_app_state
                       (state_key, schema_version, save_revision, saved_at, checksum_sha256, state_json)
                       VALUES (?, ?, ?, ?, ?, ?)`,
                      ['lkg', schemaVersion, revision, savedAt, stateDigest, validated.serialized]
                    );
                    if (validatedQueueJson) {
                      await sqliteDb.runAsync(
                        `INSERT OR REPLACE INTO local_app_state
                         (state_key, schema_version, save_revision, saved_at, checksum_sha256, state_json)
                         VALUES (?, ?, ?, ?, ?, ?)`,
                        [
                          'sync_queue_v2',
                          schemaVersion,
                          revision,
                          savedAt,
                          computeStateCheckTag(validatedQueueJson),
                          validatedQueueJson,
                        ]
                      );
                      queuePersisted = true;
                    }
                  });
                  sqliteSaved = true;
                } catch (sqlErr) {
                  lastWriteErr = sqlErr;
                }
              }

              if (FileSystem.documentDirectory) {
                try {
                  await FileSystem.writeAsStringAsync(STATE_MIRROR_TMP_FILE, validated.serialized);
                  await FileSystem.moveAsync({ from: STATE_MIRROR_TMP_FILE, to: STATE_MIRROR_FILE });
                  if (validatedQueueJson) {
                    await FileSystem.writeAsStringAsync(QUEUE_MIRROR_TMP_FILE, validatedQueueJson);
                    await FileSystem.moveAsync({ from: QUEUE_MIRROR_TMP_FILE, to: QUEUE_MIRROR_FILE });
                    queuePersisted = true;
                  }
                  mirrorSaved = true;
                } catch (mirrorErr) {
                  lastWriteErr = mirrorErr;
                }
              }

              try {
                const kvPairs: Array<[string, string]> = [
                  [NATIVE_STATE_KEY, validated.serialized],
                  [NATIVE_STATE_LKG_KEY, validated.serialized],
                ];
                if (validatedQueueJson) {
                  kvPairs.push([NATIVE_QUEUE_KEY, validatedQueueJson]);
                  queuePersisted = true;
                }
                await AsyncStorage.multiSet(kvPairs);
                asyncSaved = true;
              } catch (asyncErr) {
                if (!sqliteSaved && !mirrorSaved) {
                  lastWriteErr = asyncErr;
                }
              }

              if (!sqliteSaved && !mirrorSaved && !asyncSaved) {
                throw lastWriteErr || new Error('SQLite, FileSystem mirror, and AsyncStorage writes failed.');
              }

              lastPersistedRevRef.current = revision;
              postToWebView({
                type: 'BQQU_SAVE_ACK',
                revision,
                savedAt,
                nativePersisted: true,
                sqlitePersisted: sqliteSaved,
                queuePersisted,
                mirrorOnly: !sqliteSaved && !asyncSaved && mirrorSaved,
              });
            } catch (err) {
              postToWebView({
                type: 'BQQU_STORAGE_ERROR',
                revision,
                error: err instanceof Error ? err.message : 'Native storage write failed',
              });
            }
          });
        return;
      }

      if (msg.type === 'BQQU_PICK_BACKUP_JSON' && msg.requestId) {
        try {
          const picked = await DocumentPicker.getDocumentAsync({
            type: ['application/json', 'application/octet-stream', 'text/plain', '*/*'],
            copyToCacheDirectory: true,
          });
          if (picked.canceled || !picked.assets || picked.assets.length === 0) {
            postToWebView({
              type: 'BQQU_RPC_RESPONSE',
              requestId: msg.requestId,
              ok: true,
              cancelled: true,
            });
            return;
          }
          const asset = picked.assets[0];
          const content = await FileSystem.readAsStringAsync(asset.uri);
          postToWebView({
            type: 'BQQU_RPC_RESPONSE',
            requestId: msg.requestId,
            ok: true,
            fileName: asset.name || 'backup.bqqubackup',
            content,
          });
        } catch (err) {
          postToWebView({
            type: 'BQQU_RPC_RESPONSE',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to pick backup JSON file.',
          });
        }
        return;
      }

      if (msg.type === 'BQQU_KEYSTORE_GET' && msg.requestId) {
        try {
          const { masterKey, epoch } = await getOrCreateKeystoreMasterKey();
          postToWebView({
            type: 'BQQU_RPC_RESPONSE',
            requestId: msg.requestId,
            ok: true,
            vaultMasterKey: masterKey,
            vaultKeyEpoch: epoch,
          });
        } catch (err) {
          postToWebView({
            type: 'BQQU_RPC_RESPONSE',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : 'Keystore retrieval failed',
          });
        }
        return;
      }

      if (msg.type === 'BQQU_LOGOUT_CLEANUP') {
        let clearedCacheFiles = 0;
        try {
          if (FileSystem.cacheDirectory) {
            const entries = await FileSystem.readDirectoryAsync(FileSystem.cacheDirectory);
            for (const entry of entries) {
              if (
                entry.endsWith('.json') ||
                entry.endsWith('.xlsx') ||
                entry.endsWith('.pdf') ||
                entry.endsWith('.bqqubackup')
              ) {
                await FileSystem.deleteAsync(`${FileSystem.cacheDirectory}${entry}`, { idempotent: true });
                clearedCacheFiles += 1;
              }
            }
          }
          if (msg.requestId) {
            postToWebView({
              type: 'BQQU_RPC_RESPONSE',
              requestId: msg.requestId,
              ok: true,
              clearedCacheFiles,
            });
          }
        } catch (err) {
          if (msg.requestId) {
            postToWebView({
              type: 'BQQU_RPC_RESPONSE',
              requestId: msg.requestId,
              ok: false,
              error: err instanceof Error ? err.message : 'Logout cache cleanup failed',
            });
          }
        }
        return;
      }

      if (msg.type === 'BQQU_STORAGE_INFO' && msg.requestId) {
        try {
          await ensureAttachmentsDirectory();
          const freeBytes = await FileSystem.getFreeDiskStorageAsync();
          let attachmentCount = 0;
          let attachmentBytes = 0;
          if (ATTACHMENTS_DIR) {
            const entries = await FileSystem.readDirectoryAsync(ATTACHMENTS_DIR);
            for (const fname of entries) {
              const info = await FileSystem.getInfoAsync(`${ATTACHMENTS_DIR}${fname}`);
              if (info.exists && typeof info.size === 'number') {
                attachmentCount += 1;
                attachmentBytes += info.size;
              }
            }
          }
          let sqliteDbBytes = 0;
          if (FileSystem.documentDirectory) {
            const dbInfo = await FileSystem.getInfoAsync(SQLITE_DB_FILE);
            if (dbInfo.exists && typeof dbInfo.size === 'number') {
              sqliteDbBytes = dbInfo.size;
            }
          }
          const sqliteAvailable = Boolean(sqliteDbRef.current);
          postToWebView({
            type: 'BQQU_RPC_RESPONSE',
            requestId: msg.requestId,
            ok: true,
            freeBytes,
            attachmentCount,
            attachmentBytes,
            sqliteAvailable,
            sqliteDbBytes,
            storageMode: sqliteAvailable ? 'EXPO_SQLITE_PRIMARY' : 'EXPO_NATIVE_FS',
          });
        } catch (err) {
          postToWebView({
            type: 'BQQU_RPC_RESPONSE',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : 'Storage diagnostics unavailable',
          });
        }
        return;
      }

      if (msg.type === 'BQQU_KEYSTORE_ROTATE' && msg.masterKey) {
        try {
          await SecureStore.setItemAsync(VAULT_KEY_ALIAS, msg.masterKey, {
            keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
          });
          await SecureStore.setItemAsync(VAULT_EPOCH_ALIAS, String(msg.epoch || 2));
        } catch (err) {
          postToWebView({
            type: 'BQQU_STORAGE_ERROR',
            error: err instanceof Error ? err.message : 'Keystore rotation failed',
          });
        }
        return;
      }

      if (msg.type === 'BQQU_SAVE_ATTACHMENT' && msg.requestId && msg.id && typeof msg.payload === 'string') {
        try {
          await ensureAttachmentsDirectory();
          const safeId = msg.id.replace(/[^a-zA-Z0-9_-]/g, '');
          const filePath = `${ATTACHMENTS_DIR}${safeId}.json`;
          const savedAt = Date.now();
          await FileSystem.writeAsStringAsync(
            filePath,
            JSON.stringify({
              id: safeId,
              docId: msg.docId,
              fileName: msg.fileName,
              mimeType: msg.mimeType,
              sizeBytes: msg.sizeBytes,
              checksum: msg.checksum,
              confidential: Boolean(msg.confidential),
              payload: msg.payload,
              savedAt,
            })
          );
          if (sqliteDbRef.current) {
            try {
              await sqliteDbRef.current.runAsync(
                `INSERT OR REPLACE INTO local_attachments_meta
                 (id, entity_type, entity_id, file_name, mime_type, size_bytes, checksum_sha256, confidential, local_file_path, saved_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                  safeId,
                  'DOCUMENT',
                  msg.docId || safeId,
                  msg.fileName || `${safeId}.bin`,
                  msg.mimeType || 'application/octet-stream',
                  typeof msg.sizeBytes === 'number' ? msg.sizeBytes : msg.payload.length,
                  msg.checksum || computeStateCheckTag(msg.payload),
                  msg.confidential ? 1 : 0,
                  filePath,
                  savedAt,
                ]
              );
            } catch {
              // File blob already durably written
            }
          }
          postToWebView({
            type: 'BQQU_RPC_RESPONSE',
            requestId: msg.requestId,
            ok: true,
            id: safeId,
          });
        } catch (err) {
          postToWebView({
            type: 'BQQU_RPC_RESPONSE',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : 'Attachment write error',
          });
        }
        return;
      }

      if (msg.type === 'BQQU_LOAD_ATTACHMENT' && msg.requestId && msg.id) {
        try {
          const safeId = msg.id.replace(/[^a-zA-Z0-9_-]/g, '');
          const filePath = `${ATTACHMENTS_DIR}${safeId}.json`;
          const info = await FileSystem.getInfoAsync(filePath);
          if (!info.exists) {
            postToWebView({
              type: 'BQQU_RPC_RESPONSE',
              requestId: msg.requestId,
              ok: false,
              error: 'Attachment file not found in app-private storage.',
            });
            return;
          }
          const raw = await FileSystem.readAsStringAsync(filePath);
          const parsed = JSON.parse(raw) as { payload: string; confidential: boolean };
          postToWebView({
            type: 'BQQU_RPC_RESPONSE',
            requestId: msg.requestId,
            ok: true,
            payload: parsed.payload,
            confidential: parsed.confidential,
          });
        } catch (err) {
          postToWebView({
            type: 'BQQU_RPC_RESPONSE',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : 'Attachment read error',
          });
        }
        return;
      }

      if (msg.type === 'BQQU_DELETE_ATTACHMENT' && msg.requestId && msg.id) {
        try {
          const safeId = msg.id.replace(/[^a-zA-Z0-9_-]/g, '');
          const filePath = `${ATTACHMENTS_DIR}${safeId}.json`;
          await FileSystem.deleteAsync(filePath, { idempotent: true });
          if (sqliteDbRef.current) {
            try {
              await sqliteDbRef.current.runAsync('DELETE FROM local_attachments_meta WHERE id = ?', [safeId]);
            } catch {
              // Non-fatal metadata cleanup
            }
          }
          postToWebView({ type: 'BQQU_RPC_RESPONSE', requestId: msg.requestId, ok: true });
        } catch (err) {
          postToWebView({
            type: 'BQQU_RPC_RESPONSE',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : 'Attachment delete error',
          });
        }
        return;
      }

      if (msg.type === 'BQQU_CLEANUP_ORPHAN_ATTACHMENTS' && msg.requestId) {
        try {
          await ensureAttachmentsDirectory();
          const validSet = new Set((msg.validIds || []).map((id) => id.replace(/[^a-zA-Z0-9_-]/g, '')));
          const entries = await FileSystem.readDirectoryAsync(ATTACHMENTS_DIR);
          let removedCount = 0;
          for (const fname of entries) {
            const stem = fname.replace(/\.json$/, '');
            if (!validSet.has(stem)) {
              await FileSystem.deleteAsync(`${ATTACHMENTS_DIR}${fname}`, { idempotent: true });
              removedCount += 1;
            }
          }
          postToWebView({
            type: 'BQQU_RPC_RESPONSE',
            requestId: msg.requestId,
            ok: true,
            removedCount,
          });
        } catch (err) {
          postToWebView({
            type: 'BQQU_RPC_RESPONSE',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : 'Orphan cleanup failed',
          });
        }
        return;
      }

      if (msg.type === 'BQQU_SHARE_FILE' && msg.fileName && typeof msg.content === 'string') {
        try {
          const safeName = msg.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
          const shareUri = `${FileSystem.cacheDirectory || FileSystem.documentDirectory || ''}${safeName}`;
          const isBase64 = msg.encoding === 'base64';
          const cleanContent = isBase64
            ? msg.content.replace(/^data:[^;]+;base64,/, '')
            : msg.content;
          await FileSystem.writeAsStringAsync(
            shareUri,
            cleanContent,
            isBase64 ? { encoding: FileSystem.EncodingType.Base64 } : undefined
          );
          if (await Sharing.isAvailableAsync()) {
            await Sharing.shareAsync(shareUri, {
              mimeType: msg.mimeType || 'application/json',
              dialogTitle: msg.title || 'Share BQQU Document',
            });
          } else {
            postToWebView({
              type: 'BQQU_STORAGE_ERROR',
              error: `Export saved to ${shareUri}, but OS share sheet is unavailable.`,
            });
          }
        } catch (err) {
          postToWebView({
            type: 'BQQU_STORAGE_ERROR',
            error: err instanceof Error ? err.message : 'Failed to export/share file from native storage.',
          });
        }
        return;
      }

      if (msg.type === 'BQQU_PRINT_HTML' && typeof msg.html === 'string') {
        try {
          await Print.printAsync({ html: msg.html });
        } catch {
          // User cancelled print dialog
        }
      }
    },
    [postToWebView]
  );

  if (loadError) {
    return (
      <SafeAreaView style={styles.center}>
        <Text style={styles.errorTitle}>Offline Asset Load Error</Text>
        <Text style={styles.errorBody}>{loadError}</Text>
      </SafeAreaView>
    );
  }

  if (!bootPayload) {
    return (
      <SafeAreaView style={styles.center}>
        <ActivityIndicator size="large" color="#0F2942" />
        <Text style={styles.loadingText}>Initializing BQQU Smart Offline Storage…</Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="dark" />
      <WebView
        ref={webViewRef}
        source={{ html: bootPayload.html, baseUrl: 'https://bqqu.local/' }}
        originWhitelist={['https://bqqu.local', 'about:blank']}
        javaScriptEnabled
        domStorageEnabled
        textZoom={100}
        scalesPageToFit={false}
        bounces={false}
        overScrollMode="never"
        allowFileAccess={false}
        allowUniversalAccessFromFileURLs={false}
        mixedContentMode="never"
        onShouldStartLoadWithRequest={(req) => isAllowedWebViewUrl(req.url)}
        injectedJavaScriptBeforeContentLoaded={preLoadScript}
        onMessage={handleMessage}
        onNavigationStateChange={(navState: { canGoBack: boolean }) => {
          webViewCanGoBackRef.current = navState.canGoBack;
          setCanGoBack(navState.canGoBack);
        }}
        style={styles.webview}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#ffffff' },
  webview: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: '#f8fafc' },
  loadingText: { marginTop: 12, fontSize: 13, color: '#0F2942', fontWeight: '600' },
  errorTitle: { fontSize: 16, fontWeight: '700', color: '#991b1b', marginBottom: 8 },
  errorBody: { fontSize: 12, color: '#475569', textAlign: 'center' },
});
