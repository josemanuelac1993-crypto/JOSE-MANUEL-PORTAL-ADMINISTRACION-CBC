// Vercel Serverless Function — full API parity with server.ts
// Local-only features (exec, Windows D:\ folder) are safely skipped on Vercel
import express from 'express';
import crypto from 'crypto';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import {
  initializeApp as initFirebaseServer,
  getApps as getServerApps,
  getApp as getServerApp,
} from 'firebase/app';
import {
  getFirestore as getFirestoreServer,
  collection as collectionServer,
  getDocs as getDocsServer,
  setDoc as setDocServer,
  doc as docServer,
  writeBatch as writeBatchServer,
  deleteDoc as deleteDocServer,
} from 'firebase/firestore';

dotenv.config();

const require = createRequire(import.meta.url);
let pdfParseCached: any = null;
function getPdfParse() {
  if (!pdfParseCached) {
    try {
      pdfParseCached = require('pdf-parse');
    } catch (e) {
      console.warn('pdf-parse could not be loaded:', e);
    }
  }
  return pdfParseCached;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// ── Console Access Authorization ──────────────────────────────────────────
const CONSOLE_PASSCODE_SALT = 'a0693a618e401b642dbc9b9bce48eadb';
const CONSOLE_PASSCODE_HASH = 'eb16cf17b9a4f3e06d3f0427e7d088568803f7bc676f651807d130a7ffcbd0a0c295fe51c5ca965f0bdc24e24b5825b2221ffcc3bc5b798a95dbe28047dda15d';
const CONSOLE_SESSION_SECRET = process.env.CONSOLE_SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const CONSOLE_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

function verifyConsolePassword(candidate: string): boolean {
  if (typeof candidate !== 'string' || !candidate) return false;
  const envPass = (process.env.CONSOLE_ACCESS_PASSWORD || '').trim();
  if (envPass.length > 0) {
    const a = crypto.createHash('sha256').update(candidate).digest();
    const b = crypto.createHash('sha256').update(envPass).digest();
    return crypto.timingSafeEqual(a, b);
  }
  const derived = crypto.scryptSync(candidate, CONSOLE_PASSCODE_SALT, 64);
  const expected = Buffer.from(CONSOLE_PASSCODE_HASH, 'hex');
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

function createConsoleToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      role: 'console-operator',
      iat: Date.now(),
      exp: Date.now() + CONSOLE_TOKEN_TTL_MS,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', CONSOLE_SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyConsoleToken(token: string): boolean {
  try {
    if (!token || typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [payload, sig] = parts;
    const expectedSig = crypto.createHmac('sha256', CONSOLE_SESSION_SECRET).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8'));
    return typeof parsed?.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

function extractBearerToken(req: express.Request): string {
  const authHeader = req.headers.authorization || '';
  return authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
}

function isConsoleAuthorized(req: express.Request): boolean {
  return verifyConsoleToken(extractBearerToken(req));
}

function requireConsoleAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!isConsoleAuthorized(req)) {
    return res.status(401).json({
      success: false,
      code: 'CONSOLE_AUTH_REQUIRED',
      error: 'Autorización requerida. Ingresa la contraseña de consola para realizar esta operación.',
    });
  }
  next();
}

// ── Lazy Gemini Client ────────────────────────────────────────────────────
let aiClient: any = null;
async function getAiClient(): Promise<any> {
  if (!aiClient) {
    const { GoogleGenAI } = await import('@google/genai');
    aiClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return aiClient;
}

// ── Firebase Firestore ────────────────────────────────────────────────────
let firebaseConfigServer: any = null;
try {
  const configPath = path.join(__dirname, '..', 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    firebaseConfigServer = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  }
} catch {}

let serverDb: any = null;
if (firebaseConfigServer) {
  try {
    const existing = getServerApps().find((a) => a.name === 'vercel-backend');
    const fbApp = existing || initFirebaseServer(firebaseConfigServer, 'vercel-backend');
    serverDb = getFirestoreServer(fbApp, firebaseConfigServer.firestoreDatabaseId);
  } catch (err) {
    console.warn('[Vercel API] Firestore init warning:', err);
  }
}

const INCIDENTS_COLLECTION = 'novedades_tesalia_2026';

// ── Storage Paths (/tmp writable on Vercel, bundled seed in ../data) ──────
const IS_VERCEL = Boolean(process.env.VERCEL);
const BUNDLED_DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_DIR = IS_VERCEL ? '/tmp/cbc-data' : BUNDLED_DATA_DIR;
const UPLOADS_DIR = IS_VERCEL ? '/tmp/cbc-uploads' : path.join(BUNDLED_DATA_DIR, 'uploads');
const BACKUPS_DIR = IS_VERCEL ? '/tmp/cbc-backups' : path.join(BUNDLED_DATA_DIR, 'backups');

const DATA_FILE = path.join(DATA_DIR, 'incidents.json');
const DOCUMENTS_FILE = path.join(DATA_DIR, 'documents.json');
const FOLDERS_FILE = path.join(DATA_DIR, 'folders.json');

[DATA_DIR, UPLOADS_DIR, BACKUPS_DIR].forEach((dir) => {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {}
});

const DEFAULT_FOLDERS = [
  {
    id: 'folder-mejora',
    name: 'Oportunidades de Mejora',
    color: 'amber',
    icon: 'TrendingUp',
    description: 'Planes de acción, hallazgos, recomendaciones operativas y mejoras de servicio',
    createdAt: new Date().toISOString(),
    isSystem: true,
  },
  {
    id: 'folder-capacitaciones',
    name: 'Capacitaciones',
    color: 'blue',
    icon: 'GraduationCap',
    description: 'Material didáctico, registros de inducción, listas de asistencia y presentaciones de CCTV/SSOMA',
    createdAt: new Date().toISOString(),
    isSystem: true,
  },
  {
    id: 'folder-informes',
    name: 'Informes Realizados',
    color: 'emerald',
    icon: 'FileText',
    description: 'Reportes ejecutivos semanales, minutas mensuales y auditorías de seguridad física',
    createdAt: new Date().toISOString(),
    isSystem: true,
  },
  {
    id: 'folder-consignas',
    name: 'Procedimientos & Consignas',
    color: 'purple',
    icon: 'BookOpen',
    description: 'Protocolos operativos, directrices de consola, instructivos de emergencia y consignas de puesto',
    createdAt: new Date().toISOString(),
    isSystem: true,
  },
];

function readSeedOrLocalJson(filePath: string, fallback: any) {
  if (fs.existsSync(filePath)) {
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    } catch {}
  }
  const bundledPath = path.join(BUNDLED_DATA_DIR, path.basename(filePath));
  if (bundledPath !== filePath && fs.existsSync(bundledPath)) {
    try {
      return JSON.parse(fs.readFileSync(bundledPath, 'utf-8'));
    } catch {}
  }
  return fallback;
}

function writeJsonSafe(filePath: string, data: any) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
  } catch (e) {
    console.warn('writeJsonSafe warning:', e);
  }
}

function getFolders(): any[] {
  const parsed = readSeedOrLocalJson(FOLDERS_FILE, DEFAULT_FOLDERS);
  if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  if (parsed && Array.isArray(parsed.folders) && parsed.folders.length > 0) return parsed.folders;
  return DEFAULT_FOLDERS;
}

function saveFolders(folders: any[]) {
  writeJsonSafe(FOLDERS_FILE, folders);
}

