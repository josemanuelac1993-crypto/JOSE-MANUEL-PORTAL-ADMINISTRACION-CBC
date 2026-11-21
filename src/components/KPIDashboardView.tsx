import React, { useState } from 'react';
import { Incident, Branch, BRANCHES, TAXONOMY, MainSection } from '../types';
import { 
  BarChart3, 
  Building2, 
  Eye,
  FileSpreadsheet,
  AlertCircle,
  ArrowRight,
  Shield,
  HardHat,
  CheckCircle2,
  Clock,
  Layers,
  TrendingUp
} from 'lucide-react';

interface KPIDashboardViewProps {
  incidents: Incident[];
  selectedBranch: string;
  selectedMonth: string;
  activeMainSection: MainSection;
  onSelectIncident: (inc: Incident) => void;
  onChangeMainSection?: (s: MainSection) => void;
}

export const KPIDashboardView: React.FC<KPIDashboardViewProps> = ({
  incidents,
  selectedBranch,
  selectedMonth,
  activeMainSection,
  onSelectIncident,
  onChangeMainSection
}) => {
  const [selectedSubTab, setSelectedSubTab] = useState<'MATRIZ' | 'GRAFICOS' | 'SUCURSALES'>('MATRIZ');

  // Text normalization helper to ensure matching works regardless of accents, casing or spaces
  const normalize = (s: string) => (s || '').trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, ' ');

  const matchesItem = (incItem: string, targetItem: string) => {
    const normInc = normalize(incItem);
    const normTarget = normalize(targetItem);
    if (!normInc || !normTarget) return false;
    if (normInc === normTarget) return true;
    if (normInc.length > 5 && normTarget.includes(normInc)) return true;
    if (normTarget.length > 5 && normInc.includes(normTarget)) return true;
    return false;
  };

  // Filter incidents by section, branch, month
  const filteredIncidents = incidents.filter(inc => {
    if (activeMainSection && inc.mainSection !== activeMainSection) return false;
    if (selectedBranch !== 'TODAS' && inc.branch !== selectedBranch) return false;
    if (selectedMonth !== 'TODOS' && inc.month !== selectedMonth) return false;
    return true;
  });

  // Calculate counts per item for the current active section
  const relevantTaxonomies = TAXONOMY.filter(t => t.mainSection === activeMainSection);
  const matchedIncidentIds = new Set<string>();

  // Group metrics by Taxonomy and dynamically add any custom assigned items
  const taxonomyStats = relevantTaxonomies.map(tax => {
    const itemsCount = tax.items.map(item => {
      const matching = filteredIncidents.filter(inc => {
        if (inc.subSection && inc.subSection !== tax.subSection) return false;
        const matches = matchesItem(inc.item, item);
        if (matches) matchedIncidentIds.add(inc.id);
        return matches;
      });
      return {
        name: item,
        count: matching.length,
        incidents: matching
      };
    });

    // Check for any unclassified incidents in this specific subsection
    const unclassifiedInSub = filteredIncidents.filter(inc => 
      inc.subSection === tax.subSection && !matchedIncidentIds.has(inc.id)
    );

    const customItemsMap = new Map<string, Incident[]>();
    unclassifiedInSub.forEach(inc => {
      const itemKey = inc.item?.trim() || 'Novedad Registrada';
      if (!customItemsMap.has(itemKey)) customItemsMap.set(itemKey, []);
      customItemsMap.get(itemKey)!.push(inc);
      matchedIncidentIds.add(inc.id);
    });

    customItemsMap.forEach((incs, itemKey) => {
      itemsCount.push({
        name: itemKey,
        count: incs.length,
        incidents: incs
      });
    });

    const totalSectionCount = itemsCount.reduce((acc, curr) => acc + curr.count, 0);

    return {
      subSection: tax.subSection,
      subSectionLabel: tax.subSectionLabel,
      classificationType: tax.classificationType,
      items: itemsCount,
      total: totalSectionCount
    };
  });

  // Any remaining incidents in this mainSection not yet mapped
  const unmappedIncidents = filteredIncidents.filter(inc => !matchedIncidentIds.has(inc.id));
  if (unmappedIncidents.length > 0 && taxonomyStats.length > 0) {
    taxonomyStats[0].items.push({
      name: 'Otras Novedades Registradas en la Sección',
      count: unmappedIncidents.length,
      incidents: unmappedIncidents
    });
    taxonomyStats[0].total += unmappedIncidents.length;
  }

  const grandTotal = taxonomyStats.reduce((acc, curr) => acc + curr.total, 0);

  // Other section counts for helpful cross-section navigation alert
  const otherSection: MainSection = activeMainSection === 'SEGURIDAD_FISICA' ? 'SSOMA' : 'SEGURIDAD_FISICA';
  const otherSectionCount = incidents.filter(i => 
    i.mainSection === otherSection &&
    (selectedBranch !== 'TODAS' ? i.branch === selectedBranch : true) &&
    (selectedMonth !== 'TODOS' ? i.month === selectedMonth : true)
  ).length;

  // Calculate branch distribution
  const branchStats = BRANCHES.map(branch => {
    const count = incidents.filter(inc => 
      inc.branch === branch && 
      (activeMainSection ? inc.mainSection === activeMainSection : true) &&
      (selectedMonth !== 'TODOS' ? inc.month === selectedMonth : true)
    ).length;
    return { branch, count };
  });

  // Executive high-level metrics
  const secTotal = incidents.filter(i => i.mainSection === 'SEGURIDAD_FISICA').length;
  const ssomaTotal = incidents.filter(i => i.mainSection === 'SSOMA').length;
  const totalAll = incidents.length;
  const resolvedTotal = incidents.filter(i => i.status === 'RESUELTO').length;
  const inProgressTotal = incidents.filter(i => i.status === 'EN_GESTION' || i.status === 'ABIERTO').length;
  const sortedBranches = [...branchStats].sort((a, b) => b.count - a.count);
  const topBranch = sortedBranches[0] || { branch: 'Tesalia Planta Gye', count: 0 };

  return (
    <div className="space-y-4 animate-in fade-in duration-300">
      
      {/* 1. EXECUTIVE KPI SUMMARY STRIP (Tarjetas Compactas de Alto Nivel para Gerencia) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
        {/* Card 1: Seguridad Física */}
        <div className="bg-white/95 backdrop-blur-md rounded-xl p-3 border border-slate-200/90 shadow-2xs hover:border-blue-400 hover:shadow-xs transition-all">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5 text-blue-600" />
              Seguridad Física
            </span>
            <span className="text-[10px] font-mono font-bold text-blue-700 bg-blue-50 px-1.5 py-0.2 rounded border border-blue-200">
              {totalAll > 0 ? `${Math.round((secTotal / totalAll) * 100)}%` : '0%'}
            </span>
          </div>
          <div className="flex items-baseline justify-between">
            <span className="text-2xl font-black text-slate-900 font-mono tracking-tight">{secTotal}</span>
            <span className="text-[11px] text-slate-500 font-medium">Novedades CCTV</span>
          </div>
          <div className="w-full bg-slate-100 h-1 rounded-full overflow-hidden mt-2">
            <div 
              className="bg-blue-600 h-full rounded-full" 
              style={{ width: `${totalAll > 0 ? (secTotal / totalAll) * 100 : 0}%` }}
            ></div>
          </div>
        </div>

        {/* Card 2: SSOMA */}
        <div className="bg-white/95 backdrop-blur-md rounded-xl p-3 border border-slate-200/90 shadow-2xs hover:border-emerald-400 hover:shadow-xs transition-all">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
              <HardHat className="w-3.5 h-3.5 text-emerald-600" />
              SSOMA Industrial
            </span>
            <span className="text-[10px] font-mono font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.2 rounded border border-emerald-200">
              {totalAll > 0 ? `${Math.round((ssomaTotal / totalAll) * 100)}%` : '0%'}
            </span>
          </div>
          <div className="flex items-baseline justify-between">
            <span className="text-2xl font-black text-slate-900 font-mono tracking-tight">{ssomaTotal}</span>
            <span className="text-[11px] text-slate-500 font-medium">Condiciones & Actos</span>
          </div>
          <div className="w-full bg-slate-100 h-1 rounded-full overflow-hidden mt-2">
            <div 
              className="bg-emerald-600 h-full rounded-full" 
              style={{ width: `${totalAll > 0 ? (ssomaTotal / totalAll) * 100 : 0}%` }}
            ></div>
          </div>
        </div>

        {/* Card 3: Resolución / Eficacia */}
        <div className="bg-white/95 backdrop-blur-md rounded-xl p-3 border border-slate-200/90 shadow-2xs hover:border-amber-400 hover:shadow-xs transition-all">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-amber-600" />
              Resolución Operativa
            </span>
            <span className="text-[10px] font-mono font-bold text-amber-800 bg-amber-50 px-1.5 py-0.2 rounded border border-amber-200">
              {totalAll > 0 ? `${Math.round((resolvedTotal / totalAll) * 100)}%` : '100%'}
            </span>
          </div>
          <div className="flex items-baseline justify-between">
            <span className="text-2xl font-black text-slate-900 font-mono tracking-tight">{resolvedTotal}</span>
            <span className="text-[11px] text-slate-500 font-medium">{inProgressTotal} en gestión</span>
          </div>
          <div className="w-full bg-slate-100 h-1 rounded-full overflow-hidden mt-2">
            <div 
              className="bg-amber-500 h-full rounded-full" 
              style={{ width: `${totalAll > 0 ? (resolvedTotal / totalAll) * 100 : 100}%` }}
            ></div>
          </div>
        </div>

        {/* Card 4: Top Sucursal CBC */}
        <div className="bg-white/95 backdrop-blur-md rounded-xl p-3 border border-slate-200/90 shadow-2xs hover:border-red-400 hover:shadow-xs transition-all">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
              <Building2 className="w-3.5 h-3.5 text-red-600" />
              Mayor Incidencia
            </span>
            <span className="text-[10px] font-mono font-bold text-red-700 bg-red-50 px-1.5 py-0.2 rounded border border-red-200">
              {topBranch.count} casos
            </span>
          </div>
          <div className="flex items-baseline justify-between">
            <span className="text-sm sm:text-base font-extrabold text-slate-900 truncate max-w-[140px] tracking-tight">
              {topBranch.branch}
            </span>
            <span className="text-[11px] text-slate-500 font-medium">6 Agencias</span>
          </div>
          <div className="w-full bg-slate-100 h-1 rounded-full overflow-hidden mt-2">
            <div 
              className="bg-red-600 h-full rounded-full" 
              style={{ width: `${totalAll > 0 ? (topBranch.count / totalAll) * 100 : 0}%` }}
            ></div>
          </div>
        </div>
      </div>

      {/* 2. Subtabs for Matrix view vs Charts vs Branches - Compact layout */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-white/90 backdrop-blur-md p-2 rounded-xl border border-slate-200 shadow-2xs">
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            onClick={() => setSelectedSubTab('MATRIZ')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
              selectedSubTab === 'MATRIZ'
                ? 'bg-gradient-to-r from-red-600 to-red-700 text-white shadow-xs'
                : 'bg-white text-slate-700 hover:text-slate-900 hover:bg-slate-50 border border-slate-200'
            }`}
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Matriz Oficial de Indicadores</span>
          </button>

          <button
            onClick={() => setSelectedSubTab('GRAFICOS')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
              selectedSubTab === 'GRAFICOS'
                ? 'bg-gradient-to-r from-red-600 to-red-700 text-white shadow-xs'
                : 'bg-white text-slate-700 hover:text-slate-900 hover:bg-slate-50 border border-slate-200'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>Gráficos y Tendencias</span>
          </button>

          <button
            onClick={() => setSelectedSubTab('SUCURSALES')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
              selectedSubTab === 'SUCURSALES'
                ? 'bg-gradient-to-r from-red-600 to-red-700 text-white shadow-xs'
                : 'bg-white text-slate-700 hover:text-slate-900 hover:bg-slate-50 border border-slate-200'
            }`}
          >
            <Building2 className="w-3.5 h-3.5" />
            <span>Comparativa por Sucursales (6)</span>
          </button>
        </div>

        <div className="text-xs text-slate-600 flex items-center gap-2 px-1">
          <span className="text-[11px] font-medium">Filtradas en vista:</span>
          <span className="font-mono font-bold text-slate-900 bg-slate-100 px-2 py-0.5 rounded border border-slate-300 text-xs">
            {filteredIncidents.length}
          </span>
        </div>
      </div>

      {/* Helpful Cross-Section Alert if current section has 0 records but other section has records */}
      {filteredIncidents.length === 0 && otherSectionCount > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs shadow-xs animate-in fade-in">
          <div className="flex items-center gap-3 text-amber-900">
            <div className="p-2 bg-amber-100 rounded-xl text-amber-700 shrink-0">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div>
              <p className="font-bold text-amber-950">
                La sección actual ({activeMainSection === 'SEGURIDAD_FISICA' ? 'Seguridad Física' : 'Seguridad Industrial / SSOMA'}) tiene 0 novedades con los filtros aplicados.
              </p>
              <p className="text-[11px] text-amber-800 mt-0.5">
                Tienes <strong>{otherSectionCount} {otherSectionCount === 1 ? 'novedad registrada' : 'novedades registradas'}</strong> en la sección <strong>{otherSection === 'SEGURIDAD_FISICA' ? 'Seguridad Física' : 'Seguridad Industrial (SSOMA)'}</strong>.
              </p>
            </div>
          </div>
          {onChangeMainSection && (
            <button
              onClick={() => onChangeMainSection(otherSection)}
              className="w-full sm:w-auto bg-amber-600 hover:bg-amber-700 text-white font-bold px-4 py-2 rounded-xl text-xs flex items-center justify-center gap-2 shadow-xs transition-colors shrink-0"
            >
              <span>Ver {otherSection === 'SEGURIDAD_FISICA' ? 'Seguridad Física' : 'SSOMA'} ({otherSectionCount})</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* VIEW 1: OFFICIAL MATRIX (Replicating exact PDF tables) */}
      {selectedSubTab === 'MATRIZ' && (
        <div className="space-y-3.5">
          {taxonomyStats.map((group, gIdx) => (
            <div 
              key={gIdx} 
              className="bg-white/95 backdrop-blur-xs border border-slate-200/90 rounded-xl overflow-hidden shadow-2xs hover:border-slate-300 transition-all"
            >
              {/* Compact Executive Table Header */}
              <div className={`py-2 px-3 sm:px-4 border-b border-slate-200 flex items-center justify-between ${
                activeMainSection === 'SEGURIDAD_FISICA'
                  ? 'bg-gradient-to-r from-slate-100 via-blue-50/40 to-white'
                  : 'bg-gradient-to-r from-slate-100 via-emerald-50/40 to-white'
              }`}>
                <div>
                  <span className="text-[9.5px] font-extrabold uppercase tracking-wider text-slate-500 block leading-tight">
                    {group.subSectionLabel}
                  </span>
                  <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 tracking-tight leading-tight">
                    {group.classificationType.toUpperCase()}
                  </h3>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-slate-600 font-medium">Subtotal:</span>
                  <span className="font-mono font-black text-red-600 text-xs sm:text-sm bg-red-50 px-2 py-0.5 rounded border border-red-200">
                    {group.total}
                  </span>
                </div>
              </div>

              {/* Compact High-Density Table */}
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50/80 text-slate-600 border-b border-slate-200 text-[10.5px] uppercase tracking-wider font-bold">
                      <th className="py-1.5 px-3 w-10 text-center">Nº</th>
                      <th className="py-1.5 px-3">Ítem de Indicador / Novedad</th>
                      <th className="py-1.5 px-3 text-center w-20">Total</th>
                      <th className="py-1.5 px-3 text-center w-24">Porcentaje</th>
                      <th className="py-1.5 px-3 text-right w-28">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {group.items.map((it, idx) => {
                      const percentage = grandTotal > 0 ? ((it.count / grandTotal) * 100).toFixed(1) : '0.0';
                      const hasIncidents = it.count > 0;

                      return (
                        <tr 
                          key={idx}
                          className={`hover:bg-slate-50/80 transition-colors ${
                            hasIncidents ? 'bg-amber-50/25' : ''
                          }`}
                        >
                          <td className="py-1.5 px-3 text-center text-slate-400 font-mono text-[11px]">
                            {idx + 1}
                          </td>
                          <td className="py-1.5 px-3 font-semibold text-slate-800 text-[11.5px]">
                            {it.name}
                          </td>
                          <td className="py-1.5 px-3 text-center font-mono font-bold text-xs">
                            <span className={`px-2 py-0.2 rounded font-bold ${
                              hasIncidents ? 'bg-red-100 text-red-700 border border-red-200' : 'text-slate-400'
                            }`}>
                              {it.count}
                            </span>
                          </td>
                          <td className="py-1.5 px-3 text-center font-mono text-slate-600 text-[11px]">
                            <div className="flex items-center justify-center gap-1.5">
                              <span className="font-semibold">{hasIncidents ? `${percentage}%` : '0%'}</span>
                              {hasIncidents && (
                                <div className="w-10 bg-slate-200 h-1 rounded-full overflow-hidden hidden sm:block">
                                  <div 
                                    className="bg-red-600 h-full rounded-full"
                                    style={{ width: `${Math.min(100, Number(percentage) * 2)}%` }}
                                  ></div>
                                </div>
                              )}
                            </div>
                          </td>
                          <td className="py-1.5 px-3 text-right">
                            {hasIncidents ? (
                              <button
                                onClick={() => {
                                  if (it.incidents[0]) onSelectIncident(it.incidents[0]);
                                }}
                                className="text-teal-700 hover:text-teal-900 font-bold inline-flex items-center gap-1 hover:underline text-[10.5px]"
                              >
                                <Eye className="w-3 h-3" />
                                Ver ({it.count})
                              </button>
                            ) : (
                              <span className="text-slate-300 text-[10.5px]">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-50/80 font-bold text-slate-800 border-t border-slate-200 text-xs">
                      <td colSpan={2} className="py-2 px-3 text-right uppercase tracking-wider text-[10.5px] text-slate-600">
                        SUBTOTAL {group.classificationType.toUpperCase()}:
                      </td>
                      <td className="py-2 px-3 text-center font-mono text-red-600 text-xs sm:text-sm font-black">
                        {group.total}
                      </td>
                      <td className="py-2 px-3 text-center font-mono text-slate-700 text-xs">
                        {grandTotal > 0 ? `${((group.total / grandTotal) * 100).toFixed(0)}%` : '0%'}
                      </td>
                      <td></td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* VIEW 2: BAR CHARTS & TRENDS (Replicating exact PDF visual charts) */}
      {selectedSubTab === 'GRAFICOS' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          
          {taxonomyStats.map((group, gIdx) => {
            const maxVal = Math.max(...group.items.map(i => i.count), 1);

            return (
              <div 
                key={gIdx}
                className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between pb-3 border-b border-slate-200 mb-4">
                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
                        {group.subSectionLabel}
                      </span>
                      <h4 className="font-extrabold text-sm text-slate-900">
                        {group.classificationType}
                      </h4>
                    </div>
                    <span className="text-xs bg-slate-100 text-slate-800 font-mono px-2 py-0.5 rounded border border-slate-200 font-bold">
                      Total: {group.total}
                    </span>
                  </div>

                  {/* Horizontal Bar Visualizer */}
                  <div className="space-y-3">
                    {group.items.map((it, idx) => {
                      const barWidth = maxVal > 0 ? (it.count / maxVal) * 100 : 0;

                      return (
                        <div key={idx} className="space-y-1">
                          <div className="flex justify-between items-center text-xs">
                            <span className={`truncate max-w-[260px] sm:max-w-[340px] ${
                              it.count > 0 ? 'text-slate-900 font-bold' : 'text-slate-500 font-medium'
                            }`}>
                              {it.name}
                            </span>
                            <span className={`font-mono text-xs font-black ${
                              it.count > 0 ? 'text-red-600' : 'text-slate-400'
                            }`}>
                              {it.count}
                            </span>
                          </div>
                          
                          <div className="w-full bg-slate-100 rounded-full h-3 overflow-hidden border border-slate-200">
                            <div
                              className={`h-full rounded-full transition-all duration-500 ${
                                it.count > 0 
                                  ? 'bg-gradient-to-r from-red-600 to-amber-500' 
                                  : 'bg-transparent'
                              }`}
                              style={{ width: `${Math.max(barWidth, it.count > 0 ? 8 : 0)}%` }}
                            ></div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-5 pt-3 border-t border-slate-200 flex items-center justify-between text-[11px] text-slate-500">
                  <span>Valores consolidados - Período 2026</span>
                  <span className="text-teal-700 font-bold">Consola Liderman - Tesalia CBC</span>
                </div>
              </div>
            );
          })}

        </div>
      )}

      {/* VIEW 3: SUCURSALES COMPARISON */}
      {selectedSubTab === 'SUCURSALES' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-6">
          <div className="flex items-center justify-between border-b border-slate-200 pb-4">
            <div>
              <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                <Building2 className="w-5 h-5 text-red-600" />
                Distribución de Incidentes por Sucursales (6 Localidades)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Seguimiento por planta y agencia en el Proyecto Tesalia CBC
              </p>
            </div>
            <div className="text-right">
              <span className="text-xs text-slate-500 block">Total en Sucursales:</span>
              <span className="font-mono font-black text-lg text-slate-900">
                {branchStats.reduce((a, b) => a + b.count, 0)}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {branchStats.map((bs, i) => {
              const maxBranch = Math.max(...branchStats.map(b => b.count), 1);
              const branchPercentage = ((bs.count / maxBranch) * 100);

              return (
                <div 
                  key={i}
                  className="bg-slate-50 p-4 rounded-xl border border-slate-200 flex flex-col justify-between gap-3 hover:border-slate-300 transition-colors shadow-xs"
                >
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="text-[10px] text-slate-500 font-bold uppercase tracking-wider block">
                        LOCALIDAD OFICIAL
                      </span>
                      <h4 className="font-extrabold text-base text-slate-900 mt-0.5">
                        {bs.branch}
                      </h4>
                    </div>
                    <span className="text-lg font-mono font-black text-red-600 bg-red-50 px-2.5 py-0.5 rounded border border-red-200">
                      {bs.count}
                    </span>
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] text-slate-600">
                      <span>Carga operativa</span>
                      <span className="font-bold">{bs.count} novedades</span>
                    </div>
                    <div className="w-full bg-slate-200 h-2 rounded-full overflow-hidden">
                      <div 
                        className="bg-teal-600 h-full rounded-full transition-all duration-500"
                        style={{ width: `${Math.max(branchPercentage, bs.count > 0 ? 10 : 2)}%` }}
                      ></div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

        </div>
      )}

    </div>
  );
};
