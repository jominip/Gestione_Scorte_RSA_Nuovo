// src/utils/calcScorte.js
import { getStockDrugName } from './medicationMapping';

/**
 * Calcola il fabbisogno teorico a 31 giorni per i farmaci in base alle terapie attive.
 * @param {Array} terapieList - Elenco delle terapie estratte dal Foglio Terapie
 * @returns {Object} - Mappa con il fabbisogno calcolato per ogni farmaco/principio attivo
  */
export function calcolaFabbisognoDaTerapie(terapieList = []) {
  const fabbisognoMappa = {};

  // Esempio di elaborazione sicura delle terapie
  terapieList.forEach(item => {
    // Ricava il nome standardizzato del farmaco usando il mapping
    const nomeCommerciale = item.farmaco || item.nome_farmaco || '';
    const principioAttivo = getStockDrugName(nomeCommerciale);

    if (!principioAttivo) return;

    // Calcolo stimato per 31 giorni in base alla somministrazione prescritta
    // (es. dosaggio giornaliero * 31 giorni)
    const dosaggioGiornaliero = Number(item.dosaggio_giornaliero || item.quantita || 1);
    const quantitaNecessaria31Gionali = dosaggioGiornaliero * 31;

    if (!fabbisognoMappa[principioAttivo]) {
      fabbisognoMappa[principioAttivo] = {
        principioAttivo,
        fabbisognoTotale: 0,
        dettaglioOspiti: []
      };
    }

    fabbisognoMappa[principioAttivo].fabbisognoTotale += quantitaNecessaria31Gionali;
    fabbisognoMappa[principioAttivo].dettaglioOspiti.push({
      ospiteId: item.ospite_id || item.paziente_id || 'N.D.',
      quantita31GG: quantitaNecessaria31Gionali
    });
  });

  return fabbisognoMappa;
}