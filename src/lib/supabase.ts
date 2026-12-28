import { createClient } from '@supabase/supabase-js';
import { categoriaSpeciale } from '@/lib/topici';

export const USE_APPWRITE = false;

const supabaseUrl = 'https://honqewofpwxiegbbvpap.supabase.co';
const supabaseAnonKey = 'sb_publishable_ef5DMQQQNAQLZiTLEumwaw_T23eBZLn';

const supabaimport { createClient } from '@supabase/supabase-js';seClient = createClient(supabaseUrl, supabaseAnonKey);
export const supabase = (USE_APPWRITE ? appwriteSupabase : supabaseClient) as unknown as typeof supabaseClient;
export const supabaseDirect = supabaseClient;

export type ItemType =
  | 'Compresse'
  | 'Collirio'
  | 'Cerotti'
  | 'Puff'
  | 'Spray'
  | 'Sciroppo'
  | 'Gocce'
  | 'Bustine'
  | 'Polvere'
  | 'Fiale'
  | 'Penna'
  | 'Flacone'
  | 'Crema'
  | 'Gel'
  | 'Shampoo'
  | 'Collutorio'
  | 'Garze'
  | 'Supposte'
  | 'Soluzione cutanea'
  | 'Soluzione vaginale'
  | 'Spray cutanea'
  | 'Presidio'
  | 'Altro';

export const ITEM_TYPES: ItemType[] = [
  'Compresse',
  'Collirio',
  'Cerotti',
  'Puff',
  'Spray',
  'Sciroppo',
  'Gocce',
  'Bustine',
  'Polvere',
  'Fiale',
  'Penna',
  'Flacone',
  'Crema',
  'Gel',
  'Shampoo',
  'Collutorio',
  'Garze',
  'Supposte',
  'Soluzione cutanea',
  'Soluzione vaginale',
  'Spray cutanea',
  'Presidio',
  'Altro',
];

export type Medication = {
  id: string;
  active_ingredient: string;
  dosage: string;
  item_type: string;
  commercial_name: string;
  pack_size: number;
  qty_mc?: number;
  qty_pt: number;
  qty_1: number;
  qty_2: number;
  qty_3: number;
  qty_pl: number;         // <-- Aggiunto
  category: string;
  hidden: boolean;
 targ_acc?: number;      // <-- Accreditato
  targ_non_acc?: number;  // <-- Non accreditato
  order_qty?: number;     // <-- Scatole da ordinare (presidi)
  is_ordered?: boolean;
  ordered_acc?: number;
  ordered_non_acc?: number;
  section?: string;
  prontuario_key?: string;
  created_at: string;
  updated_at?: string;    // <-- Ultimo aggiornamento
};

export type MedicationInsert = {
  active_ingredient: string;
  dosage?: string;
  item_type?: string;
  commercial_name?: string;
  pack_size?: number;
  qty_mc?: number;
  qty_pt?: number;
  qty_1?: number;
  qty_2?: number;
  qty_3?: number;
  qty_pl?: number;        // <-- Aggiunto
  category?: string;
  hidden?: boolean;
  targ_acc?: number;      // <-- Accreditato
  targ_non_acc?: number;  // <-- Non accreditato
  order_qty?: number;     // <-- Scatole da ordinare (presidi)
  is_ordered?: boolean;
  ordered_acc?: number;
  ordered_non_acc?: number;
  section?: string;
  prontuario_key?: string;
  updated_at?: string;
};

export type MedicationUpdate = {
  active_ingredient?: string;
  dosage?: string;
  item_type?: string;
  commercial_name?: string;
  pack_size?: number;
  qty_mc?: number;
  qty_pt?: number;
  qty_1?: number;
  qty_2?: number;
  qty_3?: number;
  qty_pl?: number;        // <-- Aggiunto
  hidden?: boolean;
  targ_acc?: number;      // <-- Accreditato
  targ_non_acc?: number;  // <-- Non accreditato
  order_qty?: number;     // <-- Scatole da ordinare (presidi)
  is_ordered?: boolean;
  ordered_acc?: number;
  ordered_non_acc?: number;
  section?: string;
  prontuario_key?: string;
  updated_at?: string;
};

export function totalQty(m: Pick<Medication, 'qty_mc' | 'qty_pt' | 'qty_1' | 'qty_2' | 'qty_3' | 'qty_pl'>): number {
  return (m.qty_mc || 0) + (m.qty_pt || 0) + (m.qty_1 || 0) + (m.qty_2 || 0) + (m.qty_3 || 0) + (m.qty_pl || 0);
}

export function safetyThreshold(_m: any): number {
  return 1;
}

export type OrderDeficit = {
  giacenza: number;
  targAcc: number;
  targNonAcc: number;
  inOrderAcc: number;
  inOrderNonAcc: number;
  orderAcc: number;
  orderNonAcc: number;
  total: number;
  isSpecial: boolean;
};

export function getOrderDeficit(m: any): OrderDeficit {
  const g = totalQty(m);
  if (m?.category === 'presidio') {
    const orderAcc = Math.max(0, Number(m?.order_qty) || 0);
    return {
      giacenza: g,
      targAcc: 0,
      targNonAcc: 0,
      inOrderAcc: 0,
      inOrderNonAcc: 0,
      orderAcc,
      orderNonAcc: 0,
      total: orderAcc,
      isSpecial: false,
    };
  }

  const isSpecial = categoriaSpeciale(m || {}) !== null;
  const targAcc = Math.max(0, Number(m?.targ_acc) || 0);
  const targNonAcc = isSpecial ? 0 : Math.max(0, Number(m?.targ_non_acc) || 0);
  const isOrdered = Boolean(m?.is_ordered);
  const inOrderAcc = isOrdered ? Math.max(0, Number(m?.ordered_acc) || 0) : 0;
  const inOrderNonAcc = isOrdered ? Math.max(0, Number(m?.ordered_non_acc) || 0) : 0;

  const baseAcc = Math.max(0, targAcc - g);
  const orderAcc = Math.max(0, baseAcc - inOrderAcc);
  const giacenzaResidua = Math.max(0, g - targAcc);
  const baseNonAcc = isSpecial ? 0 : Math.max(0, targNonAcc - giacenzaResidua);
  const orderNonAcc = Math.max(0, baseNonAcc - inOrderNonAcc);

  return {
    giacenza: g,
    targAcc,
    targNonAcc,
    inOrderAcc,
    inOrderNonAcc,
    orderAcc,
    orderNonAcc,
    total: orderAcc + orderNonAcc,
    isSpecial,
  };
}

export function targetSum(m: any): number {
  if (!m) return 0;
  const isSpecial = m.category === 'farmaco' && categoriaSpeciale(m) !== null;
  return (Number(m.targ_acc) || 0) + (isSpecial ? 0 : (Number(m.targ_non_acc) || 0));
}

// Da ordinare = giacenza sotto i target al netto delle scatole già In Ordine
export function needsOrder(m: any): boolean {
  return getOrderDeficit(m).total > 0;
}

// Sotto soglia (giallo): 2 scatole o meno sempre, oppure sotto la somma dei target
export function isBelowThreshold(m: any): boolean {
  const qty = totalQty(m);
  if (qty <= 2) return true;
  const sum = targetSum(m);
  return sum > 0 && qty < sum;
}