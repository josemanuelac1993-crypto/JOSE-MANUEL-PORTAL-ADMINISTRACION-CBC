import {
  getFirestore,
  initializeFirestore,
  collection,
  doc,
  getDocs,
  setDoc,
  deleteDoc,
  writeBatch,
  onSnapshot,
  getDocFromServer,
  Firestore
} from 'firebase/firestore';
import { User } from 'firebase/auth';
import { app, auth } from './googleAuth';
import { Incident, DocumentFolder, StoredDocument } from '../types';
import firebaseConfig from '../../firebase-applet-config.json';

// Initialize Firestore with auto-detected long polling to avoid gRPC/WebChannel idle Listen stream disconnects in proxy/iframe environments
function createFirestoreClient(): Firestore {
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

export const db = createFirestoreClient();

// Clean collection namespace for 2026 releases
export const INCIDENTS_COLLECTION = 'novedades_tesalia_2026';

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

export function isFirestoreQuotaError(error: unknown): boolean {
  const code = (error as any)?.code || '';
  const msg = error instanceof Error ? error.message : String(error || '');
  return (
    code === 'resource-exhausted' ||
    msg.includes('Quota limit exceeded') ||
    msg.includes('Quota exceeded')
  );
}

function isPermissionDeniedError(error: unknown): boolean {
  const code = (error as any)?.code || '';
  const msg = error instanceof Error ? error.message : String(error || '');
  return code === 'permission-denied' || msg.includes('Missing or insufficient permissions');
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Validate connection to Firestore on initialization
export async function validateFirestoreConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error: any) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return false;
    }
    return true;
  }
}

// =========================================================================
// INCIDENTS CLOUD PERSISTENCE
// =========================================================================

/**
 * Fetch all incidents from Firestore.
 */
export async function fetchIncidentsFromFirestore(): Promise<Incident[]> {
  try {
    const colRef = collection(db, INCIDENTS_COLLECTION);
    const snapshot = await getDocs(colRef);
    const incidentMap = new Map<string, Incident>();

    snapshot.forEach((docSnap) => {
      const data = docSnap.data() as Incident;
      const id = data.id || docSnap.id;
      if (id && !incidentMap.has(id)) {
        incidentMap.set(id, {
          ...data,
          id,
        });
      }
    });

    const incidents = Array.from(incidentMap.values());
    incidents.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    return incidents;
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      handleFirestoreError(error, OperationType.LIST, INCIDENTS_COLLECTION);
    }
    if (!isFirestoreQuotaError(error)) {
      console.info('[Firestore] Usando caché/servidor local para novedades.');
    }
    return [];
  }
}

/**
 * Save single incident into Firestore, associating Google Account metadata if logged in.
 */
export async function saveIncidentToFirestore(incident: Incident, user?: User | null): Promise<void> {
  try {
    const docRef = doc(db, INCIDENTS_COLLECTION, incident.id);
    const payload: any = {
      ...incident,
      updatedAt: new Date().toISOString(),
    };

    if (user) {
      payload.userUid = user.uid;
      payload.userEmail = user.email || '';
      payload.userDisplayName = user.displayName || '';
    }

    await setDoc(docRef, payload, { merge: true });

    if (user?.uid) {
      const userDocRef = doc(db, 'users', user.uid, 'incidents', incident.id);
      await setDoc(userDocRef, payload, { merge: true });
    }
  } catch (error: any) {
    if (isPermissionDeniedError(error)) {
      handleFirestoreError(error, OperationType.WRITE, `${INCIDENTS_COLLECTION}/${incident.id}`);
    }
    if (!isFirestoreQuotaError(error)) {
      console.info('[Firestore] Respaldo local conservado:', error?.message || error);
    }
  }
}

/**
 * Bulk save array of incidents to Firestore in chunks of up to 400 operations per batch.
 */
export async function saveBatchIncidentsToFirestore(incidents: Incident[], user?: User | null): Promise<void> {
  if (!Array.isArray(incidents) || incidents.length === 0) return;

  try {
    const chunkSize = 400;
    for (let i = 0; i < incidents.length; i += chunkSize) {
      const chunk = incidents.slice(i, i + chunkSize);
      const batch = writeBatch(db);

      for (const incident of chunk) {
        if (!incident?.id) continue;
        const docRef = doc(db, INCIDENTS_COLLECTION, incident.id);
        const payload: any = {
          ...incident,
          updatedAt: new Date().toISOString(),
        };

        if (user) {
          payload.userUid = user.uid;
          payload.userEmail = user.email || '';
          payload.userDisplayName = user.displayName || '';
        }

        batch.set(docRef, payload, { merge: true });

        if (user?.uid) {
          const userDocRef = doc(db, 'users', user.uid, 'incidents', incident.id);
          batch.set(userDocRef, payload, { merge: true });
        }
      }

      await batch.commit();
    }
  } catch (error: any) {
    if (isPermissionDeniedError(error)) {
      handleFirestoreError(error, OperationType.WRITE, INCIDENTS_COLLECTION);
    }
    if (!isFirestoreQuotaError(error)) {
      console.info('[Firestore] Respaldo local conservado para lote:', error?.message || error);
    }
  }
}

