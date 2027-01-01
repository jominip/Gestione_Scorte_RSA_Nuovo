import { supabase, ITEM_TYPES } from './supabase';

export interface FormulazioneProntuarioRsa {
  id: string;
  nomeCommerciale: string;
  dosaggio: string;
  tipo: string;
  packSize?: number;
  dicituraApp1?: string;
}

export interface SchedaProntuarioRsa {
  id: string;
  principioAttivo: string;
  alias: string[];
  minsan: string[];
  formulazioni?: FormulazioneProntuarioRsa[];
  note?: string;
  personalizzata?: boolean;
}

export type FonteProntuarioSync = 'cloud' | 'cache' | 'vuoto';

export interface SnapshotProntuarioSync {
  schede: SchedaProntuarioRsa[];
  updatedAt: string | null;
  syncedAt: string | null;
  fonte: FonteProntuarioSync;
  caricamentoInCorso: boolean;
}

export interface RisultatoRicercaProntuario {
  schedaId: string;
  principioAttivo: string;
  alias: string[];
  minsan: string[];
  formulazioni: FormulazioneProntuarioRsa[];
  matchCampo: 'principio_attivo' | 'alias' | 'formulazione';
  score: number;
}

export interface CriteriTrovaFormulazione {
  prontuarioKey?: string;
  principioAttivo?: string;
  nomeCommerciale?: string;
  dosaggio?: string;
  itemType?: string;
}

export interface RisultatoFormulazioneProntuario {
  schedaId: string;
  principioAttivo: string;
  formulazione: FormulazioneProntuarioRsa;
  itemTypeCanonico: string;
  packSize?: number;
  dicituraApp1?: string;
}

const TABELLA_MEMORIA = 'controllo_ordini_memoria';
const ID_RIGA_COMPLETO = 'prontuario_rsa_completo';
const STORAGE_KEY_CACHE = 'rsa_prontuario_unico_cache_v1';
const DEFAULT_MAX_AGE_MS = 5 * 60 * 1000;

const PAROLE_NON_COMBINATO_DOPO_E = new Set([
  'compresse',
  'compressa',
  'capsule',
  'capsula',
  'fiale',
  'fiala',
  'gocce',
  'bustine',
  'bustina',
  'crema',
  'pomata',
  'unguento',
  'gel',
  'sciroppo',
  'spray',
  'cerotti',
  'cerotto',
  'supposte',
  'supposta',
  'orale',
  'soluzione',
  'polvere',
  'collirio',
  'sospensione',
  'rilascio',
  'prolungato',
]);

const REGEX_DOSAGGIO_TRONCO =
  /\d+[.,](?:\s*(?:mg|mcg|µg|ug|g|gr|ml|ui|%)|$)/i;

const ITEM_TYPES_MAP = new Map<string, string>(
  ITEM_TYPES.map((t) => [t.toLowerCase(), t])
);

export const compattaChiaveProntuario = (s: string): string =>
  String(s || '')
    .toLowerCase()
    .replace(/[\s\-\.\/\(\)\+]+/g, '');

const creaSlugProntuario = (s: string): string =>
  String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

export const normalizzaAlias = (raw: string): string =>
  String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ');

export const normalizzaMinsan = (raw: string): string => {
  if (!raw) return '';
  const pulito = String(raw)
    .trim()
    .toLowerCase()
    .replace(/^aic\s*/i, '')
    .replace(/^a(?=\d)/i, '')
    .replace(/[\s\-\.]/g, '');
  if (!/^\d{7,9}$/.test(pulito)) return '';
  return pulito.padStart(9, '0');
};

export const dedupListaAlias = (lista: string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of lista) {
    const norm = normalizzaAlias(item);
    if (!norm || norm.length < 2) continue;
    const key = compattaChiaveProntuario(norm);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(norm);
  }
  return out;
};

