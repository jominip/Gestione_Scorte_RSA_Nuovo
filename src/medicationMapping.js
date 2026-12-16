// src/utils/medicationMapping.js

export function normalizeDrugName(name) {
  if (!name || typeof name !== 'string') return '';
  return name
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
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
  return COMMERCIAL_TO_STOCK_MAP[normalized] || normalized;
}