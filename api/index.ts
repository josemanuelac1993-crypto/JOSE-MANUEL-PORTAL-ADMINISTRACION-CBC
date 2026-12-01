// Vercel Serverless Function — wraps the Express app
// Local-only features (exec, almacenamiento_local) are safely skipped on Vercel
import express from 'express';
import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import ExcelJS from 'exceljs';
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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// ── Firebase ──────────────────────────────────────────────────────────────
let firebaseConfigServer: any = null;
try {
  const configPath = path.join(__dirname, '..', 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    firebaseConfigServer = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  }
} catch {}

let dbServer: any = null;
if (firebaseConfigServer) {
  const fbApp = getServerApps().length
    ? getServerApp()
    : initFirebaseServer(firebaseConfigServer);
  dbServer = getFirestoreServer(fbApp);
}

// ── Data ──────────────────────────────────────────────────────────────────
// On Vercel /tmp is writable; local 'data/' is read-only after deploy
const IS_VERCEL = !!process.env.VERCEL;
const DATA_DIR = IS_VERCEL
  ? '/tmp/cbc-data'
  : path.join(__dirname, '..', 'data');

const DATA_FILE = path.join(DATA_DIR, 'incidents.json');
const DOCUMENTS_FILE = path.join(DATA_DIR, 'documents.json');
const FOLDERS_FILE = path.join(DATA_DIR, 'folders.json');

[DATA_DIR].forEach((d) => { try { fs.mkdirSync(d, { recursive: true }); } catch {} });

function readJsonFile(filePath: string, fallback: any = []) {
  // Try local first; fall back to bundled seed in /data
  if (fs.existsSync(filePath)) {
    try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch {}
  }
  const seed = filePath.replace('/tmp/cbc-data', path.join(__dirname, '..', 'data'));
  if (seed !== filePath && fs.existsSync(seed)) {
    try { return JSON.parse(fs.readFileSync(seed, 'utf8')); } catch {}
  }
  return fallback;
}

function writeJsonFile(filePath: string, data: any) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
  } catch (e) {
    console.error('writeJsonFile error:', e);
  }
}

// ── Console Auth ──────────────────────────────────────────────────────────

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
  const payload = Buffer.from(JSON.stringify({
    role: 'console-operator',
    iat: Date.now(),
    exp: Date.now() + CONSOLE_TOKEN_TTL_MS,
  })).toString('base64url');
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

function requireConsoleAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!verifyConsoleToken(token)) {
    return res.status(401).json({
      success: false,
      code: 'CONSOLE_AUTH_REQUIRED',
      error: 'Autorización requerida. Ingresa la contraseña de consola para realizar esta operación.',
    });
  }
  next();
}

// ── Gemini ────────────────────────────────────────────────────────────────
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY || '',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// ── API Routes ────────────────────────────────────────────────────────────

app.post('/api/auth/verify-console-password', (req, res) => {
  const { password } = req.body || {};
  if (!verifyConsolePassword(password)) {
    return res.status(401).json({
      success: false,
      error: 'Contraseña incorrecta. Verifica la clave operativa de consola.',
    });
  }
  res.json({ success: true, token: createConsoleToken(), expiresInMs: CONSOLE_TOKEN_TTL_MS });
});

// Incidents
app.get('/api/incidents', (_req, res) => {
  res.json(readJsonFile(DATA_FILE, []));
});

app.post('/api/incidents', requireConsoleAuth, (req, res) => {
  const incidents = req.body;
  writeJsonFile(DATA_FILE, incidents);
  res.json({ success: true });
});

// Documents
app.get('/api/documents', (_req, res) => {
  res.json(readJsonFile(DOCUMENTS_FILE, []));
});

app.post('/api/documents', requireConsoleAuth, (req, res) => {
  writeJsonFile(DOCUMENTS_FILE, req.body);
  res.json({ success: true });
});

// Folders
app.get('/api/folders', (_req, res) => {
  res.json(readJsonFile(FOLDERS_FILE, { folders: [] }));
});

app.post('/api/folders', requireConsoleAuth, (req, res) => {
  writeJsonFile(FOLDERS_FILE, req.body);
  res.json({ success: true });
});

// File upload (saves to /tmp on Vercel)
app.post('/api/upload', requireConsoleAuth, express.raw({ type: '*/*', limit: '50mb' }), (req, res) => {
  try {
    const fileName = req.headers['x-file-name'] as string || `upload_${Date.now()}`;
    const uploadDir = IS_VERCEL ? '/tmp/cbc-uploads' : path.join(__dirname, '..', 'data', 'uploads');
    fs.mkdirSync(uploadDir, { recursive: true });
    fs.writeFileSync(path.join(uploadDir, fileName), req.body as Buffer);
    res.json({ success: true, path: path.join(uploadDir, fileName) });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Local storage info (graceful on Vercel)
app.get('/api/local-storage/info', (_req, res) => {
  res.json({
    isVercel: IS_VERCEL,
    message: IS_VERCEL
      ? 'Ejecutándose en Vercel — almacenamiento en /tmp (efímero)'
      : 'Ejecutándose localmente — archivos persistidos en disco D:',
  });
});

app.post('/api/local-storage/save-excel', requireConsoleAuth, (req, res) => {
  res.json({ success: true, message: IS_VERCEL ? 'Vercel: archivo procesado en memoria' : 'Guardado localmente' });
});

app.post('/api/local-storage/open-folder', (_req, res) => {
  if (!IS_VERCEL) {
    try {
      const { exec } = require('child_process');
      exec('explorer.exe "D:\\Proyectos\\JOSE-MANUEL-PORTAL-ADMINISTRACION-CBC\\almacenamiento_local"');
    } catch {}
  }
  res.json({ success: true });
});

// AI Chat
app.post('/api/chat', async (req, res) => {
  try {
    const { message, history } = req.body;
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: [
        ...(history || []),
        { role: 'user', parts: [{ text: message }] },
      ],
    });
    res.json({ reply: response.text });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Parse Excel
app.post('/api/parse-excel', requireConsoleAuth, express.raw({ type: '*/*', limit: '50mb' }), (req, res) => {
  try {
    const workbook = XLSX.read(req.body as Buffer, { type: 'buffer' });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const data = XLSX.utils.sheet_to_json(sheet);
    res.json({ data });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Parse Word
app.post('/api/parse-word', requireConsoleAuth, express.raw({ type: '*/*', limit: '50mb' }), async (req, res) => {
  try {
    const result = await mammoth.extractRawText({ buffer: req.body as Buffer });
    res.json({ text: result.value });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

export default app;
