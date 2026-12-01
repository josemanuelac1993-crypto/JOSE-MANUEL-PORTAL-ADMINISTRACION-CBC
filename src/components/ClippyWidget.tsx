import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  FileText,
  HardDrive,
  PlusCircle,
  ShieldCheck,
  Lightbulb,
  X,
  FolderOpen,
  Sparkles,
  ShieldAlert,
  BarChart3,
  Target,
  Building2,
  Send,
  Loader2,
  AlertTriangle,
  RotateCcw,
  BrainCircuit,
} from 'lucide-react';
import { Incident, StoredDocument } from '../types';

interface ClippyWidgetProps {
  incidents?: Incident[];
  documents?: StoredDocument[];
  selectedBranch?: string;
  selectedMonth?: string;
  onOpenExecutiveReport: () => void;
  onOpenNewIncident: () => void;
  onOpenExcelBatch: () => void;
  onNavigateToDrive: () => void;
  onNavigateToMatrix: () => void;
  incidentsCount: number;
  documentsCount: number;
}

interface ClippyMessage {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  label?: string;
  timestamp: string;
  isError?: boolean;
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
  incidents = [],
  documents = [],
  selectedBranch = 'TODAS',
  selectedMonth = 'TODOS',
  onOpenExecutiveReport,
  onOpenNewIncident,
  onNavigateToDrive,
  incidentsCount,
  documentsCount,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'ANALYTICS' | 'ACTIONS'>('ANALYTICS');
  const [currentTipIndex, setCurrentTipIndex] = useState(0);
  const [isWiggling, setIsWiggling] = useState(false);
  const [eyeState, setEyeState] = useState<'normal' | 'blink' | 'look-left'>('normal');

  // Analytical AI state
  const [question, setQuestion] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [messages, setMessages] = useState<ClippyMessage[]>([]);
  const threadEndRef = useRef<HTMLDivElement>(null);

  // Scoped real-time summary from live records
  const liveDigest = useMemo(() => {
    const scoped = incidents.filter((inc) => {
      if (selectedBranch !== 'TODAS' && inc.branch !== selectedBranch) return false;
      if (selectedMonth !== 'TODOS' && inc.month !== selectedMonth) return false;
      return true;
    });

    const openCount = scoped.filter((i) => i.status === 'ABIERTO' || i.status === 'EN_GESTION').length;
    const highCount = scoped.filter((i) => i.severity === 'ALTA' || i.severity === 'CRÍTICA').length;
    const securityCount = scoped.filter((i) => i.mainSection === 'SEGURIDAD_FISICA').length;
    const ssomaCount = scoped.filter((i) => i.mainSection === 'SSOMA').length;

    const itemCounts = new Map<string, number>();
    for (const i of scoped) {
      const k = i.item || 'OTROS';
      itemCounts.set(k, (itemCounts.get(k) || 0) + 1);
    }
    const topItem = Array.from(itemCounts.entries()).sort((a, b) => b[1] - a[1])[0];

    return {
      total: scoped.length,
      openCount,
      highCount,
      securityCount,
      ssomaCount,
      topItemName: topItem?.[0] || null,
      topItemCount: topItem?.[1] || 0,
    };
  }, [incidents, selectedBranch, selectedMonth]);

  // Eye blinking animation cycle
  useEffect(() => {
    const blinkInterval = setInterval(() => {
      setEyeState('blink');
      setTimeout(() => setEyeState('normal'), 180);
    }, 4500);
    return () => clearInterval(blinkInterval);
  }, []);

