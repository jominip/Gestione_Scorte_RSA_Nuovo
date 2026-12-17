// src/lib/mediciBaseExcel.js
import * as XLSX from 'xlsx';

/**
 * Genera e scarica un file Excel per un Medico di Base specifico.
 * Struttura identica alla richiesta (Colonna A per etichette/farmaci, Colonna B per valori/scatole).
 */
export function esportaExcelMedico(medicoObj, onError) {
  if (!medicoObj || !medicoObj.pazienti || medicoObj.pazienti.length === 0) {
    if (typeof onError === 'function') {
      onError('Nessun paziente trovato per questo medico.');
    }
    return;
  }

  const workbook = XLSX.utils.book_new();

  medicoObj.pazienti.forEach((paziente, index) => {
    // Struttura righe:
    // Riga 1: Cognome e nome | [Nome Paziente]
    // Riga 2: Codice fiscale | [Codice Fiscale]
    // Riga 3: Codice esenzione | [Codice Esenzione]
    // Riga 4: (Vuota)
    // Riga 5: Farmaco | Scatole
    // Riga 6+: [Nome Farmaco] | [Numero Scatole]
    const wsData = [
      ["Cognome e nome", paziente.nome || ""],
      ["Codice fiscale", paziente.codiceFiscale || ""],
      ["Codice esenzione", paziente.esenzione || ""],
      [], // Riga 4 vuota
      ["Farmaco", "Scatole"] // Riga 5 intestazioni tabella
    ];

    // Inserimento farmaci calcolati per il paziente
    if (paziente.farmaci && paziente.farmaci.length > 0) {
      paziente.farmaci.forEach(f => {
        wsData.push([f.farmaco, Number(f.scatole) || 0]);
      });
    } else {
      wsData.push(["Nessun farmaco attivo", 0]);
    }

    const ws = XLSX.utils.aoa_to_sheet(wsData);

    // Impostiamo larghezze fisse e generose per le colonne A e B (niente testo tagliato)
    ws['!cols'] = [
      { wch: 30 }, // Colonna A: etichette e nomi farmaci ampi
      { wch: 35 }  // Colonna B: valori, CF ed esenzioni
    ];

    // Nome del foglio per paziente (massimo 31 caratteri consentiti da Excel)
    let nomeFoglio = (paziente.nome || `Paziente ${index + 1}`).substring(0, 31);
    nomeFoglio = nomeFoglio.replace(/[\/\\?\*\[\]:]/g, '_');

    // Assicuriamoci che ogni foglio abbia un nome unico
    let sheetNameUnique = nomeFoglio;
    let counter = 1;
    while (workbook.SheetNames.includes(sheetNameUnique)) {
      sheetNameUnique = `${nomeFoglio.substring(0, 27)}_${counter}`;
      counter++;
    }

    XLSX.utils.book_append_sheet(workbook, ws, sheetNameUnique);
  });

  // Nome del file Excel con il nome del Medico
  const nomeMedicoPulito = (medicoObj.medico || "Medico").replace(/[\/\\?\*\[\]:]/g, '_');
  const fileName = `Ricette_${nomeMedicoPulito}.xlsx`;

  // Download del file Excel
  XLSX.writeFile(workbook, fileName);
}