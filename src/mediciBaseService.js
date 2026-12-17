// src/mediciBaseService.js
import { formattaNomeStandard, getPackSizeSicuro } from './medicationMapping';

/**
 * Estrae i pazienti Non Acc raggruppati per Medico di Base,
 * calcolando le terapie e il numero di scatole per il periodo specificato (es. 31 o 62 giorni).
 */
export function estraiPazientiNonAccPerMedici(statoJson, giorniPeriodo = 31) {
  if (!statoJson) return { medici: {}, totalePazienti: 0 };

  const pianiNomi = ['Terra', '1° Piano', '2° Piano', '3° Piano'];
  const listaDati = statoJson.manuali?.listaDati || {};
  const ospitiPiani = statoJson.ospiti || [];
  const terapieData = statoJson.terapie || {};

  const mediciMap = {};
  let totalePazientiNonAcc = 0;

  // Scansiona i piani da 0 a 3
  pianiNomi.forEach((pianoNome, pi) => {
    const ospitiPiano = ospitiPiani[pi] || [];
    
    ospitiPiano.forEach((ospite) => {
      const nomeOspite = (ospite?.nome || '').trim();
      if (!nomeOspite) return;

      const chiaveLista = `${pi}|${nomeOspite}`;
      const datiAnagrafici = listaDati[chiaveLista];

      // Filtriamo solo i "Non Acc"
      if (!datiAnagrafici || datiAnagrafici.a !== 'Non Acc') return;

      const medicoBase = (datiAnagrafici.m || 'MEDICO NON SPECIFICATO').trim();
      const codiceFiscale = datiAnagrafici.c || '';
      const esenzione = datiAnagrafici.e || '';

      // Recupera le terapie dell'ospite
      const chiaveTerapia = `${pi}|${nomeOspite}`;
      const tDatiOspite = terapieData[chiaveTerapia];
      const farmaciOspite = [];

      if (tDatiOspite && tDatiOspite.grid) {
        const griglie = [tDatiOspite.grid.f, tDatiOspite.grid.r];
        
        griglie.forEach(grid => {
          if (!grid || typeof grid !== 'object') return;
          Object.keys(grid).forEach(rowKey => {
            const riga = grid[rowKey];
            if (!riga) return;
            
            const nomeFarmaco = (riga.n || riga.nome || '').trim();
            const dosaggio = (riga.d || riga.dosaggio || '').trim();
            if (!nomeFarmaco) return;

            const qtaGiornaliera = parseFloat(riga.q || riga.quantita || 1) || 1;
            const nomeStandard = formattaNomeStandard(nomeFarmaco, dosaggio);
            const packSize = getPackSizeSicuro(nomeStandard, nomeFarmaco);

            const fabbisognoTotaleCp = qtaGiornaliera * giorniPeriodo;
            const scatoleNecessarie = Math.ceil(fabbisognoTotaleCp / packSize);

            if (scatoleNecessarie > 0) {
              farmaciOspite.push({
                farmaco: `${nomeFarmaco} ${dosaggio}`.trim(),
                scatole: scatoleNecessarie,
                packSize,
                fabbisognoCp: fabbisognoTotaleCp
              });
            }
          });
        });
      }

      if (!mediciMap[medicoBase]) {
        mediciMap[medicoBase] = {
          medico: medicoBase,
          pazienti: []
        };
      }

      mediciMap[medicoBase].pazienti.push({
        nome: nomeOspite,
        piano: pianoNome,
        codiceFiscale,
        esenzione,
        farmaci: farmaciOspite
      });

      totalePazientiNonAcc++;
    });
  });

  return {
    medici: mediciMap,
    totalePazienti: totalePazientiNonAcc
  };
}