/**
 * src/distributionAlerts.js
 * Logica di calcolo distribuzione e avvisi per reparto RSA
 * Piani di degenza: PT, 1, 2, 3
 * Magazzino / Scorta centrale: PL
 */

import { calcolaFabbisognoDaTerapie } from './calcScorte';

const STORAGE_KEY_CONFERMA = 'rsa_distribuzione_ack_v1';

/**
 * Verifica se l'avviso è stato già confermato dall'utente per il ciclo corrente.
 * Ritorna false (quindi l'avviso RESTA VISIBILE) finché non si clicca OK.
 */
export function getStatoConfermaDistribuzione() {
  try {
    const salvato = localStorage.getItem(STORAGE_KEY_CONFERMA);
    if (!salvato) return false;

    const { timestamp, ciclo } = JSON.parse(salvato);
    const oggi = new Date();
    const cicloCorrente = `${oggi.getFullYear()}-${oggi.getMonth() + 1}-${oggi.getDate() <= 15 ? 'Q1' : 'Q2'}`;

    // Se il ciclo (quindicina/mese) è lo stesso, la conferma è valida e non disturba
    return ciclo === cicloCorrente;
  } catch (e) {
    return false;
  }
}

/**
 * Salva la conferma manuale quando l'utente clicca su "✓ Ho preso visione / OK"
 */
export function salvaConfermaDistribuzione() {
  try {
    const oggi = new Date();
    const cicloCorrente = `${oggi.getFullYear()}-${oggi.getMonth() + 1}-${oggi.getDate() <= 15 ? 'Q1' : 'Q2'}`;
    const payload = {
      timestamp: oggi.toISOString(),
      ciclo: cicloCorrente
    };
    localStorage.setItem(STORAGE_KEY_CONFERMA, JSON.stringify(payload));
  } catch (e) {
    console.error('Errore nel salvataggio conferma distribuzione:', e);
  }
}

/**
 * Reset manuale della conferma (utile se si vuole forzare la riapertura dell'avviso)
 */
export function resetConfermaDistribuzione() {
  try {
    localStorage.removeItem(STORAGE_KEY_CONFERMA);
  } catch (e) {}
}

/**
 * Calcola le criticità di distribuzione per i singoli piani (PT, 1, 2, 3)
 * @param {Array} medications - Array farmaci dalla tabella medications
 * @param {Object} consumiPiani - Oggetto { [medKey]: { pt: n, 1: n, 2: n, 3: n } }
 */
export function calcolaDistribuzionePiani(medications = [], consumiPiani = {}) {
  const oggi = new Date();
  const giorno = oggi.getDate();
  const isPrimaSettimana = giorno >= 1 && giorno <= 7;

  // I 4 veri piani di degenza
  const pianiDegenza = [
    { id: 'pt', label: 'PT', field: 'qty_pt' },
    { id: '1',  label: 'Piano 1', field: 'qty_1' },
    { id: '2',  label: 'Piano 2', field: 'qty_2' },
    { id: '3',  label: 'Piano 3', field: 'qty_3' }
  ];

  const avvisiQuindicinali = []; // Farmaci alto consumo con scorta < 14 giorni
  const avvisiMensili = [];       // Farmaci normale consumo (1ª settimana) < 31 giorni

  medications.forEach(med => {
    const nome = (med.commercial_name || med.active_ingredient || '').trim().toUpperCase();
    const dosaggio = (med.dosage || '').trim();
    const key = `${nome}_${dosaggio}`;
    const packSize = Number(med.pack_size) > 0 ? Number(med.pack_size) : 1;

    // Giacenza nel magazzino centrale PL
    const scortaMagazzinoPL = Number(med.qty_pl) || 0;

    // Consumi estratti per questo farmaco nei vari piani
    const consumoFarmaco = consumiPiani[key] || consumiPiani[nome] || { pt: 0, '1': 0, '2': 0, '3': 0 };
    const consumoTotale = Object.values(consumoFarmaco).reduce((acc, val) => acc + (Number(val) || 0), 0);

    if (consumoTotale <= 0) return; // Se non usato da nessun ospite, salta

    // Criterio Alto Consumo: consumo totale reparto >= 2 unità/die o >= 2 scatole/mese
    const isAltoConsumo = consumoTotale >= 2 || ((consumoTotale * 31) / packSize) >= 2;

    pianiDegenza.forEach(p => {
      const consumoGgPiano = Number(consumoFarmaco[p.id]) || 0;
      if (consumoGgPiano <= 0) return; // Piano senza consumo per questo farmaco

      const scatolePiano = Number(med[p.field]) || 0;
      const unitaDisponibili = scatolePiano * packSize;
      const giorniAutonomia = Math.floor(unitaDisponibili / consumoGgPiano);

      // CASO 1: Alto consumo — controllo quindicinale (14 giorni)
      if (isAltoConsumo && giorniAutonomia < 14) {
        const fabbisognoScatole14gg = Math.ceil((consumoGgPiano * 14) / packSize);
        const daConsegnare = Math.max(0, fabbisognoScatole14gg - scatolePiano);

        avvisiQuindicinali.push({
          farmaco: med.commercial_name || med.active_ingredient,
          principioAttivo: med.active_ingredient || '',
          dosaggio: med.dosage || '',
          tipo: med.type || '',
          piano: p.label,
          scatoleAttuali: scatolePiano,
          giorniAutonomia,
          fabbisognoScatole: fabbisognoScatole14gg,
          daConsegnare,
          disponibiliInPL: scortaMagazzinoPL,
          tipoAvviso: 'ALTO_CONSUMO_14GG'
        });
      }

      // CASO 2: Normale consumo — prima settimana del mese (31 giorni)
      if (isPrimaSettimana && !isAltoConsumo && giorniAutonomia < 31) {
        const fabbisognoScatole31gg = Math.ceil((consumoGgPiano * 31) / packSize);
        const daConsegnare = Math.max(0, fabbisognoScatole31gg - scatolePiano);

        avvisiMensili.push({
          farmaco: med.commercial_name || med.active_ingredient,
          principioAttivo: med.active_ingredient || '',
          dosaggio: med.dosage || '',
          tipo: med.type || '',
          piano: p.label,
          scatoleAttuali: scatolePiano,
          giorniAutonomia,
          fabbisognoScatole: fabbisognoScatole31gg,
          daConsegnare,
          disponibiliInPL: scortaMagazzinoPL,
          tipoAvviso: 'MENSILE_31GG'
        });
      }
    });
  });

  return {
    isPrimaSettimana,
    avvisiQuindicinali,
    avvisiMensili,
    totaleAvvisi: avvisiQuindicinali.length + avvisiMensili.length
  };
}