export const dedupListaFormulazioni = (
  lista: unknown[] = []
): FormulazioneProntuarioRsa[] => {
  if (!Array.isArray(lista)) return [];
  const mappa = new Map<string, FormulazioneProntuarioRsa>();

  lista.forEach((raw, idx) => {
    if (!raw || typeof raw !== 'object') return;
    const item = raw as Record<string, unknown>;
    const nomeCommerciale = String(item.nomeCommerciale || '').trim();
    const dosaggio = String(item.dosaggio || '').trim();
    const tipo = String(item.tipo || '').trim();
    const dicituraApp1 =
      typeof item.dicituraApp1 === 'string' && item.dicituraApp1.trim()
        ? item.dicituraApp1.trim()
        : undefined;
    const packNum = Number(item.packSize);
    const packSize =
      Number.isFinite(packNum) && packNum > 0
        ? Math.round(packNum * 1000) / 1000
        : undefined;

    if (!nomeCommerciale && !dosaggio && !dicituraApp1) return;

    const chiaveBase = [
      compattaChiaveProntuario(nomeCommerciale),
      compattaChiaveProntuario(dosaggio),
      compattaChiaveProntuario(tipo),
    ].join('|');
    const idPulito =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim()
        : `form_${
            creaSlugProntuario(
              [nomeCommerciale, dosaggio, tipo].filter(Boolean).join('_')
            ) || idx + 1
          }`;
    const key = chiaveBase.replace(/\|/g, '') ? chiaveBase : idPulito;

    const prev = mappa.get(key);
    if (prev) {
      mappa.set(key, {
        ...prev,
        packSize: prev.packSize ?? packSize,
        dicituraApp1: prev.dicituraApp1 || dicituraApp1,
      });
    } else {
      mappa.set(key, {
        id: idPulito,
        nomeCommerciale,
        dosaggio,
        tipo,
        ...(packSize !== undefined ? { packSize } : {}),
        ...(dicituraApp1 ? { dicituraApp1 } : {}),
      });
    }
  });

  return Array.from(mappa.values());
};

