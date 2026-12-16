// src/statoService.js
import { appwriteSupabase } from './lib/appwrite';

/**
 * Legge la tabella di stato da Appwrite usando l'ID corretto in SOLA LETTURA.
 */
export async function caricaStatoTerapie() {
  try {
    // Proviamo prima con il nome 'stato', e se vuoto con l'ID
    let res = await appwriteSupabase.from('stato').select('*');
    if (!res.data || res.data.length === 0) {
      res = await appwriteSupabase.from('6b0c13040021f5459856').select('*');
    }
    const { data, error } = res;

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