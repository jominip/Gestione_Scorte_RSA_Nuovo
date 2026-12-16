// src/statoService.js
import { appwriteSupabase } from './lib/appwrite';

/**
 * Legge la riga unica della tabella di stato da Appwrite usando l'ID univoco in SOLA LETTURA.
 */
export async function caricaStatoTerapie() {
  try {
    const { data, error } = await appwriteSupabase
      .from('6b0c13040021f5459856')
      .select('*')
      .eq('id', '6b0c16650001d5ee7b9f');

    if (error) {
      console.error("Errore lettura stato terapie:", error);
      return { success: false, error: error.message, data: null };
    }

    return { success: true, data: data, error: null };
  } catch (err) {
    console.error("Errore imprevisto durante la lettura dello stato:", err);
    return { success: false, error: err.message || 'Errore sconosciuto', data: null };
  }
}