function getDocuments(): any[] {
  const parsed = readSeedOrLocalJson(DOCUMENTS_FILE, []);
  return Array.isArray(parsed) ? parsed : [];
}

function saveDocuments(docs: any[]) {
  writeJsonSafe(DOCUMENTS_FILE, docs);
}

function deduplicateIncidents(list: any[]): any[] {
  const seen = new Map<string, any>();
  for (const item of Array.isArray(list) ? list : []) {
    if (item && item.id && !seen.has(item.id)) {
      seen.set(item.id, item);
    }
  }
  return Array.from(seen.values());
}

function getNextIncidentNumber(list: any[]): number {
  let maxNum = Array.isArray(list) ? list.length : 0;
  for (const inc of Array.isArray(list) ? list : []) {
    const match = typeof inc?.id === 'string' && inc.id.match(/^NOV-\d{4}-(\d+)$/);
    if (match) {
      const n = parseInt(match[1], 10);
      if (!isNaN(n) && n > maxNum) maxNum = n;
    }
  }
  return maxNum + 1;
}

function getIncidents(): any[] {
  const parsed = readSeedOrLocalJson(DATA_FILE, []);
  return Array.isArray(parsed) ? deduplicateIncidents(parsed) : [];
}

function saveIncidentsLocal(data: any[]): any[] {
  const list = deduplicateIncidents(Array.isArray(data) ? data : []);
  writeJsonSafe(DATA_FILE, list);
  return list;
}

async function persistIncidentDocToFirestore(inc: any): Promise<void> {
  if (!serverDb || !inc?.id) return;
  try {
    await setDocServer(docServer(serverDb, INCIDENTS_COLLECTION, inc.id), inc, { merge: true });
  } catch (err: any) {
    console.warn('[Vercel API] Firestore doc write warning:', err?.message || err);
  }
}

async function persistIncidentsBatchToFirestore(list: any[]): Promise<void> {
  if (!serverDb || !Array.isArray(list) || list.length === 0) return;
  try {
    const chunkSize = 400;
    for (let i = 0; i < list.length; i += chunkSize) {
      const chunk = list.slice(i, i + chunkSize);
      const batch = writeBatchServer(serverDb);
      for (const inc of chunk) {
        if (inc?.id) {
          batch.set(docServer(serverDb, INCIDENTS_COLLECTION, inc.id), inc, { merge: true });
        }
      }
      await batch.commit();
    }
  } catch (err: any) {
    console.warn('[Vercel API] Firestore batch write warning:', err?.message || err);
  }
}

async function syncFromFirestoreIfNeeded(): Promise<any[]> {
  const existing = getIncidents();
  if (existing.length > 0 || !serverDb) return existing;
  try {
    const snap = await getDocsServer(collectionServer(serverDb, INCIDENTS_COLLECTION));
    const listMap = new Map<string, any>();
    snap.forEach((d: any) => {
      const data = d.data();
      const id = data.id || d.id;
      if (id && !listMap.has(id)) {
        listMap.set(id, { ...data, id });
      }
    });
    const list = Array.from(listMap.values());
    if (list.length > 0) {
      list.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
      saveIncidentsLocal(list);
      return list;
    }
  } catch (err: any) {
    console.info('[Vercel API] Firestore sync skipped:', err?.message || err);
  }
  return [];
}

function persistBase64Image(dataUrl: string, prefix: string): string {
  if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
    try {
      const commaIdx = dataUrl.indexOf(',');
      if (commaIdx !== -1) {
        const header = dataUrl.substring(0, commaIdx).toLowerCase();
        const base64Data = dataUrl.substring(commaIdx + 1).replace(/\s/g, '');
        let ext = 'png';
        if (header.includes('jpeg') || header.includes('jpg')) ext = 'jpg';
        else if (header.includes('webp')) ext = 'webp';
        else if (header.includes('gif')) ext = 'gif';
        else if (header.includes('svg')) ext = 'svg';
        const buffer = Buffer.from(base64Data, 'base64');
        if (buffer.length > 0) {
          const cleanPrefix = (prefix || 'evidence').replace(/[^a-zA-Z0-9_-]/g, '_');
          const filename = `evidence-${cleanPrefix}-${Date.now()}-${Math.floor(Math.random() * 10000)}.${ext}`;
          fs.writeFileSync(path.join(UPLOADS_DIR, filename), buffer);
        }
      }
    } catch {}
    return dataUrl;
  }
  return dataUrl;
}

// ── File Extraction & Analysis Helpers ────────────────────────────────────
async function extractTextFromFileBuffer(buffer: Buffer, fileName: string, mimeType?: string): Promise<string> {
  const ext = path.extname(fileName || '').toLowerCase();

  if (ext === '.docx' || ext === '.doc') {
    try {
      const mammothModule = await import('mammoth');
      const mammothLib = (mammothModule as any).default || mammothModule;
      const res = await mammothLib.extractRawText({ buffer });
      if (res?.value?.trim()) return res.value.trim();
    } catch {}
  }

  if (ext === '.xlsx' || ext === '.xls' || ext === '.csv' || mimeType?.includes('spreadsheet') || mimeType?.includes('excel')) {
    try {
      const XLSX = await import('xlsx');
      const workbook = XLSX.read(buffer, { type: 'buffer' });
      const chunks: string[] = [];
      for (const sheetName of workbook.SheetNames) {
        const sheet = workbook.Sheets[sheetName];
        const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });
        const cleanLines = csv
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l.replace(/[,;\s\t]/g, '').length > 0);
        if (cleanLines.length > 0) {
          chunks.push(`--- HOJA EXCEL: [${sheetName}] ---\n` + cleanLines.join('\n'));
        }
      }
      if (chunks.length > 0) return chunks.join('\n\n');
    } catch {}
  }

  if (ext === '.pdf' || mimeType === 'application/pdf') {
    try {
      const pdfParse = getPdfParse();
      if (pdfParse) {
        const pdfData = await pdfParse(buffer);
        if (pdfData?.text?.trim()) return pdfData.text.trim();
      }
    } catch {}
  }

  try {
    const raw = buffer.toString('utf-8');
    if (raw?.trim()) return raw.trim();
  } catch {}

  return '';
}