export const testoSembraCombinato = (testoRaw: string): boolean => {
  const t = String(testoRaw || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return false;

  if (/[a-zàèéìòù]{3,}\s*(?:\+|\/|&)\s*[a-zàèéìòù]{3,}/i.test(t)) {
    return true;
  }

  const regexE = /\b([a-zàèéìòù]{3,})\s+e\s+([a-zàèéìòù]{3,})\b/gi;
  let match: RegExpExecArray | null;
  while ((match = regexE.exec(t)) !== null) {
    const prima = match[1].toLowerCase();
    const dopo = match[2].toLowerCase();
    if (prima === 'vitamina' || PAROLE_NON_COMBINATO_DOPO_E.has(dopo)) {
      continue;
    }
    return true;
  }

  return false;
};

const normalizzaItemTypeCanonico = (tipoRaw: string): string => {
  const pulito = String(tipoRaw || '').trim();
  if (!pulito) return '';
  return ITEM_TYPES_MAP.get(pulito.toLowerCase()) || pulito;
};

const normalizzaDosaggioConfronto = (s: string): string =>
  String(s || '')
    .toLowerCase()
    .replace(/(\d)\.(\d{3})(?!\d)/g, '$1$2')
    .replace(/,/g, '.')
    .replace(/u\.?\s*i\.?/g, 'ui')
    .replace(
      /(\d+(?:\.\d+)?)\s*(mg\/ml|mcg\/ml|ui\/ml|mg|mcg|µg|ug|ml|g|ui)\b/g,
      (_, n: string, u: string) => `${n}${u.replace(/µg|ug/g, 'mcg')}`
    )
    .replace(/\s*\+\s*/g, '+')
    .replace(/\s*\/\s*/g, '/')
    .replace(/\s+/g, ' ')
    .trim();

const rilevaCategoriaForma = (testo: string): string => {
  const t = String(testo || '').toLowerCase();
  if (!t) return '';
  if (/\bgtt\b|gocce|\bmg\/ml\b|\bmcg\/ml\b/.test(t)) return 'GOCCE';
  if (/\bcoll(?:\.|\b)|collir|oftalm/.test(t)) return 'COLLIRIO';
  if (/cerott|\bcer\b|transderm|\btts\b/.test(t)) return 'CEROTTI';
  if (/puff|spray|inalat|respimat|aerosol|\bneb\.?\b/.test(t)) return 'INALATORI';
  if (/crema|pomata|\bpom\.?\b|unguento|\bung\.?\b|\bgel\b/.test(t)) return 'CREME';
  if (/bust|sachet|polv/.test(t)) return 'BUSTINE';
  if (/insulina|penn[ae]|solostar|flexpen|kwikpen|\bsir\b|siring/.test(t)) return 'INIETTABILI';
  if (/\bf\b|fial[ae]|flac|fl\b|sciropp|\bsci\.?\b|\bsoluz|\bsol\.?\b|\bsosp/.test(t)) {
    return /sciropp|\bsci\.?\b|\bsoluz|\bsol\.?\b|\bsosp/.test(t)
      ? 'LIQUIDI'
      : 'FL_FIALE';
  }
  if (/suppost/.test(t)) return 'SUPPOSTE';
  if (/\bcp\b|\bcpr\b|\bcps\b|compres|capsul/.test(t)) return 'COMPRESSE';
  return '';
};

const formeCompatibili = (formaA: string, formaB: string): boolean => {
  if (!formaA || !formaB) return true;
  if (formaA === formaB) return true;
  if (
    (formaA === 'GOCCE' && formaB === 'LIQUIDI') ||
    (formaA === 'LIQUIDI' && formaB === 'GOCCE')
  ) {
    return true;
  }
  if (
    (formaA === 'FL_FIALE' && formaB === 'INIETTABILI') ||
    (formaA === 'INIETTABILI' && formaB === 'FL_FIALE')
  ) {
    return true;
  }
  if (
    (formaA === 'FL_FIALE' && formaB === 'LIQUIDI') ||
    (formaA === 'LIQUIDI' && formaB === 'FL_FIALE')
  ) {
    return true;
  }
  return false;
};

const escapeRx = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface TermineCompilatoProntuario {
  tLow: string;
  tComp: string;
  rx: RegExp | null;
}

const compilaTermineProntuario = (
  termRaw: string
): TermineCompilatoProntuario | null => {
  const tLow = normalizzaAlias(termRaw);
  if (!tLow || tLow.length < 3) return null;
  if (tLow.length <= 4) {
    return {
      tLow,
      tComp: '',
      rx: new RegExp(`(?:^|[^a-z0-9])${escapeRx(tLow)}(?:$|[^a-z0-9])`, 'i'),
    };
  }
  return {
    tLow,
    tComp: compattaChiaveProntuario(tLow),
    rx: null,
  };
};

const matchTermineCompilato = (
  term: TermineCompilatoProntuario | null,
  low: string,
  comp: string
): boolean => {
  if (!term) return false;
  if (term.rx) return term.rx.test(low);
  return (
    low.includes(term.tLow) ||
    (term.tComp.length > 0 && comp.includes(term.tComp))
  );
};

const estraiListaSchedeDaPayload = (payload: unknown): SchedaProntuarioRsa[] => {
  let parsed: unknown = payload;
  if (typeof parsed === 'string') {
    const trimmed = parsed.trim();
    if (!trimmed) return [];
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }

  let listaRaw: unknown = parsed;
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.schede)) listaRaw = obj.schede;
    else if (Array.isArray(obj.prontuario)) listaRaw = obj.prontuario;
    else if (Array.isArray(obj.prontuarioExtra)) listaRaw = obj.prontuarioExtra;
    else if (Array.isArray(obj.data)) listaRaw = obj.data;
    else return [];
  }

  if (!Array.isArray(listaRaw)) return [];

  const mappa = new Map<string, SchedaProntuarioRsa>();

  for (const item of listaRaw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const principioAttivo = String(r.principioAttivo || '').trim();
    if (!principioAttivo || principioAttivo.length < 2) continue;

    const chiave = compattaChiaveProntuario(principioAttivo);
    if (!chiave) continue;

    const alias = Array.isArray(r.alias)
      ? dedupListaAlias(r.alias.map((a) => String(a || '')))
      : [];
    const minsan = Array.isArray(r.minsan)
      ? Array.from(
          new Set(r.minsan.map((m) => normalizzaMinsan(String(m || ''))).filter(Boolean))
        )
      : [];
    const formulazioni = Array.isArray(r.formulazioni)
      ? dedupListaFormulazioni(r.formulazioni)
      : [];
    const note =
      typeof r.note === 'string' && r.note.trim() ? r.note.trim() : undefined;
    const id =
      typeof r.id === 'string' && r.id.trim()
        ? r.id.trim()
        : `custom_${creaSlugProntuario(principioAttivo)}`;

    const prev = mappa.get(chiave);
    if (prev) {
      const formUnite = dedupListaFormulazioni([
        ...(prev.formulazioni || []),
        ...formulazioni,
      ]);
      mappa.set(chiave, {
        ...prev,
        alias: dedupListaAlias([...prev.alias, ...alias]),
        minsan: Array.from(new Set([...prev.minsan, ...minsan])),
        ...(formUnite.length > 0 ? { formulazioni: formUnite } : {}),
        ...(note ? { note } : {}),
      });
    } else {
      mappa.set(chiave, {
        id,
        principioAttivo,
        alias,
        minsan,
        ...(formulazioni.length > 0 ? { formulazioni } : {}),
        ...(note ? { note } : {}),
        ...(typeof r.personalizzata === 'boolean'
          ? { personalizzata: r.personalizzata }
          : {}),
      });
    }
  }

  return Array.from(mappa.values()).sort((a, b) =>
    a.principioAttivo.localeCompare(b.principioAttivo, 'it')
  );
};

