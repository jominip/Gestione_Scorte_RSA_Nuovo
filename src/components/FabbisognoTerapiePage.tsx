import React, { useState, useEffect } from 'react';
import { caricaStatoTerapie } from '../statoService';
import { calcolaFabbisognoDaTerapie } from '../calcScorte';
import { 
  ArrowLeft, 
  RefreshCw, 
  Search, 
  Pill, 
  Users, 
  ShieldCheck, 
  AlertCircle, 
  ChevronDown, 
  ChevronRight,
  Sparkles
} from 'lucide-react';

interface FabbisognoTerapiePageProps {
  onBack: () => void;
}

export default function FabbisognoTerapiePage({ onBack }: FabbisognoTerapiePageProps) {
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [risultati, setRisultati] = useState<Record<string, any> | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [regimeFilter, setRegimeFilter] = useState<'TUTTI' | 'ACC' | 'NON_ACC'>('TUTTI');
  const [expandedDrug, setExpandedDrug] = useState<string | null>(null);

  // Calcolo dose e frequenze (Dibase 1/2/4, Insulina, Clexane, Gocce, ecc.)
  const calcolaDoseFarmaco = (item: any) => {
    const nome = (item.n || '').trim();
    const nomeUpper = nome.toUpperCase();
    const qNum = Number(item.q) || 1;
    const fr = (item.fr || '').toLowerCase();

    // 1. Esclusione Fortimel / Nutrizione Enterale
    if (nomeUpper.includes('FORTIMEL') || nomeUpper.includes('ENTERALE')) return null;

    // 2. Insuline (Rapida ai pasti, Lenta la sera)
    if (/insulina|lantus|novorapid|humalog|toujeo|tresiba|abasaglar|fiasp|apidra|levemir|solostar|flexpen|kwikpen/i.test(nome)) {
      const uiGiorno = qNum > 0 ? qNum : 10;
      const uiMese = uiGiorno * 31;
      const penne = Math.max(1, Math.ceil(uiMese / 300));
      return { quantita_31gg: penne, unita: 'penne' };
    }

    // 3. Dibase e Vitamina D (Settimanale, Quindicinale, Mensile, Gocce)
    if (/dibase|colecalciferolo|vitamina\s*d/i.test(nome)) {
      if (/gtt|gocce/i.test(nome)) return { quantita_31gg: 1, unita: 'fl' };
      if (/settiman|1\s*v.*sett|ogni\s*7/i.test(nome) || fr === 's1') {
        return { quantita_31gg: 4, unita: 'fl' };
      }
      if (/quindic|2\s*v.*mese|ogni\s*15/i.test(nome) || fr === 'm2') {
        return { quantita_31gg: 2, unita: 'fl' };
      }
      if (/mensil|1\s*v.*mese/i.test(nome) || fr === 'm1') {
        return { quantita_31gg: 1, unita: 'fl' };
      }
      return { quantita_31gg: 1, unita: 'fl' };
    }

    // 4. Clexane ed Eparine (siringhe sottocute)
    if (/clexane|enoxaparina|seledie|fraxiparina|innohep/i.test(nome)) {
      return { quantita_31gg: qNum * 31, unita: 'fiale' };
    }

    // 5. Flaconi multidose, gocce, puff, colliri, spray
    if (/gtt|gocce|puff|spray|inalat|collir|sciropp/i.test(nome)) {
      return { quantita_31gg: 1, unita: 'confez' };
    }

    // 6. Terapie fisse mensili
    if (fr === 'm1' || /1\s*volta\s*al\s*mese/i.test(nome)) {
      return { quantita_31gg: 1, unita: 'pz' };
    }

    // 7. Compresse ordinarie
    return { quantita_31gg: qNum * 31, unita: 'cp' };
  };

  const eseguiSincronizzazione = async () => {
    setLoading(true);
    setErrorMsg(null);

    try {
      const res = await caricaStatoTerapie();

      if (!res.success) {
        setErrorMsg("Impossibile caricare i dati da Appwrite: " + (res.error || 'Errore sconosciuto'));
        setLoading(false);
        return;
      }

      const righe = Array.isArray(res.data)
        ? res.data
        : (res.data?.documents || (res.data ? [res.data] : []));

      let terapieEstratte: any[] = [];

      righe.forEach(row => {
        let rawData = row?.dati !== undefined ? row.dati : row;
        if (typeof rawData === 'string') {
          try {
            rawData = JSON.parse(rawData);
          } catch (e) {
            rawData = null;
          }
        }

        if (!rawData || typeof rawData !== 'object') return;

        const ospitiTrovati: { key: string; data: any }[] = [];
        const cercaOspitiProfondo = (obj: any, path = '') => {
          if (!obj || typeof obj !== 'object') return;
          if (obj.grid && (Array.isArray(obj.grid.f) || Array.isArray(obj.grid.r))) {
            ospitiTrovati.push({ key: path, data: obj });
            return;
          }
          Object.entries(obj).forEach(([k, v]) => {
            if (v && typeof v === 'object' && !Array.isArray(v) && k !== 'grid') {
              cercaOspitiProfondo(v, k);
            }
          });
        };

        cercaOspitiProfondo(rawData);

        // Stampa di controllo per verificare la proprietà del Piano in console
        if (ospitiTrovati.length > 0) {
          console.log("Dati primo ospite (per piano e dettagli):", ospitiTrovati[0].data);
        }

        ospitiTrovati.forEach(({ key, data: val }) => {
          const ospiteIndex = key.split('|')[0] || key;
          const anonOspiteId = `Ospite ${ospiteIndex}`;

          // Distinzione ACC vs NON ACC dal campo 'acc'
          const rawAcc = String(val.acc || val.a || '').trim().toUpperCase();
          const regimeOspite = (rawAcc === 'SI' || rawAcc === 'SÌ' || rawAcc === 'ACC') ? 'ACC' : 'NON_ACC';

          // 1. Terapie Orali fisse (Ore 8, 12, 18, 20)
          const terapieF = val.grid.f || [];
          terapieF.forEach((item: any) => {
            if (item.k === 'd' && item.n && item.n.trim()) {
              const resDose = calcolaDoseFarmaco(item);
              if (!resDose) return;

              terapieEstratte.push({
                farmaco: item.n.trim(),
                quantita_31gg: resDose.quantita_31gg,
                unita: resDose.unita,
                regime: regimeOspite,
                ospite_id: anonOspiteId
              });
            }
          });

          // 2. Altre vie (Cerotti, SC, IM, EV) - Escluso categoricamente S.O.
          const terapieR = val.grid.r || [];
          let isSezioneSO = false;

          terapieR.forEach((item: any) => {
            if (item.k === 'b') {
              isSezioneSO = Boolean(item.so === 1 || (item.t && item.t.toUpperCase().includes('S.O.')));
              return;
            }
            if (isSezioneSO) return;

            if (item.k === 'd' && item.n && item.n.trim()) {
              const resDose = calcolaDoseFarmaco(item);
              if (!resDose) return;

              terapieEstratte.push({
                farmaco: item.n.trim(),
                quantita_31gg: resDose.quantita_31gg,
                unita: resDose.unita,
                regime: regimeOspite,
                ospite_id: anonOspiteId
              });
            }
          });
        });
      });

      const fabbisognoCalcolato = calcolaFabbisognoDaTerapie(terapieEstratte);
      setRisultati(fabbisognoCalcolato);

    } catch (err: any) {
      setErrorMsg("Errore durante l'elaborazione: " + (err.message || 'Errore imprevisto'));
    } finally {
      setLoading(false);
    }
  };

  // Caricamento automatico all'apertura della pagina
  useEffect(() => {
    eseguiSincronizzazione();
  }, []);

  const listaCompleta = risultati ? Object.values(risultati) : [];

  // Filtro ricerca e regime
  const listaFiltrata = listaCompleta.filter(item => {
    const matchQuery = item.principioAttivo.toLowerCase().includes(searchQuery.toLowerCase());
    if (!matchQuery) return false;

    if (regimeFilter === 'ACC') return (item.fabbisognoACC || 0) > 0;
    if (regimeFilter === 'NON_ACC') return (item.fabbisognoNonACC || 0) > 0;
    return true;
  });

  // Statistiche riassuntive
  const totalePezzi = listaCompleta.reduce((acc, curr) => acc + (curr.fabbisognoTotale || 0), 0);
  const totaleACC = listaCompleta.reduce((acc, curr) => acc + (curr.fabbisognoACC || 0), 0);
  const totaleNonACC = listaCompleta.reduce((acc, curr) => acc + (curr.fabbisognoNonACC || 0), 0);

  return (
    <div className="fixed inset-0 z-50 bg-slate-50 overflow-y-auto">
      {/* Floating Back Button fisso in alto a sinistra */}
      <div className="sticky top-4 left-4 z-50 px-4 pt-3 pb-1">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 px-4 py-2 bg-white/95 hover:bg-slate-100 text-slate-800 text-xs font-bold rounded-full shadow-md border border-slate-200 backdrop-blur transition-all active:scale-95 hover:shadow-lg"
        >
          <ArrowLeft className="h-4 w-4 text-teal-600" />
          <span>Torna agli Ordini</span>
        </button>
      </div>

      <div className="max-w-7xl mx-auto px-4 pb-12 pt-2 space-y-6">
        {/* Intestazione Pagina */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-6 rounded-2xl border border-slate-200/80 shadow-sm">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="p-2 bg-teal-50 text-teal-700 rounded-xl">
                <Pill className="h-6 w-6" />
              </span>
              <div>
                <h1 className="text-xl font-extrabold text-slate-900 tracking-tight">
                  Fabbisogno Mensile Terapie (31 Giorni)
                </h1>
                <p className="text-xs text-slate-500 mt-0.5">
                  Calcolo clinico continuo sincronizzato dal Foglio Terapie di Reparto
                </p>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={eseguiSincronizzazione}
            disabled={loading}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs font-bold rounded-xl shadow-sm transition-all"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Aggiornamento in corso...' : 'Ricarica da Foglio Terapie'}
          </button>
        </div>

        {/* Messaggio di Errore se presente */}
        {errorMsg && (
          <div className="flex items-center gap-3 p-4 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs">
            <AlertCircle className="h-5 w-5 text-red-500 shrink-0" />
            <span><strong>Attenzione:</strong> {errorMsg}</span>
          </div>
        )}

        {/* Cruscotto Statistiche */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-sm">
            <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
              <span>Principi Attivi</span>
              <Pill className="h-4 w-4 text-teal-600" />
            </div>
            <div className="text-2xl font-black text-slate-900 mt-2">
              {listaCompleta.length}
            </div>
            <span className="text-[11px] text-slate-400">Prescrizioni continuative</span>
          </div>

          <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-sm">
            <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
              <span>Fabbisogno Totale</span>
              <Sparkles className="h-4 w-4 text-emerald-600" />
            </div>
            <div className="text-2xl font-black text-emerald-700 mt-2">
              {totalePezzi}
            </div>
            <span className="text-[11px] text-slate-400">Pezzi / dosi a 31 giorni</span>
          </div>

          <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-sm">
            <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
              <span>Quota Accreditati</span>
              <ShieldCheck className="h-4 w-4 text-blue-600" />
            </div>
            <div className="text-2xl font-black text-blue-700 mt-2">
              {totaleACC}
            </div>
            <span className="text-[11px] text-blue-500 font-medium">Alimenta Targ. ACC</span>
          </div>

          <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-sm">
            <div className="flex items-center justify-between text-slate-500 text-xs font-medium">
              <span>Quota Non Accreditati</span>
              <Users className="h-4 w-4 text-amber-600" />
            </div>
            <div className="text-2xl font-black text-amber-700 mt-2">
              {totaleNonACC}
            </div>
            <span className="text-[11px] text-amber-500 font-medium">Alimenta Targ. NON ACC</span>
          </div>
        </div>

        {/* Barra Ricerca e Filtri */}
        <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-sm flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cerca farmaco o principio attivo..."
              className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
            />
          </div>

          <div className="flex items-center gap-1.5 w-full sm:w-auto">
            <span className="text-xs text-slate-500 font-medium mr-1">Regime:</span>
            {(['TUTTI', 'ACC', 'NON_ACC'] as const).map(regime => (
              <button
                key={regime}
                type="button"
                onClick={() => setRegimeFilter(regime)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  regimeFilter === regime
                    ? 'bg-teal-600 text-white shadow-sm'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {regime === 'TUTTI' ? 'Tutti' : regime === 'ACC' ? 'Solo ACC' : 'Solo NON ACC'}
              </button>
            ))}
          </div>
        </div>

        {/* Tabella Fabbisogno a Schermo Intero */}
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 font-bold text-slate-700">
                  <th className="px-4 py-3">Principio Attivo / Farmaco</th>
                  <th className="px-4 py-3 text-center text-teal-800">Fabbisogno Totale (31 GG)</th>
                  <th className="px-4 py-3 text-center text-blue-700">Quota ACC</th>
                  <th className="px-4 py-3 text-center text-amber-700">Quota NON ACC</th>
                  <th className="px-4 py-3 text-center">Ospiti Trattati</th>
                  <th className="px-4 py-3 text-center">Dettaglio</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {listaFiltrata.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-400 italic">
                      {loading ? 'Lettura terapie in corso...' : 'Nessun farmaco trovato per i filtri selezionati.'}
                    </td>
                  </tr>
                ) : (
                  listaFiltrata.map((item, index) => {
                    const isExpanded = expandedDrug === item.principioAttivo;
                    return (
                      <React.Fragment key={index}>
                        <tr className="hover:bg-slate-50/80 transition-colors">
                          <td className="px-4 py-3 font-semibold text-slate-900">
                            {item.principioAttivo}
                          </td>
                          <td className="px-4 py-3 text-center font-black text-teal-700">
                            {item.fabbisognoTotale} {item.unita || 'pz'}
                          </td>
                          <td className="px-4 py-3 text-center font-bold text-blue-700">
                            {item.fabbisognoACC || 0}
                          </td>
                          <td className="px-4 py-3 text-center font-bold text-amber-700">
                            {item.fabbisognoNonACC || 0}
                          </td>
                          <td className="px-4 py-3 text-center font-medium text-slate-600">
                            {item.dettaglioOspiti?.length || 0} ospiti
                          </td>
                          <td className="px-4 py-3 text-center">
                            <button
                              type="button"
                              onClick={() => setExpandedDrug(isExpanded ? null : item.principioAttivo)}
                              className="inline-flex items-center gap-1 text-[11px] text-teal-700 font-semibold hover:underline"
                            >
                              {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                              <span>{isExpanded ? 'Chiudi' : 'Vedi Ospiti'}</span>
                            </button>
                          </td>
                        </tr>

                        {/* Riga espandibile con dettaglio per singolo ospite */}
                        {isExpanded && (
                          <tr className="bg-slate-50/70 border-b border-slate-200">
                            <td colSpan={6} className="px-6 py-3">
                              <div className="space-y-1.5">
                                <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                                  Dettaglio Prescrizioni Ospiti:
                                </span>
                                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 pt-1">
                                  {item.dettaglioOspiti.map((osp: any, i: number) => (
                                    <div key={i} className="flex items-center justify-between p-2 bg-white rounded-lg border border-slate-200 text-xs">
                                      <span className="font-semibold text-slate-700">{osp.ospiteId}</span>
                                      <div className="flex items-center gap-2">
                                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                          osp.regime === 'ACC' ? 'bg-blue-100 text-blue-700' : 'bg-amber-100 text-amber-700'
                                        }`}>
                                          {osp.regime}
                                        </span>
                                        <span className="font-black text-slate-900">{osp.quantita31GG} {item.unita || 'pz'}</span>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}