  useEffect(() => {
    if (messages.length > 0 || analyzing) {
      threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, analyzing]);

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

  const runClippyAnalysis = async (
    focusMode: 'INCIDENCES' | 'VULNERABILITIES' | 'RECOMMENDATIONS' | 'BRANCHES' | 'GENERAL',
    userPromptText?: string,
    label?: string
  ) => {
    if (analyzing) return;

    const displayPrompt = userPromptText || label || 'Análisis experto';
    const userMsg: ClippyMessage = {
      id: `usr-${Date.now()}`,
      sender: 'user',
      text: displayPrompt,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    setMessages((prev) => [...prev, userMsg]);
    setAnalyzing(true);
    triggerWiggle();

    try {
      // Compact snapshot without heavy base64 images
      const compactIncidents = incidents.map(({ evidenceImages, ...rest }) => ({
        ...rest,
        evidenceCount: Array.isArray(evidenceImages) ? evidenceImages.length : 0,
      }));

      const res = await fetch('/api/ai/clippy-analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: userPromptText || '',
          focusMode,
          branchFilter: selectedBranch,
          monthFilter: selectedMonth,
          incidentsSnapshot: compactIncidents,
          documentsSnapshot: documents,
          history: messages.filter((m) => !m.isError).slice(-4),
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success || !data.analysis) {
        throw new Error(data.error || 'No se pudo completar el análisis con el servidor de IA.');
      }

      const aiMsg: ClippyMessage = {
        id: `ai-${Date.now()}`,
        sender: 'assistant',
        label: label || 'Diagnóstico Experto Seguridad & SSOMA',
        text: data.analysis,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };
      setMessages((prev) => [...prev, aiMsg]);
    } catch (err: any) {
      const errMsg: ClippyMessage = {
        id: `err-${Date.now()}`,
        sender: 'assistant',
        text: err?.message || 'Error al conectar con el motor analítico de Clippy.',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        isError: true,
      };
      setMessages((prev) => [...prev, errMsg]);
    } finally {
      setAnalyzing(false);
    }
  };

  const handleSubmitQuestion = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || analyzing) return;
    setQuestion('');
    runClippyAnalysis('GENERAL', trimmed, 'Consulta Experta');
  };