/**
 * Delete single incident from Firestore
 */
export async function deleteIncidentFromFirestore(incidentId: string, user?: User | null): Promise<void> {
  try {
    await deleteDoc(doc(db, INCIDENTS_COLLECTION, incidentId));
    if (user?.uid) {
      await deleteDoc(doc(db, 'users', user.uid, 'incidents', incidentId));
    }
  } catch (error: any) {
    if (isPermissionDeniedError(error)) {
      handleFirestoreError(error, OperationType.DELETE, `${INCIDENTS_COLLECTION}/${incidentId}`);
    }
    if (!isFirestoreQuotaError(error)) {
      console.info('[Firestore] Novedad eliminada en servidor local.');
    }
  }
}

/**
 * Wipe all incidents from Firestore (admin reset)
 */
export async function clearAllIncidentsInFirestore(): Promise<void> {
  try {
    const colRef = collection(db, INCIDENTS_COLLECTION);
    const snapshot = await getDocs(colRef);
    const batch = writeBatch(db);

    snapshot.forEach((docSnap) => {
      batch.delete(docSnap.ref);
    });

    await batch.commit();
  } catch (error: any) {
    if (isPermissionDeniedError(error)) {
      handleFirestoreError(error, OperationType.DELETE, INCIDENTS_COLLECTION);
    }
  }
}

/**
 * Realtime listener for Firestore incidents (attach only when authenticated)
 */
export function subscribeToIncidents(
  onUpdate: (incidents: Incident[]) => void,
  onError?: (err: any) => void
) {
  const colRef = collection(db, INCIDENTS_COLLECTION);
  return onSnapshot(
    colRef,
    (snapshot) => {
      const incidentMap = new Map<string, Incident>();
      snapshot.forEach((docSnap) => {
        const data = docSnap.data() as Incident;
        const id = data.id || docSnap.id;
        if (id && !incidentMap.has(id)) {
          incidentMap.set(id, {
            ...data,
            id,
          });
        }
      });
      const incidents = Array.from(incidentMap.values());
      incidents.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
      onUpdate(incidents);
    },
    (err) => {
      if (isPermissionDeniedError(err)) {
        handleFirestoreError(err, OperationType.LIST, INCIDENTS_COLLECTION);
      }
      if (!isFirestoreQuotaError(err) && onError) {
        onError(err);
      }
    }
  );
}

// =========================================================================
// REPOSITORIO DOCUMENTAL CLOUD PERSISTENCE
// =========================================================================

export async function fetchFoldersFromFirestore(): Promise<DocumentFolder[]> {
  try {
    const snapshot = await getDocs(collection(db, 'folders'));
    const folders: DocumentFolder[] = [];
    snapshot.forEach((docSnap) => {
      folders.push(docSnap.data() as DocumentFolder);
    });
    return folders;
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      handleFirestoreError(error, OperationType.LIST, 'folders');
    }
    return [];
  }
}

export async function saveFoldersToFirestore(folders: DocumentFolder[]): Promise<void> {
  try {
    const batch = writeBatch(db);
    for (const folder of folders) {
      const ref = doc(db, 'folders', folder.id);
      batch.set(ref, folder, { merge: true });
    }
    await batch.commit();
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      handleFirestoreError(error, OperationType.WRITE, 'folders');
    }
  }
}

export async function fetchDocumentsFromFirestore(): Promise<StoredDocument[]> {
  try {
    const snapshot = await getDocs(collection(db, 'documents'));
    const documents: StoredDocument[] = [];
    snapshot.forEach((docSnap) => {
      documents.push(docSnap.data() as StoredDocument);
    });
    return documents;
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      handleFirestoreError(error, OperationType.LIST, 'documents');
    }
    return [];
  }
}

export async function saveDocumentToFirestore(document: StoredDocument): Promise<void> {
  try {
    const ref = doc(db, 'documents', document.id);
    await setDoc(ref, document, { merge: true });
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      handleFirestoreError(error, OperationType.WRITE, `documents/${document.id}`);
    }
  }
}

export async function deleteDocumentFromFirestore(docId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'documents', docId));
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      handleFirestoreError(error, OperationType.DELETE, `documents/${docId}`);
    }
  }
}
