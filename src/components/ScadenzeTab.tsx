import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  fetchTuttiLotti,
  eliminaLottoById,
  giorniAllaScadenza,
  classificaUrgenza,
  formatScadenzaItaliana,
  type LottoScadenza,
  type PianoCanonico,
  type UrgenzaScadenza
} from '../lib/lottiService';
import type { Medication } from '../lib/supabase';

interface ScadenzeTabProps {
  onBack: () => void;
  medications?: Medication[];
  isUnlocked?: boolean;
  onChanged?: () => void;
}

type FiltroUrgenza = 'tutte' | 'critici' | 'scaduti' | 'entro_30' | 'entro_60' | 'ok';
type FiltroPiano = 'tutti' | PianoCanonico;

export const ScadenzeTab: React.FC<ScadenzeTabProps> = ({
  onBack,
  medications = [],
  isUnlocked = false,
  onChanged
}) => {
  const [lotti, setLotti] = useState<LottoScadenza[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Filtri UI
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [filtroPiano, setFiltroPiano] = useState<FiltroPiano>('tutti');
  const [filtroUrgenza, setFiltroUrgenza] = useState<FiltroUrgenza>('tutte');

  // Stato eliminazione inline (zero window.confirm)
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Controllo sblocco PIN (da prop o da sessionStorage)
  const effectiveUnlocked = useMemo(() => {
    if (isUnlocked) return true;
    if (typeof window !== 'undefined') {
      return sessionStorage.getItem('rsa_unlocked') === '1';
    }
    return false;
  }, [isUnlocked]);

  // Caricamento iniziale e ricarica dati
  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await fetchTuttiLotti();
      // Ordinamento primario FEFO (scadenza_iso ASC), secondario nome farmaco ASC, terziario piano ASC
      const ordinati = [...data].sort((a, b) => {
        if (a.scadenza_iso !== b.scadenza_iso) {
          return a.scadenza_iso.localeCompare(b.scadenza_iso);
        }
        if (a.farmaco_nome !== b.farmaco_nome) {
          return a.farmaco_nome.localeCompare(b.farmaco_nome);
        }
        return a.piano.localeCompare(b.piano);
      });
      setLotti(ordinati);
    } catch (err: any) {
      console.error('[ScadenzeTab] Errore caricamento lotti:', err);
      setErrorMsg('Impossibile caricare i dati dei lotti e delle scadenze da Supabase.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Dizionario farmaci da medications per arricchire la ricerca su dosaggi e principi attivi
  const medsMap = useMemo(() => {
    const map = new Map<string, Medication>();
    for (const m of medications) {
      if (m && m.id) {
        map.set(m.id, m);
      }
    }
    return map;
  }, [medications]);

  // KPI Contatori sintetici calcolati su TUTTI i lotti attivi
  const kpiStats = useMemo(() => {
    let scadutiCount = 0;
    let scadutiScatole = 0;
    let entro30Count = 0;
    let entro30Scatole = 0;
    let entro60Count = 0;
    let entro60Scatole = 0;
    let okCount = 0;
    let okScatole = 0;
    let totScatole = 0;

    for (const item of lotti) {
      const gg = giorniAllaScadenza(item.scadenza_iso);
      const urg = classificaUrgenza(gg);
      const qta = item.quantita || 0;
      totScatole += qta;

      if (urg === 'scaduto') {
        scadutiCount += 1;
        scadutiScatole += qta;
      } else if (urg === 'entro_30') {
        entro30Count += 1;
        entro30Scatole += qta;
      } else if (urg === 'entro_60') {
        entro60Count += 1;
        entro60Scatole += qta;
      } else {
        okCount += 1;
        okScatole += qta;
      }
    }

    return {
      totLotti: lotti.length,
      totScatole,
      scadutiCount,
      scadutiScatole,
      entro30Count,
      entro30Scatole,
      entro60Count,
      entro60Scatole,
      okCount,
      okScatole,
      criticiTot: scadutiCount + entro30Count
    };
  }, [lotti]);

  // Filtraggio dinamico lotti
  const filteredLotti = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    return lotti.filter((item) => {
      // Filtro Piano
      if (filtroPiano !== 'tutti' && item.piano !== filtroPiano) {
        return false;
      }

      // Filtro Urgenza
      const gg = giorniAllaScadenza(item.scadenza_iso);
      const urg = classificaUrgenza(gg);

      if (filtroUrgenza === 'critici') {
        if (urg !== 'scaduto' && urg !== 'entro_30') return false;
      } else if (filtroUrgenza === 'scaduti') {
        if (urg !== 'scaduto') return false;
      } else if (filtroUrgenza === 'entro_30') {
        if (urg !== 'entro_30') return false;
      } else if (filtroUrgenza === 'entro_60') {
        if (urg !== 'entro_60') return false;
      } else if (filtroUrgenza === 'ok') {
        if (urg !== 'ok') return false;
      }

      // Filtro Ricerca Testuale (Nome, Lotto, Dosaggio/Principio Attivo se presente)
      if (q) {
        const medInfo = medsMap.get(item.medication_id);
        const matchNome = (item.farmaco_nome || '').toLowerCase().includes(q);
        const matchLotto = (item.lotto || '').toLowerCase().includes(q);
        const matchDosaggio = medInfo?.dosage ? medInfo.dosage.toLowerCase().includes(q) : false;
        const matchPrincipio = medInfo?.principio_attivo ? medInfo.principio_attivo.toLowerCase().includes(q) : false;
        const matchCommerciale = medInfo?.nome_commerciale ? medInfo.nome_commerciale.toLowerCase().includes(q) : false;

        if (!matchNome && !matchLotto && !matchDosaggio && !matchPrincipio && !matchCommerciale) {
          return false;
        }
      }

      return true;
    });
  }, [lotti, filtroPiano, filtroUrgenza, searchQuery, medsMap]);

  // Gestione Eliminazione Singola Riga Lotto con conferma inline (senza window.confirm)
  const handleConfermaElimina = async (id: string) => {
    if (!effectiveUnlocked) {
      setErrorMsg('Funzionalità protetta: è necessario sbloccare la pagina con il PIN.');
      setConfirmDeleteId(null);
      return;
    }

    setDeletingId(id);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const ok = await eliminaLottoById(id);
      if (ok) {
        setLotti((prev) => prev.filter((l) => l.id !== id));
        setSuccessMsg('Lotto rimosso correttamente dal registro scadenze.');
        onChanged?.();
      } else {
        setErrorMsg('Errore durante la rimozione del lotto su Supabase.');
      }
    } catch (err: any) {
      console.error('[ScadenzeTab] Errore eliminazione lotto:', err);
      setErrorMsg('Si è verificato un errore durante la rimozione del lotto.');
    } finally {
      setDeletingId(null);
      setConfirmDeleteId(null);
    }
  };

  const handlePrint = () => {
    if (typeof window !== 'undefined') {
      window.print();
    }
  };

  // Helper stile badge urgenza
  const renderBadgeUrgenza = (scadenzaIso: string) => {
    const gg = giorniAllaScadenza(scadenzaIso);
    const urg = classificaUrgenza(gg);

    if (urg === 'scaduto') {
      return (
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            padding: '3px 8px',
            borderRadius: '12px',
            fontSize: '11px',
            fontWeight: 700,
            backgroundColor: '#fee2e2',
            color: '#b91c1c',
            border: '1px solid #f87171'
          }}
        >
          ● SCADUTO ({Math.abs(gg)} gg fa)
        </span>
      );
    }

    if (urg === 'entro_30') {
      return (
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            padding: '3px 8px',
            borderRadius: '12px',
            fontSize: '11px',
            fontWeight: 700,
            backgroundColor: '#ffedd5',
            color: '#c2410c',
            border: '1px solid #fb923c'
          }}
        >
          ▲ Entro 30 gg ({gg} gg)
        </span>
      );
    }

    if (urg === 'entro_60') {
      return (
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            padding: '3px 8px',
            borderRadius: '12px',
            fontSize: '11px',
            fontWeight: 600,
            backgroundColor: '#fef9c3',
            color: '#a16207',
            border: '1px solid #facc15'
          }}
        >
          ⏱ Entro 60 gg ({gg} gg)
        </span>
      );
    }

    return (
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          padding: '3px 8px',
          borderRadius: '12px',
          fontSize: '11px',
          fontWeight: 600,
          backgroundColor: '#dcfce7',
          color: '#15803d',
          border: '1px solid #86efac'
        }}
      >
        ✓ In regola ({gg} gg)
      </span>
    );
  };

  // Helper stile badge piano
  const renderBadgePiano = (piano: PianoCanonico) => {
    const isMagazzino = piano === 'PL';
    const bg = isMagazzino ? '#e0e7ff' : '#f1f5f9';
    const border = isMagazzino ? '#818cf8' : '#cbd5e1';
    const color = isMagazzino ? '#3730a3' : '#334155';
    const label = isMagazzino ? 'PL (Magazzino)' : `Piano ${piano}`;

    return (
      <span
        style={{
          display: 'inline-block',
          padding: '2px 8px',
          borderRadius: '6px',
          fontSize: '12px',
          fontWeight: 700,
          backgroundColor: bg,
          border: `1px solid ${border}`,
          color
        }}
      >
        {label}
      </span>
    );
  };

  return (
    <div className="scadenze-tab-wrapper" style={{ padding: '16px', maxWidth: '1400px', margin: '0 auto' }}>
      {/* Stili di stampa dedicati A4 e reset visualizzazione */}
      <style>{`
        @media print {
          .no-print {
            display: none !important;
          }
          .print-header {
            display: block !important;
            margin-bottom: 16px;
          }
          .scadenze-tab-wrapper {
            padding: 0 !important;
            max-width: 100% !important;
          }
          table {
            width: 100% !important;
            border-collapse: collapse !important;
            font-size: 10pt !important;
          }
          th, td {
            border: 1px solid #333 !important;
            padding: 4px 6px !important;
          }
        }
        @media screen {
          .print-header {
            display: none;
          }
        }
      `}</style>

      {/* Intestazione Stampa A4 */}
      <div className="print-header">
        <h2 style={{ margin: 0, fontSize: '18px', color: '#1e293b' }}>RSA Gestione Scorte — Registro Scadenze & Lotti (FEFO)</h2>
        <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px' }}>
          Data Stampa: {new Date().toLocaleString('it-IT')} — Totale Lotti: {kpiStats.totLotti} — Totale Scatole: {kpiStats.totScatole}
        </div>
      </div>

      {/* Header Superiore Standard */}
      <div
        className="no-print"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          marginBottom: '16px',
          borderBottom: '1px solid #e2e8f0',
          paddingBottom: '14px'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <button
            type="button"
            onClick={onBack}
            style={{
              padding: '8px 14px',
              backgroundColor: '#f1f5f9',
              border: '1px solid #cbd5e1',
              borderRadius: '8px',
              fontWeight: 600,
              color: '#334155',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            ← Torna all'Armadio Farmacia
          </button>
          <div>
            <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 800, color: '#0f172a' }}>
              Controllo Lotti & Scadenze Farmaci
            </h1>
            <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>
              Ordinamento rigoroso FEFO (First Expired, First Out) — Supabase RSA
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            style={{
              padding: '8px 14px',
              backgroundColor: '#ffffff',
              border: '1px solid #cbd5e1',
              borderRadius: '8px',
              fontWeight: 600,
              color: '#334155',
              cursor: loading ? 'not-allowed' : 'pointer'
            }}
          >
            {loading ? 'Aggiornamento...' : '🔄 Aggiorna'}
          </button>
          <button
            type="button"
            onClick={handlePrint}
            style={{
              padding: '8px 16px',
              backgroundColor: '#0284c7',
              color: '#ffffff',
              border: 'none',
              borderRadius: '8px',
              fontWeight: 600,
              cursor: 'pointer'
            }}
          >
            🖨️ Stampa A4
          </button>
        </div>
      </div>

      {/* Notifiche Inline (Success / Error) - Senza window.alert */}
      {errorMsg && (
        <div
          className="no-print"
          style={{
            padding: '10px 14px',
            backgroundColor: '#fee2e2',
            border: '1px solid #fca5a5',
            borderRadius: '8px',
            color: '#991b1b',
            marginBottom: '14px',
            fontSize: '13px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center'
          }}
        >
          <span>{errorMsg}</span>
          <button
            onClick={() => setErrorMsg(null)}
            style={{ background: 'none', border: 'none', color: '#991b1b', fontWeight: 700, cursor: 'pointer' }}
          >
            ✕
          </button>
        </div>
      )}

      {successMsg && (
        <div
          className="no-print"
          style={{
            padding: '10px 14px',
            backgroundColor: '#dcfce7',
            border: '1px solid #86efac',
            borderRadius: '8px',
            color: '#166534',
            marginBottom: '14px',
            fontSize: '13px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center'
          }}
        >
          <span>{successMsg}</span>
          <button
            onClick={() => setSuccessMsg(null)}
            style={{ background: 'none', border: 'none', color: '#166534', fontWeight: 700, cursor: 'pointer' }}
          >
            ✕
          </button>
        </div>
      )}

      {/* KPI Cards Riepilogative */}
      <div
        className="no-print"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: '12px',
          marginBottom: '16px'
        }}
      >
        {/* Card Scaduti */}
        <div
          onClick={() => setFiltroUrgenza(filtroUrgenza === 'scaduti' ? 'tutte' : 'scaduti')}
          style={{
            backgroundColor: '#fff',
            border: `2px solid ${filtroUrgenza === 'scaduti' ? '#dc2626' : '#fecaca'}`,
            borderRadius: '10px',
            padding: '12px 14px',
            cursor: 'pointer',
            boxShadow: '0 1px 3px rgba(0,0,0,0.05)'
          }}
        >
          <div style={{ fontSize: '12px', fontWeight: 700, color: '#dc2626', textTransform: 'uppercase' }}>
            ● Scaduti
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', marginTop: '6px' }}>
            <span style={{ fontSize: '26px', fontWeight: 800, color: '#991b1b' }}>{kpiStats.scadutiCount}</span>
            <span style={{ fontSize: '13px', color: '#64748b' }}>lotti ({kpiStats.scadutiScatole} scatole)</span>
          </div>
        </div>

        {/* Card Entro 30 giorni */}
        <div
          onClick={() => setFiltroUrgenza(filtroUrgenza === 'entro_30' ? 'tutte' : 'entro_30')}
          style={{
            backgroundColor: '#fff',
            border: `2px solid ${filtroUrgenza === 'entro_30' ? '#ea580c' : '#fed7aa'}`,
            borderRadius: '10px',
            padding: '12px 14px',
            cursor: 'pointer',
            boxShadow: '0 1px 3px rgba(0,0,0,0.05)'
          }}
        >
          <div style={{ fontSize: '12px', fontWeight: 700, color: '#ea580c', textTransform: 'uppercase' }}>
            ▲ Entro 30 giorni
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', marginTop: '6px' }}>
            <span style={{ fontSize: '26px', fontWeight: 800, color: '#c2410c' }}>{kpiStats.entro30Count}</span>
            <span style={{ fontSize: '13px', color: '#64748b' }}>lotti ({kpiStats.entro30Scatole} scatole)</span>
          </div>
        </div>

        {/* Card Entro 60 giorni */}
        <div
          onClick={() => setFiltroUrgenza(filtroUrgenza === 'entro_60' ? 'tutte' : 'entro_60')}
          style={{
            backgroundColor: '#fff',
            border: `2px solid ${filtroUrgenza === 'entro_60' ? '#ca8a04' : '#fef08a'}`,
            borderRadius: '10px',
            padding: '12px 14px',
            cursor: 'pointer',
            boxShadow: '0 1px 3px rgba(0,0,0,0.05)'
          }}
        >
          <div style={{ fontSize: '12px', fontWeight: 700, color: '#ca8a04', textTransform: 'uppercase' }}>
            ⏱ Entro 60 giorni
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', marginTop: '6px' }}>
            <span style={{ fontSize: '26px', fontWeight: 800, color: '#a16207' }}>{kpiStats.entro60Count}</span>
            <span style={{ fontSize: '13px', color: '#64748b' }}>lotti ({kpiStats.entro60Scatole} scatole)</span>
          </div>
        </div>

        {/* Card Totale Monitorato / Regolari */}
        <div
          onClick={() => setFiltroUrgenza(filtroUrgenza === 'ok' ? 'tutte' : 'ok')}
          style={{
            backgroundColor: '#fff',
            border: `2px solid ${filtroUrgenza === 'ok' ? '#16a34a' : '#bbf7d0'}`,
            borderRadius: '10px',
            padding: '12px 14px',
            cursor: 'pointer',
            boxShadow: '0 1px 3px rgba(0,0,0,0.05)'
          }}
        >
          <div style={{ fontSize: '12px', fontWeight: 700, color: '#16a34a', textTransform: 'uppercase' }}>
            ✓ In regola & Totale
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', marginTop: '6px' }}>
            <span style={{ fontSize: '26px', fontWeight: 800, color: '#166534' }}>{kpiStats.totScatole}</span>
            <span style={{ fontSize: '13px', color: '#64748b' }}>scatole ({kpiStats.totLotti} lotti)</span>
          </div>
        </div>
      </div>

      {/* Barra Filtri e Ricerca */}
      <div
        className="no-print"
        style={{
          backgroundColor: '#f8fafc',
          border: '1px solid #e2e8f0',
          borderRadius: '10px',
          padding: '12px 14px',
          marginBottom: '16px',
          display: 'flex',
          flexWrap: 'wrap',
          gap: '12px',
          alignItems: 'center',
          justifyContent: 'space-between'
        }}
      >
        {/* Ricerca Testuale */}
        <div style={{ flex: '1 1 280px', position: 'relative' }}>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cerca farmaco, lotto o dosaggio..."
            style={{
              width: '100%',
              padding: '8px 12px',
              borderRadius: '6px',
              border: '1px solid #cbd5e1',
              fontSize: '13px',
              outline: 'none',
              boxSizing: 'border-box'
            }}
          />
        </div>

        {/* Filtro Piano Pills */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '12px', fontWeight: 600, color: '#475569', marginRight: '4px' }}>Piano:</span>
          {(['tutti', 'PT', '1', '2', '3', 'PL'] as const).map((p) => {
            const isSelected = filtroPiano === p;
            const label = p === 'tutti' ? 'Tutti' : p === 'PL' ? 'PL' : `P${p}`;
            return (
              <button
                key={p}
                type="button"
                onClick={() => setFiltroPiano(p)}
                style={{
                  padding: '4px 10px',
                  borderRadius: '6px',
                  fontSize: '12px',
                  fontWeight: isSelected ? 700 : 500,
                  backgroundColor: isSelected ? '#0f172a' : '#ffffff',
                  color: isSelected ? '#ffffff' : '#334155',
                  border: `1px solid ${isSelected ? '#0f172a' : '#cbd5e1'}`,
                  cursor: 'pointer'
                }}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Filtro Urgenza Pills */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '12px', fontWeight: 600, color: '#475569', marginRight: '4px' }}>Urgenza:</span>
          {(
            [
              { id: 'tutte', label: 'Tutte' },
              { id: 'critici', label: 'Critici (≤30gg)' },
              { id: 'scaduti', label: 'Scaduti' },
              { id: 'entro_30', label: '≤ 30 gg' },
              { id: 'entro_60', label: '≤ 60 gg' },
              { id: 'ok', label: 'In regola' }
            ] as const
          ).map((u) => {
            const isSelected = filtroUrgenza === u.id;
            return (
              <button
                key={u.id}
                type="button"
                onClick={() => setFiltroUrgenza(u.id)}
                style={{
                  padding: '4px 10px',
                  borderRadius: '6px',
                  fontSize: '12px',
                  fontWeight: isSelected ? 700 : 500,
                  backgroundColor: isSelected ? '#0f172a' : '#ffffff',
                  color: isSelected ? '#ffffff' : '#334155',
                  border: `1px solid ${isSelected ? '#0f172a' : '#cbd5e1'}`,
                  cursor: 'pointer'
                }}
              >
                {u.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Tabella Lotti FEFO */}
      <div
        style={{
          backgroundColor: '#fff',
          borderRadius: '10px',
          border: '1px solid #e2e8f0',
          overflowX: 'auto',
          boxShadow: '0 1px 3px rgba(0,0,0,0.03)'
        }}
      >
        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
          <thead>
            <tr style={{ backgroundColor: '#f8fafc', borderBottom: '2px solid #e2e8f0' }}>
              <th style={{ padding: '10px 14px', fontWeight: 700, color: '#334155' }}>Stato FEFO</th>
              <th style={{ padding: '10px 14px', fontWeight: 700, color: '#334155' }}>Farmaco</th>
              <th style={{ padding: '10px 14px', fontWeight: 700, color: '#334155' }}>Piano</th>
              <th style={{ padding: '10px 14px', fontWeight: 700, color: '#334155' }}>Lotto</th>
              <th style={{ padding: '10px 14px', fontWeight: 700, color: '#334155' }}>Scadenza</th>
              <th style={{ padding: '10px 14px', fontWeight: 700, color: '#334155', textAlign: 'right' }}>Quantità</th>
              <th style={{ padding: '10px 14px', fontWeight: 700, color: '#334155' }}>Origine / Carico</th>
              <th className="no-print" style={{ padding: '10px 14px', fontWeight: 700, color: '#334155', textAlign: 'center' }}>
                Azioni
              </th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={8} style={{ padding: '24px', textAlign: 'center', color: '#64748b' }}>
                  Caricamento lotti e scadenze in corso...
                </td>
              </tr>
            ) : filteredLotti.length === 0 ? (
              <tr>
                <td colSpan={8} style={{ padding: '28px', textAlign: 'center', color: '#64748b' }}>
                  Nessun lotto trovato con i filtri selezionati.
                </td>
              </tr>
            ) : (
              filteredLotti.map((item) => {
                const medInfo = medsMap.get(item.medication_id);
                const isConfirming = confirmDeleteId === item.id;
                const isDeleting = deletingId === item.id;

                return (
                  <tr
                    key={item.id}
                    style={{
                      borderBottom: '1px solid #f1f5f9',
                      backgroundColor: isConfirming ? '#fff7ed' : '#ffffff'
                    }}
                  >
                    {/* Stato FEFO */}
                    <td style={{ padding: '10px 14px', whiteSpace: 'nowrap' }}>
                      {renderBadgeUrgenza(item.scadenza_iso)}
                    </td>

                    {/* Farmaco & Dettaglio */}
                    <td style={{ padding: '10px 14px' }}>
                      <div style={{ fontWeight: 700, color: '#0f172a' }}>{item.farmaco_nome}</div>
                      {(medInfo?.dosage || medInfo?.principio_attivo) && (
                        <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                          {[medInfo?.principio_attivo, medInfo?.dosage].filter(Boolean).join(' • ')}
                        </div>
                      )}
                    </td>

                    {/* Piano */}
                    <td style={{ padding: '10px 14px', whiteSpace: 'nowrap' }}>
                      {renderBadgePiano(item.piano)}
                    </td>

                    {/* Lotto */}
                    <td style={{ padding: '10px 14px', fontFamily: 'monospace', fontWeight: 600, color: '#1e293b' }}>
                      {item.lotto || '—'}
                    </td>

                    {/* Scadenza */}
                    <td style={{ padding: '10px 14px', whiteSpace: 'nowrap', fontWeight: 600 }}>
                      {formatScadenzaItaliana(item.scadenza_iso, item.scadenza_label)}
                    </td>

                    {/* Quantità */}
                    <td style={{ padding: '10px 14px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <span
                        style={{
                          display: 'inline-block',
                          padding: '2px 8px',
                          borderRadius: '12px',
                          backgroundColor: '#f1f5f9',
                          fontWeight: 700,
                          fontSize: '13px',
                          color: '#0f172a'
                        }}
                      >
                        {item.quantita} {item.quantita === 1 ? 'scatola' : 'scatole'}
                      </span>
                    </td>

                    {/* Origine e Data Carico */}
                    <td style={{ padding: '10px 14px', fontSize: '12px', color: '#64748b' }}>
                      <div>{item.origine || 'ACC_DDT'}</div>
                      {item.data_carico && (
                        <div style={{ fontSize: '10px', color: '#94a3b8' }}>
                          {new Date(item.data_carico).toLocaleDateString('it-IT')}
                        </div>
                      )}
                    </td>

                    {/* Azioni con Conferma Inline (Senza window.confirm) */}
                    <td className="no-print" style={{ padding: '10px 14px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                      {isConfirming ? (
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          <span style={{ fontSize: '11px', fontWeight: 700, color: '#c2410c' }}>Eliminare?</span>
                          <button
                            type="button"
                            onClick={() => handleConfermaElimina(item.id)}
                            disabled={isDeleting}
                            style={{
                              padding: '2px 8px',
                              backgroundColor: '#dc2626',
                              color: '#fff',
                              border: 'none',
                              borderRadius: '4px',
                              fontSize: '11px',
                              fontWeight: 700,
                              cursor: isDeleting ? 'not-allowed' : 'pointer'
                            }}
                          >
                            {isDeleting ? '...' : 'Sì'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            disabled={isDeleting}
                            style={{
                              padding: '2px 8px',
                              backgroundColor: '#e2e8f0',
                              color: '#334155',
                              border: 'none',
                              borderRadius: '4px',
                              fontSize: '11px',
                              fontWeight: 600,
                              cursor: 'pointer'
                            }}
                          >
                            No
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            if (!effectiveUnlocked) {
                              setErrorMsg('Per eliminare singoli lotti sbloccare prima con il PIN.');
                              return;
                            }
                            setConfirmDeleteId(item.id);
                          }}
                          title={effectiveUnlocked ? 'Elimina riga lotto' : 'Richiede sblocco con PIN'}
                          style={{
                            padding: '4px 8px',
                            backgroundColor: 'transparent',
                            color: effectiveUnlocked ? '#ef4444' : '#cbd5e1',
                            border: `1px solid ${effectiveUnlocked ? '#fca5a5' : '#e2e8f0'}`,
                            borderRadius: '6px',
                            fontSize: '12px',
                            cursor: effectiveUnlocked ? 'pointer' : 'not-allowed'
                          }}
                        >
                          🗑️
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Footer Riepilogo a piè di pagina */}
      <div
        className="no-print"
        style={{
          marginTop: '12px',
          fontSize: '12px',
          color: '#64748b',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center'
        }}
      >
        <div>
          Mostrati <strong>{filteredLotti.length}</strong> lotti su <strong>{lotti.length}</strong> totali.
        </div>
        <div>
          Normativa FEFO attiva: i lotti visualizzati in cima sono i primi da dispensare e somministrare.
        </div>
      </div>
    </div>
  );
};

export default ScadenzeTab;