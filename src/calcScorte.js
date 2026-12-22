// src/utils/calcScorte.js
import { getStockDrugName } from './medicationMapping';

/**
 * Calcola il fabbisogno teorico a 31 giorni per i farmaci in base alle terapie attive.
 * @param {Array} terapieList - Elenco delle terapie estratte dal Foglio Terapie
 * @returns {Object} - Mappa con il fabbisogno calcolato per ogni farmaco/principio attivo
  */
export function calcolaFabbisognoDaTerapie(terapieList = []) {
  const fabbisognoMappa = {};

  terapieList.forEach(item => {
    const nomeCommerciale = item.farmaco || item.nome_farmaco || '';
    const principioAttivo = getStockDrugName(nomeCommerciale);

    if (!principioAttivo) return;

    // Preserva il dosaggio o la chiave univoca per evitare accorpamenti errati tra dosaggi diversi
    const chiaveUnivoca = principioAttivo;

    const quantitaNecessaria31Gionali = item.quantita_31gg !== undefined
      ? Number(item.quantita_31gg)
      : Math.round(Number(item.dosaggio_giornaliero || 1) * 31);

    const isAcc = item.regime === 'ACC';

    if (!fabbisognoMappa[chiaveUnivoca]) {
      fabbisognoMappa[chiaveUnivoca] = {
        principioAttivo: chiaveUnivoca,
        fabbisognoTotale: 0,
        fabbisognoACC: 0,
        fabbisognoNonACC: 0,
        unita: item.unita || 'cp',
        piani: {
          PT: 0,
          '1': 0,
          '2': 0,
          '3': 0,
          PL: 0
        },
        dettaglioOspiti: []
      };
    }

    fabbisognoMappa[chiaveUnivoca].fabbisognoTotale += quantitaNecessaria31Gionali;
    if (isAcc) {
      fabbisognoMappa[chiaveUnivoca].fabbisognoACC += quantitaNecessaria31Gionali;
    } else {
      fabbisognoMappa[chiaveUnivoca].fabbisognoNonACC += quantitaNecessaria31Gionali;
    }

    const p = item.piano || 'PL';
    if (fabbisognoMappa[chiaveUnivoca].piani[p] !== undefined) {
      fabbisognoMappa[chiaveUnivoca].piani[p] += quantitaNecessaria31Gionali;
    } else {
      fabbisognoMappa[chiaveUnivoca].piani[p] = quantitaNecessaria31Gionali;
    }

    fabbisognoMappa[chiaveUnivoca].dettaglioOspiti.push({
      ospiteId: item.ospite_id || 'N.D.',
      regime: item.regime || 'NON_ACC',
      quantita31GG: quantitaNecessaria31Gionali
    });
  });

  return fabbisognoMappa;
}

    const isAcc = item.regime === 'ACC';

    if (!fabbisognoMappa[principioAttivo]) {
      fabbisognoMappa[principioAttivo] = {
        principioAttivo,
        fabbisognoTotale: 0,
        fabbisognoACC: 0,
        fabbisognoNonACC: 0,
        unita: item.unita || 'pz',
        piani: {
          PT: 0,
          '1': 0,
          '2': 0,
          '3': 0,
          PL: 0
        },
        dettaglioOspiti: []
      };
    }

    fabbisognoMappa[principioAttivo].fabbisognoTotale += quantitaNecessaria31Gionali;
    if (isAcc) {
      fabbisognoMappa[principioAttivo].fabbisognoACC += quantitaNecessaria31Gionali;
    } else {
      fabbisognoMappa[principioAttivo].fabbisognoNonACC += quantitaNecessaria31Gionali;
    }

    const p = item.piano || 'PL';
    if (fabbisognoMappa[principioAttivo].piani[p] !== undefined) {
      fabbisognoMappa[principioAttivo].piani[p] += quantitaNecessaria31Gionali;
    } else {
      fabbisognoMappa[principioAttivo].piani[p] = quantitaNecessaria31Gionali;
    }

    fabbisognoMappa[principioAttivo].dettaglioOspiti.push({
      ospiteId: item.ospite_id || 'N.D.',
      regime: item.regime || 'NON_ACC',
      quantita31GG: quantitaNecessaria31Gionali
    });
  });

  return fabbisognoMappa;
}