// --- Stato in memoria, cache offline PWA e pub/sub ---

interface CachePersistitaProntuario {
  schede: SchedaProntuarioRsa[];
  updatedAt: string | null;
  syncedAt: string | null;
}

let statoSchede: SchedaProntuarioRsa[] = [];
let statoUpdatedAt: string | null = null;
let statoSyncedAt: string | null = null;
let statoFonte: FonteProntuarioSync = 'vuoto';
let caricamentoInCorso = false;
let cacheInizializzata = false;
let cacheVersion = 0;
let inFlightSync: Promise<SnapshotProntuarioSync> | null = null;

const listeners = new Set<() => void>();
const sinonimiMemo = new WeakMap<
  string[][],
  { version: number; gruppi: string[][] }
>();

const notificaListeners = (): void => {
  listeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // Non blocca gli altri subscriber
    }
  });
};

const leggiCacheLocale = (): CachePersistitaProntuario | null => {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_CACHE);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const schede = estraiListaSchedeDaPayload(parsed.schede);
    if (schede.length === 0) return null;
    return {
      schede,
      updatedAt:
        typeof parsed.updatedAt === 'string' && parsed.updatedAt
          ? parsed.updatedAt
          : null,
      syncedAt:
        typeof parsed.syncedAt === 'string' && parsed.syncedAt
          ? parsed.syncedAt
          : null,
    };
  } catch {
    return null;
  }
};

const salvaCacheLocale = (dati: CachePersistitaProntuario): void => {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY_CACHE, JSON.stringify(dati));
  } catch {
    // Ignora quota/storage errors in contesti ristretti
  }
};

const assicuraInizializzazioneCache = (): void => {
  if (cacheInizializzata) return;
  cacheInizializzata = true;
  const cached = leggiCacheLocale();
  if (cached) {
    statoSchede = cached.schede;
    statoUpdatedAt = cached.updatedAt;
    statoSyncedAt = cached.syncedAt;
    statoFonte = 'cache';
    cacheVersion += 1;
  }
};

export const getProntuarioSnapshot = (): SnapshotProntuarioSync => {
  assicuraInizializzazioneCache();
  return {
    schede: statoSchede,
    updatedAt: statoUpdatedAt,
    syncedAt: statoSyncedAt,
    fonte: statoFonte,
    caricamentoInCorso,
  };
};

export const subscribeProntuario = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};

