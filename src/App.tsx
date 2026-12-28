import { useCallback, useEffect, useState } from 'react';
import { Package, Warehouse, Bandage, ShoppingCart, RefreshCw, ClipboardList, Database } from 'lucide-react';
import { supabase, USE_APPWRITE, type Medication, type MedicationInsert, needsOrder } from '@/lib/supabase';
import { scaricaLottiDaField } from '@/lib/lottiService';
import { migraAppwriteSuSupabase, type EsitoMigrazioneSupabase } from '@/lib/migraAppwriteSupabase';
import InventoryTab from '@/components/InventoryTab';
import OrdiniTab from '@/components/OrdiniTab';
import PrelievoPage from '@/components/PrelievoPage';
import PrelieviTab from '@/components/PrelieviTab';

type Tab = 'farmacia' | 'presidi' | 'ordini' | 'prelievi';

function MainApp() {
  const [medications, setMedications] = useState<Medication[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>('farmacia');
  const [refreshing, setRefreshing] = useState(false);
  const [ordiniPresidiOpen, setOrdiniPresidiOpen] = useState(false);
  const [showBackupReminder, setShowBackupReminder] = useState(false);
  const [backupDaysAgo, setBackupDaysAgo] = useState<number | null>(null);
  const [migraOpen, setMigraOpen] = useState(false);
  const [migraInCorso, setMigraInCorso] = useState(false);
  const [migraStato, setMigraStato] = useState<string>('');
  const [migraEsito, setMigraEsito] = useState<EsitoMigrazioneSupabase | null>(null);

  const avviaMigrazioneSupabase = async () => {
    setMigraInCorso(true);
    setMigraEsito(null);
    setMigraStato('Avvio lettura sola-lettura da Appwrite...');
    const esito = await migraAppwriteSuSupabase((msg) => setMigraStato(msg));
    setMigraEsito(esito);
    setMigraInCorso(false);
  };

  useEffect(() => {
    const checkBackup = () => {
      try {
        if (sessionStorage.getItem('rsa_backup_snooze') === '1') {
          setShowBackupReminder(false);
          return;
        }
        const raw = localStorage.getItem('rsa_last_backup');
        if (!raw) {
          setBackupDaysAgo(null);
          setShowBackupReminder(true);
          return;
        }
        const diffDays = Math.floor((Date.now() - Number(raw)) / (1000 * 60 * 60 * 24));
        setBackupDaysAgo(diffDays);
        setShowBackupReminder(diffDays >= 7);
      } catch {
        setShowBackupReminder(false);
      }
    };
    checkBackup();
    window.addEventListener('rsa-backup-done', checkBackup);
    return () => window.removeEventListener('rsa-backup-done', checkBackup);
  }, []);

  const markBackupDone = () => {
    try {
      localStorage.setItem('rsa_last_backup', String(Date.now()));
    } catch {}
    setShowBackupReminder(false);
  };

  const snoozeBackupReminder = () => {
    try {
      sessionStorage.setItem('rsa_backup_snooze', '1');
    } catch {}
    setShowBackupReminder(false);
  };
  const fetchMedications = useCallback(async () => {
    const { data, error } = await supabase
      .from('medications')
      .select('*')
      .order('active_ingredient', { ascending: true });

    if (error) {
      setError('Errore nel caricamento dei dati: ' + error.message);
      return;
    }
    setMedications((data as Medication[]) ?? []);
  }, []);

  useEffect(() => {
    (async () => {
      setLoading(true);
      await fetchMedications();
      setLoading(false);
    })();
  }, [fetchMedications]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await fetchMedications();
    setRefreshing(false);
  };

  const handleAdd = async (med: MedicationInsert) => {
    setError(null);

    const activeClean = med.active_ingredient.trim().toUpperCase();
    const dosageClean = (med.dosage || '').trim().toLowerCase();

    const esisteGia = medications.find(m => 
      m.category === med.category &&
      m.active_ingredient.trim().toUpperCase() === activeClean &&
            (m.dosage || '').trim().toLowerCase() === dosageClean &&
      (m.item_type || 'Compresse').trim().toLowerCase() === (med.item_type || 'Compresse').trim().toLowerCase()
    );

    if (esisteGia) {
      if (esisteGia.hidden) {
        setError(`ATTENZIONE: "${med.active_ingredient.toUpperCase()} (${med.dosage || 'senza dosaggio'})" esiste già nel sistema ma è NASCOSTO. Riattivalo dalla lista.`);
      } else {
        setError(`BLOCCO: "${med.active_ingredient.toUpperCase()} (${med.dosage || 'senza dosaggio'})" è già presente in inventario.`);
      }
      return;
    }

    const cleanMed: any = {
      active_ingredient: med.active_ingredient,
      dosage: med.dosage || '—',
      item_type: med.item_type || 'Compresse',
      commercial_name: med.commercial_name || '—',
      pack_size: med.pack_size || 1,
            qty_mc: med.qty_mc || 0,
      qty_pt: med.qty_pt || 0,
      qty_1: med.qty_1 || 0,
      qty_2: med.qty_2 || 0,
      qty_3: med.qty_3 || 0,
      qty_pl: med.qty_pl || 0,
            category: med.category,
            hidden: (med as any).hidden === true,
      ...((med as any).section ? { section: (med as any).section } : {}),
      ...((med as any).prontuario_key ? { prontuario_key: (med as any).prontuario_key } : {}),
    };

    const { data, error } = await supabase.from('medications').insert([cleanMed]).select();
    if (error) {
      console.error('Errore Supabase insert:', error);
      setError(`Errore durante l'aggiunta: ${error.message}`);
      return;
    }

    if (data && data[0]) {
      setMedications(prev => [data[0], ...prev]);
    }
  };

  const handleDelete = async (id: string) => {
    const { error } = await supabase.from('medications').delete().eq('id', id);
    if (error) {
      setError("Errore durante l'eliminazione: " + error.message);
      return;
    }
    setMedications((prev) => prev.filter((m) => m.id !== id));
  };

  const QTY_FIELDS = ['qty_pt', 'qty_1', 'qty_2', 'qty_3', 'qty_mc', 'qty_pl'];

  const handleUpdate = async (id: string, updates: Partial<Medication>) => {
    const cleanUpdates: any = { ...updates };
    delete cleanUpdates.daily_consumption;
    delete cleanUpdates.order_target;

    const updateKeys = Object.keys(cleanUpdates);
    const qtyKeysInUpdate = updateKeys.filter((k) => QTY_FIELDS.includes(k));
    const nonQtyKeys = updateKeys.filter((k) => !QTY_FIELDS.includes(k) && k !== 'updated_at');

    if (qtyKeysInUpdate.length > 0 && nonQtyKeys.length === 0) {
      const currentMed = medications.find((m) => m.id === id);
      if (currentMed) {
        const updatedFields: any = { updated_at: new Date().toISOString() };
        for (const field of qtyKeysInUpdate) {
          const oldValue = (currentMed as any)[field] || 0;
          const newValue = (cleanUpdates as any)[field];
          const delta = newValue - oldValue;
          if (delta !== 0) {
            const { data, error } = await supabase.rpc('adjust_qty', {
              p_id: id,
              p_field: field,
              p_delta: delta,
            });
            if (error) {
              setError("Errore durante l'aggiornamento: " + error.message);
              return;
            }
            const nuovoVal = typeof data === 'number' ? data : Math.max(0, oldValue + delta);
            if (!USE_APPWRITE && delta < 0) {
              const scaricato = Math.max(0, oldValue - nuovoVal);
              if (scaricato > 0) {
                try {
                  await scaricaLottiDaField({
                    medicationId: id,
                    field,
                    quantitaDaScalare: scaricato,
                    giacenzaPrima: oldValue,
                  });
                } catch (lottiErr) {
                  console.warn('[lotti] Scarico non bloccante adjust_qty fallito:', lottiErr);
                }
              }
            }
            updatedFields[field] = data;
          } else {
            updatedFields[field] = oldValue;
          }
        }
        setMedications((prev) =>
          prev.map((m) => (m.id === id ? { ...m, ...updatedFields } : m))
        );
        return;
      }
    }

    const { data, error } = await supabase
      .from('medications')
      .update(cleanUpdates)
      .eq('id', id)
      .select();

    if (error) {
      setError("Errore durante l'aggiornamento: " + error.message);
      return;
    }

    if (data && data[0]) {
      setMedications((prev) =>
        prev.map((m) => (m.id === id ? data[0] : m))
      );
    } else {
      setMedications((prev) =>
        prev.map((m) => (m.id === id ? { ...m, ...cleanUpdates } : m))
      );
    }
  };

  const lowStockCount = medications.filter(
    (m) => !m.hidden && m.category === 'farmaco' && needsOrder(m)
  ).length;

    const tabs: { id: Tab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'farmacia', label: 'Armadio Farmacia', icon: <Warehouse className="h-4 w-4" /> },
    { id: 'ordini', label: 'Ordini farmaci', icon: <ShoppingCart className="h-4 w-4" />, badge: lowStockCount },
    { id: 'presidi', label: 'Magazzino Presidi', icon: <Bandage className="h-4 w-4" /> },
    { id: 'prelievi', label: 'Prelievi', icon: <ClipboardList className="h-4 w-4" /> },
  ];

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="sticky top-0 z-30 bg-white/85 backdrop-blur-md border-b border-slate-200">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-4">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-600 text-white shadow-sm">
                <Package className="h-6 w-6" />
              </div>
              <div>
                <h1 className="text-lg font-bold text-slate-900 leading-tight">Gestione scorte</h1>
                <p className="text-xs text-slate-500">Le Residenze — Gestione condivisa</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {USE_APPWRITE && (
                <button
                  type="button"
                  onClick={() => {
                    setMigraEsito(null);
                    setMigraStato('');
                    setMigraOpen(true);
                  }}
                  className="btn-secondary text-xs !py-2 !px-3 border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                  title="Copia in sola lettura i dati aggiornati da Appwrite a Supabase"
                >
                  <Database className="h-4 w-4 text-amber-700" />
                  <span>Allinea su Supabase</span>
                </button>
              )}
              <button onClick={handleRefresh} className="btn-secondary !p-2.5" title="Aggiorna">
                <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>
        </div>

        <nav className="mx-auto max-w-6xl px-4 sm:px-6">
          <div className="flex gap-1 overflow-x-auto">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-2 border-b-2 px-4 py-3 text-sm font-medium transition-colors whitespace-nowrap ${
                  activeTab === tab.id
                    ? 'border-teal-600 text-teal-600'
                    : 'border-transparent text-slate-500 hover:text-slate-700'
                }`}
              >
                {tab.icon}
                {tab.label}
                {tab.badge !== undefined && tab.badge > 0 && (
                  <span className="flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-amber-400 px-1.5 text-xs font-bold text-white">
                    {tab.badge}
                  </span>
                )}
              </button>
            ))}
          </div>
        </nav>
      </header>

      <main className="mx-auto max-w-6xl px-4 sm:px-6 py-6">
        {showBackupReminder && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
            <span>
              <b>Promemoria backup:</b> ricordati di premere{' '}
              <b>Esporta tutti in Excel</b> per salvare una copia di sicurezza
              {backupDaysAgo !== null ? ` (ultimo esportato ${backupDaysAgo} giorni fa)` : ''}.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={markBackupDone}
                className="rounded-lg bg-amber-600 px-2.5 py-1 font-bold text-white hover:bg-amber-700"
              >
                Già esportato
              </button>
              <button
                type="button"
                onClick={snoozeBackupReminder}
                className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100"
              >
                Dopo
              </button>
            </div>
          </div>
        )}
        {error && (
          <div className="mb-4 flex items-center gap-3 rounded-xl border border-red-200 bg-red-50 p-4">
            <p className="text-sm text-red-700 flex-1">{error}</p>
            <button onClick={() => setError(null)} className="text-red-400 hover:text-red-600 text-sm">
              Chiudi
            </button>
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-teal-600 border-t-transparent" />
          </div>
        ) : (
          <>
            {activeTab === 'farmacia' && (
              <InventoryTab
                title="Armadio Farmacia"
                medications={medications}
                category="farmaco"
                onAdd={handleAdd}
                onDelete={handleDelete}
                onUpdate={handleUpdate}
                onOpenOrdini={() => setActiveTab('ordini')}
              />
            )}
                        {activeTab === 'presidi' && !ordiniPresidiOpen && (
              <InventoryTab
                title="Magazzino Presidi"
                medications={medications}
                category="presidio"
                onAdd={handleAdd}
                onDelete={handleDelete}
                onUpdate={handleUpdate}
                onOpenOrdini={() => setOrdiniPresidiOpen(true)}
              />
            )}
            {activeTab === 'presidi' && ordiniPresidiOpen && (
              <OrdiniTab
                medications={medications}
                onMedicationUpdated={fetchMedications}
                soloPresidi
                onBack={() => setOrdiniPresidiOpen(false)}
              />
            )}
            {activeTab === 'ordini' && (
              <OrdiniTab 
                medications={medications} 
                onMedicationUpdated={fetchMedications} 
              />
            )}
                      {activeTab === 'prelievi' && <PrelieviTab />}
          </>
        )}
      </main>

      {migraOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full p-6 space-y-4 border border-slate-200">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="text-base font-bold text-slate-900">
                Allineamento Sicuro Appwrite → Supabase
              </h3>
              {!migraInCorso && (
                <button
                  type="button"
                  onClick={() => setMigraOpen(false)}
                  className="text-xs text-slate-500 hover:text-slate-700 font-semibold"
                >
                  Chiudi
                </button>
              )}
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Questa operazione legge i dati attuali da Appwrite (in <b>sola lettura</b>, senza modificare nulla su Appwrite) e li aggiorna su Supabase (<code>medications</code>, <code>farmaci_non_in_uso</code>, <code>prelievi_log</code>, segnalazioni e sezioni).
            </p>

            {migraStato && (
              <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-700 font-medium">
                {migraStato}
              </div>
            )}

            {migraEsito && (
              <div
                className={`rounded-xl border p-3.5 text-xs space-y-1.5 ${
                  migraEsito.ok
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                    : 'bg-red-50 border-red-300 text-red-900'
                }`}
              >
                <div className="font-bold">
                  {migraEsito.ok ? '✅ Allineamento completato al 100%!' : '❌ Errore durante l’allineamento'}
                </div>
                {migraEsito.errore ? (
                  <p>{migraEsito.errore}</p>
                ) : (
                  <ul className="space-y-0.5 text-[11px] list-disc pl-4">
                    <li>Farmaci/Presidi allineati: <b>{migraEsito.medicationsMigrati}</b></li>
                    <li>Voci obsolete rimosse: <b>{migraEsito.medicationsRimossiObsoleti}</b></li>
                    <li>Lotti FEFO riallineati: <b>{migraEsito.lottiRiallineati}</b></li>
                    <li>Farmaci non in uso: <b>{migraEsito.nonInUsoMigrati}</b></li>
                    <li>Sezioni presidi: <b>{migraEsito.sezioniMigrate}</b> | Eliminati: <b>{migraEsito.eliminatiMigrati}</b></li>
                    <li>Prelievi aggiunti: <b>{migraEsito.prelieviAggiunti}</b> | Segnalazioni aggiunte: <b>{migraEsito.segnalazioniAggiunte}</b></li>
                  </ul>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t">
              <button
                type="button"
                disabled={migraInCorso}
                onClick={() => setMigraOpen(false)}
                className="btn-secondary text-xs"
              >
                Chiudi
              </button>
              <button
                type="button"
                disabled={migraInCorso}
                onClick={avviaMigrazioneSupabase}
                className="btn-primary text-xs font-bold"
              >
                {migraInCorso ? 'Allineamento in corso...' : 'Avvia Allineamento Ora'}
              </button>
            </div>
          </div>
        </div>
      )}
        </div>
  );
}

export default function App() {
  const path = window.location.pathname.replace(/\/+$/, '').toLowerCase();
  if (path === '/prelievo') return <PrelievoPage />;
  return <MainApp />;
}