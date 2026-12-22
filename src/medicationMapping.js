// src/utils/medicationMapping.js

export function normalizeDrugName(name) {
  if (!name || typeof name !== 'string') return '';
  return name
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

// Funzione di formattazione: Nome/Tipo in MAIUSCOLO, Dosaggio numerico preservato per separare i farmaci, Unità in minuscolo
export function formattaNomeStandard(nome) {
  if (!nome || typeof nome !== 'string') return '';
  let f = nome.trim().toUpperCase();

  // Tipo / Forma farmaceutica standard in MAIUSCOLO
  f = f.replace(/\bCOMPRESSE\b|\bCOMPRESSA\b|\bCPR\b|\bCPS\b|\bCAPSULE\b|\bCAPSULA\b/g, 'CP');
  f = f.replace(/\bGOCCE\b|\bGT\b/g, 'GTT');
  f = f.replace(/\bFLACONI\b|\bFLACONE\b/g, 'FL');
  f = f.replace(/\bFIALE\b|\bFIALA\b/g, 'F');
  f = f.replace(/\bCEROTTI\b|\bCEROTTO\b/g, 'CER');
  f = f.replace(/\bCER\.\b/g, 'CER');
  f = f.replace(/\bBUSTINE\b|\bBUSTINA\b|\bSACHET\b/g, 'BUST');

  // Unità combinate con UI (es. 100 UI/ML -> 100u.i./ml)
  f = f.replace(/(\d+(?:[.,+]\d+)*)\s*(?:U\.?I\.?|UI)\s*\/\s*(ML)\b/gi, '$1u.i./ml');

  // Unità combinate in minuscolo (es. 0,75mg/ml)
  f = f.replace(/(\d+(?:[.,+]\d+)*)\s*(MG\/ML|MCG\/ML)\b/gi, (_, n, u) => `${n}${u.toLowerCase()}`);

  // Unità standard in minuscolo con gestione composti (es. 20+12,5mg, 40mg, 300mg, 1g)
  f = f.replace(/(\d+(?:[.,+]\d+)*)\s*(MG|ML|MCG|G)\b/gi, (_, n, u) => `${n}${u.toLowerCase()}`);

  // Unità Internazionali in minuscolo (es. 4000 UI, 25.000 U.I., 50000UI.)
  f = f.replace(/(\d+(?:[.,+]\d+)*)\s*(?:U\.I\.|U\.I|UI\.|UI)\b/gi, '$1u.i.');

// Standardizza Dibase e Vitamina D con il punto delle migliaia: 10.000u.i., 25.000u.i., 50.000u.i., 100.000u.i.
  f = f.replace(/\b10[.]?000\s*(?:u\.?i\.?|ui)?\b/gi, '10.000u.i.');
  f = f.replace(/\b25[.]?000\s*(?:u\.?i\.?|ui)?\b/gi, '25.000u.i.');
  f = f.replace(/\b50[.]?000\s*(?:u\.?i\.?|ui)?\b/gi, '50.000u.i.');
  f = f.replace(/\b100[.]?000\s*(?:u\.?i\.?|ui)?\b/gi, '100.000u.i.');

  // Pulizia di sicurezza: elimina qualsiasi doppio punto residuo (es. u.i.. -> u.i.)
  f = f.replace(/\.{2,}/g, '.');

  // Rimuove note posologiche tra parentesi dal nome del farmaco (es. "(SABATO)", "(GG ALTERNI)", "(DAL LUN AL GIO)")
  f = f.replace(/\s*\([^)]*(?:MESE|SETT|LUNED|MARTED|MERCOLED|GIOVED|VENERD|SABATO|DOMENICA|VOLT|ALTERN|\bLUN\b|\bMAR\b|\bMER\b|\bGIO\b|\bVEN\b|\bSAB\b|\bDOM\b)[^)]*\)/gi, '');

  // Pulisce indicazioni tipo "1FL" o "1 FL" attaccate al nome trasformandole in forma F
  f = f.replace(/\b1\s*(FL|F)\b/gi, 'F');

  // Se è un'insulina, rimuove la dose individuale dell'ospite dal nome (es. " 10u.i." o " 12 UI")
  // lasciando intatto il farmaco e la sua concentrazione (es. "HUMALOG 100u.i./ml")
  if (/insulina|lantus|novorapid|humalog|toujeo|tresiba|abasaglar|fiasp|apidra|levemir|solostar/i.test(f)) {
    f = f.replace(/\s+\d+(?:[.,]\d+)?\s*(?:u\.i\.|ui|u)\s*$/i, '');
  }

  return f.replace(/\s+/g, ' ').trim();
}