export const syncProntuarioDaCloud = async (opzioni?: {
  force?: boolean;
  maxAgeMs?: number;
}): Promise<SnapshotProntuarioSync> => {
  assicuraInizializzazioneCache();

  const force = Boolean(opzioni?.force);
  const maxAgeMs =
    typeof opzioni?.maxAgeMs === 'number' && opzioni.maxAgeMs >= 0
      ? opzioni.maxAgeMs
      : DEFAULT_MAX_AGE_MS;

  if (!force && statoSchede.length > 0 && statoSyncedAt) {
    const eta = Date.now() - new Date(statoSyncedAt).getTime();
    if (Number.isFinite(eta) && eta >= 0 && eta < maxAgeMs) {
      return getProntuarioSnapshot();
    }
  }

  if (inFlightSync) {
    return inFlightSync;
  }

  caricamentoInCorso = true;
  notificaListeners();

  inFlightSync = (async () => {
    try {
      const { data, error } = await supabase
        .from(TABELLA_MEMORIA)
        .select('id, payload, updated_at')
        .eq('id', ID_RIGA_COMPLETO)
        .maybeSingle();

      if (error || !data) {
        return getProntuarioSnapshot();
      }

      const updatedAtDb =
        typeof data.updated_at === 'string' && data.updated_at
          ? data.updated_at
          : null;
      const nowIso = new Date().toISOString();

      if (
        !force &&
        statoSchede.length > 0 &&
        updatedAtDb &&
        statoUpdatedAt === updatedAtDb
      ) {
        statoSyncedAt = nowIso;
        statoFonte = 'cloud';
        salvaCacheLocale({
          schede: statoSchede,
          updatedAt: statoUpdatedAt,
          syncedAt: statoSyncedAt,
        });
        return getProntuarioSnapshot();
      }

      const schedeNuove = estraiListaSchedeDaPayload(data.payload);
      if (schedeNuove.length === 0) {
        return getProntuarioSnapshot();
      }

      statoSchede = schedeNuove;
      statoUpdatedAt = updatedAtDb;
      statoSyncedAt = nowIso;
      statoFonte = 'cloud';
      cacheVersion += 1;

      salvaCacheLocale({
        schede: statoSchede,
        updatedAt: statoUpdatedAt,
        syncedAt: statoSyncedAt,
      });

      return getProntuarioSnapshot();
    } catch {
      return getProntuarioSnapshot();
    } finally {
      caricamentoInCorso = false;
      inFlightSync = null;
      notificaListeners();
    }
  })();

  return inFlightSync;
};

interface SchedaMetaProntuario {
  scheda: SchedaProntuarioRsa;
  isCombinata: boolean;
  partiCombinate: TermineCompilatoProntuario[];
  princTerm: TermineCompilatoProntuario | null;
  aliasCompSet: Set<string>;
  aliasTerms: TermineCompilatoProntuario[];
}

const FORMULAZIONE_CACHE_MAX = 2000;
let indiceVersion = -1;
let schedaByIdMap = new Map<string, SchedaProntuarioRsa>();
let schedaByPaBaseCompMap = new Map<string, SchedaProntuarioRsa>();
let schedeMetaList: SchedaMetaProntuario[] = [];
const formulazioneCache = new Map<
  string,
  RisultatoFormulazioneProntuario | null
>();

const assicuraIndiciProntuario = (): void => {
  assicuraInizializzazioneCache();
  if (indiceVersion === cacheVersion) return;

  const byId = new Map<string, SchedaProntuarioRsa>();
  const byPaBase = new Map<string, SchedaProntuarioRsa>();
  const metaList: SchedaMetaProntuario[] = [];

  for (const scheda of statoSchede) {
    if (!byId.has(scheda.id)) {
      byId.set(scheda.id, scheda);
    }

    const princBase = scheda.principioAttivo.replace(/\([^)]*\)/g, '').trim();
    const princBaseComp = compattaChiaveProntuario(princBase);
    if (princBaseComp && !byPaBase.has(princBaseComp)) {
      byPaBase.set(princBaseComp, scheda);
    }

    const isCombinata = scheda.principioAttivo.includes('+');
    const partiCombinate = isCombinata
      ? princBase
          .split('+')
          .map((p) => compilaTermineProntuario(p))
          .filter((t): t is TermineCompilatoProntuario => t !== null)
      : [];
    const princTerm = isCombinata ? null : compilaTermineProntuario(princBase);

    const aliasCompSet = new Set<string>();
    const aliasTerms: TermineCompilatoProntuario[] = [];
    for (const a of scheda.alias) {
      const aComp = compattaChiaveProntuario(a);
      if (aComp) aliasCompSet.add(aComp);
      const t = compilaTermineProntuario(a);
      if (t) aliasTerms.push(t);
    }

    metaList.push({
      scheda,
      isCombinata,
      partiCombinate,
      princTerm,
      aliasCompSet,
      aliasTerms,
    });
  }

  schedaByIdMap = byId;
  schedaByPaBaseCompMap = byPaBase;
  schedeMetaList = metaList;
  formulazioneCache.clear();
  indiceVersion = cacheVersion;
};

