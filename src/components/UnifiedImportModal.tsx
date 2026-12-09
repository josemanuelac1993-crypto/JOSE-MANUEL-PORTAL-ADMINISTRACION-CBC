import React, { useState, useRef, useEffect } from 'react';
import * as XLSX from 'xlsx';
import {
  X,
  Sparkles,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  CheckCircle2,
  Camera,
  HardDrive,
  Trash2,
  Eye,
  Save,
  RefreshCw,
  Download,
  Loader2,
  AlertCircle,
  HelpCircle,
  Wand2
} from 'lucide-react';
import { BRANCHES, Branch, MainSection, Severity, TAXONOMY } from '../types';
import { ParsedBatchRow, parseExcelWorkbookToIncidents, normalizeMonth } from '../utils/excelBatchParser';
import { extractImagesFromExcel, extractImagesFromDocx, ExtractedImage } from '../utils/excelImageExtractor';
import { compressImageFile } from '../utils/imageCompressor';
import { downloadOfficialExcelTemplate } from '../utils/excelTemplateGenerator';

interface UnifiedImportModalProps {
  onClose: () => void;
  onImportBatch: (incidents: any[], keepExisting: boolean) => Promise<void>;
  onBackupToDrive?: () => Promise<void>;
  hasDriveAccess?: boolean;
  initialDriveFile?: { buffer: ArrayBuffer; fileName: string } | null;
}

