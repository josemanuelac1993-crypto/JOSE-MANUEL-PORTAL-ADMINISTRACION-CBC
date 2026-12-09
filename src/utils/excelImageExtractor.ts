import JSZip from 'jszip';
import { compressDataUrl } from './imageCompressor';

export interface ExtractedImage {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
  sheetName?: string;
  rowIndex?: number; // 0-based start row index (fromRow)
  toRowIndex?: number; // 0-based end row index (toRow)
  colIndex?: number; // 0-based column index
  isAnchoredToRow?: boolean;
}

function getMimeTypeFromFilename(fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase() || 'png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'bmp') return 'image/bmp';
  if (ext === 'svg') return 'image/svg+xml';
  return 'image/png';
}

function normalizeZipMediaPath(target: string, baseFolder = 'xl/drawings'): string {
  let clean = target.trim().replace(/\\/g, '/');
  if (clean.startsWith('/')) {
    return clean.slice(1).toLowerCase();
  }
  // Resolve relative '../' against baseFolder
  const parts = baseFolder.split('/').filter(Boolean);
  for (const seg of clean.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  const resolved = parts.join('/').toLowerCase();
  if (resolved.startsWith('xl/media/')) return resolved;
  if (resolved.includes('media/')) {
    return 'xl/' + resolved.slice(resolved.indexOf('media/'));
  }
  return resolved;
}

function parseExcelCellRefToRowCol(cellRef: string): { row: number; col: number } | null {
  const match = cellRef.match(/^([A-Z]+)(\d+)$/i);
  if (!match) return null;
  const colLetters = match[1].toUpperCase();
  const rowNum = parseInt(match[2], 10);
  if (isNaN(rowNum) || rowNum < 1) return null;

  let col = 0;
  for (let i = 0; i < colLetters.length; i++) {
    col = col * 26 + (colLetters.charCodeAt(i) - 64);
  }
  return { row: rowNum - 1, col: Math.max(0, col - 1) };
}

/**
 * Extracts embedded images stored inside an Excel (.xlsx) file,
 * supporting BOTH:
 * 1) Classic floating/cell-anchored drawings (xl/drawings/drawing*.xml)
 * 2) Modern Excel 365 "Colocar en celda" / Place in Cell (xl/richData/* & xl/metadata.xml & vm="...")
 */
export async function extractImagesFromExcel(
  fileBuffer: ArrayBuffer,
  sheetNames: string[] = []
): Promise<ExtractedImage[]> {
  try {
    const zip = await JSZip.loadAsync(fileBuffer);
    const mediaMap: Record<string, { mimeType: string; dataUrl: string; cleanName: string }> = {};

    // 1. Read all media files in xl/media/ (and fallback word/media/)
    const mediaFiles = Object.keys(zip.files).filter(fileName =>
      fileName.toLowerCase().startsWith('xl/media/') ||
      fileName.toLowerCase().startsWith('word/media/')
    );

    for (const fileName of mediaFiles) {
      const zipEntry = zip.files[fileName];
      if (zipEntry.dir) continue;

      const mimeType = getMimeTypeFromFilename(fileName);
      const rawBase64 = await zipEntry.async('base64');
      const base64Data = rawBase64.replace(/\s/g, '');
      const rawDataUrl = `data:${mimeType};base64,${base64Data}`;
      const dataUrl = await compressDataUrl(rawDataUrl, 1280, 1280, 0.82);
      const cleanName = fileName.split('/').pop() || 'imagen.jpg';

      mediaMap[fileName.toLowerCase()] = { mimeType: 'image/jpeg', dataUrl, cleanName };
    }

    if (Object.keys(mediaMap).length === 0) {
      return [];
    }

    // 2. Map workbook sheets to worksheet XML file names (e.g. sheet1.xml)
    const sheetToXmlFile: Record<string, string> = {};
    const wbXml = await zip.file('xl/workbook.xml')?.async('string');
    const wbRelsXml = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');

    if (wbXml && wbRelsXml) {
      const relMap: Record<string, string> = {};
      const relTagRegex = /<Relationship\b[^>]*>/gi;
      let tagMatch;
      while ((tagMatch = relTagRegex.exec(wbRelsXml)) !== null) {
        const tag = tagMatch[0];
        const idM = tag.match(/Id="([^"]+)"/i);
        const targetM = tag.match(/Target="([^"]+)"/i);
        if (idM && targetM) {
          relMap[idM[1]] = targetM[1];
        }
      }

      const sheetTagRegex = /<sheet\b[^>]*>/gi;
      let sheetTagMatch;
      while ((sheetTagMatch = sheetTagRegex.exec(wbXml)) !== null) {
        const tag = sheetTagMatch[0];
        const nameM = tag.match(/name="([^"]+)"/i);
        const rIdM = tag.match(/r:id="([^"]+)"/i);
        if (nameM && rIdM) {
          const sName = nameM[1];
          const rawTarget = relMap[rIdM[1]] || 'worksheets/sheet1.xml';
          const xmlFile = rawTarget.split('/').pop() || 'sheet1.xml';
          sheetToXmlFile[sName] = xmlFile;
        }
      }
    } else if (sheetNames.length > 0) {
      sheetNames.forEach((name, idx) => {
        sheetToXmlFile[name] = `sheet${idx + 1}.xml`;
      });
    }

    const anchoredImages: ExtractedImage[] = [];
    const usedMediaKeys = new Set<string>();

    // 3A. Classic Excel Drawings per worksheet (xl/drawings/drawing*.xml)
    for (const [sheetName, xmlFile] of Object.entries(sheetToXmlFile)) {
      const relContent = await zip.file(`xl/worksheets/_rels/${xmlFile}.rels`)?.async('string');
      if (!relContent) continue;

      const drawFiles: string[] = [];
      const drawRelRegex = /Target="([^"]*drawings\/[^"]+)"/gi;
      let dmMatch;
      while ((dmMatch = drawRelRegex.exec(relContent)) !== null) {
        const drawFile = dmMatch[1].split('/').pop();
        if (drawFile && !drawFiles.includes(drawFile)) {
          drawFiles.push(drawFile);
        }
      }

      for (const drawFile of drawFiles) {
        const drawXml = await zip.file(`xl/drawings/${drawFile}`)?.async('string');
        const drawRelsXml = await zip.file(`xl/drawings/_rels/${drawFile}.rels`)?.async('string');
        if (!drawXml || !drawRelsXml) continue;

        const imgRels: Record<string, string> = {};
        const dRelTagRegex = /<Relationship\b[^>]*>/gi;
        let dTag;
        while ((dTag = dRelTagRegex.exec(drawRelsXml)) !== null) {
          const idM = dTag[0].match(/Id="([^"]+)"/i);
          const targetM = dTag[0].match(/Target="([^"]+)"/i);
          if (idM && targetM) {
            imgRels[idM[1]] = normalizeZipMediaPath(targetM[1], 'xl/drawings');
          }
        }

        const anchorRegex = /<xdr:(?:twoCellAnchor|oneCellAnchor)[^>]*>([\s\S]*?)<\/xdr:(?:twoCellAnchor|oneCellAnchor)>/gi;
        let am;
        while ((am = anchorRegex.exec(drawXml)) !== null) {
          const content = am[1];
          const fromRowM = content.match(/<xdr:from>[\s\S]*?<xdr:row>(\d+)<\/xdr:row>/i);
          const toRowM = content.match(/<xdr:to>[\s\S]*?<xdr:row>(\d+)<\/xdr:row>/i);
          const colM = content.match(/<xdr:from>[\s\S]*?<xdr:col>(\d+)<\/xdr:col>/i);
          const embedM = content.match(/<a:blip[^>]*(?:r:embed|r:link)="([^"]+)"/i);

          if (fromRowM && embedM) {
            const fromRowIdx = parseInt(fromRowM[1], 10);
            const toRowIdx = toRowM ? parseInt(toRowM[1], 10) : fromRowIdx;
            const colIdx = colM ? parseInt(colM[1], 10) : 0;
            const targetPath = imgRels[embedM[1]];

            if (targetPath && mediaMap[targetPath]) {
              const media = mediaMap[targetPath];
              usedMediaKeys.add(targetPath);

              anchoredImages.push({
                id: `anchored-${sheetName}-row-${fromRowIdx}-${anchoredImages.length}`,
                name: media.cleanName,
                mimeType: media.mimeType,
                dataUrl: media.dataUrl,
                sheetName,
                rowIndex: fromRowIdx,
                toRowIndex: toRowIdx,
                colIndex: colIdx,
                isAnchoredToRow: true,
              });
            }
          }
        }
      }
    }

    // 3B. Modern Excel 365 "Colocar en celda" (Rich Data / Place in Cell Images)
    // Chain: sheet cell vm="K" -> xl/metadata.xml (<valueMetadata> bk[K-1] rc v="R")
    //        -> xl/richData/rdrichvalue.xml (rv[R] first <v> -> relIdx)
    //        -> xl/richData/richValueRel.xml (<rel r:id="..."/> at relIdx)
    //        -> xl/richData/_rels/richValueRel.xml.rels -> xl/media/imageN
    const richRelXml = await zip.file('xl/richData/richValueRel.xml')?.async('string');
    const richRelRelsXml = await zip.file('xl/richData/_rels/richValueRel.xml.rels')?.async('string');
    const rdRichValueXml = await zip.file('xl/richData/rdrichvalue.xml')?.async('string');
    const metadataXml = await zip.file('xl/metadata.xml')?.async('string');

    if (richRelXml && richRelRelsXml) {
      const richRIdToMedia: Record<string, string> = {};
      const rRelTagRegex = /<Relationship\b[^>]*>/gi;
      let rTag;
      while ((rTag = rRelTagRegex.exec(richRelRelsXml)) !== null) {
        const idM = rTag[0].match(/Id="([^"]+)"/i);
        const targetM = rTag[0].match(/Target="([^"]+)"/i);
        if (idM && targetM) {
          richRIdToMedia[idM[1]] = normalizeZipMediaPath(targetM[1], 'xl/richData');
        }
      }

      const relIndexToMedia: string[] = [];
      const relEntryRegex = /<rel[^>]*r:id="([^"]+)"/gi;
      let reMatch;
      while ((reMatch = relEntryRegex.exec(richRelXml)) !== null) {
        const mediaPath = richRIdToMedia[reMatch[1]] || '';
        relIndexToMedia.push(mediaPath);
      }

      const richValueToMedia: string[] = [];
      if (rdRichValueXml) {
        const rvRegex = /<rv\b[^>]*>([\s\S]*?)<\/rv>/gi;
        let rvM;
        while ((rvM = rvRegex.exec(rdRichValueXml)) !== null) {
          const vMatch = rvM[1].match(/<v>(\d+)<\/v>/i);
          const relIdx = vMatch ? parseInt(vMatch[1], 10) : -1;
          richValueToMedia.push(relIdx >= 0 ? (relIndexToMedia[relIdx] || '') : '');
        }
      }

      const vmToMedia: Record<number, string> = {};
      if (metadataXml) {
        const vmBlockM = metadataXml.match(/<valueMetadata\b[^>]*>([\s\S]*?)<\/valueMetadata>/i);
        if (vmBlockM) {
          const bkRegex = /<bk>([\s\S]*?)<\/bk>/gi;
          let bkM;
          let vmIdx = 1; // vm attribute in worksheet XML is 1-based
          while ((bkM = bkRegex.exec(vmBlockM[1])) !== null) {
            const rcM = bkM[1].match(/<rc\b[^>]*v="(\d+)"/i);
            if (rcM) {
              const rvIdx = parseInt(rcM[1], 10);
              const mediaPath = richValueToMedia[rvIdx] || relIndexToMedia[rvIdx] || '';
              if (mediaPath) {
                vmToMedia[vmIdx] = mediaPath;
              }
            }
            vmIdx++;
          }
        }
      }

      // Scan each sheet XML for <c r="D5" ... vm="1">
      if (Object.keys(vmToMedia).length > 0) {
        for (const [sheetName, xmlFile] of Object.entries(sheetToXmlFile)) {
          const sheetXml = await zip.file(`xl/worksheets/${xmlFile}`)?.async('string');
          if (!sheetXml) continue;

          const cellTagRegex = /<c\b[^>]*\bvm="(\d+)"[^>]*>/gi;
          let cm;
          while ((cm = cellTagRegex.exec(sheetXml)) !== null) {
            const tag = cm[0];
            const vmVal = parseInt(cm[1], 10);
            const rM = tag.match(/\br="([A-Z]+\d+)"/i);
            if (!rM) continue;
            const coords = parseExcelCellRefToRowCol(rM[1]);
            const mediaPath = vmToMedia[vmVal];
            if (coords && mediaPath && mediaMap[mediaPath]) {
              const media = mediaMap[mediaPath];
              usedMediaKeys.add(mediaPath);
              anchoredImages.push({
                id: `incell-${sheetName}-row-${coords.row}-${anchoredImages.length}`,
                name: media.cleanName,
                mimeType: media.mimeType,
                dataUrl: media.dataUrl,
                sheetName,
                rowIndex: coords.row,
                toRowIndex: coords.row,
                colIndex: coords.col,
                isAnchoredToRow: true,
              });
            }
          }
        }
      }
    }

    // 4. Any media files that were not anchored in drawings or richData
    const unanchoredImages: ExtractedImage[] = [];
    Object.entries(mediaMap).forEach(([key, media], idx) => {
      if (!usedMediaKeys.has(key)) {
        unanchoredImages.push({
          id: `unanchored-${idx}-${Date.now()}`,
          name: media.cleanName,
          mimeType: media.mimeType,
          dataUrl: media.dataUrl,
          isAnchoredToRow: false,
        });
      }
    });

    anchoredImages.sort((a, b) => (a.rowIndex ?? 0) - (b.rowIndex ?? 0));
    return [...anchoredImages, ...unanchoredImages];
  } catch (err) {
    console.warn('Error extracting images or drawings from Excel:', err);
    return [];
  }
}

