import React, { useState, useEffect } from 'react';
import * as XLSX from 'xlsx';
import { 
  Incident, 
  Operator, 
  OPERATOR_PROFILES, 
  BRANCHES, 
  MONTHS, 
  MainSection,
  IncidentStatus,
  DocumentFolder,
  StoredDocument
} from './types';
import { Header } from './components/Header';
import { NavigationTabs } from './components/NavigationTabs';
import { KPIDashboardView } from './components/KPIDashboardView';
import { IncidentListView } from './components/IncidentListView';
import { IncidentModal } from './components/IncidentModal';
import { NewIncidentModal } from './components/NewIncidentModal';
import { UnifiedImportModal } from './components/UnifiedImportModal';
import { OperatorSwitchModal } from './components/OperatorSwitchModal';
import { DocumentDriveView } from './components/DocumentDriveView';
import { ClippitOrnament } from './components/ClippitOrnament';
import { ExecutiveReportModal } from './components/ExecutiveReportModal';
import { GoogleWorkspaceModal } from './components/GoogleWorkspaceModal';
import { EcuadorCornerFlag } from './components/EcuadorCornerFlag';
import { User } from 'firebase/auth';
import { auth, initAuth, googleSignIn, logoutGoogle, getStoredToken } from './services/googleAuth';
import { saveIncidentsBackupToDrive } from './services/googleDriveService';
import { 
  validateFirestoreConnection,
  fetchIncidentsFromFirestore,
  fetchMatrixMetaFromFirestore,
  normalizeIncidentForStorage,
  saveIncidentToFirestore,
  updateIncidentFieldsInFirestore,
  saveBatchIncidentsToFirestore,
  deleteIncidentFromFirestore,
  fetchFoldersFromFirestore,
  fetchDocumentsFromFirestore,
  syncIncidentTitleAcrossDocsInFirestore,
  FIRESTORE_UPGRADE_URL,
  isFirestoreQuotaExhausted
} from './services/firestoreService';
import { 
  Loader2, 
  AlertCircle, 
  CheckCircle,
  Sparkles,
  PlusCircle,
  FileText
} from 'lucide-react';

