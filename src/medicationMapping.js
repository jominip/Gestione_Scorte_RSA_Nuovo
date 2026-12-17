// src/utils/medicationMapping.js

export function normalizeDrugName(name) {
  if (!name || typeof name !== 'string') return '';
  return name
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

// Funzione di formattazione: Nome/Tipo in MAIUSCOLO, Dosaggio numerico, Unità in minuscolo
export function formattaNomeStandard(nome) {
  if (!nome || typeof nome !== 'string') return '';
  let f = nome.trim().toUpperCase();

  // Tipo / Forma farmaceutica standard in MAIUSCOLO
  f = f.replace(/\bCOMPRESSE\b|\bCOMPRESSA\b/g, 'CP');
  f = f.replace(/\bGOCCE\b/g, 'GTT');
  f = f.replace(/\bFLACONI\b|\bFLACONE\b/g, 'FL');
  f = f.replace(/\bFIALE\b|\bFIALA\b/g, 'F');

  // Unità combinate in minuscolo (es. 0,75mg/ml)
  f = f.replace(/(\d+(?:[.,+]\d+)*)\s*(MG\/ML|MCG\/ML)\b/g, (_, n, u) => `${n}${u.toLowerCase()}`);

  // Unità standard in minuscolo con gestione composti (es. 20+12,5mg, 40mg, 300mg, 1g)
  f = f.replace(/(\d+(?:[.,+]\d+)*)\s*(MG|ML|MCG|G)\b/g, (_, n, u) => `${n}${u.toLowerCase()}`);

  // Unità Internazionali in minuscolo (es. 50000u.i.)
  f = f.replace(/(\d+(?:[.,+]\d+)*)\s*(?:U\.?I\.?|UI)\b/g, '$1u.i.');

  return f;
}

// Dizionario iniziale per collegare i nomi commerciali alle scorte
const COMMERCIAL_TO_STOCK_MAP = {
  // Esempi fittizi
  "farma_a commerciale": "principio_attivo_a dosaggio",
  "farma_b commerciale": "principio_attivo_b dosaggio",
};

export function getStockDrugName(commercialName) {
  const normalized = normalizeDrugName(commercialName);
  if (!normalized) return '';
  const baseName = COMMERCIAL_TO_STOCK_MAP[normalized] || commercialName || normalized;
  return formattaNomeStandard(baseName);
}