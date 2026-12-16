// src/components/SincronizzazioneTerapieCard.jsx
import React, { useState } from 'react';
import { caricaStatoTerapie } from '../statoService';
import { calcolaFabbisognoDaTerapie } from '../calcScorte';
import { Pill, RefreshCw, AlertCircle } from 'lucide-react';

export default function SincronizzazioneTerapieCard() {
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);
  const [risultati, setRisultati] = useState(null);
  const [strutturaInfo, setStrutturaInfo] = useState(null);
  const [vistaTabella, setVistaTabella] = useState(true);

  const handleSincronizza = async () => {
    setLoading(true);
    setErrorMsg(null);
    setStrutturaInfo(null);
    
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
            // Analizziamo la struttura per mostrarti le sezioni
            const rootKeys = Object.keys(rawData);
            const listeKeys = rawData.liste ? Object.keys(rawData.liste) : [];
            setStrutturaInfo({ rootKeys, listeKeys });

            // Funzione di scansione intelligente che cerca array di terapie o farmaci
            const scansionaDatabase = (obj) => {
              if (!obj || typeof obj !== 'object') return;
              
              if (Array.isArray(obj)) {
                obj.forEach(el => scansionaDatabase(el));
              } else {
                // Esploriamo tutte le chiavi dell'oggetto
                Object.entries(obj).forEach(([key, val]) => {
                  // Se troviamo una chiave che sembra contenere terapie o farmaci
                  if (['terapie', 'farmaci', 'prescrizioni', 'schema'].includes(key.toLowerCase()) && Array.isArray(val)) {
                    val.forEach(t => {
                      if (t && typeof t === 'object') {
                        const farmaco = t.farmaco || t.nome_farmaco || t.principio_attivo || t.descrizione || t.nome;
                        // Evitiamo di prendere i nomi dei pazienti se finiscono qui dentro
                        if (farmaco && !t.diuresi && !t.cont) {
                          terapieEstratte.push({
                            farmaco: farmaco,
                            dosaggio_giornaliero: Number(t.dosaggio_giornaliero || t.quantita || t.dosaggio || 1)
                          });
                        }
                      }
                    });
                  }
                  scansionaDatabase(val);
                });
              }
            };

            scansionaDatabase(rawData);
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

      {/* Riquadro di diagnostica per vedere le sezioni del database */}
      {strutturaInfo && listaFarmaciCalcolati.length === 0 && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs space-y-1 text-amber-900">
          <p className="font-semibold">Struttura database analizzata con successo:</p>
          <p>• Proprietà principali (Root): <strong>{strutturaInfo.rootKeys.join(', ')}</strong></p>
          <p>• Sotto-elenchi in "liste": <strong>{strutturaInfo.listeKeys.length > 0 ? strutturaInfo.listeKeys.join(', ') : 'Nessuna lista trovata'}</strong></p>
          <p className="text-[11px] text-amber-700 mt-1">Non ho ancora trovato una sezione nominata "terapie" o "farmaci". Guardiamo l'elenco sopra per capire come si chiama la sezione giusta!</p>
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