export const UnifiedImportModal: React.FC<UnifiedImportModalProps> = ({
  onClose,
  onImportBatch,
  onBackupToDrive,
  hasDriveAccess = false,
  initialDriveFile = null,
}) => {
  const [fileName, setFileName] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingStage, setLoadingStage] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [aiBadge, setAiBadge] = useState<string | null>(null);

  const [rows, setRows] = useState<ParsedBatchRow[]>([]);
  const [extractedImages, setExtractedImages] = useState<ExtractedImage[]>([]);
  const [selectedSheetFilter, setSelectedSheetFilter] = useState<string>('TODAS');
  const [selectedSectionFilter, setSelectedSectionFilter] = useState<string>('TODAS');
  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [keepExistingData, setKeepExistingData] = useState<boolean>(true);
  const [importing, setImporting] = useState(false);
  const [activeImagePickerRowId, setActiveImagePickerRowId] = useState<string | null>(null);
  const [previewZoomImage, setPreviewZoomImage] = useState<string | null>(null);
  const [backupStatus, setBackupStatus] = useState<string | null>(null);
  const [reclassifying, setReclassifying] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Auto-process file if passed directly from Google Drive
  useEffect(() => {
    if (initialDriveFile) {
      processBufferOrFile(initialDriveFile.buffer, initialDriveFile.fileName, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialDriveFile]);

  const classifyExcelRowsWithAI = async (parsedRows: ParsedBatchRow[], sourceName: string): Promise<{ rows: ParsedBatchRow[]; aiUsed: boolean }> => {
    if (parsedRows.length === 0) return { rows: parsedRows, aiUsed: false };
    try {
      const payloadRows = parsedRows.map(({ evidenceImages: _imgs, ...rest }) => rest);
      const res = await fetch('/api/ai/classify-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: sourceName, rows: payloadRows }),
      });
      const data = await res.json();
      if (data.success && Array.isArray(data.classifiedRows)) {
        const aiById = new Map<string, any>(data.classifiedRows.map((c: any) => [c.tempId, c]));
        const merged = parsedRows.map(orig => {
          const aiRow = aiById.get(orig.tempId);
          if (!aiRow) return orig;
          return {
            ...orig,
            title: aiRow.title || orig.title,
            mainSection: aiRow.mainSection || orig.mainSection,
            subSection: aiRow.subSection || orig.subSection,
            classificationType: aiRow.classificationType || orig.classificationType,
            item: aiRow.item || orig.item,
            branch: aiRow.branch || orig.branch,
            specificLocation: aiRow.specificLocation || orig.specificLocation,
            severity: aiRow.severity || orig.severity,
            status: aiRow.status || orig.status,
            actionsTaken: aiRow.actionsTaken || orig.actionsTaken,
            aiClassified: Boolean(aiRow.aiClassified),
          };
        });
        return { rows: merged, aiUsed: Boolean(data.aiUsed) };
      }
    } catch (err) {
      console.warn('Error in classify-batch, keeping parser taxonomy:', err);
    }
    return { rows: parsedRows, aiUsed: false };
  };

  const processBufferOrFile = async (
    buffer: ArrayBuffer,
    name: string,
    mimeType: string,
    originalFile?: File
  ) => {
    setLoading(true);
    setFileName(name);
    setErrorMsg(null);
    setAiSummary(null);
    setAiBadge(null);
    setRows([]);
    setExtractedImages([]);

    try {
      const lowerName = name.toLowerCase();
      const isExcel =
        lowerName.endsWith('.xlsx') ||
        lowerName.endsWith('.xls') ||
        lowerName.endsWith('.csv') ||
        mimeType.includes('spreadsheet') ||
        mimeType.includes('excel');

      if (isExcel) {
        // 1. Read workbook & extract embedded/cell-anchored photos
        setLoadingStage('Leyendo hojas de Excel y extrayendo fotos de cada celda...');
        const workbook = XLSX.read(buffer, { type: 'array' });
        setSheetNames(workbook.SheetNames);

        const images = await extractImagesFromExcel(buffer, workbook.SheetNames);
        setExtractedImages(images);

        const parsed = parseExcelWorkbookToIncidents(workbook, images);
        if (parsed.length === 0) {
          setErrorMsg('No se encontraron filas con novedades válidas en el archivo Excel.');
          return;
        }

        // 2. Refine every row's Title + Official Taxonomy with Gemini AI while keeping all photos intact
        setLoadingStage(`Clasificando ${parsed.length} novedades y generando títulos ejecutivos con IA...`);
        const { rows: finalRows, aiUsed } = await classifyExcelRowsWithAI(parsed, name);
        const stampedRows = finalRows.map(r => ({
          ...r,
          sourceDocument: {
            name,
            type: 'EXCEL' as const,
            analyzedByAI: aiUsed,
          },
        }));

        setRows(stampedRows as any);
        const totalFotos = stampedRows.reduce((acc, r) => acc + (r.evidenceImages?.length || 0), 0);
        setAiSummary(
          `Se procesaron ${stampedRows.length} novedades de "${name}" con ${totalFotos} foto(s) vinculada(s) directamente desde sus celdas${aiUsed ? ' y clasificación/títulos optimizados con IA' : ''}.`
        );
        setAiBadge(aiUsed ? 'IA + Fotos de Celdas' : 'Batch + Fotos de Celdas');
      } else {
        // Word (.docx/.doc), PDF, or Image
        setLoadingStage('Extrayendo texto e imágenes y analizando con Inteligencia Artificial...');
        const isDocx = lowerName.endsWith('.docx');
        const isImage = mimeType.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(lowerName);

        let docImages: ExtractedImage[] = [];
        if (isDocx) {
          docImages = await extractImagesFromDocx(buffer);
          setExtractedImages(docImages);
        }

        let fileData = '';
        if (originalFile && isImage) {
          fileData = await compressImageFile(originalFile);
          docImages = [{
            id: `uploaded-img-${Date.now()}`,
            name,
            mimeType: 'image/jpeg',
            dataUrl: fileData,
            isAnchoredToRow: true,
          }];
          setExtractedImages(docImages);
        } else {
          // Convert buffer to base64 data URL cleanly
          const bytes = new Uint8Array(buffer);
          let binary = '';
          const chunk = 0x8000;
          for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
          }
          const b64 = btoa(binary);
          const safeMime = mimeType || (isDocx
            ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            : lowerName.endsWith('.pdf')
              ? 'application/pdf'
              : 'application/octet-stream');
          fileData = `data:${safeMime};base64,${b64}`;
        }

        const response = await fetch('/api/ai/analyze-document', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileName: name,
            fileMimeType: mimeType,
            fileData,
          }),
        });
        const data = await response.json();
        if (!data.success || !data.result) {
          throw new Error(data.error || 'Error al analizar el archivo con IA.');
        }

        const resObj = data.result;
        const detectedMonth = normalizeMonth(resObj.detectedMonth || 'AGOSTO');
        const detectedYear = resObj.detectedYear || 2026;
        const srcType: 'PDF' | 'WORD' | 'IMAGEN' = lowerName.endsWith('.pdf')
          ? 'PDF'
          : isImage
            ? 'IMAGEN'
            : 'WORD';

        const aiRows: ParsedBatchRow[] = (resObj.incidents || []).map((inc: any, idx: number) => {
          const attachedImgs: string[] = [];
          if (isImage && fileData) {
            attachedImgs.push(fileData);
          } else if (docImages[idx]) {
            attachedImgs.push(docImages[idx].dataUrl);
          } else if (idx === 0 && docImages.length > 0 && (resObj.incidents || []).length === 1) {
            attachedImgs.push(...docImages.map(d => d.dataUrl));
          }

          return {
            tempId: `ai-${Date.now()}-${idx}`,
            selected: true,
            rowNumber: idx + 1,
            sheetName: srcType,
            code: `IA-${String(idx + 1).padStart(3, '0')}`,
            mainSection: inc.mainSection || 'SEGURIDAD_FISICA',
            subSection: inc.subSection || 'SECURITY',
            classificationType: inc.classificationType || 'Condiciones Subestándares',
            item: inc.item || 'OTROS 2',
            branch: inc.branch || 'Tesalia Planta Gye',
            specificLocation: inc.specificLocation || 'Instalaciones Generales',
            title: inc.title || 'Novedad detectada por IA',
            description: inc.description || '',
            timestamp: inc.timestamp || new Date().toISOString(),
            month: detectedMonth,
            year: detectedYear,
            severity: inc.severity || 'MEDIA',
            status: inc.status || 'EN_GESTION',
            reportedToLegio: Boolean(inc.reportedToLegio),
            legioTicketNumber: inc.legioTicketNumber || '',
            cctvCaseResolved: Boolean(inc.cctvCaseResolved) || attachedImgs.length > 0,
            operatorName: 'Operador de Consola',
            actionsTaken: inc.actionsTaken || '',
            evidenceImages: attachedImgs,
            aiClassified: true,
            sourceDocument: {
              name,
              type: srcType,
              analyzedByAI: true,
            },
          } as ParsedBatchRow;
        });

        setSheetNames([srcType]);
        setRows(aiRows);
        setAiSummary(resObj.summary || `Se analizaron ${aiRows.length} novedades desde "${name}".`);
        setAiBadge(`Análisis IA (${srcType})`);
      }
    } catch (err: any) {
      console.error('Error processing unified file:', err);
      setErrorMsg(err.message || 'Ocurrió un error al procesar el archivo.');
    } finally {
      setLoading(false);
      setLoadingStage('');
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0];
    if (!selected) return;
    const buffer = await selected.arrayBuffer();
    await processBufferOrFile(buffer, selected.name, selected.type, selected);
    e.target.value = '';
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    const dropped = e.dataTransfer.files?.[0];
    if (!dropped) return;
    const buffer = await dropped.arrayBuffer();
    await processBufferOrFile(buffer, dropped.name, dropped.type, dropped);
  };

  const handleLoadSample = async (sampleType: 'WORD_SECURITY' | 'PDF_MATRIZ' | 'EXCEL_SSOMA') => {
    let mockContent = '';
    let mockName = '';
    let mockType = 'application/pdf';

    if (sampleType === 'WORD_SECURITY') {
      mockName = 'Reporte_Semanal_Novedades_Tesalia.docx';
      mockType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      mockContent = `
        INFORME DE NOVEDADES OPERATIVAS - TESALIA CBC
        ADMINISTRADOR: JOSÉ MANUEL ARGUELLO COLOMA
        PERÍODO: 10 AL 16 DE AGOSTO 2026
        
        1. SUCURSAL: Ag. Gye Norte
        HECHO: Vehículo distribuidor furgón blanco sin candado de seguridad en bahía de despacho.
        CLASIFICACIÓN: Actos Subestándares - VEHICULOS ABIERTOS O SIN SEGURO.
        MEDIDA TOMADA: Guardia notificó a conductor y colocó precinto de seguridad.
        
        2. SUCURSAL: Tesalia Planta Gye
        HECHO: Chapa antipánico con traba rota en puerta de emergencia de Nave Envasado B.
        CLASIFICACIÓN: Condiciones Subestándares - FALLA DE PUERTAS Y VENTANAS (CHAPAS, OTROS).
        MEDIDA TOMADA: Se envió personal de cerrajería y se levantó ticket LEGIO LEG-88201.
        
        3. SUCURSAL: Planta Milagro
        HECHO: Falla en reflector perimetral norte por cableado sulfatado.
        CLASIFICACIÓN: Condiciones Subestándares - FALLA DE ILUMINACIÓN (INTERNA Y EXTERNA).
        MEDIDA TOMADA: Reparado por técnico eléctrico el mismo día.
      `;
    } else if (sampleType === 'EXCEL_SSOMA') {
      mockName = 'Inspeccion_SSOMA_Plantas_CBC_2026.xlsx';
      mockType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      mockContent = `
        Sucursal, Área, Clasificación, Novedad, Acciones
        Planta Machala, Envasado Línea 1, Actos de Seguridad y Salud Ocupacional, Operario operando faja transportadora sin guantes ni casco de seguridad, Se detuvo actividad y se le entregó EPP normativo.
        Tesalia Planta Gye, Bodega Químicos, Condiciones Subestándares Safety, Extintor PQS de 10kg vencido y sin tarjeta de inspección mensual, Reportado con ticket LEGIO para cambio urgente.
        Ag. Gye Sur, Patio de Carga, Actos de Sistema Medio Ambiental, Derrame de lubricante de montacargas en piso de concreto sin kit antiderrame, Se aplicó aserrín y se limpió el área.
        Planta Milagro, Calderas, Condiciones Subestándares Safety, Falla en sensor de temperatura y conato de recalentamiento, Se activó protocolo de enfriamiento y brigada interna.
      `;
    } else {
      mockName = 'Reporte_Mensual_Security_Tesalia_Agosto.pdf';
      mockType = 'application/pdf';
      mockContent = `
        UNIDAD: TESALIA CBC - PERIODO 2026 - AGOSTO
        RESPONSABLE: JOSÉ MANUEL ARGUELLO COLOMA
        INCIDENTES DE SECURITY:
        1. Sucursal: Ag. Gye Norte - Falla de alumbrado exterior en zona de carga. Reflectores averiados por cortocircuito. Condición Subestándar: FALLA DE ILUMINACIÓN (INTERNA Y EXTERNA).
        2. Sucursal: Planta Milagro - Portón perimetral con chapa destrabada y sin candado de seguridad al cambio de turno 22:00. Condición Subestándar: FALLA DE PUERTAS Y VENTANAS (CHAPAS, OTROS).
        3. Sucursal: Tesalia Planta Gye - Personal transportista externo ingresó sin pase de seguridad verbalmente autorizado por chofer. Acto Subestándar: AUTORIZACIÓN DE SALIDA DE MATERIAL EN FORMA VERBAL.
        4. Sucursal: Ag. Manta - Camión distribuidor con cerradura de furgón abierta en bahía 2. Acto Subestándar: VEHICULOS ABIERTOS O SIN SEGURO.
      `;
    }

    setLoading(true);
    setFileName(mockName);
    setLoadingStage('Analizando plantilla de ejemplo con IA...');
    setErrorMsg(null);
    setAiSummary(null);

    try {
      const res = await fetch('/api/ai/analyze-document', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: mockName,
          fileMimeType: mockType,
          fileText: mockContent,
        }),
      });
      const data = await res.json();
      if (!data.success || !data.result) throw new Error(data.error || 'Error al analizar ejemplo');
      const resObj = data.result;
      const detectedMonth = normalizeMonth(resObj.detectedMonth || 'AGOSTO');
      const detectedYear = resObj.detectedYear || 2026;
      const sampleRows: ParsedBatchRow[] = (resObj.incidents || []).map((inc: any, idx: number) => ({
        tempId: `sample-${Date.now()}-${idx}`,
        selected: true,
        rowNumber: idx + 1,
        sheetName: 'EJEMPLO',
        code: `IA-${String(idx + 1).padStart(3, '0')}`,
        mainSection: inc.mainSection || 'SEGURIDAD_FISICA',
        subSection: inc.subSection || 'SECURITY',
        classificationType: inc.classificationType || 'Condiciones Subestándares',
        item: inc.item || 'OTROS 2',
        branch: inc.branch || 'Tesalia Planta Gye',
        specificLocation: inc.specificLocation || 'Instalaciones Generales',
        title: inc.title || 'Novedad de ejemplo',
        description: inc.description || '',
        timestamp: inc.timestamp || new Date().toISOString(),
        month: detectedMonth,
        year: detectedYear,
        severity: inc.severity || 'MEDIA',
        status: inc.status || 'EN_GESTION',
        reportedToLegio: Boolean(inc.reportedToLegio),
        legioTicketNumber: inc.legioTicketNumber || '',
        cctvCaseResolved: Boolean(inc.cctvCaseResolved),
        operatorName: 'Operador de Consola',
        actionsTaken: inc.actionsTaken || '',
        evidenceImages: [],
        aiClassified: true,
      }));
      setRows(sampleRows);
      setAiSummary(resObj.summary);
      setAiBadge('Ejemplo analizado con IA');
    } catch (err: any) {
      setErrorMsg(err.message || 'Error al cargar ejemplo.');
    } finally {
      setLoading(false);
      setLoadingStage('');
    }
  };

  const handleReclassifyWithAI = async () => {
    if (rows.length === 0 || reclassifying) return;
    setReclassifying(true);
    try {
      const { rows: updated, aiUsed } = await classifyExcelRowsWithAI(rows, fileName || 'Reporte');
      setRows(updated);
      if (aiUsed) {
        setAiBadge('Re-clasificado con IA');
      }
    } finally {
      setReclassifying(false);
    }
  };

  const handleToggleSelectAll = (checked: boolean) => {
    setRows(prev => prev.map(r => ({ ...r, selected: checked })));
  };

  const handleToggleSelectRow = (tempId: string) => {
    setRows(prev => prev.map(r => (r.tempId === tempId ? { ...r, selected: !r.selected } : r)));
  };

  const handleUpdateRow = (tempId: string, field: keyof ParsedBatchRow, value: any) => {
    setRows(prev => prev.map(r => {
      if (r.tempId !== tempId) return r;
      if (field === 'mainSection') {
        const nextMain = value as MainSection;
        const firstGroup = TAXONOMY.find(t => t.mainSection === nextMain);
        if (firstGroup) {
          return {
            ...r,
            mainSection: nextMain,
            subSection: firstGroup.subSection,
            classificationType: firstGroup.classificationType,
            item: firstGroup.items[0],
          };
        }
      }
      if (field === 'item') {
        const group = TAXONOMY.find(t => t.items.includes(value));
        if (group) {
          return {
            ...r,
            mainSection: group.mainSection,
            subSection: group.subSection,
            classificationType: group.classificationType,
            item: value,
          };
        }
      }
      return { ...r, [field]: value };
    }));
  };

  const handleAssignExtractedImage = async (tempId: string, dataUrl: string) => {
    setRows(prev => prev.map(r => {
      if (r.tempId !== tempId) return r;
      const images = Array.isArray(r.evidenceImages) ? [...r.evidenceImages] : [];
      if (!images.includes(dataUrl)) {
        images.push(dataUrl);
      }
      return { ...r, evidenceImages: images };
    }));
    setActiveImagePickerRowId(null);
  };

  const handleRemoveImageFromRow = (tempId: string, imgIdx: number) => {
    setRows(prev => prev.map(r => {
      if (r.tempId !== tempId) return r;
      const images = [...r.evidenceImages];
      images.splice(imgIdx, 1);
      return { ...r, evidenceImages: images };
    }));
  };

  const handleCustomPhotoToRow = async (e: React.ChangeEvent<HTMLInputElement>, tempId: string) => {
    const photoFile = e.target.files?.[0];
    if (!photoFile) return;

    try {
      const optimized = await compressImageFile(photoFile);
      setRows(prev => prev.map(r => {
        if (r.tempId !== tempId) return r;
        return { ...r, evidenceImages: [...r.evidenceImages, optimized] };
      }));
    } catch (err) {
      console.error('Error optimizing photo:', err);
    } finally {
      e.target.value = '';
    }
  };

  const handleExecuteImport = async () => {
    const selectedRows = rows.filter(r => r.selected);
    if (selectedRows.length === 0) return;

    setImporting(true);
    try {
      if (hasDriveAccess && onBackupToDrive) {
        setBackupStatus('Creando respaldo de seguridad en Google Drive...');
        await onBackupToDrive();
      }
      await onImportBatch(selectedRows, keepExistingData);
      onClose();
    } catch (err: any) {
      console.error('Error executing unified import:', err);
      setErrorMsg('Error durante la importación: ' + (err.message || 'Verifique los datos.'));
    } finally {
      setImporting(false);
      setBackupStatus(null);
    }
  };

  const filteredRows = rows.filter(r => {
    const matchSheet = selectedSheetFilter === 'TODAS' || r.sheetName === selectedSheetFilter;
    const matchSection = selectedSectionFilter === 'TODAS' || r.mainSection === selectedSectionFilter;
    return matchSheet && matchSection;
  });

  const selectedCount = rows.filter(r => r.selected).length;
  const securityCount = rows.filter(r => r.mainSection === 'SEGURIDAD_FISICA').length;
  const ssomaCount = rows.filter(r => r.mainSection === 'SSOMA').length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-200">
      <div
        className="bg-white border border-slate-200 rounded-3xl w-full max-w-6xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden text-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-teal-600 to-emerald-600 text-white flex items-center justify-center shadow-sm">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-black tracking-tight text-slate-900">
                  Carga Unificada IA + Batch (Excel, Word, PDF y Fotos)
                </h2>
                <span className="text-[10px] bg-teal-100 text-teal-800 font-bold px-2 py-0.5 rounded-full border border-teal-300">
                  Fotos de Celdas + Clasificación IA
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Extrae automáticamente las fotos incrustadas en cada celda de Excel/Word y clasifica títulos y taxonomía oficial con Inteligencia Artificial.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={downloadOfficialExcelTemplate}
              className="inline-flex items-center gap-1.5 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold px-3 py-1.5 rounded-xl border border-slate-300 shadow-2xs transition-colors"
              title="Descargar Plantilla Base Excel (.xlsx)"
            >
              <Download className="w-3.5 h-3.5 text-emerald-600" />
              <span className="hidden sm:inline">Plantilla Base (.xlsx)</span>
              <span className="sm:hidden">Plantilla</span>
            </button>

            <button
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-200 rounded-xl transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {loading ? (
            <div className="border-2 border-dashed border-teal-400 bg-teal-50/40 rounded-3xl p-14 flex flex-col items-center justify-center text-center gap-3">
              <Loader2 className="w-11 h-11 text-teal-600 animate-spin" />
              <div className="text-sm font-black text-slate-900">
                {loadingStage || 'Procesando documento con IA y extrayendo evidencias...'}
              </div>
              <p className="text-xs text-slate-600 max-w-md">
                {fileName && <strong>{fileName}: </strong>}
                Alineando filas exactas, capturando fotos incrustadas y asignando títulos y taxonomía oficial de Tesalia CBC.
              </p>
            </div>
          ) : rows.length === 0 ? (
            <div className="space-y-5">
              {errorMsg && (
                <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-rose-800 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2.5">
                    <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
                    <span className="font-bold">{errorMsg}</span>
                  </div>
                  <button
                    onClick={() => {
                      setFileName(null);
                      setErrorMsg(null);
                    }}
                    className="px-3 py-1 bg-rose-600 text-white rounded-lg font-bold shrink-0"
                  >
                    Limpiar
                  </button>
                </div>
              )}

              {/* Template Banner */}
              <div className="bg-gradient-to-r from-emerald-50 via-teal-50/70 to-blue-50 border border-emerald-200/90 rounded-2xl p-4 flex flex-col sm:flex-row items-center justify-between gap-4 shadow-2xs">
                <div className="flex items-center gap-3.5">
                  <div className="w-11 h-11 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                    <Download className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h4 className="text-xs font-black text-slate-900">
                        Plantilla Oficial Excel (.xlsx) para Carga Batch + IA
                      </h4>
                      <span className="bg-emerald-100 text-emerald-800 text-[10px] px-2 py-0.5 rounded-full font-bold border border-emerald-300">
                        Recomendado
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                      Pega tus fotos dentro de la columna IMAGEN; el sistema extrae cada foto por fila y la IA perfecciona títulos y clasificación.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={downloadOfficialExcelTemplate}
                  className="shrink-0 inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-4 py-2 rounded-xl shadow-xs transition-transform hover:scale-102"
                >
                  <Download className="w-4 h-4" />
                  <span>Descargar Plantilla Base</span>
                </button>
              </div>

              {/* Unified Dropzone */}
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-teal-400 hover:border-teal-600 bg-teal-50/30 hover:bg-teal-50/60 transition-all rounded-3xl p-10 flex flex-col items-center justify-center text-center cursor-pointer group"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv,.docx,.doc,.pdf,image/*"
                  onChange={handleFileSelect}
                  className="hidden"
                />
                <div className="flex items-center gap-3 mb-4">
                  <div className="p-3 bg-emerald-100 text-emerald-700 rounded-xl border border-emerald-200 group-hover:scale-105 transition-transform">
                    <FileSpreadsheet className="w-6 h-6" />
                  </div>
                  <div className="p-3 bg-blue-100 text-blue-700 rounded-xl border border-blue-200 group-hover:scale-105 transition-transform">
                    <FileText className="w-6 h-6" />
                  </div>
                  <div className="p-3 bg-red-100 text-red-600 rounded-xl border border-red-200 group-hover:scale-105 transition-transform">
                    <FileText className="w-6 h-6" />
                  </div>
                  <div className="p-3 bg-purple-100 text-purple-600 rounded-xl border border-purple-200 group-hover:scale-105 transition-transform">
                    <ImageIcon className="w-6 h-6" />
                  </div>
                </div>

                <h3 className="text-base font-black text-slate-900 mb-1">
                  Arrastra o selecciona tu archivo Excel (.xlsx), Word (.docx), PDF o Foto
                </h3>
                <p className="text-xs text-slate-600 max-w-xl mb-4 leading-relaxed">
                  Combinamos lo mejor de ambos motores: lectura precisa de <strong>fotos incrustadas en celdas</strong> + análisis pericial de <strong>IA para títulos y clasificación exacta</strong>.
                </p>
                <span className="bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold px-5 py-2.5 rounded-xl shadow-xs transition-colors inline-flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-teal-400" />
                  Examinar Archivo (Excel / Word / PDF / Foto)
                </span>
              </div>

              {/* Quick Sample Templates */}
              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200">
                <div className="text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-2.5 flex items-center gap-1.5">
                  <HelpCircle className="w-3.5 h-3.5 text-amber-600" />
                  ¿Quieres probar con un reporte de ejemplo?
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                  <button
                    type="button"
                    onClick={() => handleLoadSample('WORD_SECURITY')}
                    className="p-2.5 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl text-left transition-colors flex items-center gap-2.5 shadow-2xs"
                  >
                    <FileText className="w-4 h-4 text-blue-600 shrink-0" />
                    <div className="overflow-hidden">
                      <span className="font-bold text-slate-900 block truncate">Reporte_Novedades.docx</span>
                      <span className="text-[10px] text-slate-500">Ejemplo en Word con IA</span>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleLoadSample('PDF_MATRIZ')}
                    className="p-2.5 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl text-left transition-colors flex items-center gap-2.5 shadow-2xs"
                  >
                    <FileText className="w-4 h-4 text-red-600 shrink-0" />
                    <div className="overflow-hidden">
                      <span className="font-bold text-slate-900 block truncate">Reporte_Security.pdf</span>
                      <span className="text-[10px] text-slate-500">4 Novedades Security & KPI</span>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleLoadSample('EXCEL_SSOMA')}
                    className="p-2.5 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl text-left transition-colors flex items-center gap-2.5 shadow-2xs"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />
                    <div className="overflow-hidden">
                      <span className="font-bold text-slate-900 block truncate">Inspeccion_SSOMA.xlsx</span>
                      <span className="text-[10px] text-slate-500">4 Novedades Safety & SMA</span>
                    </div>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* File Info & Reclassify Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 p-4 bg-teal-50/60 border border-teal-200 rounded-2xl">
                <div className="flex items-center gap-3">
                  <Sparkles className="w-5 h-5 text-teal-600 shrink-0" />
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-black text-slate-900">{fileName}</span>
                      {aiBadge && (
                        <span className="text-[10px] bg-teal-100 text-teal-800 border border-teal-300 px-2 py-0.5 rounded-full font-bold">
                          ✓ {aiBadge}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] text-slate-600 block mt-0.5">
                      {aiSummary || `${rows.length} novedades detectadas • ${extractedImages.length} imágenes encontradas`}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleReclassifyWithAI}
                    disabled={reclassifying}
                    className="inline-flex items-center gap-1.5 text-xs text-teal-800 hover:text-teal-950 bg-white hover:bg-teal-50 border border-teal-300 px-3 py-1.5 rounded-xl font-bold transition-colors disabled:opacity-50"
                    title="Volver a ejecutar análisis de títulos y clasificación con IA"
                  >
                    <Wand2 className={`w-3.5 h-3.5 ${reclassifying ? 'animate-spin' : ''}`} />
                    <span>{reclassifying ? 'Re-analizando...' : 'Re-clasificar con IA'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setFileName(null);
                      setRows([]);
                      setExtractedImages([]);
                      setAiSummary(null);
                      setErrorMsg(null);
                    }}
                    className="text-xs text-slate-600 hover:text-slate-900 bg-white hover:bg-slate-100 border border-slate-300 px-3 py-1.5 rounded-xl font-bold transition-colors"
                  >
                    Cambiar archivo
                  </button>
                </div>
              </div>

              {errorMsg && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 font-bold flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {/* Extracted Images Ribbon */}
              {extractedImages.length > 0 && (
                <div className="p-3.5 bg-amber-50/70 border border-amber-200 rounded-2xl space-y-2.5">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <span className="text-xs font-black text-amber-950 flex items-center gap-1.5">
                      <Camera className="w-4 h-4 text-amber-700" />
                      Fotos extraídas del archivo ({extractedImages.length})
                    </span>

                    <button
                      type="button"
                      onClick={() => {
                        extractedImages.forEach((img, idx) => {
                          if (rows[idx]) {
                            handleAssignExtractedImage(rows[idx].tempId, img.dataUrl);
                          }
                        });
                      }}
                      className="bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold px-3 py-1 rounded-lg shadow-2xs transition-colors"
                    >
                      ⚡ Auto-asignar fotos 1 a 1
                    </button>
                  </div>

                  <div className="flex items-center gap-2.5 overflow-x-auto pb-1">
                    {extractedImages.map((img) => (
                      <div
                        key={img.id}
                        className="flex flex-col items-center gap-1 shrink-0 p-1.5 bg-white border border-amber-300 rounded-xl shadow-2xs"
                      >
                        <div className="relative group w-20 h-14 rounded-lg overflow-hidden border border-slate-200 bg-slate-100">
                          <img src={img.dataUrl} alt={img.name} className="w-full h-full object-cover" />
                          <button
                            type="button"
                            onClick={() => setPreviewZoomImage(img.dataUrl)}
                            className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white transition-opacity"
                            title="Ampliar imagen"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                        </div>
                        <select
                          className="text-[10px] bg-slate-50 border border-slate-300 rounded px-1 py-0.5 w-20 font-bold text-slate-800"
                          defaultValue=""
                          onChange={(e) => {
                            const targetId = e.target.value;
                            if (targetId) {
                              handleAssignExtractedImage(targetId, img.dataUrl);
                              e.target.value = '';
                            }
                          }}
                        >
                          <option value="">Vincular...</option>
                          {rows.map((r, rIdx) => (
                            <option key={r.tempId} value={r.tempId}>
                              #{rIdx + 1}: {r.title.slice(0, 14)}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Filters & Selection Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-slate-700">Filtros:</span>

                  {sheetNames.length > 1 && (
                    <select
                      value={selectedSheetFilter}
                      onChange={(e) => setSelectedSheetFilter(e.target.value)}
                      className="bg-white border border-slate-300 rounded-lg px-2.5 py-1 text-slate-800 font-medium"
                    >
                      <option value="TODAS">Todas las hojas ({sheetNames.length})</option>
                      {sheetNames.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                  )}

                  <div className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200">
                    <button
                      type="button"
                      onClick={() => setSelectedSectionFilter('TODAS')}
                      className={`px-2 py-1 rounded-md text-[11px] font-bold ${
                        selectedSectionFilter === 'TODAS' ? 'bg-white shadow-2xs text-slate-900' : 'text-slate-600'
                      }`}
                    >
                      Todas ({rows.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedSectionFilter('SEGURIDAD_FISICA')}
                      className={`px-2 py-1 rounded-md text-[11px] font-bold ${
                        selectedSectionFilter === 'SEGURIDAD_FISICA' ? 'bg-white shadow-2xs text-red-600' : 'text-slate-600'
                      }`}
                    >
                      Seguridad Física ({securityCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedSectionFilter('SSOMA')}
                      className={`px-2 py-1 rounded-md text-[11px] font-bold ${
                        selectedSectionFilter === 'SSOMA' ? 'bg-white shadow-2xs text-emerald-600' : 'text-slate-600'
                      }`}
                    >
                      SSOMA ({ssomaCount})
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleToggleSelectAll(true)}
                    className="text-[11px] text-teal-700 hover:text-teal-900 font-bold"
                  >
                    Seleccionar todas
                  </button>
                  <span className="text-slate-300">|</span>
                  <button
                    onClick={() => handleToggleSelectAll(false)}
                    className="text-[11px] text-slate-500 hover:text-slate-700 font-bold"
                  >
                    Deseleccionar
                  </button>
                  <span className="bg-slate-200 text-slate-700 px-2 py-0.5 rounded-full font-mono text-[10px] font-bold">
                    {selectedCount} seleccionadas
                  </span>
                </div>
              </div>

              {/* Editable Review Table */}
              <div className="border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
                <div className="overflow-x-auto max-h-[430px]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-100 border-b border-slate-200 text-slate-700 font-black uppercase text-[10px] sticky top-0 z-10">
                      <tr>
                        <th className="p-3 w-8 text-center">Sel.</th>
                        <th className="p-3 w-36">Unidad & Ubicación</th>
                        <th className="p-3 w-56">Título & Clasificación IA</th>
                        <th className="p-3 min-w-[210px]">Descripción del Incidente</th>
                        <th className="p-3 w-44">Informa & Acción</th>
                        <th className="p-3 w-28">Estado / Sev.</th>
                        <th className="p-3 w-28 text-center">Foto Evidencia</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {filteredRows.map((row) => {
                        const availableItems = TAXONOMY
                          .filter(t => t.mainSection === row.mainSection)
                          .flatMap(t => t.items);

                        return (
                          <tr
                            key={row.tempId}
                            className={`hover:bg-slate-50 transition-colors ${!row.selected ? 'opacity-40 bg-slate-50/50' : ''}`}
                          >
                            {/* Checkbox */}
                            <td className="p-3 text-center align-top">
                              <input
                                type="checkbox"
                                checked={row.selected}
                                onChange={() => handleToggleSelectRow(row.tempId)}
                                className="rounded border-slate-300 text-red-600 focus:ring-red-500 cursor-pointer w-4 h-4 mt-1"
                              />
                            </td>

                            {/* Branch & Location */}
                            <td className="p-3 space-y-1.5 align-top">
                              <select
                                value={row.branch}
                                onChange={(e) => handleUpdateRow(row.tempId, 'branch', e.target.value as Branch)}
                                className="w-full text-[11px] font-bold rounded bg-slate-50 border border-slate-200 p-1"
                              >
                                {BRANCHES.map(b => (
                                  <option key={b} value={b}>{b}</option>
                                ))}
                              </select>
                              <input
                                type="text"
                                value={row.specificLocation}
                                placeholder="Área / Piso"
                                onChange={(e) => handleUpdateRow(row.tempId, 'specificLocation', e.target.value)}
                                className="w-full text-[10px] text-slate-600 p-1 bg-white border border-slate-200 rounded"
                              />
                              <span className="text-[10px] text-slate-500 font-mono block">
                                {row.month} • {new Date(row.timestamp).toLocaleDateString('es-EC')}
                              </span>
                            </td>

                            {/* Editable Title + Section + Taxonomy Item */}
                            <td className="p-3 space-y-1.5 align-top">
                              <input
                                type="text"
                                value={row.title}
                                onChange={(e) => handleUpdateRow(row.tempId, 'title', e.target.value)}
                                placeholder="Título de la novedad"
                                className="w-full text-xs font-black text-slate-900 p-1.5 bg-teal-50/40 border border-teal-200 rounded focus:outline-none focus:border-teal-500"
                              />
                              <div className="flex items-center gap-1">
                                <select
                                  value={row.mainSection}
                                  onChange={(e) => handleUpdateRow(row.tempId, 'mainSection', e.target.value as MainSection)}
                                  className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                                    row.mainSection === 'SEGURIDAD_FISICA'
                                      ? 'bg-red-50 text-red-700 border-red-200'
                                      : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  }`}
                                >
                                  <option value="SEGURIDAD_FISICA">Seg. Física</option>
                                  <option value="SSOMA">SSOMA</option>
                                </select>
                                <span className="text-[10px] text-slate-500 font-mono truncate">
                                  {row.subSection}
                                </span>
                              </div>
                              <select
                                value={availableItems.includes(row.item) ? row.item : availableItems[0] || row.item}
                                onChange={(e) => handleUpdateRow(row.tempId, 'item', e.target.value)}
                                className="w-full text-[10px] font-bold text-slate-800 bg-white border border-slate-200 rounded p-1"
                              >
                                {!availableItems.includes(row.item) && (
                                  <option value={row.item}>{row.item}</option>
                                )}
                                {availableItems.map(it => (
                                  <option key={it} value={it}>{it}</option>
                                ))}
                              </select>
                            </td>

                            {/* Description */}
                            <td className="p-3 space-y-1 align-top">
                              <textarea
                                rows={3}
                                value={row.description}
                                onChange={(e) => handleUpdateRow(row.tempId, 'description', e.target.value)}
                                className="w-full text-xs text-slate-800 p-1.5 bg-slate-50/80 border border-slate-200 rounded resize-none"
                              />
                              <div className="text-[10px] text-slate-500 flex items-center justify-between">
                                <span className="font-mono">{row.code}</span>
                                {row.aiClassified && (
                                  <span className="text-teal-700 font-bold">✨ IA</span>
                                )}
                              </div>
                            </td>

                            {/* Informa & Actions */}
                            <td className="p-3 space-y-1 align-top">
                              <input
                                type="text"
                                value={row.operatorName || ''}
                                placeholder="Nombre informante"
                                onChange={(e) => handleUpdateRow(row.tempId, 'operatorName', e.target.value)}
                                className="w-full text-[11px] p-1 bg-white border border-slate-200 rounded font-medium"
                              />
                              <textarea
                                rows={2}
                                value={row.actionsTaken || ''}
                                placeholder="Acción adoptada"
                                onChange={(e) => handleUpdateRow(row.tempId, 'actionsTaken', e.target.value)}
                                className="w-full text-[10px] p-1 bg-slate-50/70 border border-slate-200 rounded resize-none text-slate-700"
                              />
                            </td>

                            {/* Status & Severity */}
                            <td className="p-3 space-y-1.5 align-top">
                              <select
                                value={row.status}
                                onChange={(e) => handleUpdateRow(row.tempId, 'status', e.target.value)}
                                className="w-full text-[10px] font-bold rounded p-1 bg-slate-50 border border-slate-200"
                              >
                                <option value="ABIERTO">Abierto</option>
                                <option value="EN_GESTION">En Gestión</option>
                                <option value="RESUELTO">Resuelto</option>
                                <option value="REPORTADO_LEGIO">Reportado Legio</option>
                              </select>
                              <select
                                value={row.severity}
                                onChange={(e) => handleUpdateRow(row.tempId, 'severity', e.target.value as Severity)}
                                className="w-full text-[10px] font-bold rounded p-1 bg-slate-50 border border-slate-200"
                              >
                                <option value="BAJA">Baja</option>
                                <option value="MEDIA">Media</option>
                                <option value="ALTA">Alta</option>
                                <option value="CRÍTICA">Crítica</option>
                              </select>
                            </td>

                            {/* Evidence Photo Assignment */}
                            <td className="p-3 text-center align-top">
                              {row.evidenceImages.length > 0 ? (
                                <div className="space-y-1">
                                  <span className="inline-flex items-center gap-1 text-[9px] font-black text-emerald-800 bg-emerald-50 border border-emerald-300 px-1.5 py-0.5 rounded-full">
                                    ✓ {row.evidenceImages.length} foto(s)
                                  </span>
                                  <div className="flex items-center justify-center gap-1 flex-wrap">
                                    {row.evidenceImages.map((img, imgIdx) => (
                                      <div key={imgIdx} className="relative group w-12 h-10 rounded-lg overflow-hidden border-2 border-emerald-500 shadow-xs bg-slate-100">
                                        <img src={img} alt="Foto" className="w-full h-full object-cover" />
                                        <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 flex items-center justify-center gap-0.5 transition-opacity">
                                          <button
                                            type="button"
                                            onClick={() => setPreviewZoomImage(img)}
                                            className="p-0.5 bg-white text-slate-800 rounded"
                                            title="Ampliar"
                                          >
                                            <Eye className="w-3 h-3" />
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => handleRemoveImageFromRow(row.tempId, imgIdx)}
                                            className="p-0.5 bg-rose-600 text-white rounded"
                                            title="Eliminar"
                                          >
                                            <Trash2 className="w-3 h-3" />
                                          </button>
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => setActiveImagePickerRowId(row.tempId)}
                                    className="text-[10px] text-teal-700 hover:text-teal-900 font-bold block mx-auto hover:underline"
                                  >
                                    + Cambiar
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setActiveImagePickerRowId(row.tempId)}
                                  className="text-[10px] bg-slate-100 hover:bg-teal-50 hover:text-teal-700 text-slate-700 border border-slate-300 hover:border-teal-400 px-2 py-1 rounded-lg font-bold flex items-center gap-1 mx-auto transition-colors"
                                >
                                  <Camera className="w-3 h-3 text-teal-600" />
                                  <span>Asignar</span>
                                </button>
                              )}

                              <label className="text-[10px] text-slate-400 hover:text-slate-700 cursor-pointer block mt-1 font-medium">
                                <span>+ subir foto</span>
                                <input
                                  type="file"
                                  accept="image/*"
                                  onChange={(e) => handleCustomPhotoToRow(e, row.tempId)}
                                  className="hidden"
                                />
                              </label>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Preservation Strategy */}
              <div className="p-4 bg-emerald-50/60 border border-emerald-200 rounded-2xl space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span className="text-xs font-black text-slate-900">
                      Preservación y Resguardo de Información Previa
                    </span>
                  </div>
                  {hasDriveAccess && (
                    <span className="text-[10px] text-emerald-700 font-bold bg-emerald-100 px-2 py-0.5 rounded-full border border-emerald-300 flex items-center gap-1">
                      <HardDrive className="w-3 h-3" /> Respaldo en Google Drive Activado
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <label className={`p-3 rounded-xl border-2 flex items-start gap-3 cursor-pointer transition-all ${
                    keepExistingData
                      ? 'border-emerald-600 bg-white shadow-2xs text-slate-900'
                      : 'border-slate-200 bg-white/60 text-slate-600'
                  }`}>
                    <input
                      type="radio"
                      name="unifiedStrategy"
                      checked={keepExistingData}
                      onChange={() => setKeepExistingData(true)}
                      className="mt-0.5 text-emerald-600 focus:ring-emerald-500"
                    />
                    <div>
                      <span className="font-black block">Mantener información previa (Modo Incremental)</span>
                      <span className="text-[11px] text-slate-500">
                        Conserva las novedades ya registradas y suma estas {selectedCount} novedades a la matriz.
                      </span>
                    </div>
                  </label>

                  <label className={`p-3 rounded-xl border-2 flex items-start gap-3 cursor-pointer transition-all ${
                    !keepExistingData
                      ? 'border-amber-600 bg-white shadow-2xs text-slate-900'
                      : 'border-slate-200 bg-white/60 text-slate-600'
                  }`}>
                    <input
                      type="radio"
                      name="unifiedStrategy"
                      checked={!keepExistingData}
                      onChange={() => setKeepExistingData(false)}
                      className="mt-0.5 text-amber-600 focus:ring-amber-500"
                    />
                    <div>
                      <span className="font-black block">Reemplazar matriz con este archivo</span>
                      <span className="text-[11px] text-slate-500">
                        Establece las novedades de este archivo como el dataset activo principal.
                      </span>
                    </div>
                  </label>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-4">
          <button
            onClick={onClose}
            className="px-4 py-2 text-xs font-bold text-slate-600 hover:text-slate-900 hover:bg-slate-200 rounded-xl transition-colors"
          >
            Cancelar
          </button>

          <div className="flex items-center gap-3">
            {backupStatus && (
              <span className="text-xs font-bold text-emerald-700 animate-pulse flex items-center gap-1.5">
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                {backupStatus}
              </span>
            )}

            <button
              onClick={handleExecuteImport}
              disabled={rows.length === 0 || selectedCount === 0 || importing || loading}
              className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-5 py-2.5 rounded-xl text-xs font-black shadow-sm transition-all hover:scale-102 active:scale-98"
            >
              <Save className="w-4 h-4" />
              <span>
                {importing ? 'Importando y Sincronizando...' : `Importar ${selectedCount} Novedades a la Matriz`}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* Extracted image picker */}
      {activeImagePickerRowId && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-900/50">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 max-w-lg w-full space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-black text-slate-900">
                Seleccionar foto para la novedad
              </h4>
              <button
                onClick={() => setActiveImagePickerRowId(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {extractedImages.length > 0 ? (
              <div className="grid grid-cols-3 gap-2 max-h-60 overflow-y-auto p-1">
                {extractedImages.map(img => (
                  <button
                    key={img.id}
                    onClick={() => handleAssignExtractedImage(activeImagePickerRowId, img.dataUrl)}
                    className="relative group rounded-xl overflow-hidden border border-slate-200 hover:border-teal-500 aspect-4/3 cursor-pointer shadow-2xs hover:shadow-md transition-all"
                  >
                    <img src={img.dataUrl} alt={img.name} className="w-full h-full object-cover" />
                    <div className="absolute inset-0 bg-teal-600/30 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white font-bold text-[10px]">
                      Vincular
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-500 text-center py-4">
                El archivo no contenía imágenes incrustadas. Usa "+ subir foto" en la fila para adjuntar desde tu equipo.
              </p>
            )}

            <button
              onClick={() => setActiveImagePickerRowId(null)}
              className="w-full bg-slate-100 hover:bg-slate-200 text-slate-700 py-2 rounded-xl text-xs font-bold transition-colors"
            >
              Cerrar
            </button>
          </div>
        </div>
      )}

      {/* Fullscreen Image Preview */}
      {previewZoomImage && (
        <div
          onClick={() => setPreviewZoomImage(null)}
          className="fixed inset-0 z-70 flex items-center justify-center p-4 bg-black/80 backdrop-blur-xs cursor-pointer animate-in fade-in"
        >
          <div className="relative max-w-4xl max-h-[90vh]">
            <img
              src={previewZoomImage}
              alt="Vista previa"
              className="max-w-full max-h-[85vh] object-contain rounded-xl shadow-2xl"
            />
            <button
              onClick={() => setPreviewZoomImage(null)}
              className="absolute top-2 right-2 p-2 bg-black/60 hover:bg-black text-white rounded-full"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
