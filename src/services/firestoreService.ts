import { 
  getFirestore, 
  collection, 
  doc, 
  getDocs, 
  setDoc, 
  updateDoc,
  deleteDoc, 
  writeBatch, 
  onSnapshot, 
  query,
  where,
  getDocFromServer
} from 'firebase/firestore';
import { User } from 'firebase/auth';
import { app, auth } from './googleAuth';
import { Incident, DocumentFolder, StoredDocument } from '../types';
import firebaseConfig from '../../firebase-applet-config.json';

// Initialize Firestore on user's dedicated project database
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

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

// Validate connection to Firestore on initialization
export async function validateFirestoreConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    console.log('[Firestore] Conexión activa con base de datos:', firebaseConfig.firestoreDatabaseId);
    return true;
  } catch (error: any) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('[Firestore] Cliente en modo offline. Verifica la configuración de Firebase.');
      return false;
    } else {
      console.info('[Firestore] Conexión validada exitosamente.');
      return true;
    }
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
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.LIST, INCIDENTS_COLLECTION);
    }
    console.warn('[Firestore] Info al cargar novedades desde Firestore:', error);
    return [];
  }
}

/**
 * Save or update single incident into Firestore across all synchronized collections
 * (global collection + user-specific mirror if signed in with Google).
 */
export async function saveIncidentToFirestore(incident: Incident, user?: User | null): Promise<boolean> {
  const path = `${INCIDENTS_COLLECTION}/${incident.id}`;
  try {
    const docRef = doc(db, INCIDENTS_COLLECTION, incident.id);
    const payload: any = {
      ...incident,
      updatedAt: new Date().toISOString()
    };

    if (user) {
      payload.userUid = user.uid;
      payload.userEmail = user.email || '';
      payload.userDisplayName = user.displayName || '';
    }

    await setDoc(docRef, payload, { merge: true });

    // Also mirror to user specific collection if signed in with Google
    const activeUser = user || auth.currentUser;
    if (activeUser?.uid) {
      const userDocRef = doc(db, 'users', activeUser.uid, 'incidents', incident.id);
      await setDoc(userDocRef, {
        ...payload,
        userUid: activeUser.uid,
        userEmail: activeUser.email || '',
        userDisplayName: activeUser.displayName || ''
      }, { merge: true });
    }
    return true;
  } catch (error: any) {
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
    console.warn('[Firestore] Alerta al guardar en Firestore:', error?.message || error);
    return false;
  }
}

/**
 * Sync updated incident title to any linked documents in Firestore 'documents' collection.
 */
export async function syncIncidentTitleAcrossDocsInFirestore(incidentId: string, newTitle: string): Promise<void> {
  try {
    const q = query(collection(db, 'documents'), where('assignedIncidentId', '==', incidentId));
    const snap = await getDocs(q);
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.forEach(docSnap => {
      batch.update(docSnap.ref, { assignedIncidentTitle: newTitle });
    });
    await batch.commit();
  } catch (error: any) {
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.UPDATE, 'documents');
    }
    console.warn('[Firestore] Alerta al sincronizar título en documentos:', error?.message || error);
  }
}

/**
 * Bulk save array of incidents to Firestore in chunks of up to 400 operations per batch.
 */
export async function saveBatchIncidentsToFirestore(incidents: Incident[], user?: User | null): Promise<void> {
  if (!Array.isArray(incidents) || incidents.length === 0) return;

  try {
    const activeUser = user || auth.currentUser;
    const chunkSize = 400;
    for (let i = 0; i < incidents.length; i += chunkSize) {
      const chunk = incidents.slice(i, i + chunkSize);
      const batch = writeBatch(db);

      for (const incident of chunk) {
        const docRef = doc(db, INCIDENTS_COLLECTION, incident.id);
        const payload: any = {
          ...incident,
          updatedAt: new Date().toISOString()
        };

        if (activeUser) {
          payload.userUid = activeUser.uid;
          payload.userEmail = activeUser.email || '';
          payload.userDisplayName = activeUser.displayName || '';
        }

        batch.set(docRef, payload, { merge: true });

        if (activeUser?.uid) {
          const userDocRef = doc(db, 'users', activeUser.uid, 'incidents', incident.id);
          batch.set(userDocRef, payload, { merge: true });
        }
      }

      await batch.commit();
    }
  } catch (error: any) {
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.WRITE, INCIDENTS_COLLECTION);
    }
    console.warn('[Firestore] Alerta al guardar lote en Firestore (se mantiene persistencia local):', error?.message || error);
  }
}

