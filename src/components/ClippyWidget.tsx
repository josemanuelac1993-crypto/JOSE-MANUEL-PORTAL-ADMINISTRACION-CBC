import React, { useState, useEffect } from 'react';
import { 
  FileText, 
  Download, 
  HardDrive, 
  PlusCircle, 
  ShieldCheck, 
  Lightbulb, 
  ChevronDown, 
  ChevronUp, 
  X, 
  Sparkles,
  ExternalLink,
  FolderOpen,
  CheckCircle2
} from 'lucide-react';

interface ClippyWidgetProps {
  onOpenExecutiveReport: () => void;
  onOpenNewIncident: () => void;
  onOpenExcelBatch: () => void;
  onNavigateToDrive: () => void;
  onNavigateToMatrix: () => void;
  incidentsCount: number;
  documentsCount: number;
}

const CLIPPY_TIPS = [
  "💡 Tip Gerencial: Para presentar a Gerencia, genera el 'Reporte Word' con los indicadores consolidados de Seguridad Física y SSOMA.",
  "📁 Almacenamiento Local: Todos tus Excels y documentos se respaldan automáticamente en el Disco D:\\ (carpeta del proyecto).",
  "🛡️ CCTV & Consola: Vincula siempre las capturas de cámaras a cada novedad para respaldar las condiciones subestándares.",
  "⚡ Clasificación Rápida: Usa la pestaña 'SSOMA' para reportes de actos y condiciones inseguras en patio y planta.",
  "📊 Plantilla Oficial: Puedes descargar la plantilla Excel con listas desplegables validadas para cargar novedades en lote.",
  "🏢 Sucursales CBC: Monitorea las 6 localidades clave (Planta Gye, Norte, Sur, Milagro, Manta, Machala) desde la vista comparativa."
];

