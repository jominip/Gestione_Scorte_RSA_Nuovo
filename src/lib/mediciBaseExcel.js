// src/lib/mediciBaseExcel.js
import * as XLSX from 'xlsx';

/**
 * Genera e scarica un file Excel per un Medico di Base specifico.
 * Struttura identica all'immagine fornita dall'utente (Colonna A per etichette/farmaci, Colonna B per valori/scatole).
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
    // Struttura righe esatta come da immagine:
    // Riga 1: Cognome e nome | [Nome]
    // Riga 2: Codice fiscale | [CF]
    // Riga 3: Codice esenzione | [Esenzione]
    // Riga 4: (Vuota)
    // Riga 5: Farmaco | Scatole
    // Riga 6+: [Nome Farmaco] | [Scatole]
    const wsData = [
      ["Cognome e nome", paziente.nome || ""],
      ["Codice fiscale", paziente.codiceFiscale || ""],
      ["Codice esenzione", paziente.esenzione || ""],
      [], // Riga 4 vuota
      ["Farmaco", "Scatole"] // Riga 5 intestazioni tabella
    ];

    // Aggiungiamo i farmaci del paziente
    if (paziente.farmaci && paziente.farmaci.length > 0) {
      paziente.farmaci.forEach(f => {
        wsData.push([f.farmaco, Number(f.scatole) || 0]);
      });
    } else {
      wsData.push(["Nessun farmaco attivo", 0]);
    }

    const ws = XLSX.utils.aoa_to_sheet(wsData);

    // Impostiamo larghezze generose per le colonne A e B per evitare qualsiasi testo tagliato
    ws['!cols'] = [
      { wch: 30 }, // Colonna A: etichette e nomi farmaci
      { wch: 35 }  // Colonna B: valori anagrafici e quantità scatole
    ];

    // Nome del foglio basato sul paziente (massimo 31 caratteri consentiti da Excel)
    let nomeFoglio = (paziente.nome || `Paziente ${index + 1}`).substring(0, 31);
    nomeFoglio = nomeFoglio.replace(/[\/\\?\*\[\]:]/g, '_');

    // Assicuriamoci che il nome del foglio sia unico nel workbook
    let sheetNameUnique = nomeFoglio;
    let counter = 1;
    while (workbook.SheetNames.includes(sheetNameUnique)) {
      sheetNameUnique = `${nomeFoglio.substring(0, 27)}_${counter}`;
      counter++;
    }

    XLSX.utils.book_append_sheet(workbook, ws, sheetNameUnique);
  });

  // Nome del file Excel basato sul medico
  const nomeMedicoPulito = (medicoObj.medico || "Medico").replace(/[\/\\?\*\[\]:]/g, '_');
  const fileName = `Ricette_${nomeMedicoPulito}.xlsx`;

  // Download del file Excel
  XLSX.writeFile(workbook, fileName);
}