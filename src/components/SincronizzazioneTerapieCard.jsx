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

  // Filtro intelligente per distinguere i veri farmaci dai nomi dei pazienti
  const isLikelyMedication = (str) => {
    if (!str || typeof str !== 'string') return false;
    const cleaned = str.trim();
    if (cleaned.length < 3) return false;

    const lower = cleaned.toLowerCase();

    // I farmaci di solito contengono numeri, dosaggi o unità di misura (mg, ml, cp, fl, UI, ecc.) o lettere maiuscole
    const hasDrugIdentifiers = /[0-9]|mg|ml|cp|cpr|fl|ui|gtt|gocce|bustine|orale|fiale|cps|cpr|c,p|[A-Z]{3,}/.test(cleaned);
    
    // Se è solo nome e cognome in minuscolo senza alcun dosaggio o numero, è un paziente (da scartare)
    const isPersonName = /^[a-zà-ù]+\s+[a-zà-ù]+$/.test(lower) && !hasDrugIdentifiers;

    return !isPersonName && hasDrugIdentifiers;
  };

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

      const datiStato = res.data;
      let terapieEstratte = [];

      const estraiTerapiePulite = (obj) => {
        if (!obj || typeof obj !== 'object') return;

        if (Array.isArray(obj)) {
          obj.forEach(el => estraiTerapiePulite(el));
        } else {
          // Controlliamo tutte le proprietà dell'oggetto alla ricerca di stringhe di farmaci validi
          Object.entries(obj).forEach(([key, val]) => {
            if (typeof val === 'string' && isLikleyMedicationSafe(val)) {
              terapieEstratte.push({
                farmaco: val,
                dosaggio_giornaliero: Number(obj.dosaggio_giornaliero || obj.quantita || obj.dosaggio || 1)
              });
            } else if (val && typeof val === 'object') {
              estraiTerapiePulite(val);
            }
          });
        }
      };

      // Funzione di sicurezza per richiamare il filtro
      const isLikleyMedicationSafe = (text) => isLikelyMedication(text);

      if (Array.isArray(datiStato)) {
        datiStato.forEach(row => {
          let rawData = row.dati;
          if (typeof rawData === 'string') {
            try {
              rawData = JSON.parse(rawData);
            } catch (e) {}
          }
          if (rawData) {
            // Isoliamo la sezione liste se esiste, oppure scansioniamo tutto
            const listeTerapie = rawData.liste?.terapie;
            const listePrescrizioni = rawData.liste?.fasas_16a_prescr;
            
            if (listeTerapie) estraiTerapiePulite(listeTerapie);
            if (listePrescrizioni) estraiTerapiePulite(listePrescrizioni);
            
            // Se non bastasse, facciamo una scansione di tutto il blocco 'liste'
            if (terapieEstratte.length === 0 && rawData.liste) {
              estraiTerapiePulite(rawData.liste);
            }
          }
        });
      }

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