export const getSchedaProntuarioById = (
  schedaId?: string | null
): SchedaProntuarioRsa | null => {
  assicuraIndiciProntuario();
  const id = String(schedaId || '').trim();
  if (!id || statoSchede.length === 0) return null;
  return schedaByIdMap.get(id) || null;
};

// --- Ricerca per autocompletamento UI (min. 3 caratteri) ---

export const cercaVociProntuario = (
  query: string,
  limite = 20
): RisultatoRicercaProntuario[] => {
  assicuraInizializzazioneCache();
  const qNorm = normalizzaAlias(query);
  if (qNorm.length < 3 || statoSchede.length === 0) return [];

  const qComp = compattaChiaveProntuario(qNorm);
  const querySembraCombinata = testoSembraCombinato(qNorm);
  const risultati: RisultatoRicercaProntuario[] = [];

  for (const scheda of statoSchede) {
    const isCombinata = scheda.principioAttivo.includes('+');
    if (querySembraCombinata && !isCombinata) {
      continue;
    }

    const pNorm = normalizzaAlias(scheda.principioAttivo);
    const pComp = compattaChiaveProntuario(pNorm);
    let score = 0;
    let matchCampo: 'principio_attivo' | 'alias' | 'formulazione' =
      'principio_attivo';

    if (pComp === qComp) {
      score = 200;
    } else if (pNorm.startsWith(qNorm) || pComp.startsWith(qComp)) {
      score = 150;
    } else if (pNorm.includes(qNorm) || pComp.includes(qComp)) {
      score = 100;
    }

    for (const alias of scheda.alias) {
      const aNorm = normalizzaAlias(alias);
      const aComp = compattaChiaveProntuario(aNorm);
      let sAlias = 0;
      if (aComp === qComp) sAlias = 185;
      else if (aNorm.startsWith(qNorm) || aComp.startsWith(qComp)) sAlias = 140;
      else if (aNorm.includes(qNorm) || aComp.includes(qComp)) sAlias = 90;
      if (sAlias > score) {
        score = sAlias;
        matchCampo = 'alias';
      }
    }

    const formulazioni = scheda.formulazioni || [];
    for (const form of formulazioni) {
      const testiForm = [form.nomeCommerciale, form.dicituraApp1 || ''].filter(
        Boolean
      );
      for (const tf of testiForm) {
        const fNorm = normalizzaAlias(tf);
        const fComp = compattaChiaveProntuario(fNorm);
        let sForm = 0;
        if (fComp === qComp) sForm = 175;
        else if (fNorm.startsWith(qNorm) || fComp.startsWith(qComp)) sForm = 130;
        else if (fNorm.includes(qNorm) || fComp.includes(qComp)) sForm = 85;
        if (sForm > score) {
          score = sForm;
          matchCampo = 'formulazione';
        }
      }
    }

    if (score > 0) {
      risultati.push({
        schedaId: scheda.id,
        principioAttivo: scheda.principioAttivo,
        alias: scheda.alias,
        minsan: scheda.minsan,
        formulazioni,
        matchCampo,
        score,
      });
    }
  }

  risultati.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.principioAttivo.localeCompare(b.principioAttivo, 'it');
  });

  return risultati.slice(0, Math.max(1, limite));
};

// --- Gruppi sinonimi unificati con isolamento rigoroso combinati vs monocomponenti ---