export default function App() {
  // Clean legacy obsolete cache keys only
  useEffect(() => {
    try {
      localStorage.removeItem('liderman_incidents_cache');
      localStorage.removeItem('liderman_incidents_clean_v3');
    } catch {}
  }, []);

  // Initialize clean incidents array (0 records)
  const [incidents, setIncidents] = useState<Incident[]>(() => []);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [quotaWarning, setQuotaWarning] = useState(false);

  // Active User / Operator
  const [currentOperator, setCurrentOperator] = useState<Operator>(OPERATOR_PROFILES[0]); // José Manuel Arguello Coloma

  // Top Module Switcher: Novedades & Matriz vs Repositorio Digital Tipo Drive
  const [activeModule, setActiveModule] = useState<'NOVEDADES' | 'DRIVE'>('NOVEDADES');

  // Navigation & Filter States for Novedades
  const [activeMainSection, setActiveMainSection] = useState<MainSection>(() => {
    return (localStorage.getItem('liderman_active_section') as MainSection) || 'SEGURIDAD_FISICA';
  });
  const [activeViewMode, setActiveViewMode] = useState<'MATRIZ' | 'LISTADO'>(() => {
    return (localStorage.getItem('liderman_active_view') as 'MATRIZ' | 'LISTADO') || 'MATRIZ';
  });
  const [selectedBranch, setSelectedBranch] = useState<string>(() => {
    return localStorage.getItem('liderman_selected_branch') || 'TODAS';
  });
  const [selectedMonth, setSelectedMonth] = useState<string>(() => {
    return localStorage.getItem('liderman_selected_month') || 'TODOS';
  });

  // Sync filters & view mode to localStorage
  useEffect(() => {
    localStorage.setItem('liderman_selected_branch', selectedBranch);
  }, [selectedBranch]);

  useEffect(() => {
    localStorage.setItem('liderman_selected_month', selectedMonth);
  }, [selectedMonth]);

  useEffect(() => {
    localStorage.setItem('liderman_active_section', activeMainSection);
  }, [activeMainSection]);

  useEffect(() => {
    localStorage.setItem('liderman_active_view', activeViewMode);
  }, [activeViewMode]);

  // Sync incidents to localStorage whenever updated (without wiping on 0)
  useEffect(() => {
    if (incidents.length > 0) {
      try {
        localStorage.setItem('liderman_incidents_cache_v2', JSON.stringify(incidents));
      } catch { }
    }
  }, [incidents]);

  // Drive Repository Data
  const [folders, setFolders] = useState<DocumentFolder[]>([]);
  const [documents, setDocuments] = useState<StoredDocument[]>([]);

  // Modals & Integrations
  const [selectedIncident, setSelectedIncident] = useState<Incident | null>(null);
  const [showNewIncidentModal, setShowNewIncidentModal] = useState(false);
  const [showUnifiedUploadModal, setShowUnifiedUploadModal] = useState(false);
  const [driveImportFile, setDriveImportFile] = useState<{ buffer: ArrayBuffer; fileName: string } | null>(null);
  const [showOperatorModal, setShowOperatorModal] = useState(false);
  const [showExecutiveReportModal, setShowExecutiveReportModal] = useState(false);
  const [showGoogleWorkspaceModal, setShowGoogleWorkspaceModal] = useState(false);

  // Keep open IncidentModal synchronized whenever incidents list updates (Firestore snapshot / AI Chat / edits)
  useEffect(() => {
    setSelectedIncident(prev => {
      if (!prev) return null;
      const latest = incidents.find(i => i.id === prev.id);
      return latest || prev;
    });
  }, [incidents]);

  // Google Workspace Auth State - hydrated immediately to prevent loss on page refresh
  const [googleUser, setGoogleUser] = useState<User | null>(() => auth.currentUser);
  const [googleAccessToken, setGoogleAccessToken] = useState<string | null>(() => getStoredToken());

  // Validate Firestore connection on boot
  useEffect(() => {
    validateFirestoreConnection().catch(console.warn);
  }, []);

  // Fetch initial incidents from Google Cloud Firestore & Backend
  const fetchIncidents = async () => {
    try {
      setLoading(true);
      setErrorMessage(null);

      // 1. Fetch from Firestore (Shared Cross-Machine Cloud Persistence)
      let cloudIncidents: Incident[] = [];
      let matrixMeta: { updatedAt?: string; count?: number; mode?: string } | null = null;
      try {
        [cloudIncidents, matrixMeta] = await Promise.all([
          fetchIncidentsFromFirestore(),
          fetchMatrixMetaFromFirestore(),
        ]);
      } catch (fsErr) {
        console.warn('[Firestore] Error al cargar desde Firestore:', fsErr);
      }

      // 2. Fetch from Backend
      let serverIncidents: Incident[] = [];
      try {
        const res = await fetch('/api/incidents');
        if (res.ok) {
          const data = await res.json();
          if (data.success && Array.isArray(data.incidents)) {
            serverIncidents = data.incidents;
          }
        }
      } catch (srvErr) {
        console.warn('[Backend] Error al cargar desde API:', srvErr);
      }

      const getLatestUpdateMs = (list: Incident[]): number => {
        let maxMs = 0;
        for (const inc of list) {
          const t = Date.parse(inc.updatedAt || inc.timestamp || '');
          if (!isNaN(t) && t > maxMs) maxMs = t;
        }
        return maxMs;
      };

      const cloudMaxMs = Math.max(
        getLatestUpdateMs(cloudIncidents),
        matrixMeta?.updatedAt ? Date.parse(matrixMeta.updatedAt) || 0 : 0
      );
      const serverMaxMs = getLatestUpdateMs(serverIncidents);

      let masterList: Incident[] = [];
      if (cloudIncidents.length === 0 && matrixMeta?.mode === 'CLEAR') {
        masterList = [];
      } else if (cloudIncidents.length > 0 && serverIncidents.length > 0) {
        // Prefer Firestore when it was explicitly replaced, is newer, or matches/exceeds size
        const preferCloud =
          matrixMeta?.mode === 'REPLACE' ||
          cloudMaxMs >= serverMaxMs ||
          cloudIncidents.length >= serverIncidents.length;
        masterList = preferCloud ? cloudIncidents : serverIncidents;
      } else if (cloudIncidents.length > 0) {
        masterList = cloudIncidents;
      } else if (serverIncidents.length > 0) {
        masterList = serverIncidents;
      } else {
        try {
          const cached = localStorage.getItem('liderman_incidents_cache_v2');
          if (cached) {
            const parsed = JSON.parse(cached);
            if (Array.isArray(parsed) && parsed.length > 0) {
              masterList = parsed;
            }
          }
        } catch {}
      }

      if (isFirestoreQuotaExhausted()) {
        setQuotaWarning(true);
      }

      setIncidents(masterList);
      try {
        localStorage.setItem('liderman_incidents_cache_v2', JSON.stringify(masterList));
      } catch {}
    } catch (err: any) {
      console.error('Error fetching incidents:', err);
      setErrorMessage('No se pudieron sincronizar los datos de la nube. Verifique su conexión.');
    } finally {
      setLoading(false);
    }
  };

  // Initialize Firebase Auth listener once on mount without repetitive toasts
  useEffect(() => {
    const unsubscribe = initAuth(
      async (user, token) => {
        setGoogleUser(user);
        setGoogleAccessToken(token);
      },
      () => {
        setGoogleUser(null);
        setGoogleAccessToken(null);
      }
    );
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, []);

  // Fetch repository folders and documents
  const fetchDocuments = async () => {
    try {
      // 1. Fetch from Firestore
      const cloudFolders = await fetchFoldersFromFirestore();
      const cloudDocs = await fetchDocumentsFromFirestore();

      if (cloudFolders.length > 0) setFolders(cloudFolders);
      if (cloudDocs.length > 0) setDocuments(cloudDocs);

      // 2. Fetch from backend as fallback
      const res = await fetch('/api/documents');
      const data = await res.json();
      if (data.success) {
        if (cloudFolders.length === 0 && data.folders?.length > 0) {
          setFolders(data.folders);
        }
        if (cloudDocs.length === 0 && data.documents?.length > 0) {
          setDocuments(data.documents);
        }
      }
    } catch (err) {
      console.error('Error fetching documents:', err);
    }
  };

  useEffect(() => {
    fetchIncidents();
    fetchDocuments();
  }, []);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 4000);
  };

  // Delete incident from server, Firestore, and local state
  const handleDeleteIncident = async (id: string) => {
    try {
      const res = await fetch(`/api/incidents/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (data.success) {
        if (data.quotaExceeded) {
          setQuotaWarning(true);
        } else if (!data.cloudSynced) {
          const fsDel = await deleteIncidentFromFirestore(id);
          if (fsDel.quotaExceeded) setQuotaWarning(true);
        }

        setIncidents(prev => {
          const updated = prev.filter(i => i.id !== id);
          try {
            localStorage.setItem('liderman_incidents_cache_v2', JSON.stringify(updated));
          } catch { }
          return updated;
        });
        if (selectedIncident?.id === id) {
          setSelectedIncident(null);
        }
        showToast(
          data.quotaExceeded
            ? `✓ Registro #${id} eliminado localmente (cuota nube agotada por hoy).`
            : `✓ Registro #${id} eliminado correctamente.`
        );
      } else {
        alert(data.error || 'No se pudo eliminar el registro.');
      }
    } catch (err) {
      console.error('Error deleting incident:', err);
      alert('Error de conexión al eliminar el registro.');
    }
  };

  // Create manual incident from operator
  const handleCreateIncident = async (newIncidentData: Partial<Incident>) => {
    try {
      const res = await fetch('/api/incidents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newIncidentData)
      });
      const data = await res.json();
      if (data.success && data.incident) {
        const fullIncident = data.incident;
        let quotaHit = Boolean(data.quotaExceeded);

        if (!data.cloudSynced && !quotaHit) {
          const fsRes = await saveIncidentToFirestore(fullIncident, googleUser);
          if (fsRes.quotaExceeded) quotaHit = true;
        }
        if (quotaHit) setQuotaWarning(true);

        setIncidents(prev => {
          const updated = [fullIncident, ...prev];
          try {
            localStorage.setItem('liderman_incidents_cache_v2', JSON.stringify(updated));
          } catch { }
          return updated;
        });
        setShowNewIncidentModal(false);
        showToast(
          quotaHit
            ? `✓ Novedad ${fullIncident.id} guardada en consola (cuota diaria de Firestore agotada).`
            : `✓ Novedad ${fullIncident.id} registrada y respaldada en la nube.`
        );
        setSelectedIncident(fullIncident);
      } else {
        alert(data.error || 'Error al guardar la novedad');
      }
    } catch (err: any) {
      console.error('Error saving incident:', err);
      alert('Error de conexión al registrar la novedad.');
    }
  };

  // Unified incident updater (title/name, status, followUps, details) synced across layers without double-writing images
  const handleUpdateIncident = async (id: string, updates: Partial<Incident>) => {
    const target = incidents.find(i => i.id === id) || (selectedIncident?.id === id ? selectedIncident : undefined);
    if (!target) return;

    const updatedIncident: Incident = {
      ...target,
      ...updates,
      updatedAt: new Date().toISOString()
    };

    // 1. Update local React state & localStorage immediately
    setIncidents(prev => {
      const list = prev.map(item => (item.id === id ? updatedIncident : item));
      try {
        localStorage.setItem('liderman_incidents_cache_v2', JSON.stringify(list));
      } catch { }
      return list;
    });
    setSelectedIncident(updatedIncident);

    if (typeof updates.title === 'string' && updates.title.trim()) {
      setDocuments(prev =>
        prev.map(d => (d.assignedIncidentId === id ? { ...d, assignedIncidentTitle: updates.title } : d))
      );
    }

    // 2. Persist on backend (handles local disk JSON + partial Firestore update)
    let finalItem = updatedIncident;
    let backendCloudSynced = false;
    let quotaHit = false;
    try {
      const res = await fetch(`/api/incidents/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...updates,
          fullIncident: updatedIncident
        })
      });
      const data = await res.json();
      if (data.success && data.incident) {
        finalItem = data.incident;
        backendCloudSynced = Boolean(data.cloudSynced);
        quotaHit = Boolean(data.quotaExceeded);
        setIncidents(prev => {
          const list = prev.map(item => (item.id === id ? finalItem : item));
          try {
            localStorage.setItem('liderman_incidents_cache_v2', JSON.stringify(list));
          } catch { }
          return list;
        });
        setSelectedIncident(finalItem);
      }
    } catch (err) {
      console.error('Error updating incident on server:', err);
    }

    // 3. Only write from client Firestore if backend did NOT already sync it (avoids 2x writes)
    if (!backendCloudSynced && !quotaHit) {
      const fsRes = await updateIncidentFieldsInFirestore(id, updates);
      if (fsRes.quotaExceeded) quotaHit = true;
      if (typeof updates.title === 'string' && updates.title.trim() && !quotaHit) {
        await syncIncidentTitleAcrossDocsInFirestore(id, finalItem.title);
      }
    }
    if (quotaHit) setQuotaWarning(true);

    if (typeof updates.title === 'string' && updates.title.trim()) {
      showToast(quotaHit ? '✓ Nombre actualizado localmente (cuota nube agotada).' : '✓ Nombre actualizado y sincronizado.');
    } else if (updates.status) {
      showToast(`✓ Estado actualizado a "${updates.status.replace('_', ' ')}".`);
    } else {
      showToast('✓ Novedad actualizada correctamente.');
    }
  };

  // Update incident status or add follow-up note
  const handleUpdateIncidentStatus = async (id: string, newStatus: IncidentStatus, followUpNoteText?: string) => {
    const target = incidents.find(i => i.id === id) || (selectedIncident?.id === id ? selectedIncident : undefined);
    if (!target) return;

    const followUps = [...(target.followUps || [])];
    if (followUpNoteText) {
      followUps.push({
        id: `flw-${Date.now()}`,
        date: new Date().toISOString(),
        author: currentOperator.name,
        note: followUpNoteText,
        statusChange: newStatus
      });
    }

    await handleUpdateIncident(id, { status: newStatus, followUps });
  };

  // Add evidence image to incident
  const handleAddEvidenceImage = async (id: string, imageUrl: string) => {
    try {
      const res = await fetch(`/api/incidents/${encodeURIComponent(id)}/evidence`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageUrl })
      });
      const data = await res.json();
      if (data.success && data.incident) {
        let quotaHit = Boolean(data.quotaExceeded);
        if (!data.cloudSynced && !quotaHit) {
          const fsRes = await updateIncidentFieldsInFirestore(id, {
            evidenceImages: data.incident.evidenceImages
          });
          if (fsRes.quotaExceeded) quotaHit = true;
        }
        if (quotaHit) setQuotaWarning(true);

        setIncidents(prev => {
          const list = prev.map(item => item.id === id ? data.incident : item);
          try {
            localStorage.setItem('liderman_incidents_cache_v2', JSON.stringify(list));
          } catch { }
          return list;
        });
        setSelectedIncident(data.incident);
        showToast(
          quotaHit
            ? '✓ Foto guardada localmente (cuota nube agotada por hoy).'
            : '✓ Captura de foto adjuntada y respaldada en la nube.'
        );
      }
    } catch (err) {
      console.error('Error attaching image:', err);
    }
  };

  // Import batch incidents from Unified IA + Batch Importer (safe across any machine & Vercel 4.5MB limit, zero double writes)
  const handleImportBatch = async (items: any[], keepExisting: boolean) => {
    try {
      const nowIso = new Date().toISOString();
      const usedIds = new Set<string>(keepExisting ? incidents.map((i) => i.id) : []);
      let nextNum = keepExisting ? incidents.length + 1 : 1;
      for (const existing of keepExisting ? incidents : []) {
        const match = typeof existing?.id === 'string' && existing.id.match(/^NOV-\d{4}-(\d+)$/);
        if (match) {
          const n = parseInt(match[1], 10);
          if (!isNaN(n) && n >= nextNum) nextNum = n + 1;
        }
      }

      const preparedItems: Incident[] = items.map((raw, idx) => {
        let assignedId = typeof raw?.id === 'string' && raw.id.trim() ? raw.id.trim() : '';
        if (!assignedId || (keepExisting && usedIds.has(assignedId))) {
          while (usedIds.has(`NOV-2026-${String(nextNum).padStart(3, '0')}`)) {
            nextNum++;
          }
          assignedId = `NOV-2026-${String(nextNum).padStart(3, '0')}`;
          nextNum++;
        }
        usedIds.add(assignedId);
        return normalizeIncidentForStorage({ ...raw, id: assignedId, updatedAt: nowIso }, idx + 1);
      });

      // Send to backend in byte-safe chunks (< 1.8 MB per HTTP call so Vercel never returns 413)
      const MAX_HTTP_BYTES = 1_800_000;
      const MAX_HTTP_ITEMS = 35;
      const chunks: Incident[][] = [];
      let currentChunk: Incident[] = [];
      let currentBytes = 0;

      for (const item of preparedItems) {
        const estBytes = JSON.stringify(item).length;
        if (
          currentChunk.length >= MAX_HTTP_ITEMS ||
          (currentChunk.length > 0 && currentBytes + estBytes > MAX_HTTP_BYTES)
        ) {
          chunks.push(currentChunk);
          currentChunk = [];
          currentBytes = 0;
        }
        currentChunk.push(item);
        currentBytes += estBytes;
      }
      if (currentChunk.length > 0) chunks.push(currentChunk);

      let backendSynced = true;
      let backendCloudSynced = chunks.length > 0;
      let backendQuotaExceeded = false;
      let savedFromServer: Incident[] = [];
      let serverLatestList: Incident[] | null = null;

      for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
        const chunkKeepExisting = cIdx === 0 ? keepExisting : true;
        try {
          const res = await fetch('/api/incidents/batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ items: chunks[cIdx], keepExisting: chunkKeepExisting }),
          });
          if (!res.ok) {
            backendSynced = false;
            backendCloudSynced = false;
            continue;
          }
          const data = await res.json();
          if (data.success) {
            if (!data.cloudSynced) backendCloudSynced = false;
            if (data.quotaExceeded) backendQuotaExceeded = true;
            if (Array.isArray(data.savedItems)) {
              savedFromServer.push(...data.savedItems);
            }
            if (Array.isArray(data.incidents)) {
              serverLatestList = data.incidents;
            }
          } else {
            backendSynced = false;
            backendCloudSynced = false;
          }
        } catch (chunkErr) {
          console.warn('[Backend] Chunk batch warning:', chunkErr);
          backendSynced = false;
          backendCloudSynced = false;
        }
      }

      const itemsToPersistCloud = savedFromServer.length === preparedItems.length ? savedFromServer : preparedItems;

      // Only write from browser if backend did not already complete Firestore persistence
      let cloudSuccess = backendCloudSynced;
      let quotaExceeded = backendQuotaExceeded;
      let cloudErrorDetail: string | undefined;

      if (!backendCloudSynced && !backendQuotaExceeded) {
        const cloudResult = await saveBatchIncidentsToFirestore(itemsToPersistCloud, googleUser, {
          replaceAll: !keepExisting,
        });
        cloudSuccess = cloudResult.success;
        quotaExceeded = Boolean(cloudResult.quotaExceeded);
        cloudErrorDetail = cloudResult.error;
      }

      if (quotaExceeded) setQuotaWarning(true);

      // Deduplicate final UI list
      const dedupMap = new Map<string, Incident>();
      const rawUpdatedList: Incident[] =
        serverLatestList && serverLatestList.length > 0
          ? serverLatestList
          : keepExisting
            ? [...itemsToPersistCloud, ...incidents]
            : itemsToPersistCloud;

      for (const inc of rawUpdatedList) {
        if (inc?.id && !dedupMap.has(inc.id)) {
          dedupMap.set(inc.id, inc);
        }
      }
      const updatedList = Array.from(dedupMap.values());

      setIncidents(updatedList);
      try {
        localStorage.setItem('liderman_incidents_cache_v2', JSON.stringify(updatedList));
      } catch {}

      if (cloudSuccess) {
        showToast(
          `✓ ${itemsToPersistCloud.length} novedades guardadas en la nube (${keepExisting ? 'Historial conservado' : 'Matriz reemplazada'}).`
        );
      } else if (quotaExceeded) {
        showToast(`✓ ${itemsToPersistCloud.length} novedades cargadas localmente (cuota diaria de Firestore agotada).`);
      } else {
        const detail = cloudErrorDetail || (backendSynced ? 'Error parcial en Firestore' : 'Sin respuesta del servidor');
        alert(
          `Las novedades se cargaron en esta pantalla, pero hubo un problema al sincronizar con la nube (${detail}).`
        );
      }
    } catch (err: any) {
      console.error('Error importing batch:', err);
      alert('Error de conexión al procesar el lote: ' + (err?.message || 'Error desconocido'));
    }
  };

  // Restore incidents from Google Drive or local snapshot without duplicate cloud writes
  const handleRestoreIncidents = async (restored: Incident[]) => {
    try {
      const normalized = restored.map((inc, idx) => normalizeIncidentForStorage(inc, idx + 1));

      let cloudSuccess = false;
      let quotaExceeded = false;
      let cloudError: string | undefined;

      try {
        const res = await fetch('/api/incidents/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ incidents: normalized }),
        });
        if (res.ok) {
          const data = await res.json();
          cloudSuccess = Boolean(data.cloudSynced);
          quotaExceeded = Boolean(data.quotaExceeded);
          cloudError = data.cloudError;
        }
      } catch {}

      if (!cloudSuccess && !quotaExceeded) {
        const cloudResult = await saveBatchIncidentsToFirestore(normalized, googleUser, { replaceAll: true });
        cloudSuccess = cloudResult.success;
        quotaExceeded = Boolean(cloudResult.quotaExceeded);
        cloudError = cloudResult.error;
      }

      if (quotaExceeded) setQuotaWarning(true);

      setIncidents(normalized);
      try {
        localStorage.setItem('liderman_incidents_cache_v2', JSON.stringify(normalized));
      } catch {}

      if (cloudSuccess) {
        showToast(`✓ Se restauraron ${normalized.length} novedades en la nube.`);
      } else if (quotaExceeded) {
        showToast(`✓ Se restauraron ${normalized.length} novedades localmente (cuota diaria de Firestore agotada).`);
      } else {
        alert(`Respaldo aplicado localmente, pero falló la sincronización en la nube: ${cloudError || 'Error'}`);
      }
    } catch (err) {
      console.error('Error restoring incidents:', err);
    }
  };

  // Automatic backup to Google Drive if connected
  const handleBackupToDrive = async () => {
    if (!googleAccessToken) return;
    try {
      await saveIncidentsBackupToDrive(
        googleAccessToken,
        incidents,
        'Respaldo de seguridad previo a actualización batch de novedades'
      );
      showToast('✓ Respaldo de seguridad creado en tu Google Drive');
    } catch (err) {
      console.error('Error backing up to drive:', err);
    }
  };

  // Export current filtered dataset to Excel (.xlsx)
  const handleExportExcel = () => {
    if (incidents.length === 0) {
      alert('No hay novedades registradas para exportar en este momento.');
      return;
    }

    const exportRows = incidents.map(inc => ({
      'ID Novedad': inc.id,
      'Código Interno': inc.code,
      'Sección Principal': inc.mainSection === 'SEGURIDAD_FISICA' ? 'Seguridad Física' : 'SSOMA',
      'Subsección': inc.subSection,
      'Tipo Clasificación': inc.classificationType,
      'Ítem de Matriz': inc.item,
      'Sucursal': inc.branch,
      'Ubicación Específica': inc.specificLocation,
      'Título': inc.title,
      'Descripción Detallada': inc.description,
      'Acciones Tomadas': inc.actionsTaken,
      'Severidad': inc.severity,
      'Estado': inc.status,
      'Fecha': new Date(inc.timestamp).toLocaleDateString('es-EC'),
      'Mes': inc.month,
      'Año': inc.year,
      'Operador Responsable': inc.operator?.name,
      'Código Operador': inc.operator?.code,
      'Turno Operador': inc.operator?.shift,
      'Reportado a Legio': inc.reportedToLegio ? 'SÍ' : 'NO',
      'Ticket Legio': inc.legioTicketNumber || '',
      'Caso Resuelto CCTV': inc.cctvCaseResolved ? 'SÍ' : 'NO',
      'Origen Información': inc.sourceDocument?.name || 'Consola Liderman'
    }));

    const worksheet = XLSX.utils.json_to_sheet(exportRows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Novedades_Tesalia_CBC');
    XLSX.writeFile(workbook, `Matriz_Novedades_Tesalia_CBC_${selectedMonth}_2026.xlsx`);
    showToast('✓ Archivo Excel descargado exitosamente');
  };

  // Counts for main tabs
  const securityCount = incidents.filter(i => i.mainSection === 'SEGURIDAD_FISICA').length;
  const ssomaCount = incidents.filter(i => i.mainSection === 'SSOMA').length;

  return (
    <div className="min-h-screen bg-transparent text-slate-900 flex flex-col font-sans relative selection:bg-sky-500 selection:text-white">
      
      {/* Detalle patriótico: Bandera de Ecuador en la esquina diagonal */}
      <EcuadorCornerFlag />
      
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-24 right-5 z-50 bg-slate-900 border border-emerald-500 text-white px-4 py-3 rounded-xl shadow-2xl flex items-center gap-3 animate-in slide-in-from-bottom-5">
          <CheckCircle className="w-5 h-5 text-emerald-400 shrink-0" />
          <span className="text-xs font-bold">{toastMessage}</span>
        </div>
      )}

      {/* Header */}
      <Header
        currentOperator={currentOperator}
        googleUser={googleUser}
        onOpenOperatorModal={() => setShowOperatorModal(true)}
        onOpenNewIncident={() => setShowNewIncidentModal(true)}
        onOpenUnifiedUpload={() => {
          setDriveImportFile(null);
          setShowUnifiedUploadModal(true);
        }}
        onOpenGoogleWorkspace={() => setShowGoogleWorkspaceModal(true)}
        isGoogleConnected={Boolean(googleUser && googleAccessToken)}
        onExportData={handleExportExcel}
        onOpenExecutiveReport={() => setShowExecutiveReportModal(true)}
        selectedBranch={selectedBranch}
        onChangeBranch={setSelectedBranch}
        branches={BRANCHES}
        selectedMonth={selectedMonth}
        onChangeMonth={setSelectedMonth}
        months={MONTHS}
      />

      {/* Main Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        
        {/* Clean Quota Warning Banner (only shown if Firestore daily write limit is exceeded) */}
        {quotaWarning && (
          <div className="bg-amber-50 border border-amber-300 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-950">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold">Cuota diaria gratuita de Firestore alcanzada:</span>{' '}
                los cambios se mantienen guardados localmente. La sincronización en la nube se reanudará automáticamente tras el reinicio diario de cuota o al{' '}
                <a
                  href={FIRESTORE_UPGRADE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline font-bold text-amber-900 hover:text-amber-700"
                >
                  actualizar el plan en Firebase Console
                </a>.
              </div>
            </div>
            <button
              onClick={() => setQuotaWarning(false)}
              className="text-amber-800 hover:text-amber-950 font-bold text-[11px] shrink-0 self-end sm:self-center"
            >
              Ocultar
            </button>
          </div>
        )}

        {/* Navigation Tabs (Matriz vs Repositorio Drive, and Seguridad Física vs SSOMA) */}
        <NavigationTabs
          activeModule={activeModule}
          onChangeActiveModule={setActiveModule}
          activeMainSection={activeMainSection}
          onChangeMainSection={setActiveMainSection}
          activeViewMode={activeViewMode}
          onChangeViewMode={setActiveViewMode}
          totalSecurityCount={securityCount}
          totalSSOMACount={ssomaCount}
          totalDocsCount={documents.length}
        />

        {/* MODULE 1: NOVEDADES & MATRIZ OPERATIVA */}
        {activeModule === 'NOVEDADES' && (
          <>
            {/* Clean Ready Banner if database is empty */}
            {incidents.length === 0 && !loading && (
              <div className="bg-gradient-to-r from-slate-50 via-teal-50/40 to-slate-50 border border-teal-200/80 rounded-2xl p-6 sm:p-8 flex flex-col md:flex-row items-center justify-between gap-6 shadow-xs animate-in fade-in duration-300">
                <div className="space-y-2 text-center md:text-left">
                  <div className="inline-flex items-center gap-2 bg-teal-100/80 text-teal-800 px-3 py-1 rounded-full text-xs font-bold border border-teal-200">
                    <Sparkles className="w-3.5 h-3.5 text-teal-700" />
                    Base de datos limpia y lista
                  </div>
                  <h2 className="text-xl sm:text-2xl font-black text-slate-900">
                    Plataforma lista para nuevos reportes de Tesalia CBC
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-600 max-w-2xl leading-relaxed">
                    Los reportes anteriores se han limpiado. Puedes subir tu nuevo archivo en <strong>Excel (.xlsx) con fotos en celdas</strong>, <strong>Word (.docx)</strong> o <strong>PDF</strong> para extraer evidencias y clasificar automáticamente con IA.
                  </p>
                </div>

                <div className="flex items-center gap-3 shrink-0 flex-wrap justify-center">
                  <button
                    onClick={() => {
                      setDriveImportFile(null);
                      setShowUnifiedUploadModal(true);
                    }}
                    className="bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-700 hover:to-emerald-700 text-white px-5 py-3 rounded-xl text-xs font-bold shadow-md hover:scale-[1.02] transition-all flex items-center gap-2"
                  >
                    <Sparkles className="w-4 h-4 text-teal-100" />
                    <span>Carga IA / Batch</span>
                  </button>
                  <button
                    onClick={() => setShowNewIncidentModal(true)}
                    className="bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 px-4 py-3 rounded-xl text-xs font-bold transition-all flex items-center gap-2"
                  >
                    <PlusCircle className="w-4 h-4 text-red-600" />
                    <span>Registrar Novedad Manual</span>
                  </button>
                </div>
              </div>
            )}

            {/* Loading State */}
            {loading ? (
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-16 text-center space-y-4 shadow-xs">
                <Loader2 className="w-10 h-10 text-red-600 animate-spin mx-auto" />
                <div className="text-sm font-bold text-slate-800">
                  Cargando matriz de indicadores y novedades operativas...
                </div>
                <p className="text-xs text-slate-500">
                  Conectando con la base de datos de gestión Liderman - Tesalia CBC
                </p>
              </div>
            ) : errorMessage ? (
              <div className="bg-rose-50 border border-rose-200 rounded-2xl p-6 text-center text-rose-800 space-y-3">
                <AlertCircle className="w-8 h-8 text-rose-600 mx-auto" />
                <h3 className="font-bold text-base">{errorMessage}</h3>
                <button
                  onClick={fetchIncidents}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-bold"
                >
                  Reintentar
                </button>
              </div>
            ) : (
              <>
                {/* View Mode 1: Matriz de Indicadores y Gráficos */}
                {activeViewMode === 'MATRIZ' && (
                  <KPIDashboardView
                    incidents={incidents}
                    selectedBranch={selectedBranch}
                    selectedMonth={selectedMonth}
                    activeMainSection={activeMainSection}
                    onSelectIncident={(inc) => setSelectedIncident(inc)}
                    onChangeMainSection={setActiveMainSection}
                  />
                )}

                {/* View Mode 2: Listado de Novedades Reportadas (Floating Modal upon click) */}
                {activeViewMode === 'LISTADO' && (
                  <IncidentListView
                    incidents={incidents}
                    activeMainSection={activeMainSection}
                    selectedBranch={selectedBranch}
                    selectedMonth={selectedMonth}
                    onSelectIncident={(inc) => setSelectedIncident(inc)}
                    onChangeMainSection={setActiveMainSection}
                    onDeleteIncident={handleDeleteIncident}
                  />
                )}
              </>
            )}
          </>
        )}

        {/* MODULE 2: REPOSITORIO DOCUMENTAL TIPO DRIVE */}
        {activeModule === 'DRIVE' && (
          <DocumentDriveView
            folders={folders}
            documents={documents}
            currentOperator={currentOperator}
            selectedBranch={selectedBranch}
            onRefresh={fetchDocuments}
            showToast={showToast}
            onIncidentCreated={(newIncident, updatedDoc) => {
              setIncidents(prev => [newIncident, ...prev]);
              setDocuments(prev => prev.map(d => d.id === updatedDoc.id ? updatedDoc : d));
              // Immediately switch to the novelty's section and branch
              setActiveModule('NOVEDADES');
              setActiveMainSection(newIncident.mainSection);
              setSelectedBranch('TODAS');
              if (newIncident.month) setSelectedMonth(newIncident.month);
              setSelectedIncident(newIncident);
              showToast(`✓ Novedad creada y vinculada a ${newIncident.mainSection === 'SEGURIDAD_FISICA' ? 'Seguridad Física' : 'SSOMA'} (${newIncident.item})`);
            }}
          />
        )}

      </main>

      {/* Simplified, Clean Floating Modal for Novedades with "¿QUÉ PASÓ?", Name Editing & Foto / Captura */}
      <IncidentModal
        incident={selectedIncident}
        onClose={() => setSelectedIncident(null)}
        onUpdateStatus={handleUpdateIncidentStatus}
        onUpdateIncident={handleUpdateIncident}
        onAddEvidenceImage={handleAddEvidenceImage}
        onDeleteIncident={handleDeleteIncident}
      />

      {/* Manual Registration Modal for Console Operators */}
      {showNewIncidentModal && (
        <NewIncidentModal
          currentOperator={currentOperator}
          onClose={() => setShowNewIncidentModal(false)}
          onSubmit={handleCreateIncident}
        />
      )}

      {/* Unified IA + Batch Upload Modal (Excel with Cell Photos + Word + PDF + Photos with Gemini) */}
      {showUnifiedUploadModal && (
        <UnifiedImportModal
          onClose={() => {
            setShowUnifiedUploadModal(false);
            setDriveImportFile(null);
          }}
          onImportBatch={handleImportBatch}
          onBackupToDrive={handleBackupToDrive}
          hasDriveAccess={Boolean(googleUser && googleAccessToken)}
          initialDriveFile={driveImportFile}
        />
      )}

      {/* Console Operator Profile Switcher */}
      {showOperatorModal && (
        <OperatorSwitchModal
          currentOperator={currentOperator}
          onSelectOperator={(op) => {
            setCurrentOperator(op);
            showToast(`Operador activo: ${op.name} (${op.shift})`);
          }}
          onClose={() => setShowOperatorModal(false)}
        />
      )}

      {/* Clean Executive Report for Word */}
      <ExecutiveReportModal
        isOpen={showExecutiveReportModal}
        onClose={() => setShowExecutiveReportModal(false)}
        incidents={incidents}
        selectedBranch={selectedBranch}
        selectedMonth={selectedMonth}
        activeMainSection={activeMainSection}
      />

      {/* Google Workspace (Drive & Sheets) Modal */}
      {showGoogleWorkspaceModal && (
        <GoogleWorkspaceModal
          onClose={() => setShowGoogleWorkspaceModal(false)}
          incidents={incidents}
          currentUser={googleUser}
          currentAccessToken={googleAccessToken}
          onAuthSuccess={(u, token) => {
            setGoogleUser(u);
            setGoogleAccessToken(token);
          }}
          onAuthLogout={() => {
            setGoogleUser(null);
            setGoogleAccessToken(null);
          }}
          onRestoreIncidents={handleRestoreIncidents}
          onLoadExcelFromDrive={(buffer, fileName) => {
            setDriveImportFile({ buffer, fileName });
            setShowUnifiedUploadModal(true);
          }}
        />
      )}

      {/* Visual-only Windows 97 Clippit Ornament */}
      <ClippitOrnament />

      {/* Footer */}
      <footer className="border-t border-slate-200 bg-slate-50 py-6 mt-12 text-xs text-slate-500">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <span className="font-black text-red-600">LIDERMAN</span>
            <span>•</span>
            <span className="font-bold text-slate-700">PROYECTO TESALIA CBC</span>
            <span>•</span>
            <span className="text-slate-600">ADMINISTRADOR: <strong className="text-slate-900">JOSÉ MANUEL ARGUELLO COLOMA</strong></span>
          </div>

          <div className="text-[11px] text-slate-500">
            Sucursales: Ag. Gye Norte | Ag. Gye Sur | Tesalia Planta Gye | Planta Milagro | Ag. Manta | Planta Machala
          </div>
        </div>
      </footer>

    </div>
  );
}