/**
 * Extracts embedded images stored inside a Word (.docx) file (word/media/*).
 */
export async function extractImagesFromDocx(fileBuffer: ArrayBuffer): Promise<ExtractedImage[]> {
  try {
    const zip = await JSZip.loadAsync(fileBuffer);
    const mediaFiles = Object.keys(zip.files)
      .filter(fileName => fileName.toLowerCase().startsWith('word/media/'))
      .sort();

    const images: ExtractedImage[] = [];
    for (let idx = 0; idx < mediaFiles.length; idx++) {
      const fileName = mediaFiles[idx];
      const zipEntry = zip.files[fileName];
      if (zipEntry.dir) continue;

      const mimeType = getMimeTypeFromFilename(fileName);
      const rawBase64 = await zipEntry.async('base64');
      const base64Data = rawBase64.replace(/\s/g, '');
      const rawDataUrl = `data:${mimeType};base64,${base64Data}`;
      const dataUrl = await compressDataUrl(rawDataUrl, 1280, 1280, 0.82);
      const cleanName = fileName.split('/').pop() || `word-img-${idx + 1}.jpg`;

      images.push({
        id: `docx-media-${idx}-${Date.now()}`,
        name: cleanName,
        mimeType: 'image/jpeg',
        dataUrl,
        isAnchoredToRow: false,
      });
    }
    return images;
  } catch (err) {
    console.warn('Error extracting images from Word (.docx):', err);
    return [];
  }
}
