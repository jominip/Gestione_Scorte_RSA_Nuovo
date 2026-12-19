// src/components/SincronizzazioneTerapieCard.jsx
import React, { useState } from 'react';
import { caricaStatoTerapie } from '../statoService';
import { calcolaFabbisognoDaTerapie } from '../calcScorte';
import { Pill, RefreshCw, AlertCircle } from 'lucide-react';

export default function SincronizzazioneTerapieCard() {
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);
  const [risultati, setRisultati] = useState(null);
  const [vistaTabella, setVistaTabella] = useState(true);

const handleSincronizza = async () => {
    setLoading(true);
    setErrorMsg(null);
    
    try {
      const res = await caricaStatoTerapie();
      
      if (!res.success) {
        setErrorMsg("Impossibile caricare i dati dal Foglio Terapie: " + (res.error || 'Errore sconosciuto'));
        setLoading(false);
        return;
      }

console.log("Risultato grezzo da statoService:", res);

      // Normalizziamo le righe (supporta array, .documents o oggetto singolo)
      const righe = Array.isArray(res.data)
        ? res.data
        : (res.data?.documents || (res.data ? [res.data] : []));

      let terapieEstratte = [];

      righe.forEach(row => {
        let rawData = row?.dati !== undefined ? row.dati : row;
        if (typeof rawData === 'string') {
          try {
            rawData = JSON.parse(rawData);
          } catch (e) {
            console.error("Errore JSON.parse dati:", e);
            rawData = null;
          }
        }

        if (!rawData || typeof rawData !== 'object') return;

        // Ricerca ricorsiva profonda: trova tutti gli oggetti con .grid a qualunque profondità
        const ospitiTrovati = [];
        const cercaOspitiProfondo = (obj, path = '') => {
          if (!obj || typeof obj !== 'object') return;
          
          // Se l'oggetto ha la proprietà grid con 'f' o 'r', è la scheda di un ospite!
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
        console.log(`Ospiti trovati con scheda terapie: ${ospitiTrovati.length}`);

// Parser sicuro per dosaggi frazionati (1/2, 1/4), decimali (0,5) e orari
        const parseQuantitaDose = (raw) => {
          if (typeof raw === 'number' && !isNaN(raw) && raw > 0) return raw;
          const s = String(raw ?? '').trim().toLowerCase();
          if (!s) return 1;
          if (/^\d{1,2}:\d{2}$/.test(s)) return 1;
          const mFrac = /^(\d+)\s*\/\s*(\d+)/.exec(s);
          if (mFrac) {
            const num = parseInt(mFrac[1], 10);
            const den = parseInt(mFrac[2], 10);
            if (den > 0 && num > 0) return Math.round((num / den) * 100) / 100;
          }
          const mNum = /^(\d+(?:[.,]\d+)?)/.exec(s);
          if (mNum) {
            const val = parseFloat(mNum[1].replace(',', '.'));
            if (isFinite(val) && val > 0) return Math.round(val * 100) / 100;
          }
          return 1;
        };

        // Funzione per calcolare la dose mensile a 31 giorni in base alla forma
        const calcolaDoseFarmaco = (item) => {
          const nome = (item.n || '').trim();
          const nomeUpper = nome.toUpperCase();
          const qNum = parseQuantitaDose(item.q);
          const fr = (item.fr || '').toLowerCase();

          // 1. Esclusione Fortimel / Nutrizione Enterale
          if (nomeUpper.includes('FORTIMEL') || nomeUpper.includes('ENTERALE')) return null;

          // 2. Insuline (Rapida ai pasti, Lenta la sera, ecc.)
          if (/insulina|lantus|novorapid|humalog|toujeo|tresiba|abasaglar|fiasp|apidra|levemir|solostar|flexpen|kwikpen/i.test(nome)) {
            const uiGiorno = qNum > 0 ? qNum : 10;
            const uiMese = uiGiorno * 31;
            // 1 penna = 300 UI, con minimo 1 penna per la scadenza a 28 giorni
            const penne = Math.max(1, Math.ceil(uiMese / 300));
            return { quantita_31gg: penne, unita: 'penne' };
          }

          // 3. Dibase e Vitamina D (Settimanale, Quindicinale, Mensile, Gocce)
          if (/dibase|colecalciferolo|vitamina\s*d/i.test(nome)) {
            if (/gtt|gocce/i.test(nome)) return { quantita_31gg: 1, unita: 'fl' };
            // Settimanale: 1 volta alla settimana = 4 flaconi al mese
            if (/settiman|1\s*v.*sett|ogni\s*7/i.test(nome) || fr === 's1') {
              return { quantita_31gg: 4, unita: 'fl' };
            }
            // Quindicinale: 2 volte al mese = 2 flaconi al mese
            if (/quindic|2\s*v.*mese|ogni\s*15/i.test(nome) || fr === 'm2') {
              return { quantita_31gg: 2, unita: 'fl' };
            }
            // Mensile: 1 volta al mese = 1 flacone al mese
            if (/mensil|1\s*v.*mese/i.test(nome) || fr === 'm1') {
              return { quantita_31gg: 1, unita: 'fl' };
            }
            return { quantita_31gg: 1, unita: 'fl' };
          }

          // 4. Clexane ed Eparine (siringhe sottocute giornaliere)
          if (/clexane|enoxaparina|seledie|fraxiparina|innohep/i.test(nome)) {
            return { quantita_31gg: qNum * 31, unita: 'fiale' };
          }

          // 5. Flaconi multidose, gocce, puff, colliri, spray
          if (/gtt|gocce|puff|spray|inalat|collir|sciropp/i.test(nome)) {
            return { quantita_31gg: 1, unita: 'confez' };
          }

          // 6. Terapie mensili con fr: 'm1'
          if (fr === 'm1' || /1\s*volta\s*al\s*mese/i.test(nome)) {
            return { quantita_31gg: 1, unita: 'pz' };
          }

          // 7. Compresse, capsule, bustine ordinarie: dose giornaliera * 31
          return { quantita_31gg: qNum * 31, unita: 'cp' };
        };

// Elaboriamo ciascun ospite trovato distinguendo ACC e NON ACC
        ospitiTrovati.forEach(({ key, data: val }) => {
          // Riconoscimento piano: supporta prefissi 0_, 1_, 2_, 3_ e 0|, 1|, 2|, 3|
          let pianoCodice = 'PL';
          const matchPiano = key.match(/^([0-3])[_|]/) || key.match(/^([0-3])$/);
          if (matchPiano) {
            pianoCodice = matchPiano[1] === '0' ? 'PT' : matchPiano[1];
          } else if (['0', '1', '2', '3'].includes(key.charAt(0))) {
            pianoCodice = key.charAt(0) === '0' ? 'PT' : key.charAt(0);
          }

          const anonOspiteId = `Ospite (${pianoCodice})`;

          // Rilevamento regime ACC vs NON ACC (scheda o anagrafica centrale)
          let isAcc = false;
          const rawAcc = String(val.acc || val.a || '').trim().toUpperCase();
          if (rawAcc === 'SI' || rawAcc === 'SÌ' || rawAcc === 'ACC') {
            isAcc = true;
          } else {
            const nomeOspite = key.includes('_') ? key.split('_').slice(1).join('_').trim().toUpperCase()
              : key.includes('|') ? key.split('|').slice(1).join('|').trim().toUpperCase()
              : '';
            if (nomeOspite && rawData?.liste?.listaDati) {
              const ldMatch = Object.entries(rawData.liste.listaDati).find(([k, v]) => {
                const kUp = k.toUpperCase();
                const vNome = String(v?.nome || v?.n || '').toUpperCase();
                return kUp.includes(nomeOspite) || vNome === nomeOspite;
              });
              if (ldMatch && (ldMatch[1]?.a === 'Acc' || ldMatch[1]?.acc === 'SI' || ldMatch[1]?.acc === true)) {
                isAcc = true;
              }
            }
            if (!isAcc && nomeOspite && Array.isArray(rawData?.liste?.listaospiti)) {
              const osp = rawData.liste.listaospiti.find(o =>
                String(o?.nome || '').trim().toUpperCase() === nomeOspite
              );
              if (osp && (osp.acc === true || osp.acc === 'SI' || osp.acc === 'ACC' || osp.a === 'Acc')) {
                isAcc = true;
              }
            }
          }
          const regimeOspite = isAcc ? 'ACC' : 'NON_ACC';

          // 1. Terapie Orali fisse (Ore 8, 12, 18, 20)
          const terapieF = val.grid.f || [];
          terapieF.forEach(item => {
            if (item.k === 'd' && item.n && item.n.trim()) {
              const resDose = calcolaDoseFarmaco(item);
              if (!resDose) return; // Escluso Fortimel/enterale

              terapieEstratte.push({
                farmaco: item.n.trim(),
                quantita_31gg: resDose.quantita_31gg,
                unita: resDose.unita,
                regime: regimeOspite,
                piano: pianoCodice,
                ospite_id: anonOspiteId
              });
            }
          });

          // 2. Altre vie (Cerotti, SC, IM, EV) - Escluso categoricamente S.O.
          const terapieR = val.grid.r || [];
          let isSezioneSO = false;

          terapieR.forEach(item => {
            if (item.k === 'b') {
              isSezioneSO = Boolean(item.so === 1 || (item.t && item.t.toUpperCase().includes('S.O.')));
              return;
            }

            if (isSezioneSO) return; // Salta S.O.

            if (item.k === 'd' && item.n && item.n.trim()) {
              const resDose = calcolaDoseFarmaco(item);
              if (!resDose) return; // Escluso Fortimel/enterale

              terapieEstratte.push({
                farmaco: item.n.trim(),
                quantita_31gg: resDose.quantita_31gg,
                unita: resDose.unita,
                regime: regimeOspite,
                piano: pianoCodice,
                ospite_id: anonOspiteId
              });
            }
          });
        });
      });
      console.log("Farmaci reali filtrati:", terapieEstratte);

      const fabbisognoCalcolato = calcolaFabbisognoDaTerapie(terapieEstratte);
      setRisultati(fabbisognoCalcolato);

    } catch (err) {
      setErrorMsg("Imprevisto durante l'elaborazione: " + (err.message || 'Errore'));
    } finally {
      setLoading(false);
    }
  };

  const listaFarmaciCalcolati = risultati ? Object.values(risultati) : [];

  return (
    <div className="card p-4 bg-white border border-slate-200 rounded-xl shadow-sm space-y-4 my-4">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Pill className="h-4 w-4 text-teal-600" />
            <span>Controllo Fabbisogno Terapie (31 Giorni)</span>
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Sincronizza le terapie attive per verificare il fabbisogno mensile stimato.
          </p>
        </div>

        <button 
          type="button"
          onClick={handleSincronizza} 
          disabled={loading}
          className="btn-primary text-xs !py-2 flex items-center gap-1.5"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          {loading ? 'Elaborazione in corso...' : 'Calcola da Foglio Terapie'}
        </button>
      </div>

      {errorMsg && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
          <AlertCircle className="h-4 w-4 text-red-500 shrink-0" />
          <span className="flex-1"><strong>Attenzione:</strong> {errorMsg}</span>
        </div>
      )}

      {risultati && (
        <div className="space-y-3 pt-2 border-t border-slate-100">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700">
              Trovati <strong>{listaFarmaciCalcolati.length}</strong> principi attivi prescritti.
            </span>

            <button
              type="button"
              onClick={() => setVistaTabella(!vistaTabella)}
              className="text-[11px] text-teal-700 hover:underline font-medium"
            >
              {vistaTabella ? 'Mostra codice JSON' : 'Mostra Tabella Riassuntiva'}
            </button>
          </div>

          {vistaTabella ? (
            <div className="overflow-x-auto border border-slate-200 rounded-lg max-h-64 overflow-y-auto">
              <table className="w-full text-xs border-collapse">
<thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-left font-semibold text-slate-600 sticky top-0">
                    <th className="px-3 py-2">Principio Attivo / Farmaco</th>
                    <th className="px-3 py-2 text-center text-teal-800">Totale (31 GG)</th>
                    <th className="px-3 py-2 text-center text-blue-700">Quota ACC</th>
                    <th className="px-3 py-2 text-center text-amber-700">Quota NON ACC</th>
                    <th className="px-3 py-2 text-center">Ospiti Trattati</th>
                  </tr>
                </thead>
                <tbody>
                  {listaFarmaciCalcolati.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-4 text-center text-slate-400 italic">
                        Nessun farmaco trovato nelle terapie sincronizzate.
                      </td>
                    </tr>
                  ) : (
                    listaFarmaciCalcolati.map((item, index) => (
                      <tr key={index} className="border-b border-slate-100 hover:bg-slate-50/80">
                        <td className="px-3 py-2 font-semibold text-slate-800">
                          {item.principioAttivo}
                        </td>
                        <td className="px-3 py-2 text-center font-bold text-teal-700">
                          {item.fabbisognoTotale} {item.unita || 'pz'}
                        </td>
                        <td className="px-3 py-2 text-center font-semibold text-blue-700">
                          {item.fabbisognoACC || 0}
                        </td>
                        <td className="px-3 py-2 text-center font-semibold text-amber-700">
                          {item.fabbisognoNonACC || 0}
                        </td>
                        <td className="px-3 py-2 text-center text-slate-600">
                          {item.dettaglioOspiti?.length || 0} ospiti
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <pre className="bg-slate-900 text-slate-100 p-3 rounded-lg max-h-60 overflow-y-auto text-[11px]">
              {JSON.stringify(risultati, null, 2)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}