export const getGruppiSinonimiUnificati = (
  fallbackStatico: string[][] = []
): string[][] => {
  assicuraInizializzazioneCache();
  if (statoSchede.length === 0) {
    return fallbackStatico;
  }

  const cached = sinonimiMemo.get(fallbackStatico);
  if (cached && cached.version === cacheVersion) {
    return cached.gruppi;
  }

  const terminiCombinati = new Set<string>();
  for (const scheda of statoSchede) {
    if (!scheda.principioAttivo.includes('+')) continue;
    const pKey = compattaChiaveProntuario(scheda.principioAttivo);
    if (pKey) terminiCombinati.add(pKey);
    for (const a of scheda.alias) {
      const aKey = compattaChiaveProntuario(a);
      if (aKey) terminiCombinati.add(aKey);
    }
    for (const f of scheda.formulazioni || []) {
      const fKey = compattaChiaveProntuario(f.nomeCommerciale);
      if (fKey) terminiCombinati.add(fKey);
    }
  }

  const gruppiOut: string[][] = [];
  const gruppoPerChiaveMono = new Map<string, string[]>();
  const indiceTermineMono = new Map<string, string[]>();

  for (const scheda of statoSchede) {
    const isCombinata = scheda.principioAttivo.includes('+');
    const terminiRaw: string[] = [
      scheda.principioAttivo,
      ...scheda.alias,
      ...(scheda.formulazioni || []).map((f) => f.nomeCommerciale),
    ];

    const gruppo = dedupListaAlias(terminiRaw).filter((t) => {
      if (isCombinata) return true;
      const tKey = compattaChiaveProntuario(t);
      return !terminiCombinati.has(tKey) && !testoSembraCombinato(t);
    });

    if (gruppo.length === 0) continue;

    if (isCombinata) {
      gruppiOut.push(gruppo);
    } else {
      const keyMono = compattaChiaveProntuario(
        scheda.principioAttivo.replace(/\([^)]*\)/g, '').trim()
      );
      gruppoPerChiaveMono.set(keyMono, gruppo);
      gruppiOut.push(gruppo);
      for (const term of gruppo) {
        const tKey = compattaChiaveProntuario(term);
        if (tKey && !indiceTermineMono.has(tKey)) {
          indiceTermineMono.set(tKey, gruppo);
        }
      }
    }
  }

  if (Array.isArray(fallbackStatico)) {
    for (const gruppoFb of fallbackStatico) {
      if (!Array.isArray(gruppoFb) || gruppoFb.length === 0) continue;

      const gruppoPulito = dedupListaAlias(gruppoFb).filter((t) => {
        const tKey = compattaChiaveProntuario(t);
        return !terminiCombinati.has(tKey) && !testoSembraCombinato(t);
      });
      if (gruppoPulito.length === 0) continue;

      let targetMono: string[] | undefined;
      for (const t of gruppoPulito) {
        const tKey = compattaChiaveProntuario(t);
        targetMono =
          gruppoPerChiaveMono.get(tKey) || indiceTermineMono.get(tKey);
        if (targetMono) break;
      }

      if (targetMono) {
        const presenti = new Set(
          targetMono.map((x) => compattaChiaveProntuario(x))
        );
        for (const t of gruppoPulito) {
          const tKey = compattaChiaveProntuario(t);
          if (!tKey || presenti.has(tKey)) continue;
          presenti.add(tKey);
          targetMono.push(t);
          if (!indiceTermineMono.has(tKey)) {
            indiceTermineMono.set(tKey, targetMono);
          }
        }
      } else {
        gruppiOut.push(gruppoPulito);
      }
    }
  }

  sinonimiMemo.set(fallbackStatico, { version: cacheVersion, gruppi: gruppiOut });
  return gruppiOut;
};

// --- Match stretto formulazione (dosaggio rigido + forma rigida + protezione combinati) ---

const trovaMiglioreScheda = (
  criteri: CriteriTrovaFormulazione
): SchedaProntuarioRsa | null => {
  assicuraIndiciProntuario();

  if (criteri.prontuarioKey) {
    const diretta = getSchedaProntuarioById(criteri.prontuarioKey);
    if (diretta) return diretta;
  }

  const pa = String(criteri.principioAttivo || '').trim();
  const nc = String(criteri.nomeCommerciale || '').trim();
  const testoUnito = `${pa} ${nc}`.trim();
  if (!testoUnito) return null;

  const paComp = compattaChiaveProntuario(pa.replace(/\([^)]*\)/g, '').trim());
  if (paComp.length >= 3) {
    const esatta = schedaByPaBaseCompMap.get(paComp);
    if (esatta) return esatta;
  }

  const low = testoUnito.toLowerCase();
  const comp = compattaChiaveProntuario(low);
  const ncComp = compattaChiaveProntuario(nc);
  const sembraCombinato =
    pa.includes('+') ||
    /[a-zàèéìòù]{3,}\s*\/\s*[a-zàèéìòù]{2,}/i.test(pa) ||
    testoSembraCombinato(pa) ||
    testoSembraCombinato(nc);

  let migliore: SchedaProntuarioRsa | null = null;
  let migliorScore = 0;

  for (const meta of schedeMetaList) {
    if (sembraCombinato && !meta.isCombinata) {
      continue;
    }

    let score = 0;

    if (meta.isCombinata) {
      if (
        meta.partiCombinate.length >= 2 &&
        meta.partiCombinate.every((p) => matchTermineCompilato(p, low, comp))
      ) {
        score += 140;
      }
    } else if (matchTermineCompilato(meta.princTerm, low, comp)) {
      score += 90;
    }

    const matchAliasEsatto =
      ncComp.length >= 3 && meta.aliasCompSet.has(ncComp);
    const matchAlias =
      matchAliasEsatto ||
      meta.aliasTerms.some((t) => matchTermineCompilato(t, low, comp));
    if (matchAlias) {
      score += matchAliasEsatto ? 155 : 40;
    }

    if (score > migliorScore) {
      migliorScore = score;
      migliore = meta.scheda;
    }
  }

  return migliorScore > 0 ? migliore : null;
};