// Mappa Nome Commerciale -> Principio Attivo ricavata dal Prontuario 2015 (2)
// I dosaggi e le forme farmaceutiche restano invariati e rigorosamente separati.
const COMMERCIAL_TO_STOCK_MAP = {
  // Cardiologia / Ipertensione / Anticoagulanti
  "cardicor": "bisoprololo",
  "sequacor": "bisoprololo",
  "congescor": "bisoprololo",
  "lobivon": "nebivololo",
  "dilatrend": "carvedilolo",
  "norvasc": "amlodipina",
  "triatec": "ramipril",
  "tareg": "valsartan",
  "rixil": "valsartan",
  "aprovel": "irbesartan",
  "karvea": "irbesartan",
  "coversyl": "perindopril",
  "procaptan": "perindopril",
  "enapren": "enalapril",
  "zestril": "lisinopril",
  "lasix": "furosemide",
  "torvast": "atorvastatina",
  "crestor": "rosuvastatina",
  "provisacor": "rosuvastatina",
  "sivastin": "simvastatina",
  "plavix": "clopidogrel",
  "coumadin": "warfarin",
  "clexane": "enoxaparina",
  // Neurologia / Psichiatria
  "cymbalta": "duloxetina",
  "xeristar": "duloxetina",
  "cipralex": "escitalopram",
  "sereupin": "paroxetina",
  "daparox": "paroxetina",
  "zoloft": "sertralina",
  "remeron": "mirtazapina",
  "trittico": "trazodone",
  "efexor": "venlafaxina",
  "tavor": "lorazepam",
  "minias": "lormetazepam",
  "luzul": "lormetazepam",
  "rivotril": "clonazepam",
  "valium": "diazepam",
  "tranquirit": "diazepam",
  "ansiolin": "diazepam",
  "xanax": "alprazolam",
  "frontal": "alprazolam",
  "lexotan": "bromazepam",
  "stilnox": "zolpidem",
  "zyprexa": "olanzapina",
  "seroquel": "quetiapina",
  "risperdal": "risperidone",
  "haldol": "aloperidolo",
  "serenase": "aloperidolo",
  "leponex": "clozapina",
  "depakin": "sodio valproato",
  "keppra": "levetiracetam",
  "lyrica": "pregabalin",
  "aricept": "donepezil",
  "ebixa": "memantina",
  "exelon": "rivastigmina",
  "lioresal": "baclofene",
  // Gastroenterologia / Metabolismo / Varie
  "pantorc": "pantoprazolo",
  "lansox": "lansoprazolo",
  "limpidex": "lansoprazolo",
  "nexium": "esomeprazolo",
  "lucen": "esomeprazolo",
  "esopral": "esomeprazolo",
  "antra": "omeprazolo",
  "lattulac": "lattulosio",
  "portolac": "lattulosio",
  "duphalac": "lattulosio",
  "laevolac": "lattulosio",
  "movicol": "macrogol",
  "paxabel": "macrogol",
  "dissenten": "loperamide",
  "imodium": "loperamide",
  "lopemid": "loperamide",
  "motilium": "domperidone",
  "plasil": "metoclopramide",
  "zyloric": "allopurinolo",
  "xatral": "alfuzosina",
  "mittoval": "alfuzosina",
  "omnic": "tamsulosina",
  "pradif": "tamsulosina",
  "cardura": "doxazosina",
  "dedralen": "doxazosina",
  "avodart": "dutasteride",
  "silodyx": "silodosina",
  "urorec": "silodosina",
  "glucophage": "metformina",
  "zuglimet": "metformina",
  "slowmet": "metformina",
  "metbay": "metformina",
  "dibase": "colecalciferolo",
  "dobetin": "cianocobalamina",
  "deltacortene": "prednisone",
  "urbason": "metilprednisolone",
  "tachipirina": "paracetamolo",
  "brufen": "ibuprofene",
  "moment": "ibuprofene",
  "toradol": "ketorolac",
  "contramal": "tramadolo",
  "oki": "ketoprofene",
};

const SORTED_BRAND_KEYS = Object.keys(COMMERCIAL_TO_STOCK_MAP).sort((a, b) => b.length - a.length);

export function getStockDrugName(commercialName) {
  const normalized = normalizeDrugName(commercialName);
  if (!normalized) return '';

  let mapped = normalized;
  for (const brand of SORTED_BRAND_KEYS) {
    const escaped = brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(`\\b${escaped}\\b`, 'i');
    if (rx.test(mapped)) {
      mapped = mapped.replace(rx, COMMERCIAL_TO_STOCK_MAP[brand]);
      break;
    }
  }

  return formattaNomeStandard(mapped);
}