export const ClippyWidget: React.FC<ClippyWidgetProps> = ({
  onOpenExecutiveReport,
  onOpenNewIncident,
  onOpenExcelBatch,
  onNavigateToDrive,
  onNavigateToMatrix,
  incidentsCount,
  documentsCount
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [currentTipIndex, setCurrentTipIndex] = useState(0);
  const [isWiggling, setIsWiggling] = useState(false);
  const [eyeState, setEyeState] = useState<'normal' | 'blink' | 'look-left'>('normal');

  // Eye blinking animation cycle
  useEffect(() => {
    const blinkInterval = setInterval(() => {
      setEyeState('blink');
      setTimeout(() => setEyeState('normal'), 180);
    }, 4500);
    return () => clearInterval(blinkInterval);
  }, []);

  // Subtle wiggle animation
  const triggerWiggle = () => {
    setIsWiggling(true);
    setTimeout(() => setIsWiggling(false), 600);
  };

  const nextTip = () => {
    setCurrentTipIndex((prev) => (prev + 1) % CLIPPY_TIPS.length);
    triggerWiggle();
  };

  const openLocalFolder = async () => {
    try {
      await fetch('/api/local-storage/open-folder', { method: 'POST' });
    } catch (e) {
      console.warn('Error opening folder:', e);
    }
  };

  return (
    <div className="fixed bottom-4 right-4 z-40 select-none font-sans">
      
      {/* Speech Balloon / Expanded Card */}
      {isOpen && (
        <div className="mb-3 w-80 sm:w-92 bg-gradient-to-b from-amber-50/95 via-yellow-50/95 to-amber-100/95 backdrop-blur-md border-2 border-amber-300 rounded-3xl shadow-2xl p-4 text-slate-900 animate-in fade-in slide-in-from-bottom-5 duration-200 relative ring-4 ring-amber-400/20">
          
          {/* Header of speech balloon */}
          <div className="flex items-center justify-between border-b border-amber-200/80 pb-2 mb-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-black tracking-tight text-amber-950 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                CLIPPY LIDERMAN
              </span>
              <span className="text-[10px] bg-amber-200/90 text-amber-900 font-bold px-2 py-0.5 rounded-full border border-amber-300">
                Asistente Digital
              </span>
            </div>
            
            <button
              onClick={() => setIsOpen(false)}
              className="text-amber-800 hover:text-amber-950 p-1 rounded-lg hover:bg-amber-200/60 transition-colors"
              title="Minimizar Clippy"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Dialog Bubble Message */}
          <div className="bg-white/90 border border-amber-200 rounded-2xl p-3 shadow-xs mb-3 text-xs leading-relaxed">
            <p className="font-semibold text-slate-800 mb-1 flex items-center gap-1">
              <span>¡Hola José Manuel!</span> 👋
            </p>
            <p className="text-slate-700 text-[11.5px]">
              {CLIPPY_TIPS[currentTipIndex]}
            </p>
            
            <div className="mt-2.5 pt-2 border-t border-amber-100 flex items-center justify-between text-[10.5px]">
              <span className="text-amber-800 font-medium">Consejo {currentTipIndex + 1} de {CLIPPY_TIPS.length}</span>
              <button 
                onClick={nextTip}
                className="text-amber-900 hover:text-amber-950 font-bold hover:underline flex items-center gap-1 cursor-pointer"
              >
                <Lightbulb className="w-3 h-3 text-amber-600" />
                Siguiente tip
              </button>
            </div>
          </div>

          {/* Quick Platform Actions */}
          <div className="space-y-1.5 mb-3">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-amber-900/80 px-1 block">
              Accesos Rápidos de Plataforma:
            </span>

            <button
              onClick={() => {
                onOpenExecutiveReport();
                setIsOpen(false);
              }}
              className="w-full bg-white hover:bg-amber-100/60 border border-amber-200 text-slate-800 hover:text-slate-950 px-3 py-2 rounded-xl text-xs font-bold transition-all flex items-center justify-between group shadow-2xs"
            >
              <div className="flex items-center gap-2">
                <FileText className="w-3.5 h-3.5 text-blue-600" />
                <span>Generar Informe para Gerencia</span>
              </div>
              <span className="text-[10px] bg-blue-50 text-blue-700 font-semibold px-1.5 py-0.5 rounded border border-blue-200">Word</span>
            </button>

            <button
              onClick={() => {
                onNavigateToDrive();
                setIsOpen(false);
              }}
              className="w-full bg-white hover:bg-amber-100/60 border border-amber-200 text-slate-800 hover:text-slate-950 px-3 py-2 rounded-xl text-xs font-bold transition-all flex items-center justify-between group shadow-2xs"
            >
              <div className="flex items-center gap-2">
                <HardDrive className="w-3.5 h-3.5 text-teal-600" />
                <span>Repositorio Local en Disco D:\</span>
              </div>
              <span className="text-[10px] bg-teal-50 text-teal-700 font-semibold px-1.5 py-0.5 rounded border border-teal-200">{documentsCount} docs</span>
            </button>

            <button
              onClick={() => {
                onOpenNewIncident();
                setIsOpen(false);
              }}
              className="w-full bg-white hover:bg-amber-100/60 border border-amber-200 text-slate-800 hover:text-slate-950 px-3 py-2 rounded-xl text-xs font-bold transition-all flex items-center justify-between group shadow-2xs"
            >
              <div className="flex items-center gap-2">
                <PlusCircle className="w-3.5 h-3.5 text-red-600" />
                <span>Registrar Novedad Operativa</span>
              </div>
              <span className="text-[10px] bg-red-50 text-red-700 font-semibold px-1.5 py-0.5 rounded border border-red-200">CCTV</span>
            </button>

            <button
              onClick={openLocalFolder}
              className="w-full bg-amber-200/80 hover:bg-amber-300/80 border border-amber-300 text-amber-950 px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 shadow-2xs"
              title="Abrir almacenamiento_local en el explorador de Windows"
            >
              <FolderOpen className="w-3.5 h-3.5 text-amber-900" />
              <span>Abrir Carpeta de Proyecto en PC</span>
            </button>
          </div>

          {/* Quick System Status Footer */}
          <div className="bg-amber-200/50 rounded-xl px-2.5 py-1.5 border border-amber-300/60 flex items-center justify-between text-[10px] text-amber-900">
            <span className="font-semibold flex items-center gap-1">
              <ShieldCheck className="w-3 h-3 text-emerald-700" />
              Base de Datos Estable
            </span>
            <span className="font-mono font-bold text-slate-900">
              {incidentsCount} Novedades Registradas
            </span>
          </div>

        </div>
      )}

      {/* Clippy Mascot Trigger Button */}
      <div className="flex items-center justify-end">
        <button
          onClick={() => {
            setIsOpen(!isOpen);
            triggerWiggle();
          }}
          className={`flex items-center gap-2.5 bg-gradient-to-r from-amber-400 via-amber-300 to-yellow-400 hover:from-amber-500 hover:to-yellow-500 text-slate-950 p-2 sm:px-3.5 sm:py-2.5 rounded-2xl shadow-xl hover:shadow-2xl border-2 border-white/80 transition-all hover:scale-105 active:scale-95 group ring-4 ring-amber-400/30 ${
            isWiggling ? 'animate-bounce' : ''
          }`}
          title="Haz clic para abrir el widget de Clippy (Tips y Accesos Rápidos)"
        >
          {/* Animated SVG Clippy Mascot */}
          <div className="relative w-8 h-9 shrink-0 flex items-center justify-center">
            <svg 
              viewBox="0 0 100 120" 
              className={`w-full h-full drop-shadow-md transition-transform duration-300 ${
                isWiggling ? 'rotate-12' : 'group-hover:-rotate-6'
              }`}
            >
              {/* Metallic Body Wire */}
              <path
                d="M 50 110 
                   C 32 110, 22 96, 22 75 
                   L 22 35 
                   C 22 18, 36 6, 52 6 
                   C 68 6, 80 18, 80 35 
                   L 80 82 
                   C 80 94, 72 102, 60 102 
                   C 48 102, 38 94, 38 82 
                   L 38 42 
                   C 38 34, 44 28, 52 28 
                   C 60 28, 66 34, 66 42 
                   L 66 76"
                fill="none"
                stroke="#64748b"
                strokeWidth="7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M 50 110 
                   C 32 110, 22 96, 22 75 
                   L 22 35 
                   C 22 18, 36 6, 52 6 
                   C 68 6, 80 18, 80 35 
                   L 80 82 
                   C 80 94, 72 102, 60 102 
                   C 48 102, 38 94, 38 82 
                   L 38 42 
                   C 38 34, 44 28, 52 28 
                   C 60 28, 66 34, 66 42 
                   L 66 76"
                fill="none"
                stroke="#cbd5e1"
                strokeWidth="3.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />

              {/* Big Expressive Cartoon Eyes */}
              <g transform="translate(0, -2)">
                {/* Left Eye Whites */}
                <ellipse cx="40" cy="46" rx="9" ry="11" fill="white" stroke="#334155" strokeWidth="2" />
                {/* Right Eye Whites */}
                <ellipse cx="62" cy="46" rx="9" ry="11" fill="white" stroke="#334155" strokeWidth="2" />

                {/* Pupils */}
                {eyeState !== 'blink' ? (
                  <>
                    <ellipse cx="42" cy="47" rx="4.5" ry="5.5" fill="#0f172a" />
                    <circle cx="44" cy="44" r="1.5" fill="white" />
                    <ellipse cx="64" cy="47" rx="4.5" ry="5.5" fill="#0f172a" />
                    <circle cx="66" cy="44" r="1.5" fill="white" />
                  </>
                ) : (
                  <>
                    <line x1="33" y1="47" x2="47" y2="47" stroke="#0f172a" strokeWidth="2.5" strokeLinecap="round" />
                    <line x1="55" y1="47" x2="69" y2="47" stroke="#0f172a" strokeWidth="2.5" strokeLinecap="round" />
                  </>
                )}

                {/* Expressive Eyebrows */}
                <path d="M 33 34 Q 41 29 49 33" fill="none" stroke="#0f172a" strokeWidth="2.5" strokeLinecap="round" />
                <path d="M 55 33 Q 63 29 71 34" fill="none" stroke="#0f172a" strokeWidth="2.5" strokeLinecap="round" />
              </g>
            </svg>

            {/* Notification pip */}
            <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-red-600 rounded-full border-2 border-white animate-pulse"></span>
          </div>

          <div className="hidden sm:flex flex-col text-left">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-black leading-tight text-slate-900 tracking-tight">Clippy</span>
              <span className="text-[9px] bg-black/15 text-slate-900 font-bold px-1.5 py-0.2 rounded">Liderman</span>
            </div>
            <span className="text-[10px] text-amber-900 font-semibold leading-tight">
              {isOpen ? 'Ocultar Widget ▲' : 'Asistente Digital ▼'}
            </span>
          </div>
        </button>
      </div>

    </div>
  );
};
