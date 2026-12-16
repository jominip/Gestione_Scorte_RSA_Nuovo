// src/components/SincronizzazioneTerapieCard.jsx
import React, { useState } from 'react';
import { caricaStatoTerapie } from '../statoService';
import { calcolaFabbisognoDaTerapie } from '../calcScorte';
import { Pill, RefreshCw, AlertCircle } from 'lucide-react';

export default function SincronizzazioneTerapieCard() {
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);
  const [risultati, setRisultati] = useState(null);
  const [rawSnippet, setRawSnippet] = useState(null);
  const [vistaTabella, setVistaTabella] = useState(true);

  const handleSincronizza = async () => {
    setLoading(true);
    setErrorMsg(null);
    setRawSnippet(null);
    
    try {
      const res = await caricaStatoTerapie();
      
      if (!res.success) {
        setErrorMsg("Impossibile caricare i dati dal Foglio Terapie: " + (res.error || 'Errore sconosciuto'));
        setLoading(false);
        return;
      }

      const datiStato = res.data;
      let terapieEstratte = [];

      if (Array.isArray(datiStato)) {
        datiStato.forEach(row => {
          let rawData = row.dati;
          if (typeof rawData === 'string') {
            try {
              rawData = JSON.parse(rawData);
            } catch (e) {}
          }
          if (rawData) {
            // Mostriamo un'anteprima dei dati grezzi a schermo per capire la struttura
            setRawSnippet(JSON.stringify(rawData, null, 2).slice(0, 1500));

            // Funzione di scansione estesa
            const scansionaTutto = (obj) => {
              if (!obj || typeof obj !== 'object') return;
              if (Array.isArray(obj)) {
                obj.forEach(el => scansionaTutto(el));
              } else {
                // Cerchiamo qualsiasi oggetto che abbia chiavi riconducibili a farmaci o terapie
                const chiaveFarmaco = obj.farmaco || obj.nome_farmaco || obj.principio_attivo || obj.descrizione || obj.farmaco_nome;
                if (chiaveFarmaco && typeof chiaveFarmaco === 'string' && chiaveFarmaco.length > 2) {
                  // Escludiamo se è chiaramente un nome di un ospite (se abbiamo riscontro)
                  terapieEstratte.push({
                    farmaco: chiaveFarmaco,
                    dosaggio_giornaliero: Number(obj.dosaggio_giornaliero || obj.quantita || obj.dosaggio || obj.qta || 1)
                  });
                }
                Object.values(obj).forEach(val => scansionaTutto(val));
              }
            };

            scansionaTutto(rawData);
          }
        });
      }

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

      {/* Anteprima grezza del database per capire la struttura */}
      {rawSnippet && listaFarmaciCalcolati.length === 0 && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs space-y-2">
          <p className="font-semibold text-amber-900">Database letto, ma nessun farmaco trovato con i criteri attuali. Ecco un'anteprima del testo JSON nel database:</p>
          <pre className="bg-slate-900 text-slate-100 p-2 rounded max-h-40 overflow-y-auto text-[10px]">
            {rawSnippet}
          </pre>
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
                    <th className="px-3 py-2 text-center">Fabbisogno Totale (31 GG)</th>
                    <th className="px-3 py-2 text-center">Ospiti Trattati</th>
                  </tr>
                </thead>
                <tbody>
                  {listaFarmaciCalcolati.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="px-3 py-4 text-center text-slate-400 italic">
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
                          {item.fabbisognoTotale} pz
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