  const renderAnalysisText = (text: string) => {
    const lines = text.split('\n');
    return (
      <div className="space-y-1 text-[11.5px] leading-relaxed text-slate-800">
        {lines.map((line, idx) => {
          const trimmed = line.trim();
          if (!trimmed) return <div key={idx} className="h-1" />;

          const isHeading = trimmed.startsWith('### ') || trimmed.startsWith('## ') || trimmed.startsWith('# ');
          const cleanLine = isHeading ? trimmed.replace(/^#{1,3}\s+/, '') : line;
          const isBullet = trimmed.startsWith('•') || trimmed.startsWith('- ') || trimmed.startsWith('* ');
          const formatted = cleanLine.replace(/^[-*]\s+/, '• ');
          const parts = formatted.split(/(\*\*.*?\*\*)/g);

          return (
            <p
              key={idx}
              className={
                isHeading
                  ? 'font-black text-amber-950 text-xs pt-1 border-b border-amber-200/70 pb-0.5'
                  : isBullet
                  ? 'pl-2 text-slate-700'
                  : ''
              }
            >
              {parts.map((part, pIdx) =>
                part.startsWith('**') && part.endsWith('**') ? (
                  <strong key={pIdx} className="font-bold text-slate-950">
                    {part.slice(2, -2)}
                  </strong>
                ) : (
                  part
                )
              )}
            </p>
          );
        })}
      </div>
    );
  };

  return (
    <div className="fixed bottom-4 right-4 z-40 select-none font-sans">
      {/* Speech Balloon / Expanded Card */}
      {isOpen && (
        <div className="mb-3 w-[340px] sm:w-[460px] max-w-[calc(100vw-2rem)] bg-gradient-to-b from-amber-50/98 via-yellow-50/98 to-amber-100/98 backdrop-blur-md border-2 border-amber-300 rounded-3xl shadow-2xl p-4 text-slate-900 animate-in fade-in slide-in-from-bottom-5 duration-200 relative ring-4 ring-amber-400/20">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-amber-200/80 pb-2.5 mb-2.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-black tracking-tight text-amber-950 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                CLIPPY LIDERMAN
              </span>
              <span className="text-[10px] bg-amber-200/90 text-amber-950 font-bold px-2 py-0.5 rounded-full border border-amber-300 flex items-center gap-1">
                <BrainCircuit className="w-3 h-3 text-amber-800" />
                Experto Seguridad & SSOMA
              </span>
            </div>

            <div className="flex items-center gap-1">
              {activeTab === 'ANALYTICS' && messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => setMessages([])}
                  className="text-amber-800 hover:text-amber-950 p-1 rounded-lg hover:bg-amber-200/60 transition-colors"
                  title="Limpiar análisis"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="text-amber-800 hover:text-amber-950 p-1 rounded-lg hover:bg-amber-200/60 transition-colors"
                title="Minimizar Clippy"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Mode Tabs */}
          <div className="grid grid-cols-2 gap-1.5 bg-amber-200/50 p-1 rounded-xl border border-amber-300/60 mb-3">
            <button
              type="button"
              onClick={() => setActiveTab('ANALYTICS')}
              className={`py-1.5 px-2.5 rounded-lg text-[11px] font-black transition-all flex items-center justify-center gap-1.5 ${
                activeTab === 'ANALYTICS'
                  ? 'bg-white text-slate-900 shadow-xs border border-amber-300'
                  : 'text-amber-950/80 hover:bg-white/50'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-red-600" />
              <span>Análisis Experto IA</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('ACTIONS')}
              className={`py-1.5 px-2.5 rounded-lg text-[11px] font-black transition-all flex items-center justify-center gap-1.5 ${
                activeTab === 'ACTIONS'
                  ? 'bg-white text-slate-900 shadow-xs border border-amber-300'
                  : 'text-amber-950/80 hover:bg-white/50'
              }`}
            >
              <Lightbulb className="w-3.5 h-3.5 text-amber-600" />
              <span>Accesos & Tips</span>
            </button>
          </div>

          {activeTab === 'ANALYTICS' ? (
            <div className="space-y-2.5">
              {/* Live Data Scope Strip */}
              <div className="bg-white/95 border border-amber-200 rounded-2xl p-2.5 shadow-2xs space-y-2">
                <div className="flex items-center justify-between text-[10px] text-slate-500 font-semibold">
                  <span>
                    Alcance: <strong className="text-slate-800">{selectedBranch === 'TODAS' ? '6 Sucursales' : selectedBranch}</strong> •{' '}
                    <strong className="text-slate-800">{selectedMonth === 'TODOS' ? '2026' : selectedMonth}</strong>
                  </span>
                  <span className="font-mono text-[10px] text-amber-900 font-bold">
                    Seg: {liveDigest.securityCount} | SSOMA: {liveDigest.ssomaCount}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-1.5 text-center">
                  <div className="bg-slate-50 border border-slate-200 rounded-xl py-1 px-2">
                    <div className="text-sm font-black text-slate-900">{liveDigest.total}</div>
                    <div className="text-[9.5px] font-bold text-slate-500">Novedades</div>
                  </div>
                  <div className="bg-amber-50 border border-amber-200 rounded-xl py-1 px-2">
                    <div className="text-sm font-black text-amber-800">{liveDigest.openCount}</div>
                    <div className="text-[9.5px] font-bold text-amber-700">Pendientes</div>
                  </div>
                  <div className="bg-rose-50 border border-rose-200 rounded-xl py-1 px-2">
                    <div className="text-sm font-black text-rose-700">{liveDigest.highCount}</div>
                    <div className="text-[9.5px] font-bold text-rose-600">Alta / Crítica</div>
                  </div>
                </div>

                {liveDigest.topItemName && (
                  <div className="text-[10.5px] bg-slate-900 text-white rounded-xl px-2.5 py-1.5 flex items-center justify-between gap-2">
                    <span className="truncate">
                      <strong className="text-amber-300">Mayor Incidencia:</strong> {liveDigest.topItemName}
                    </span>
                    <span className="shrink-0 bg-red-600 text-white font-mono font-bold px-1.5 py-0.5 rounded text-[10px]">
                      {liveDigest.topItemCount}
                    </span>
                  </div>
                )}
              </div>

              {/* Quick Expert Analysis Buttons */}
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={analyzing}
                  onClick={() =>
                    runClippyAnalysis(
                      'INCIDENCES',
                      undefined,
                      'Resumen de mayores incidencias y tendencias'
                    )
                  }
                  className="bg-white hover:bg-amber-100/80 disabled:opacity-50 border border-amber-200 rounded-xl px-2.5 py-2 text-[11px] font-bold text-slate-800 flex items-center gap-1.5 shadow-2xs transition-all text-left"
                >
                  <BarChart3 className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  <span className="truncate">Mayores Incidencias</span>
                </button>

                <button
                  type="button"
                  disabled={analyzing}
                  onClick={() =>
                    runClippyAnalysis(
                      'VULNERABILITIES',
                      undefined,
                      'Detección de vulnerabilidades físicas y SSOMA'
                    )
                  }
                  className="bg-white hover:bg-rose-50 disabled:opacity-50 border border-amber-200 rounded-xl px-2.5 py-2 text-[11px] font-bold text-slate-800 flex items-center gap-1.5 shadow-2xs transition-all text-left"
                >
                  <ShieldAlert className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                  <span className="truncate">Vulnerabilidades</span>
                </button>

                <button
                  type="button"
                  disabled={analyzing}
                  onClick={() =>
                    runClippyAnalysis(
                      'RECOMMENDATIONS',
                      undefined,
                      'Recomendaciones de experto Seguridad Física e Industrial'
                    )
                  }
                  className="bg-white hover:bg-emerald-50 disabled:opacity-50 border border-amber-200 rounded-xl px-2.5 py-2 text-[11px] font-bold text-slate-800 flex items-center gap-1.5 shadow-2xs transition-all text-left"
                >
                  <Target className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span className="truncate">Recomendaciones</span>
                </button>

                <button
                  type="button"
                  disabled={analyzing}
                  onClick={() =>
                    runClippyAnalysis(
                      'BRANCHES',
                      undefined,
                      'Diagnóstico comparativo por sucursal'
                    )
                  }
                  className="bg-white hover:bg-teal-50 disabled:opacity-50 border border-amber-200 rounded-xl px-2.5 py-2 text-[11px] font-bold text-slate-800 flex items-center gap-1.5 shadow-2xs transition-all text-left"
                >
                  <Building2 className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                  <span className="truncate">Riesgo por Sucursal</span>
                </button>
              </div>

              {/* Analysis Output Area */}
              <div className="bg-white/95 border border-amber-200 rounded-2xl p-3 max-h-60 overflow-y-auto space-y-2.5 shadow-inner select-text">
                {messages.length === 0 && !analyzing ? (
                  <div className="text-[11.5px] text-slate-600 leading-relaxed space-y-1.5">
                    <p className="font-bold text-slate-800">
                      ¡Hola José Manuel! Soy tu auditor analítico en Seguridad Física y SSOMA.
                    </p>
                    <p>
                      Pulsa cualquiera de los 4 análisis rápidos arriba o pregúntame directamente sobre tus{' '}
                      <strong>{liveDigest.total} novedades</strong> y <strong>{documentsCount} documentos</strong> para detectar vulnerabilidades, patrones de riesgo y planes de acción.
                    </p>
                  </div>
                ) : (
                  messages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`rounded-xl p-2.5 ${
                        msg.sender === 'user'
                          ? 'bg-slate-900 text-white text-[11px] font-bold ml-6'
                          : msg.isError
                          ? 'bg-rose-50 border border-rose-200 text-rose-800 text-[11px]'
                          : 'bg-amber-50/60 border border-amber-200/80'
                      }`}
                    >
                      {msg.sender === 'user' ? (
                        <div>{msg.text}</div>
                      ) : msg.isError ? (
                        <div className="flex items-start gap-2 font-semibold">
                          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                          <span>{msg.text}</span>
                        </div>
                      ) : (
                        <>
                          {msg.label && (
                            <div className="text-[9.5px] font-black uppercase tracking-wider text-red-700 mb-1 flex items-center justify-between">
                              <span>{msg.label}</span>
                              <span className="text-slate-400 font-mono">{msg.timestamp}</span>
                            </div>
                          )}
                          {renderAnalysisText(msg.text)}
                        </>
                      )}
                    </div>
                  ))
                )}

                {analyzing && (
                  <div className="flex items-center gap-2 text-xs font-bold text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                    <Loader2 className="w-4 h-4 animate-spin text-red-600 shrink-0" />
                    <span>Auditando novedades, ubicaciones y vulnerabilidades...</span>
                  </div>
                )}
                <div ref={threadEndRef} />
              </div>

              {/* Question Input */}
              <form onSubmit={handleSubmitQuestion} className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder="Ej: ¿Qué vulnerabilidades hay en Planta Milagro?"
                  className="flex-1 bg-white border border-amber-300 focus:border-red-600 rounded-xl px-3 py-2 text-xs text-slate-900 focus:outline-none placeholder:text-slate-400"
                />
                <button
                  type="submit"
                  disabled={!question.trim() || analyzing}
                  className="p-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white rounded-xl shadow-xs transition-all"
                  title="Analizar consulta"
                >
                  <Send className="w-4 h-4" />
                </button>
              </form>
            </div>
          ) : (
            <>
              {/* Dialog Bubble Message (Classic Tips) */}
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
                    type="button"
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
                  type="button"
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
                  type="button"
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
                  type="button"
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
                  type="button"
                  onClick={openLocalFolder}
                  className="w-full bg-amber-200/80 hover:bg-amber-300/80 border border-amber-300 text-amber-950 px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 shadow-2xs"
                  title="Abrir almacenamiento_local en el explorador de Windows"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-amber-900" />
                  <span>Abrir Carpeta de Proyecto en PC</span>
                </button>
              </div>
            </>
          )}

          {/* Quick System Status Footer */}
          <div className="mt-2.5 bg-amber-200/50 rounded-xl px-2.5 py-1.5 border border-amber-300/60 flex items-center justify-between text-[10px] text-amber-900">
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
          type="button"
          onClick={() => {
            setIsOpen(!isOpen);
            triggerWiggle();
          }}
          className={`flex items-center gap-2.5 bg-gradient-to-r from-amber-400 via-amber-300 to-yellow-400 hover:from-amber-500 hover:to-yellow-500 text-slate-950 p-2 sm:px-3.5 sm:py-2.5 rounded-2xl shadow-xl hover:shadow-2xl border-2 border-white/80 transition-all hover:scale-105 active:scale-95 group ring-4 ring-amber-400/30 ${
            isWiggling ? 'animate-bounce' : ''
          }`}
          title="Haz clic para abrir el análisis experto de Clippy"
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
                <ellipse cx="40" cy="46" rx="9" ry="11" fill="white" stroke="#334155" strokeWidth="2" />
                <ellipse cx="62" cy="46" rx="9" ry="11" fill="white" stroke="#334155" strokeWidth="2" />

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

                <path d="M 33 34 Q 41 29 49 33" fill="none" stroke="#0f172a" strokeWidth="2.5" strokeLinecap="round" />
                <path d="M 55 33 Q 63 29 71 34" fill="none" stroke="#0f172a" strokeWidth="2.5" strokeLinecap="round" />
              </g>
            </svg>

            <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-red-600 rounded-full border-2 border-white animate-pulse"></span>
          </div>

          <div className="hidden sm:flex flex-col text-left">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-black leading-tight text-slate-900 tracking-tight">Clippy</span>
              <span className="text-[9px] bg-black/15 text-slate-900 font-bold px-1.5 py-0.2 rounded">IA Experto</span>
            </div>
            <span className="text-[10px] text-amber-900 font-semibold leading-tight">
              {isOpen ? 'Ocultar Análisis ▲' : 'Analista Seguridad ▼'}
            </span>
          </div>
        </button>
      </div>
    </div>
  );
};
