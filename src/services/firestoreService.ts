import { 
  getFirestore, 
  initializeFirestore,
  Firestore,
  collection, 
  doc, 
  getDoc,
  getDocs, 
  setDoc, 
  updateDoc,
  deleteDoc, 
  writeBatch, 
  onSnapshot, 
  query,
  where,
  limit,
  disableNetwork,
  getDocFromServer
} from 'firebase/firestore';
import { User } from 'firebase/auth';
import { app, auth } from './googleAuth';
import { Incident, DocumentFolder, StoredDocument } from '../types';
import firebaseConfig from '../../firebase-applet-config.json';

function initSafeFirestore(): Firestore {
  try {
    return initializeFirestore(
      app,
      { experimentalAutoDetectLongPolling: true },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

// Initialize Firestore on user's dedicated project database
export const db = initSafeFirestore();

// Clean collection namespace for 2026 releases
export const INCIDENTS_COLLECTION = 'novedades_tesalia_2026';
const MATRIX_META_DOC = 'matrix_meta';

export const FIRESTORE_UPGRADE_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${firebaseConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`;

let quotaExhaustedInSession = false;

export function isQuotaError(error: unknown): boolean {
  const code = String((error as any)?.code || '').toLowerCase();
  const msg = String((error as any)?.message || error || '').toLowerCase();
  return (
    code.includes('resource-exhausted') ||
    msg.includes('resource-exhausted') ||
    msg.includes('quota limit exceeded') ||
    msg.includes('free daily write units') ||
    msg.includes('free daily read units')
  );
}

export function isFirestoreQuotaExhausted(): boolean {
  return quotaExhaustedInSession;
}

export function markFirestoreQuotaExhausted(error?: unknown): void {
  if (!quotaExhaustedInSession) {
    console.warn(
      '[Firestore] Cuota diaria de operaciones agotada. Pausando reintentos en red para esta sesión:',
      (error as any)?.message || error || 'resource-exhausted'
    );
  }
  quotaExhaustedInSession = true;
  // Disconnect network on SDK so queued writes do not trigger infinite "Using maximum backoff delay" retries
  disableNetwork(db).catch(() => {});
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

/**
 * Recursively remove `undefined` properties and non-finite numbers so Firestore never rejects payloads.
 */
export function sanitizeForFirestore<T>(value: T): T {
  if (value === undefined || value === null) return value;
  if (typeof value === 'number') {
    return (Number.isFinite(value) ? value : 0) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    if (value instanceof Date) {
      return value.toISOString() as unknown as T;
    }
    const clean: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, any>)) {
      if (v !== undefined) {
        clean[k] = sanitizeForFirestore(v);
      }
    }
    return clean as T;
  }
  return value;
}

/**
 * Normalize an incoming incident or parser row into a clean Incident payload
 * bounded safely under Firestore's 1 MiB per-document limit.
 */
export function normalizeIncidentForStorage(raw: any, fallbackIdNum?: number): Incident {
  const safeNum = fallbackIdNum || Math.floor(100 + Math.random() * 899);
  const id = typeof raw?.id === 'string' && raw.id.trim()
    ? raw.id.trim()
    : `NOV-2026-${String(safeNum).padStart(3, '0')}`;

  const operatorObj = raw?.operator && typeof raw.operator === 'object'
    ? {
        name: String(raw.operator.name || raw.operatorName || 'Operador de Consola'),
        code: String(raw.operator.code || 'OPR-BATCH'),
        role: String(raw.operator.role || 'Consola Liderman'),
        shift: String(raw.operator.shift || 'Turno Rotativo'),
      }
    : {
        name: String(raw?.operatorName || 'Operador de Consola'),
        code: 'OPR-BATCH',
        role: 'Consola Liderman',
        shift: 'Turno Rotativo',
      };

  const rawImages = Array.isArray(raw?.evidenceImages)
    ? raw.evidenceImages.filter((img: any) => typeof img === 'string' && img.trim().length > 0)
    : [];

  // Keep total images per document safely within Firestore's 1 MiB document limit (~850 KB cap)
  const boundedImages: string[] = [];
  let runningImageBytes = 0;
  const MAX_DOC_IMAGE_BYTES = 850 * 1024;
  for (const img of rawImages) {
    if (runningImageBytes + img.length <= MAX_DOC_IMAGE_BYTES) {
      boundedImages.push(img);
      runningImageBytes += img.length;
    }
  }

  const normalized: Incident = {
    id,
    code: String(raw?.code || `NOV-${Date.now().toString().slice(-4)}-${safeNum}`),
    mainSection: raw?.mainSection === 'SSOMA' ? 'SSOMA' : 'SEGURIDAD_FISICA',
    subSection: raw?.subSection || (raw?.mainSection === 'SSOMA' ? 'SAFETY' : 'SECURITY'),
    classificationType: String(raw?.classificationType || 'Condiciones Subestándares'),
    item: String(raw?.item || 'OTROS 1'),
    branch: raw?.branch || 'Tesalia Planta Gye',
    specificLocation: String(raw?.specificLocation || 'Área General'),
    title: String(raw?.title || 'Novedad operativa').trim(),
    description: String(raw?.description || ''),
    timestamp: String(raw?.timestamp || new Date().toISOString()),
    month: String(raw?.month || 'AGOSTO'),
    year: Number(raw?.year) || 2026,
    operator: operatorObj,
    severity: raw?.severity || 'MEDIA',
    status: raw?.status || 'ABIERTO',
    actionsTaken: String(raw?.actionsTaken || ''),
    reportedToLegio: Boolean(raw?.reportedToLegio),
    legioTicketNumber: String(raw?.legioTicketNumber || ''),
    cctvCaseResolved: Boolean(raw?.cctvCaseResolved),
    evidenceImages: boundedImages,
    sourceDocument: raw?.sourceDocument && typeof raw.sourceDocument === 'object'
      ? {
          name: String(raw.sourceDocument.name || 'Consola Liderman'),
          type: raw.sourceDocument.type || 'MANUAL',
          analyzedByAI: Boolean(raw.sourceDocument.analyzedByAI),
        }
      : {
          name: 'Importación en Consola',
          type: 'EXCEL',
          analyzedByAI: Boolean(raw?.aiClassified),
        },
    updatedAt: String(raw?.updatedAt || new Date().toISOString()),
    followUps: Array.isArray(raw?.followUps) ? raw.followUps : [],
  };

  return sanitizeForFirestore(normalized);
}

// Validate connection to Firestore on initialization
export async function validateFirestoreConnection(): Promise<boolean> {
  if (quotaExhaustedInSession) return false;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    console.log('[Firestore] Conexión activa con base de datos:', firebaseConfig.firestoreDatabaseId);
    return true;
  } catch (error: any) {
    if (isQuotaError(error)) {
      markFirestoreQuotaExhausted(error);
      return false;
    }
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('[Firestore] Cliente en modo offline. Verifica la configuración de Firebase.');
      return false;
    } else {
      console.info('[Firestore] Conexión validada exitosamente.');
      return true;
    }
  }
}

export interface MatrixMeta {
  updatedAt?: string;
  count?: number;
  mode?: 'IMPORT' | 'REPLACE' | 'CLEAR' | 'UPSERT';
}

export async function fetchMatrixMetaFromFirestore(): Promise<MatrixMeta | null> {
  try {
    const snap = await getDoc(doc(db, 'system', MATRIX_META_DOC));
    if (snap.exists()) {
      return snap.data() as MatrixMeta;
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveMatrixMetaToFirestore(meta: MatrixMeta): Promise<void> {
  if (quotaExhaustedInSession) return;
  try {
    await setDoc(doc(db, 'system', MATRIX_META_DOC), sanitizeForFirestore(meta), { merge: true });
  } catch (err: any) {
    if (isQuotaError(err)) {
      markFirestoreQuotaExhausted(err);
      return;
    }
    console.warn('[Firestore] Aviso guardando matrix_meta:', err?.message || err);
  }
}

// =========================================================================
// INCIDENTS CLOUD PERSISTENCE
// =========================================================================

/**
 * Fetch bounded incidents list from Firestore.
 */
export async function fetchIncidentsFromFirestore(): Promise<Incident[]> {
  if (quotaExhaustedInSession) return [];
  try {
    const q = query(collection(db, INCIDENTS_COLLECTION), limit(500));
    const snapshot = await getDocs(q);
    const incidents: Incident[] = [];

    snapshot.forEach(docSnap => {
      const data = docSnap.data() as Incident;
      incidents.push({
        ...data,
        id: data.id || docSnap.id
      });
    });

    // Sort descending by timestamp
    incidents.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    return incidents;
  } catch (error: any) {
    if (isQuotaError(error)) {
      markFirestoreQuotaExhausted(error);
      return [];
    }
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.LIST, INCIDENTS_COLLECTION);
    }
    console.warn('[Firestore] Info al cargar novedades desde Firestore:', error);
    return [];
  }
}

/**
 * Save single new/full incident into Firestore primary collection.
 */
export async function saveIncidentToFirestore(incident: Incident, user?: User | null): Promise<{ success: boolean; quotaExceeded?: boolean }> {
  if (quotaExhaustedInSession) {
    return { success: false, quotaExceeded: true };
  }
  const path = `${INCIDENTS_COLLECTION}/${incident.id}`;
  try {
    const docRef = doc(db, INCIDENTS_COLLECTION, incident.id);
    const baseIncident = normalizeIncidentForStorage(incident);
    const payload: any = sanitizeForFirestore({
      ...baseIncident,
      updatedAt: new Date().toISOString()
    });

    const activeUser = user || auth.currentUser;
    if (activeUser) {
      payload.userUid = activeUser.uid;
      payload.userEmail = activeUser.email || '';
      payload.userDisplayName = activeUser.displayName || '';
    }

    await setDoc(docRef, payload, { merge: true });
    return { success: true };
  } catch (error: any) {
    if (isQuotaError(error)) {
      markFirestoreQuotaExhausted(error);
      return { success: false, quotaExceeded: true };
    }
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
    console.warn('[Firestore] Alerta al guardar en Firestore:', error?.message || error);
    return { success: false };
  }
}

/**
 * Update ONLY modified fields of an existing incident to save write-unit quota
 * (avoids re-uploading base64 evidenceImages on title/status/followUp edits).
 */
export async function updateIncidentFieldsInFirestore(
  incidentId: string,
  partialUpdates: Partial<Incident>
): Promise<{ success: boolean; quotaExceeded?: boolean }> {
  if (quotaExhaustedInSession) {
    return { success: false, quotaExceeded: true };
  }
  const path = `${INCIDENTS_COLLECTION}/${incidentId}`;
  try {
    const docRef = doc(db, INCIDENTS_COLLECTION, incidentId);
    const cleanUpdates: Record<string, any> = sanitizeForFirestore({
      ...partialUpdates,
      id: incidentId,
      updatedAt: new Date().toISOString()
    });
    await setDoc(docRef, cleanUpdates, { merge: true });
    return { success: true };
  } catch (error: any) {
    if (isQuotaError(error)) {
      markFirestoreQuotaExhausted(error);
      return { success: false, quotaExceeded: true };
    }
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
    console.warn('[Firestore] Alerta al actualizar campos en Firestore:', error?.message || error);
    return { success: false };
  }
}

/**
 * Sync updated incident title to any linked documents in Firestore 'documents' collection.
 */
export async function syncIncidentTitleAcrossDocsInFirestore(incidentId: string, newTitle: string): Promise<void> {
  if (quotaExhaustedInSession) return;
  try {
    const q = query(collection(db, 'documents'), where('assignedIncidentId', '==', incidentId), limit(100));
    const snap = await getDocs(q);
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.forEach(docSnap => {
      batch.update(docSnap.ref, { assignedIncidentTitle: newTitle });
    });
    await batch.commit();
  } catch (error: any) {
    if (isQuotaError(error)) {
      markFirestoreQuotaExhausted(error);
      return;
    }
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.UPDATE, 'documents');
    }
    console.warn('[Firestore] Alerta al sincronizar título en documentos:', error?.message || error);
  }
}

export interface BatchSaveResult {
  success: boolean;
  savedCount: number;
  deletedCount: number;
  quotaExceeded?: boolean;
  error?: string;
}

/**
 * Delete docs from a collection whose IDs are NOT in `keepIds`.
 */
async function deleteStaleDocsInCollection(collectionPathSegments: [string, ...string[]], keepIds: Set<string>): Promise<number> {
  if (quotaExhaustedInSession) return 0;
  let deletedCount = 0;
  const colRef = query(collection(db, ...collectionPathSegments), limit(500));
  const snapshot = await getDocs(colRef);
  const refsToDelete: any[] = [];
  snapshot.forEach(docSnap => {
    if (!keepIds.has(docSnap.id)) {
      refsToDelete.push(docSnap.ref);
    }
  });

  const DELETE_BATCH_LIMIT = 200;
  for (let i = 0; i < refsToDelete.length; i += DELETE_BATCH_LIMIT) {
    if (quotaExhaustedInSession) break;
    const slice = refsToDelete.slice(i, i + DELETE_BATCH_LIMIT);
    const batch = writeBatch(db);
    slice.forEach(ref => batch.delete(ref));
    await batch.commit();
    deletedCount += slice.length;
  }
  return deletedCount;
}

/**
 * Commit payloads in byte-safe & count-safe batches (max ~2.2 MB JSON and <= 80 docs per batch)
 * to avoid Firestore's 10 MiB WriteBatch limit, aborting immediately on quota/permission errors.
 */
async function commitPayloadsSafely(
  collectionPathSegments: [string, ...string[]],
  payloads: any[]
): Promise<{ saved: number; quotaExceeded: boolean; errors: string[] }> {
  const MAX_BATCH_DOCS = 80;
  const MAX_BATCH_BYTES = 2_200_000;
  let saved = 0;
  let quotaExceeded = false;
  const errors: string[] = [];

  if (quotaExhaustedInSession) {
    return {
      saved: 0,
      quotaExceeded: true,
      errors: ['Cuota diaria de escritura en Firestore agotada.']
    };
  }

  let currentChunk: any[] = [];
  let currentBytes = 0;

  const flushChunk = async (chunk: any[]) => {
    if (chunk.length === 0 || quotaExhaustedInSession || quotaExceeded) return;
    try {
      const batch = writeBatch(db);
      for (const item of chunk) {
        const ref = doc(db, ...collectionPathSegments, item.id);
        batch.set(ref, item, { merge: true });
      }
      await batch.commit();
      saved += chunk.length;
    } catch (batchErr: any) {
      if (isQuotaError(batchErr)) {
        markFirestoreQuotaExhausted(batchErr);
        quotaExceeded = true;
        errors.push('Cuota diaria de escritura de Firestore agotada.');
        return;
      }
      if (String(batchErr?.message || '').toLowerCase().includes('permission')) {
        throw batchErr;
      }
      // Fallback for single-doc serialization/size issue (NOT quota errors)
      for (const item of chunk) {
        if (quotaExhaustedInSession || quotaExceeded) break;
        try {
          const ref = doc(db, ...collectionPathSegments, item.id);
          await setDoc(ref, item, { merge: true });
          saved += 1;
        } catch (docErr: any) {
          if (isQuotaError(docErr)) {
            markFirestoreQuotaExhausted(docErr);
            quotaExceeded = true;
            errors.push('Cuota diaria de escritura de Firestore agotada.');
            break;
          }
          errors.push(`${item.id}: ${docErr?.message || String(docErr)}`);
        }
      }
    }
  };

  for (const payload of payloads) {
    if (quotaExhaustedInSession || quotaExceeded) break;
    let estBytes = 2048;
    try {
      estBytes = JSON.stringify(payload).length;
    } catch {}

    if (
      currentChunk.length >= MAX_BATCH_DOCS ||
      (currentChunk.length > 0 && currentBytes + estBytes > MAX_BATCH_BYTES)
    ) {
      await flushChunk(currentChunk);
      if (quotaExhaustedInSession || quotaExceeded) break;
      currentChunk = [];
      currentBytes = 0;
    }
    currentChunk.push(payload);
    currentBytes += estBytes;
  }
  if (!quotaExhaustedInSession && !quotaExceeded) {
    await flushChunk(currentChunk);
  }

  return { saved, quotaExceeded, errors };
}

/**
 * Bulk save array of incidents to Firestore in byte-safe chunks.
 * Supports `replaceAll` to delete stale cloud documents when replacing the matrix.
 */
export async function saveBatchIncidentsToFirestore(
  incidents: Incident[],
  user?: User | null,
  options?: { replaceAll?: boolean }
): Promise<BatchSaveResult> {
  if (!Array.isArray(incidents)) {
    return { success: false, savedCount: 0, deletedCount: 0, error: 'Lista de novedades inválida.' };
  }
  if (quotaExhaustedInSession) {
    return {
      success: false,
      savedCount: 0,
      deletedCount: 0,
      quotaExceeded: true,
      error: 'Cuota diaria de escritura en Firestore agotada.',
    };
  }

  try {
    const activeUser = user || auth.currentUser;
    const nowIso = new Date().toISOString();
    const replaceAll = Boolean(options?.replaceAll);

    const payloads = incidents.map((inc, idx) => {
      const clean = normalizeIncidentForStorage(inc, idx + 1);
      const payload: any = {
        ...clean,
        updatedAt: nowIso,
      };
      if (activeUser) {
        payload.userUid = activeUser.uid;
        payload.userEmail = activeUser.email || '';
        payload.userDisplayName = activeUser.displayName || '';
      }
      return sanitizeForFirestore(payload);
    });

    const keepIds = new Set<string>(payloads.map(p => p.id));
    let deletedCount = 0;

    if (replaceAll) {
      deletedCount = await deleteStaleDocsInCollection([INCIDENTS_COLLECTION], keepIds);
    }

    const { saved, quotaExceeded, errors } = payloads.length > 0
      ? await commitPayloadsSafely([INCIDENTS_COLLECTION], payloads)
      : { saved: 0, quotaExceeded: false, errors: [] };

    if (!quotaExceeded && !quotaExhaustedInSession) {
      await saveMatrixMetaToFirestore({
        updatedAt: nowIso,
        count: payloads.length,
        mode: replaceAll ? 'REPLACE' : 'IMPORT',
      });
    }

    if (quotaExceeded || quotaExhaustedInSession) {
      return {
        success: false,
        savedCount: saved,
        deletedCount,
        quotaExceeded: true,
        error: 'Cuota diaria de escritura de Firestore agotada.',
      };
    }

    if (errors.length > 0 && saved === 0) {
      return {
        success: false,
        savedCount: 0,
        deletedCount,
        error: errors[0],
      };
    }

    return {
      success: errors.length === 0,
      savedCount: saved,
      deletedCount,
      error: errors.length > 0 ? `${errors.length} registro(s) no se pudieron subir: ${errors[0]}` : undefined,
    };
  } catch (error: any) {
    if (isQuotaError(error)) {
      markFirestoreQuotaExhausted(error);
      return {
        success: false,
        savedCount: 0,
        deletedCount: 0,
        quotaExceeded: true,
        error: 'Cuota diaria de escritura de Firestore agotada.',
      };
    }
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.WRITE, INCIDENTS_COLLECTION);
    }
    const errMsg = error?.message || String(error);
    console.warn('[Firestore] Alerta al guardar lote en Firestore:', errMsg);
    return {
      success: false,
      savedCount: 0,
      deletedCount: 0,
      error: errMsg,
    };
  }
}

/**
 * Delete single incident from Firestore
 */
export async function deleteIncidentFromFirestore(incidentId: string): Promise<{ success: boolean; quotaExceeded?: boolean }> {
  if (quotaExhaustedInSession) {
    return { success: false, quotaExceeded: true };
  }
  const path = `${INCIDENTS_COLLECTION}/${incidentId}`;
  try {
    await deleteDoc(doc(db, INCIDENTS_COLLECTION, incidentId));
    return { success: true };
  } catch (error: any) {
    if (isQuotaError(error)) {
      markFirestoreQuotaExhausted(error);
      return { success: false, quotaExceeded: true };
    }
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
    console.warn('[Firestore] Alerta al eliminar novedad en Firestore:', error?.message || error);
    return { success: false };
  }
}

/**
 * Wipe all incidents from Firestore (admin reset)
 */
export async function clearAllIncidentsInFirestore(): Promise<void> {
  if (quotaExhaustedInSession) return;
  try {
    await deleteStaleDocsInCollection([INCIDENTS_COLLECTION], new Set());
    await saveMatrixMetaToFirestore({ updatedAt: new Date().toISOString(), count: 0, mode: 'CLEAR' });
  } catch (error: any) {
    if (isQuotaError(error)) {
      markFirestoreQuotaExhausted(error);
      return;
    }
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.DELETE, INCIDENTS_COLLECTION);
    }
    console.warn('[Firestore] Alerta al limpiar novedades:', error?.message || error);
  }
}

/**
 * Realtime listener for Firestore incidents (optional manual usage)
 */
export function subscribeToIncidents(
  onUpdate: (incidents: Incident[]) => void,
  onError?: (err: any) => void
) {
  const colRef = query(collection(db, INCIDENTS_COLLECTION), limit(500));
  return onSnapshot(
    colRef,
    (snapshot) => {
      const incidents: Incident[] = [];
      snapshot.forEach(docSnap => {
        const data = docSnap.data() as Incident;
        incidents.push({
          ...data,
          id: data.id || docSnap.id
        });
      });
      incidents.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
      onUpdate(incidents);
    },
    (err) => {
      if (isQuotaError(err)) {
        markFirestoreQuotaExhausted(err);
        if (onError) onError(err);
        return;
      }
      if (String(err?.message || '').toLowerCase().includes('permission')) {
        try {
          handleFirestoreError(err, OperationType.LIST, INCIDENTS_COLLECTION);
        } catch (wrapped) {
          if (onError) onError(wrapped);
          return;
        }
      }
      console.warn('[Firestore] Error en snapshot realtime:', err);
      if (onError) onError(err);
    }
  );
}

// =========================================================================
// REPOSITORIO DOCUMENTAL CLOUD PERSISTENCE
// =========================================================================

export async function fetchFoldersFromFirestore(): Promise<DocumentFolder[]> {
  if (quotaExhaustedInSession) return [];
  try {
    const snapshot = await getDocs(query(collection(db, 'folders'), limit(200)));
    const folders: DocumentFolder[] = [];
    snapshot.forEach(docSnap => {
      folders.push(docSnap.data() as DocumentFolder);
    });
    return folders;
  } catch (error: any) {
    if (isQuotaError(error)) {
      markFirestoreQuotaExhausted(error);
      return [];
    }
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.LIST, 'folders');
    }
    console.warn('[Firestore] Error al cargar carpetas:', error);
    return [];
  }
}

export async function saveFoldersToFirestore(folders: DocumentFolder[]): Promise<void> {
  if (quotaExhaustedInSession) return;
  try {
    const batch = writeBatch(db);
    for (const folder of folders) {
      const ref = doc(db, 'folders', folder.id);
      batch.set(ref, sanitizeForFirestore(folder), { merge: true });
    }
    await batch.commit();
  } catch (error: any) {
    if (isQuotaError(error)) {
      markFirestoreQuotaExhausted(error);
      return;
    }
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.WRITE, 'folders');
    }
    console.warn('[Firestore] Error al guardar carpetas:', error);
  }
}

export async function fetchDocumentsFromFirestore(): Promise<StoredDocument[]> {
  if (quotaExhaustedInSession) return [];
  try {
    const snapshot = await getDocs(query(collection(db, 'documents'), limit(500)));
    const documents: StoredDocument[] = [];
    snapshot.forEach(docSnap => {
      documents.push(docSnap.data() as StoredDocument);
    });
    return documents;
  } catch (error: any) {
    if (isQuotaError(error)) {
      markFirestoreQuotaExhausted(error);
      return [];
    }
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.LIST, 'documents');
    }
    console.warn('[Firestore] Error al cargar documentos:', error);
    return [];
  }
}

export async function saveDocumentToFirestore(document: StoredDocument): Promise<void> {
  if (quotaExhaustedInSession) return;
  try {
    const ref = doc(db, 'documents', document.id);
    await setDoc(ref, sanitizeForFirestore(document), { merge: true });
  } catch (error: any) {
    if (isQuotaError(error)) {
      markFirestoreQuotaExhausted(error);
      return;
    }
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.WRITE, `documents/${document.id}`);
    }
    console.warn('[Firestore] Error al guardar documento:', error);
  }
}

export async function updateDocumentTitleInFirestore(docId: string, assignedIncidentTitle: string): Promise<void> {
  if (quotaExhaustedInSession) return;
  try {
    const ref = doc(db, 'documents', docId);
    await updateDoc(ref, { assignedIncidentTitle });
  } catch (error: any) {
    if (isQuotaError(error)) {
      markFirestoreQuotaExhausted(error);
      return;
    }
    console.warn('[Firestore] Error al actualizar título en documento:', error);
  }
}

export async function deleteDocumentFromFirestore(docId: string): Promise<void> {
  if (quotaExhaustedInSession) return;
  try {
    await deleteDoc(doc(db, 'documents', docId));
  } catch (error: any) {
    if (isQuotaError(error)) {
      markFirestoreQuotaExhausted(error);
      return;
    }
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.DELETE, `documents/${docId}`);
    }
    console.warn('[Firestore] Error al eliminar documento:', error);
  }
}
