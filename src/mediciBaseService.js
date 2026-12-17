// src/mediciBaseService.js

/**
 * Calcola il numero di pezzi per scatola in base al nome del farmaco (es. compresse, flaconi, insuline, clexane, cerotti).
 */
function getPackSizeLocale(nomeFarmaco) {
  const lower = (nomeFarmaco || '').toLowerCase();
  if (/fl|flacone|flaconi|gtt|gocce|spray|inalat|collir|sciropp/i.test(lower)) return 1;
  if (/insulina|lantus|novorapid|humalog|toujeo|tresiba|abasaglar|fiasp|apidra|levemir|solostar|flexpen|kwikpen/i.test(lower)) return 5;
  if (/clexane|enoxaparina/i.test(lower)) return 6;
  if (/dobetin|cianocobalamina|b12/i.test(lower)) return 5;
  if (/cerott|cer\b|transderm|fentanil|buprenorfina|transtec|matrifen/i.test(lower)) return 5;
  return 30; // Default compresse/capsule
}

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
            const nomeCompletoFarmaco = `${nomeFarmaco} ${dosaggio}`.trim();
            
            const packSize = getPackSizeLocale(nomeCompletoFarmaco);
            const fabbisognoTotaleCp = qtaGiornaliera * giorniPeriodo;
            const scatoleNecessarie = Math.ceil(fabbisognoTotaleCp / packSize);

            if (scatoleNecessarie > 0) {
              farmaciOspite.push({
                farmaco: nomeCompletoFarmaco,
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