/**
 * Delete single incident from Firestore
 */
export async function deleteIncidentFromFirestore(incidentId: string, user?: User | null): Promise<void> {
  const path = `${INCIDENTS_COLLECTION}/${incidentId}`;
  try {
    await deleteDoc(doc(db, INCIDENTS_COLLECTION, incidentId));
    const activeUser = user || auth.currentUser;
    if (activeUser?.uid) {
      await deleteDoc(doc(db, 'users', activeUser.uid, 'incidents', incidentId));
    }
  } catch (error: any) {
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
    console.warn('[Firestore] Alerta al eliminar novedad en Firestore:', error?.message || error);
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
    
    snapshot.forEach(docSnap => {
      batch.delete(docSnap.ref);
    });

    await batch.commit();
  } catch (error: any) {
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.DELETE, INCIDENTS_COLLECTION);
    }
    console.warn('[Firestore] Alerta al limpiar novedades:', error?.message || error);
  }
}

/**
 * Realtime listener for Firestore incidents
 */
export function subscribeToIncidents(
  onUpdate: (incidents: Incident[]) => void,
  onError?: (err: any) => void
) {
  const colRef = collection(db, INCIDENTS_COLLECTION);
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
  try {
    const snapshot = await getDocs(collection(db, 'folders'));
    const folders: DocumentFolder[] = [];
    snapshot.forEach(docSnap => {
      folders.push(docSnap.data() as DocumentFolder);
    });
    return folders;
  } catch (error: any) {
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.LIST, 'folders');
    }
    console.warn('[Firestore] Error al cargar carpetas:', error);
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
  } catch (error: any) {
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.WRITE, 'folders');
    }
    console.warn('[Firestore] Error al guardar carpetas:', error);
  }
}

export async function fetchDocumentsFromFirestore(): Promise<StoredDocument[]> {
  try {
    const snapshot = await getDocs(collection(db, 'documents'));
    const documents: StoredDocument[] = [];
    snapshot.forEach(docSnap => {
      documents.push(docSnap.data() as StoredDocument);
    });
    return documents;
  } catch (error: any) {
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.LIST, 'documents');
    }
    console.warn('[Firestore] Error al cargar documentos:', error);
    return [];
  }
}

export async function saveDocumentToFirestore(document: StoredDocument): Promise<void> {
  try {
    const ref = doc(db, 'documents', document.id);
    await setDoc(ref, document, { merge: true });
  } catch (error: any) {
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.WRITE, `documents/${document.id}`);
    }
    console.warn('[Firestore] Error al guardar documento:', error);
  }
}

export async function updateDocumentTitleInFirestore(docId: string, assignedIncidentTitle: string): Promise<void> {
  try {
    const ref = doc(db, 'documents', docId);
    await updateDoc(ref, { assignedIncidentTitle });
  } catch (error: any) {
    console.warn('[Firestore] Error al actualizar título en documento:', error);
  }
}

export async function deleteDocumentFromFirestore(docId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'documents', docId));
  } catch (error: any) {
    if (String(error?.message || '').toLowerCase().includes('permission')) {
      handleFirestoreError(error, OperationType.DELETE, `documents/${docId}`);
    }
    console.warn('[Firestore] Error al eliminar documento:', error);
  }
}