export const trovaFormulazioneProntuario = (
  criteri: CriteriTrovaFormulazione
): RisultatoFormulazioneProntuario | null => {
  assicuraIndiciProntuario();
  if (statoSchede.length === 0) return null;

  const dosRaw = String(criteri.dosaggio || '').trim();
  if (!dosRaw || dosRaw === '—' || REGEX_DOSAGGIO_TRONCO.test(dosRaw)) {
    return null;
  }
  const dosNorm = normalizzaDosaggioConfronto(dosRaw);
  if (!dosNorm) return null;

  const cacheKey = [
    String(criteri.prontuarioKey || '').trim(),
    String(criteri.principioAttivo || '').trim(),
    String(criteri.nomeCommerciale || '').trim(),
    dosNorm,
    String(criteri.itemType || '').trim(),
  ].join('\u0001');

  if (formulazioneCache.has(cacheKey)) {
    return formulazioneCache.get(cacheKey) ?? null;
  }

  const calcola = (): RisultatoFormulazioneProntuario | null => {
    const scheda = trovaMiglioreScheda(criteri);
    if (
      !scheda ||
      !Array.isArray(scheda.formulazioni) ||
      scheda.formulazioni.length === 0
    ) {
      return null;
    }

    const formaRichiesta = rilevaCategoriaForma(criteri.itemType || '');
    const ncComp = compattaChiaveProntuario(criteri.nomeCommerciale || '');

    const compatibili = scheda.formulazioni.filter((f) => {
      const fDosRaw = String(f.dosaggio || '').trim();
      if (!fDosRaw || REGEX_DOSAGGIO_TRONCO.test(fDosRaw)) return false;
      if (normalizzaDosaggioConfronto(fDosRaw) !== dosNorm) return false;

      const formaForm = rilevaCategoriaForma(f.tipo || '');
      if (!formeCompatibili(formaRichiesta, formaForm)) return false;
      return true;
    });

    if (compatibili.length === 0) return null;

    let scelta: FormulazioneProntuarioRsa | null = null;
    if (ncComp.length >= 3) {
      scelta =
        compatibili.find(
          (f) => compattaChiaveProntuario(f.nomeCommerciale) === ncComp
        ) || null;
    }

    if (!scelta) {
      if (compatibili.length === 1) {
        scelta = compatibili[0];
      } else {
        const packSizesDistinti = new Set(
          compatibili.map((f) => f.packSize ?? 'none')
        );
        if (packSizesDistinti.size === 1) {
          scelta = compatibili[0];
        } else {
          return null;
        }
      }
    }

    return {
      schedaId: scheda.id,
      principioAttivo: scheda.principioAttivo,
      formulazione: scelta,
      itemTypeCanonico: normalizzaItemTypeCanonico(scelta.tipo),
      ...(scelta.packSize !== undefined ? { packSize: scelta.packSize } : {}),
      ...(scelta.dicituraApp1 ? { dicituraApp1: scelta.dicituraApp1 } : {}),
    };
  };

  const risultato = calcola();
  if (formulazioneCache.size >= FORMULAZIONE_CACHE_MAX) {
    formulazioneCache.clear();
  }
  formulazioneCache.set(cacheKey, risultato);
  return risultato;
};