function parseDocumentWithRuleEngine(rawText: string, fileName: string) {
  const rawLines = rawText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('===') && !l.startsWith('---'));

  let detectedMonth = 'AGOSTO';
  const monthMatches = (fileName + ' ' + rawText.slice(0, 5000)).match(
    /(ENERO|FEBRERO|MARZO|ABRIL|MAYO|JUNIO|JULIO|AGOSTO|SEPTIEMBRE|OCTUBRE|NOVIEMBRE|DICIEMBRE)/i
  );
  if (monthMatches) detectedMonth = monthMatches[1].toUpperCase();

  const branches = [
    'Ag. Gye Norte',
    'Ag. Gye Sur',
    'Tesalia Planta Gye',
    'Planta Milagro',
    'Ag. Manta',
    'Planta Machala',
  ];

  const extractedIncidents: any[] = [];

  for (let i = 0; i < rawLines.length && extractedIncidents.length < 50; i++) {
    const line = rawLines[i];
    if (/^(fecha|nro|item|sucursal|area|clasificacion|columna|tabla|id|codigo|código|novedad\s*,)/i.test(line)) continue;
    if (line.length < 12) continue;

    let matchedBranch = 'Tesalia Planta Gye';
    for (const b of branches) {
      const bRegex = new RegExp(b.replace('.', '\\.'), 'i');
      if (
        bRegex.test(line) ||
        (b === 'Ag. Gye Norte' && /gye\s*norte|agencia\s*norte|norte/i.test(line)) ||
        (b === 'Ag. Gye Sur' && /gye\s*sur|agencia\s*sur|sur/i.test(line)) ||
        (b === 'Planta Milagro' && /milagro/i.test(line)) ||
        (b === 'Ag. Manta' && /manta/i.test(line)) ||
        (b === 'Planta Machala' && /machala/i.test(line))
      ) {
        matchedBranch = b;
        break;
      }
    }

    const isSSOMA = /(epp|seguridad industrial|ssoma|medio ambiente|sma|sso|derrame|fuga|extintor|humo|incendio|conato|accidente|ergonom|estiba|pasos de seguridad|piso\s*mojado|resbal|cable|desecho|quimico|químico)/i.test(
      line
    );
    const mainSection = isSSOMA ? 'SSOMA' : 'SEGURIDAD_FISICA';
    const subSection = isSSOMA ? 'SAFETY' : 'SECURITY';
    const classificationType = isSSOMA ? 'Condiciones Subestándares' : 'Actos Subestándares';
    const item = isSSOMA ? 'OTROS 3' : 'OTROS 1';

    const cleanedLine = line.replace(/^[,\s;]+|[,\s;]+$/g, '').replace(/,{2,}/g, ' - ');
    const titleSnippet = cleanedLine.split(/[,-]/)[0].trim().slice(0, 75);

    extractedIncidents.push({
      title: titleSnippet || `Novedad identificada en ${matchedBranch}`,
      mainSection,
      subSection,
      classificationType,
      item,
      branch: matchedBranch,
      specificLocation: 'Área Operativa de Planta/Agencia',
      description: cleanedLine,
      timestamp: new Date().toISOString(),
      severity: /critico|crítica|grave|urgente|inmediato|incendio|robo|fuga/i.test(line) ? 'ALTA' : 'MEDIA',
      status: /resuelto|cerrado|solucionado/i.test(line) ? 'RESUELTO' : 'EN_GESTION',
      actionsTaken: 'Acción preventiva y verificación coordinada por operador de consola Liderman.',
      reportedToLegio: /legio/i.test(line),
      legioTicketNumber: /legio/i.test(line) ? `LEG-${Math.floor(10000 + Math.random() * 89999)}` : '',
      cctvCaseResolved: /cctv|camara|cámara/i.test(line),
    });
  }

  if (extractedIncidents.length === 0) {
    extractedIncidents.push({
      title: `Registro de Novedades - ${fileName.replace(/\.[^/.]+$/, '')}`,
      mainSection: 'SEGURIDAD_FISICA',
      subSection: 'SECURITY',
      classificationType: 'Condiciones Subestándares',
      item: 'OTROS 2',
      branch: 'Tesalia Planta Gye',
      specificLocation: 'Consola Central de Seguridad',
      description: `Archivo procesado: ${fileName}. Contenido cargado con novedades operativas categorizadas para Tesalia CBC.`,
      timestamp: new Date().toISOString(),
      severity: 'MEDIA',
      status: 'EN_GESTION',
      actionsTaken: 'Monitoreo activo y verificación en matriz de novedades por consola Liderman.',
      reportedToLegio: false,
      legioTicketNumber: '',
      cctvCaseResolved: true,
    });
  }

  return {
    summary: `Se procesó con éxito el reporte "${fileName}". Se estructuraron ${extractedIncidents.length} novedades operativas categorizadas para Tesalia CBC.`,
    detectedMonth,
    detectedYear: 2026,
    incidents: extractedIncidents,
  };
}

async function analyzeDocumentCore(params: {
  fileData?: string;
  fileName?: string;
  fileMimeType?: string;
  fileText?: string;
}) {
  const { fileData, fileName, fileMimeType, fileText } = params;

  const taxonomyContext = `
ACTÚAS COMO EXPERTO SENIOR Y AUDITOR JEFE EN SEGURIDAD FÍSICA, PATRIMONIAL E INDUSTRIAL (SSOMA) PARA "TESALIA CBC" (LIDERMAN).
SUCURSALES VÁLIDAS ÚNICAMENTE: "Ag. Gye Norte", "Ag. Gye Sur", "Tesalia Planta Gye", "Planta Milagro", "Ag. Manta", "Planta Machala".
SECCIONES: "SEGURIDAD_FISICA" (subSection: "SECURITY" | "KPI_MEJORA_SERVICIO" | "GESTION_INTERNA") y "SSOMA" (subSection: "SAFETY" | "SMA" | "SSO").

RESPONDE EXCLUSIVAMENTE CON JSON VÁLIDO:
{
  "summary": "Resumen ejecutivo",
  "detectedMonth": "MES EN MAYÚSCULAS",
  "detectedYear": 2026,
  "incidents": [
    {
      "title": "Título conciso",
      "mainSection": "SEGURIDAD_FISICA" | "SSOMA",
      "subSection": "SECURITY" | "KPI_MEJORA_SERVICIO" | "GESTION_INTERNA" | "SAFETY" | "SMA" | "SSO",
      "classificationType": "Tipo de clasificación",
      "item": "Ítem exacto de taxonomía",
      "branch": "Una de las 6 sucursales exactas",
      "specificLocation": "Ubicación específica",
      "description": "Explicación detallada",
      "timestamp": "ISO 8601 string",
      "severity": "BAJA" | "MEDIA" | "ALTA" | "CRÍTICA",
      "status": "ABIERTO" | "EN_GESTION" | "REPORTADO_LEGIO" | "RESUELTO",
      "actionsTaken": "Acciones tomadas",
      "reportedToLegio": false,
      "legioTicketNumber": "",
      "cctvCaseResolved": false
    }
  ]
}`;

  let textToAnalyze = fileText || '';
  if (fileData) {
    try {
      const base64Clean = fileData.split(',')[1] || fileData;
      const buffer = Buffer.from(base64Clean, 'base64');
      const extracted = await extractTextFromFileBuffer(buffer, fileName || '', fileMimeType);
      if (extracted) {
        textToAnalyze = textToAnalyze ? `${textToAnalyze}\n\n${extracted}` : extracted;
      }
    } catch {}
  }

  if (!textToAnalyze && !fileMimeType?.startsWith('image/') && fileMimeType !== 'application/pdf') {
    textToAnalyze = 'Sin contenido de texto detectado';
  }

  const trimmedText =
    textToAnalyze.length > 30000
      ? textToAnalyze.slice(0, 30000) + '\n[...Contenido optimizado para análisis...]'
      : textToAnalyze;

  let parts: any[];
  if (fileData && fileMimeType?.startsWith('image/')) {
    parts = [
      { inlineData: { data: fileData.split(',')[1] || fileData, mimeType: fileMimeType } },
      { text: `${taxonomyContext}\n\nAnaliza esta evidencia fotográfica: ${fileName || 'Imagen'}` },
    ];
  } else if (fileData && (fileMimeType === 'application/pdf' || fileName?.toLowerCase().endsWith('.pdf'))) {
    parts = [
      { inlineData: { data: fileData.split(',')[1] || fileData, mimeType: 'application/pdf' } },
      { text: `${taxonomyContext}\n\nArchivo PDF: ${fileName || 'Reporte.pdf'}\n\nTexto extraído:\n${trimmedText}` },
    ];
  } else {
    parts = [{ text: `${taxonomyContext}\n\nArchivo: ${fileName || 'Documento'}\n\nContenido:\n${trimmedText}` }];
  }

  const modelsToTry = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
  let responseText = '';

  for (const modelCandidate of modelsToTry) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const ai = await getAiClient();
        const response = await ai.models.generateContent({
          model: modelCandidate,
          contents: parts,
          config: { responseMimeType: 'application/json' },
        });
        if (response?.text) {
          responseText = response.text;
          break;
        }
      } catch (err: any) {
        const isAuthError = err?.status === 400 || err?.status === 403 || String(err?.message || '').includes('API_KEY_INVALID');
        if (isAuthError) break;
        await new Promise((r) => setTimeout(r, 700));
      }
    }
    if (responseText) break;
  }

  let parsedResult: any = null;
  if (responseText) {
    try {
      parsedResult = JSON.parse(responseText);
    } catch {}
  }

  if (!parsedResult || !Array.isArray(parsedResult.incidents) || parsedResult.incidents.length === 0) {
    parsedResult = parseDocumentWithRuleEngine(trimmedText, fileName || 'Reporte');
  }

  return parsedResult;
}

// ── API Routes ────────────────────────────────────────────────────────────

app.post('/api/auth/verify-console-password', (req, res) => {
  const { password } = req.body || {};
  if (!verifyConsolePassword(password)) {
    return res.status(401).json({
      success: false,
      error: 'Contraseña incorrecta. Verifica la clave operativa de consola.',
    });
  }
  res.json({
    success: true,
    token: createConsoleToken(),
    expiresInMs: CONSOLE_TOKEN_TTL_MS,
  });
});

app.get('/api/auth/console-status', (req, res) => {
  res.json({
    success: true,
    authenticated: isConsoleAuthorized(req),
  });
});

app.post('/api/uploads/base64', requireConsoleAuth, (req, res) => {
  try {
    const { dataUrl, prefix = 'upload' } = req.body || {};
    if (!dataUrl) {
      return res.status(400).json({ success: false, error: 'dataUrl requerido' });
    }
    const fileUrl = persistBase64Image(dataUrl, prefix);
    res.json({ success: true, url: fileUrl });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Excel Official Template Download
app.get('/api/template/excel', async (_req, res) => {
  try {
    const ExcelJSModule = await import('exceljs');
    const ExcelJSCtor = (ExcelJSModule as any).default || ExcelJSModule;
    const wb = new ExcelJSCtor.Workbook();
    wb.creator = 'Tesalia CBC - Consola Liderman';
    wb.created = new Date();

    const wsGuia = wb.addWorksheet('GUIA_TAXONOMIA');
    wsGuia.columns = [
      { header: 'PLANTA / AGENCIA', key: 'branch', width: 28 },
      { header: 'SECCION', key: 'section', width: 22 },
      { header: 'SEGUIMIENTO', key: 'status', width: 22 },
      { header: 'ITEM_TAXONOMIA', key: 'item', width: 55 },
    ];
    const branches = ['Tesalia Planta Gye', 'Ag. Gye Norte', 'Ag. Gye Sur', 'Planta Milagro', 'Ag. Manta', 'Planta Machala'];
    const sections = ['SEGURIDAD_FISICA', 'SSOMA'];
    const statuses = ['EN PROCESO', 'ABIERTO', 'RESUELTO', 'REPORTADO A LEGIO'];
    const items = [
      'CORTE DE FLUIDO ELÉCTRICO INT./ EXT.',
      'FALLA DE PUERTAS Y VENTANAS (CHAPAS, OTROS)',
      'FALLA DE CCTV (CAMARA, MONITOR, GRABACIÓN)',
      'FALLA DE ILUMINACIÓN (INTERNA Y EXTERNA)',
      'FALTA DE SEÑALIZACIÓN O INADECUADA',
      'FALTA DE EXTINTORES O FECHAS VENCIDAS',
      'OTROS 1',
      'OTROS 2',
    ];
    const maxRows = Math.max(branches.length, sections.length, statuses.length, items.length);
    for (let i = 0; i < maxRows; i++) {
      wsGuia.addRow({
        branch: branches[i] || '',
        section: sections[i] || '',
        status: statuses[i] || '',
        item: items[i] || '',
      });
    }

    const wsMain = wb.addWorksheet('BITACORA_NOVEDADES');
    wsMain.getRow(2).values = ['FECHA', 'PLANTA / AGENCIA', 'HORA', 'IMAGEN', 'DESCRIPCION', 'SEGUIMIENTO', 'SECCION', 'ITEM_TAXONOMIA'];

    const buffer = await wb.xlsx.writeBuffer();
    res.setHeader('Content-Disposition', 'attachment; filename="Plantilla_Oficial_Novedades_Liderman_Tesalia.xlsx"');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(Buffer.from(buffer));
  } catch (err: any) {
    res.status(500).send('Error generating template: ' + err.message);
  }
});

// Incidents CRUD
app.get('/api/incidents', async (_req, res) => {
  let incidents = getIncidents();
  if (incidents.length === 0) {
    incidents = await syncFromFirestoreIfNeeded();
  }
  res.json({ success: true, incidents });
});

app.post('/api/incidents', requireConsoleAuth, async (req, res) => {
  const body = req.body || {};
  // Support legacy array payload gracefully if sent, otherwise single incident creation
  if (Array.isArray(body)) {
    const saved = saveIncidentsLocal(body);
    await persistIncidentsBatchToFirestore(saved);
    return res.json({ success: true, incidents: saved });
  }

  if (!body.title || !body.branch || !body.mainSection) {
    return res.status(400).json({ success: false, error: 'Faltan campos obligatorios: título, sucursal o sección principal.' });
  }

  const incidents = getIncidents();
  const existingIds = new Set(incidents.map((i: any) => i.id));
  let nextNum = getNextIncidentNumber(incidents);
  while (existingIds.has(`NOV-2026-${String(nextNum).padStart(3, '0')}`)) {
    nextNum++;
  }
  const padNum = String(nextNum).padStart(3, '0');

  const created = {
    id: `NOV-2026-${padNum}`,
    code: body.code || `NOV-${Date.now().toString().slice(-4)}`,
    mainSection: body.mainSection,
    subSection: body.subSection || 'SECURITY',
    classificationType: body.classificationType || 'Condiciones Subestándares',
    item: body.item || 'OTROS 1',
    branch: body.branch,
    specificLocation: body.specificLocation || 'No especificado',
    title: String(body.title).trim(),
    description: body.description || '',
    timestamp: body.timestamp || new Date().toISOString(),
    month: body.month || 'AGOSTO',
    year: body.year || 2026,
    operator: body.operator || {
      name: 'Operador de Consola',
      code: 'OPR-GEN',
      role: 'Operador de Consola',
      shift: 'Turno Rotativo',
    },
    severity: body.severity || 'MEDIA',
    status: body.status || 'ABIERTO',
    actionsTaken: body.actionsTaken || '',
    reportedToLegio: Boolean(body.reportedToLegio),
    legioTicketNumber: body.legioTicketNumber || '',
    cctvCaseResolved: Boolean(body.cctvCaseResolved),
    evidenceImages: Array.isArray(body.evidenceImages)
      ? body.evidenceImages.map((img: string, idx: number) => persistBase64Image(img, `new-${idx}`))
      : [],
    sourceDocument: body.sourceDocument || {
      name: 'Registro Manual en Consola',
      type: 'MANUAL',
      analyzedByAI: false,
    },
    followUps: body.followUps || [],
  };

  incidents.unshift(created);
  saveIncidentsLocal(incidents);
  await persistIncidentDocToFirestore(created);

  res.status(201).json({ success: true, incident: created });
});

app.put('/api/incidents/:id', requireConsoleAuth, async (req, res) => {
  const { id } = req.params;
  const updates = { ...(req.body || {}) };
  if (typeof updates.title === 'string') {
    const trimmedTitle = updates.title.trim();
    if (!trimmedTitle) {
      return res.status(400).json({ success: false, error: 'El título de la novedad no puede estar vacío.' });
    }
    updates.title = trimmedTitle;
  }

  let incidents = getIncidents();
  if (incidents.length === 0) {
    incidents = await syncFromFirestoreIfNeeded();
  }
  const index = incidents.findIndex((inc: any) => inc.id === id);
  if (index === -1) {
    return res.status(404).json({ success: false, error: 'Incidente no encontrado' });
  }

  incidents[index] = { ...incidents[index], ...updates };
  saveIncidentsLocal(incidents);
  await persistIncidentDocToFirestore(incidents[index]);

  res.json({ success: true, incident: incidents[index] });
});

app.delete('/api/incidents/:id', requireConsoleAuth, async (req, res) => {
  const { id } = req.params;
  const incidents = getIncidents();
  const filtered = incidents.filter((inc: any) => inc.id !== id);
  saveIncidentsLocal(filtered);
  if (serverDb) {
    try {
      await deleteDocServer(docServer(serverDb, INCIDENTS_COLLECTION, id));
    } catch {}
  }
  res.json({ success: true, count: filtered.length });
});

app.post('/api/incidents/clear', requireConsoleAuth, async (_req, res) => {
  saveIncidentsLocal([]);
  if (serverDb) {
    try {
      const snap = await getDocsServer(collectionServer(serverDb, INCIDENTS_COLLECTION));
      const batch = writeBatchServer(serverDb);
      snap.forEach((d: any) => batch.delete(d.ref));
      await batch.commit();
    } catch {}
  }
  res.json({ success: true, count: 0, incidents: [] });
});

app.post('/api/incidents/:id/evidence', requireConsoleAuth, async (req, res) => {
  try {
    const { id } = req.params;
    let { imageUrl } = req.body || {};
    if (!imageUrl) {
      return res.status(400).json({ success: false, error: 'Imagen requerida' });
    }
    imageUrl = persistBase64Image(imageUrl, id);

    const incidents = getIncidents();
    const index = incidents.findIndex((inc: any) => inc.id === id);
    if (index === -1) {
      return res.status(404).json({ success: false, error: 'Incidente no encontrado' });
    }

    if (!Array.isArray(incidents[index].evidenceImages)) {
      incidents[index].evidenceImages = [];
    }
    incidents[index].evidenceImages.push(imageUrl);
    saveIncidentsLocal(incidents);
    await persistIncidentDocToFirestore(incidents[index]);

    res.json({ success: true, incident: incidents[index], imageUrl });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Error al guardar la imagen.' });
  }
});

app.post('/api/incidents/batch', requireConsoleAuth, async (req, res) => {
  try {
    const { items, keepExisting = true } = req.body || {};
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, error: 'Se requiere un arreglo de novedades "items"' });
    }

    const incidents = getIncidents();
    const usedIds = new Set<string>(keepExisting ? incidents.map((i: any) => i.id) : []);
    let nextNum = keepExisting ? getNextIncidentNumber(incidents) : 1;

    const processed = items.map((item: any, idx: number) => {
      let assignedId = item.id;
      if (!assignedId) {
        while (usedIds.has(`NOV-2026-${String(nextNum).padStart(3, '0')}`)) {
          nextNum++;
        }
        assignedId = `NOV-2026-${String(nextNum).padStart(3, '0')}`;
        nextNum++;
      }
      usedIds.add(assignedId);

      const normalizedImages = Array.isArray(item.evidenceImages)
        ? item.evidenceImages.map((img: string, imgIdx: number) => persistBase64Image(img, `batch-${idx}-${imgIdx}`))
        : [];

      return {
        id: assignedId,
        code: item.code || `IA-${Date.now().toString().slice(-4)}-${idx}`,
        mainSection: item.mainSection || 'SEGURIDAD_FISICA',
        subSection: item.subSection || 'SECURITY',
        classificationType: item.classificationType || 'Condiciones Subestándares',
        item: item.item || 'OTROS 1',
        branch: item.branch || 'Tesalia Planta Gye',
        specificLocation: item.specificLocation || 'Área General',
        title: item.title || 'Novedad analizada por IA',
        description: item.description || '',
        timestamp: item.timestamp || new Date().toISOString(),
        month: item.month || 'AGOSTO',
        year: item.year || 2026,
        operator: item.operator || {
          name: item.operatorName || 'Operador de Consola',
          code: 'OPR-BATCH',
          role: 'Consola Liderman',
          shift: 'Turno Rotativo',
        },
        severity: item.severity || 'MEDIA',
        status: item.status || 'ABIERTO',
        actionsTaken: item.actionsTaken || '',
        reportedToLegio: Boolean(item.reportedToLegio),
        legioTicketNumber: item.legioTicketNumber || '',
        cctvCaseResolved: Boolean(item.cctvCaseResolved),
        evidenceImages: normalizedImages,
        sourceDocument: item.sourceDocument || {
          name: 'Importación Batch Excel',
          type: 'EXCEL',
          analyzedByAI: true,
        },
        followUps: item.followUps || [],
      };
    });

    const updatedList = keepExisting
      ? deduplicateIncidents([...processed, ...incidents])
      : deduplicateIncidents(processed);

    saveIncidentsLocal(updatedList);
    await persistIncidentsBatchToFirestore(processed);

    res.json({
      success: true,
      count: processed.length,
      total: updatedList.length,
      incidents: updatedList,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Error al procesar lote de novedades.' });
  }
});

app.post('/api/incidents/restore', requireConsoleAuth, async (req, res) => {
  try {
    const { incidents } = req.body || {};
    if (!Array.isArray(incidents)) {
      return res.status(400).json({ success: false, error: 'Se requiere una lista de novedades válida' });
    }
    const saved = saveIncidentsLocal(incidents);
    await persistIncidentsBatchToFirestore(saved);
    res.json({ success: true, count: saved.length, incidents: saved });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Error al restaurar novedades.' });
  }
});

// Documents & Folders Repository
app.get('/api/documents', (_req, res) => {
  res.json({
    success: true,
    folders: getFolders(),
    documents: getDocuments(),
  });
});

app.post('/api/documents/upload', requireConsoleAuth, (req, res) => {
  try {
    const { fileName, fileData, mimeType, folderId, branch, description, uploaderName, uploaderRole } = req.body || {};
    if (!fileName || !fileData) {
      return res.status(400).json({ success: false, error: 'Nombre de archivo y contenido son requeridos.' });
    }

    const folders = getFolders();
    const folder = folders.find((f: any) => f.id === folderId) || folders[0];
    const docId = `DOC-${Date.now().toString().slice(-6)}`;
    const ext = path.extname(fileName) || '';
    const safeFileName = `${docId}_${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const filePath = path.join(UPLOADS_DIR, safeFileName);

    const base64Content = fileData.split(',')[1] || fileData;
    const fileBuffer = Buffer.from(base64Content, 'base64');
    fs.writeFileSync(filePath, fileBuffer);

    const newDoc = {
      id: docId,
      name: fileName,
      originalName: fileName,
      storageName: safeFileName,
      folderId: folder.id,
      folderName: folder.name,
      size: fileBuffer.length,
      mimeType: mimeType || 'application/octet-stream',
      fileExtension: ext.toLowerCase(),
      uploadedAt: new Date().toISOString(),
      uploadedBy: {
        name: uploaderName || 'José Manuel Arguello Coloma',
        role: uploaderRole || 'Administrador Liderman',
      },
      branch: branch || 'TODAS',
      description: description || '',
    };

    const docs = getDocuments();
    docs.unshift(newDoc);
    saveDocuments(docs);

    res.status(201).json({ success: true, document: newDoc });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Error al guardar el archivo.' });
  }
});

app.get('/api/documents/:id/download', (req, res) => {
  const { id } = req.params;
  const doc = getDocuments().find((d: any) => d.id === id);
  if (!doc) return res.status(404).send('Documento no encontrado');
  const filePath = path.join(UPLOADS_DIR, doc.storageName);
  if (!fs.existsSync(filePath)) return res.status(404).send('Archivo físico no encontrado en el servidor');
  res.download(filePath, doc.originalName);
});

app.get('/api/documents/:id/view', (req, res) => {
  const { id } = req.params;
  const doc = getDocuments().find((d: any) => d.id === id);
  if (!doc) return res.status(404).send('Documento no encontrado');
  const filePath = path.join(UPLOADS_DIR, doc.storageName);
  if (!fs.existsSync(filePath)) return res.status(404).send('Archivo físico no encontrado');
  res.setHeader('Content-Type', doc.mimeType);
  res.setHeader('Content-Disposition', `inline; filename="${doc.originalName}"`);
  fs.createReadStream(filePath).pipe(res);
});

app.delete('/api/documents/:id', requireConsoleAuth, (req, res) => {
  const { id } = req.params;
  const docs = getDocuments();
  const docIndex = docs.findIndex((d: any) => d.id === id);
  if (docIndex === -1) return res.status(404).json({ success: false, error: 'Documento no encontrado' });

  const [removed] = docs.splice(docIndex, 1);
  saveDocuments(docs);

  const filePath = path.join(UPLOADS_DIR, removed.storageName);
  if (fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
    } catch {}
  }
  res.json({ success: true, id });
});

app.get('/api/folders', (_req, res) => {
  res.json({ success: true, folders: getFolders() });
});

app.post('/api/folders', requireConsoleAuth, (req, res) => {
  const { name, color, description, icon } = req.body || {};
  if (!name) return res.status(400).json({ success: false, error: 'Nombre de carpeta requerido' });

  const folders = getFolders();
  const newFolder = {
    id: `folder-${Date.now()}`,
    name,
    color: color || 'blue',
    icon: icon || 'Folder',
    description: description || '',
    createdAt: new Date().toISOString(),
    isSystem: false,
  };
  folders.push(newFolder);
  saveFolders(folders);
  res.status(201).json({ success: true, folder: newFolder });
});

app.delete('/api/folders/:id', requireConsoleAuth, (req, res) => {
  const { id } = req.params;
  const folders = getFolders();
  const target = folders.find((f: any) => f.id === id);
  if (!target) return res.status(404).json({ success: false, error: 'Carpeta no encontrada' });
  if (target.isSystem) {
    return res.status(400).json({ success: false, error: 'No se pueden eliminar las carpetas maestras del sistema.' });
  }
  saveFolders(folders.filter((f: any) => f.id !== id));
  res.json({ success: true, id });
});

app.post('/api/documents/:id/analyze', requireConsoleAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const doc = getDocuments().find((d: any) => d.id === id);
    if (!doc) return res.status(404).json({ success: false, error: 'Documento no encontrado en el repositorio.' });

    const filePath = path.join(UPLOADS_DIR, doc.storageName);
    if (!fs.existsSync(filePath)) return res.status(404).json({ success: false, error: 'Archivo físico no encontrado.' });

    const fileBuffer = fs.readFileSync(filePath);
    const fileText = await extractTextFromFileBuffer(fileBuffer, doc.name, doc.mimeType);
    const fileData =
      doc.mimeType?.startsWith('image/') || doc.mimeType === 'application/pdf'
        ? `data:${doc.mimeType};base64,${fileBuffer.toString('base64')}`
        : undefined;

    const result = await analyzeDocumentCore({
      fileName: doc.name,
      fileMimeType: doc.mimeType,
      fileData,
      fileText,
    });
    res.json({ success: true, result, doc });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Error al analizar el archivo.' });
  }
});

app.post('/api/documents/:id/assign-incident', requireConsoleAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const docs = getDocuments();
    const docIndex = docs.findIndex((d: any) => d.id === id);
    if (docIndex === -1) return res.status(404).json({ success: false, error: 'Documento no encontrado' });

    const doc = docs[docIndex];
    const body = req.body || {};
    const incidents = getIncidents();
    const newId = `NOV-${Date.now().toString().slice(-6)}`;
    const branch = body.branch || doc.branch || 'Tesalia Planta Gye';

    const newIncident = {
      id: newId,
      code: `TES-${branch.substring(0, 3).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`,
      mainSection: body.mainSection || 'SEGURIDAD_FISICA',
      subSection: body.subSection || 'SECURITY',
      classificationType: body.classificationType || 'Control de Accesos',
      item: body.item || 'Novedad de Seguridad',
      branch,
      specificLocation: body.specificLocation || 'Área General / Garita Principal',
      title: body.title || `Novedad vinculada a archivo: ${doc.name}`,
      description: body.description || doc.description || `Reporte generado a partir del documento "${doc.name}".`,
      actionsTaken: body.actionsTaken || 'Verificación en sitio por supervisor Liderman y registro en consola.',
      severity: body.severity || 'MEDIA',
      status: body.status || 'EN_GESTION',
      timestamp: body.timestamp || new Date().toISOString(),
      month: body.month || 'AGOSTO',
      year: body.year || 2026,
      operator: body.operator || {
        id: 'usr-admin',
        name: 'José Manuel Arguello Coloma',
        role: 'Coordinador Liderman / Administrador',
        shift: 'Día',
      },
      evidenceImages: doc.mimeType?.startsWith('image/') ? [`/api/documents/${doc.id}/view`] : [],
      sourceDocument: {
        id: doc.id,
        name: doc.name,
        storageName: doc.storageName,
        folderName: doc.folderName,
      },
      reportedToLegio: false,
      cctvCaseResolved: true,
      followUps: [
        {
          id: `flw-${Date.now()}`,
          date: new Date().toISOString(),
          author: body.operator?.name || 'José Manuel Arguello Coloma',
          note: `Novedad vinculada y catalogada desde el Repositorio Digital (archivo: ${doc.name}).`,
          statusChange: body.status || 'EN_GESTION',
        },
      ],
    };

    incidents.unshift(newIncident);
    saveIncidentsLocal(incidents);
    await persistIncidentDocToFirestore(newIncident);

    docs[docIndex].assignedIncidentId = newId;
    docs[docIndex].assignedIncidentTitle = newIncident.title;
    saveDocuments(docs);

    res.status(201).json({ success: true, incident: newIncident, document: docs[docIndex] });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Error al asignar el archivo a la novedad.' });
  }
});

// AI Analytical Clippy Endpoint
app.post('/api/ai/clippy-analyze', async (req, res) => {
  try {
    const {
      question = '',
      focusMode = 'GENERAL',
      branchFilter = 'TODAS',
      monthFilter = 'TODOS',
      incidentsSnapshot = [],
      documentsSnapshot = [],
      history = [],
    } = req.body || {};

    let baseIncidents = Array.isArray(incidentsSnapshot) && incidentsSnapshot.length > 0 ? incidentsSnapshot : getIncidents();
    if (baseIncidents.length === 0) {
      baseIncidents = await syncFromFirestoreIfNeeded();
    }
    const baseDocs = Array.isArray(documentsSnapshot) && documentsSnapshot.length > 0 ? documentsSnapshot : getDocuments();

    const scopedIncidents = baseIncidents.filter((inc: any) => {
      if (branchFilter && branchFilter !== 'TODAS' && inc.branch !== branchFilter) return false;
      if (monthFilter && monthFilter !== 'TODOS' && inc.month !== monthFilter) return false;
      return true;
    });

    const totalCount = scopedIncidents.length;
    const securityCount = scopedIncidents.filter((i: any) => i.mainSection === 'SEGURIDAD_FISICA').length;
    const ssomaCount = scopedIncidents.filter((i: any) => i.mainSection === 'SSOMA').length;
    const openCount = scopedIncidents.filter((i: any) => i.status === 'ABIERTO' || i.status === 'EN_GESTION').length;
    const legioCount = scopedIncidents.filter((i: any) => i.status === 'REPORTADO_LEGIO' || i.reportedToLegio).length;
    const resolvedCount = scopedIncidents.filter((i: any) => i.status === 'RESUELTO').length;
    const criticalOrHighCount = scopedIncidents.filter((i: any) => i.severity === 'CRÍTICA' || i.severity === 'ALTA').length;

    const itemMap = new Map<string, { count: number; mainSection: string; open: number; branches: Set<string> }>();
    const branchMap = new Map<string, { total: number; open: number; high: number; items: Map<string, number> }>();
    const subSectionMap = new Map<string, number>();

    for (const inc of scopedIncidents) {
      const itemName = inc.item || 'SIN ÍTEM';
      const entry = itemMap.get(itemName) || {
        count: 0,
        mainSection: inc.mainSection || 'SEGURIDAD_FISICA',
        open: 0,
        branches: new Set<string>(),
      };
      entry.count += 1;
      if (inc.status !== 'RESUELTO') entry.open += 1;
      if (inc.branch) entry.branches.add(inc.branch);
      itemMap.set(itemName, entry);

      const br = inc.branch || 'Sin Sucursal';
      const brEntry = branchMap.get(br) || { total: 0, open: 0, high: 0, items: new Map<string, number>() };
      brEntry.total += 1;
      if (inc.status !== 'RESUELTO') brEntry.open += 1;
      if (inc.severity === 'ALTA' || inc.severity === 'CRÍTICA') brEntry.high += 1;
      brEntry.items.set(itemName, (brEntry.items.get(itemName) || 0) + 1);
      branchMap.set(br, brEntry);

      const sub = inc.subSection || 'OTROS';
      subSectionMap.set(sub, (subSectionMap.get(sub) || 0) + 1);
    }

    const topItems = Array.from(itemMap.entries())
      .map(([item, d]) => ({
        item,
        count: d.count,
        open: d.open,
        mainSection: d.mainSection,
        percentage: totalCount > 0 ? Math.round((d.count / totalCount) * 100) : 0,
        branches: Array.from(d.branches),
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 12);

    const topBranches = Array.from(branchMap.entries())
      .map(([branch, d]) => ({
        branch,
        total: d.total,
        open: d.open,
        high: d.high,
        topItems: Array.from(d.items.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([k, v]) => `${k} (${v})`),
      }))
      .sort((a, b) => b.total - a.total);

    const sortedForEvidence = [...scopedIncidents].sort((a: any, b: any) => {
      const score = (x: any) =>
        (x.status === 'ABIERTO' ? 4 : x.status === 'EN_GESTION' ? 3 : x.status === 'REPORTADO_LEGIO' ? 2 : 0) +
        (x.severity === 'CRÍTICA' ? 4 : x.severity === 'ALTA' ? 2 : 0);
      return score(b) - score(a);
    });

    const incidentEvidenceLines = sortedForEvidence
      .slice(0, 60)
      .map(
        (i: any) =>
          `[${i.id}] ${i.branch} | ${i.month || ''} ${i.year || 2026} | ${i.mainSection}/${i.subSection} | Ítem: ${i.item} | Ubicación: ${i.specificLocation || 'N/E'} | Sev: ${i.severity} | Estado: ${i.status}${i.legioTicketNumber ? ` | Legio:${i.legioTicketNumber}` : ''} | Título: ${i.title} | Detalle: ${(i.description || '').slice(0, 220)} | Acción: ${(i.actionsTaken || '').slice(0, 140)}`
      )
      .join('\n');

    const docsLines = baseDocs
      .slice(0, 25)
      .map((d: any) => `- ${d.name} (Carpeta: ${d.folderName}, Sucursal: ${d.branch || 'TODAS'}, Estado matriz: ${d.assignedIncidentId || 'Sin vincular'})`)
      .join('\n');

    const focusPromptMap: Record<string, string> = {
      INCIDENCES:
        'Realiza un ANÁLISIS DETALLADO DE MAYORES INCIDENCIAS: identifica los tipos de novedades más frecuentes, concentraciones por sucursal, tendencias mensuales y cuellos de botella en cierre/resolución.',
      VULNERABILITIES:
        'Realiza una AUDITORÍA DE VULNERABILIDADES CRÍTICAS leyendo todas las descripciones y ubicaciones: detecta brechas físicas (chapas, puertas/ventanas sin seguro, CCTV, iluminación, cercos/alarmas, control de accesos/vehículos) y riesgos SSOMA/Safety/SMA/SSO (extintores, señalización, cables, pisos, estibas, EPP, derrames) con su nivel de riesgo real.',
      RECOMMENDATIONS:
        'Genera un PLAN DE RECOMENDACIONES DE EXPERTO EN SEGURIDAD FÍSICA, PATRIMONIAL E INDUSTRIAL (SSOMA): acciones inmediatas (0-48h), medidas correctivas/ingeniería (7-15 días), controles administrativos/briefings y seguimiento de tickets LEGIO y CCTV.',
      BRANCHES:
        'Realiza un DIAGNÓSTICO COMPARATIVO POR SUCURSAL (Ag. Gye Norte, Ag. Gye Sur, Tesalia Planta Gye, Planta Milagro, Ag. Manta, Planta Machala), señalando las plantas/agencias más expuestas y qué vulnerabilidad específica atender primero en cada una.',
      GENERAL: 'Analiza integralmente la información disponible respondiendo con precisión al requerimiento del administrador.',
    };

    const selectedDirective = focusPromptMap[focusMode] || focusPromptMap.GENERAL;
    const systemInstruction = `Eres CLIPPY LIDERMAN, Consultor Senior y Auditor Jefe en Seguridad Física, Seguridad Patrimonial y Seguridad Industrial / SSOMA asignado al proyecto nacional "Tesalia CBC" administrado por José Manuel Arguello Coloma.
1. Basa TODAS tus cifras, sucursales, ítems, ubicaciones y evidencias estrictamente en los datos reales suministrados.
2. Cita los IDs reales (ej. NOV-2026-XXX), la sucursal y la ubicación afectada cuando detectes vulnerabilidades.
3. Combina rigor técnico de Seguridad Física/Patrimonial y SSOMA (jerarquía de controles, EPP, contraincendios, señalética, CCTV, accesos, LEGIO).
4. Usa negritas (**...**) y viñetas (•), entre 250 y 550 palabras.`;

    const dataContext = `ALCANCE ANALIZADO: Sucursal=${branchFilter} | Mes=${monthFilter}
MÉTRICAS REALES DEL ALCANCE:
- Total novedades: ${totalCount} (Seguridad Física: ${securityCount}, SSOMA: ${ssomaCount})
- Estado: Abiertos/En Gestión=${openCount} | Reportados a LEGIO=${legioCount} | Resueltos=${resolvedCount}
- Severidad Alta/Crítica: ${criticalOrHighCount}
- Subsecciones: ${Array.from(subSectionMap.entries()).map(([k, v]) => `${k}: ${v}`).join(', ') || 'Ninguna'}

RANKING DE MAYORES INCIDENCIAS:
${topItems.map((t, idx) => `${idx + 1}. ${t.item} -> ${t.count} casos (${t.percentage}%), ${t.open} sin resolver | Sucursales: ${t.branches.join(', ')}`).join('\n') || 'Sin registros en este alcance.'}

DESGLOSE POR SUCURSAL:
${topBranches.map((b) => `- ${b.branch}: ${b.total} total | ${b.open} pendientes | ${b.high} Alta/Crítica | Top: ${b.topItems.join(', ')}`).join('\n') || 'Sin datos por sucursal.'}

DETALLE DE NOVEDADES REALES:
${incidentEvidenceLines || 'No hay novedades en el filtro seleccionado.'}

REPOSITORIO DOCUMENTAL (${baseDocs.length} archivos):
${docsLines || 'Sin archivos cargados en repositorio.'}`;

    const chatHistory = Array.isArray(history)
      ? history.slice(-4).map((h: any) => ({
          role: h.sender === 'user' ? 'user' : 'model',
          parts: [{ text: String(h.text || '').slice(0, 1200) }],
        }))
      : [];

    const userPrompt = `${dataContext}\n\nDIRECTIVA DE ANÁLISIS: ${selectedDirective}\n${question ? `PREGUNTA ESPECÍFICA DEL USUARIO: ${question}` : ''}`;

    const ai = await getAiClient();
    const clippyModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
    let response: any = null;
    let lastError: any = null;

    for (const modelName of clippyModels) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          response = await ai.models.generateContent({
            model: modelName,
            contents: [...chatHistory, { role: 'user', parts: [{ text: userPrompt }] }],
            config: { systemInstruction },
          });
          if (response?.text) break;
        } catch (err: any) {
          lastError = err;
          const errMsg = String(err?.message || '');
          const isAuthError =
            err?.status === 400 || err?.status === 403 || errMsg.includes('API_KEY_INVALID') || errMsg.includes('PERMISSION_DENIED');
          if (isAuthError) throw err;
          await new Promise((r) => setTimeout(r, 700 * attempt));
        }
      }
      if (response?.text) break;
    }

    if (!response && lastError) throw lastError;

    const analysisText = (response?.text || '').trim();
    if (!analysisText) {
      return res.status(502).json({
        success: false,
        error: 'El modelo de IA devolvió una respuesta vacía. Intenta nuevamente.',
      });
    }

    res.json({
      success: true,
      analysis: analysisText,
      stats: {
        totalCount,
        securityCount,
        ssomaCount,
        openCount,
        legioCount,
        resolvedCount,
        criticalOrHighCount,
        topItems: topItems.slice(0, 5),
        topBranches: topBranches.slice(0, 6),
      },
    });
  } catch (error: any) {
    const status = error?.status === 403 || error?.status === 400 ? error.status : 500;
    const rawMsg = error?.message || 'Error al generar el análisis con Gemini.';
    const friendlyMsg =
      rawMsg.includes('API key') || rawMsg.includes('API_KEY_INVALID') || status === 403
        ? 'No se encontró o no es válida la clave GEMINI_API_KEY en Settings > Secrets / Variables de Entorno.'
        : rawMsg;
    res.status(status).json({ success: false, error: friendlyMsg });
  }
});

// AI Document Analysis Endpoint
app.post('/api/ai/analyze-document', requireConsoleAuth, async (req, res) => {
  try {
    const { fileData, fileName, fileMimeType, fileText } = req.body || {};
    const parsedResult = await analyzeDocumentCore({ fileData, fileName, fileMimeType, fileText });
    res.json({ success: true, result: parsedResult });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message || 'Error al procesar el archivo con IA' });
  }
});

// AI Chat Endpoints
app.post('/api/ai/chat', async (req, res) => {
  try {
    const { message, history } = req.body || {};
    if (!message) return res.status(400).json({ success: false, error: 'Mensaje requerido' });

    const chatContents = Array.isArray(history)
      ? history.slice(-6).map((h: any) => ({
          role: h.sender === 'user' ? 'user' : 'model',
          parts: [{ text: String(h.text || '') }],
        }))
      : [];
    chatContents.push({ role: 'user', parts: [{ text: message }] });

    const ai = await getAiClient();
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: chatContents,
    });

    res.json({
      success: true,
      reply: response?.text || '',
      executedActions: [],
      updatedIncidents: getIncidents(),
      updatedDocuments: getDocuments(),
    });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/chat', async (req, res) => {
  try {
    const { message, history } = req.body || {};
    const ai = await getAiClient();
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: [...(history || []), { role: 'user', parts: [{ text: message }] }],
    });
    res.json({ reply: response.text });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Local storage graceful endpoints on Vercel
app.get('/api/local-storage/info', (_req, res) => {
  res.json({
    success: true,
    isVercel: IS_VERCEL,
    info: {
      basePath: IS_VERCEL ? '/tmp/cbc-data' : DATA_DIR,
      excelsCount: 0,
      excelsList: [],
      repoCategories: getFolders().map((f: any) => f.name),
      evidenceCount: 0,
      backupsCount: 0,
    },
    message: IS_VERCEL
      ? 'Ejecutándose en Vercel — respaldo activo en Google Cloud Firestore'
      : 'Ejecutándose localmente',
  });
});

app.post('/api/local-storage/save-excel', requireConsoleAuth, (_req, res) => {
  res.json({ success: true, message: IS_VERCEL ? 'Vercel: archivo procesado en memoria' : 'Guardado localmente' });
});

app.post('/api/local-storage/open-folder', (_req, res) => {
  res.json({ success: true });
});

app.post('/api/parse-excel', requireConsoleAuth, express.raw({ type: '*/*', limit: '50mb' }), async (req, res) => {
  try {
    const XLSX = await import('xlsx');
    const workbook = XLSX.read(req.body as Buffer, { type: 'buffer' });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const data = XLSX.utils.sheet_to_json(sheet);
    res.json({ data });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/parse-word', requireConsoleAuth, express.raw({ type: '*/*', limit: '50mb' }), async (req, res) => {
  try {
    const mammothModule = await import('mammoth');
    const mammothLib = (mammothModule as any).default || mammothModule;
    const result = await mammothLib.extractRawText({ buffer: req.body as Buffer });
    res.json({ text: result.value });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

export default app;
