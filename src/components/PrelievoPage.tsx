import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase, USE_APPWRITE, type Medication } from '@/lib/supabase';
import { normalizzaPianoCanonico, scaricaLottiFEFO } from '@/lib/lottiService';

const PIANI = ['PT', '1', '2', '3', 'MC', 'PL'];
const QTY_PER_PIANO: Record<string, string> = {
  PT: 'qty_pt',
  '1': 'qty_1',
  '2': 'qty_2',
  '3': 'qty_3',
  MC: 'qty_mc',
  PL: 'qty_pl',
};
const NAME_KEY = 'prelievo_collega';

type Riga = {
  key: number;
  query: string;
  medId: string | null;
  scatole: string;
  piano: string;
  errore: string | null;
};

type Messaggio = { tipo: 'ok' | 'errore'; testo: string };

const nuovaRiga = (key: number): Riga => ({
  key,
  query: '',
  medId: null,
  scatole: '',
  piano: '',
  errore: null,
});

const normalizza = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const etichetta = (m: Medication) => {
  const dos = m.dosage && m.dosage !== '—' ? ' ' + m.dosage : '';
  return m.active_ingredient + dos;
};

const commerciale = (m: Medication) =>
  m.commercial_name && m.commercial_name !== '—' ? m.commercial_name : '';

const valoreDosaggio = (d: string | null | undefined): number => {
  if (!d || d === '—') return -1;
  const t = d.toLowerCase().replace(',', '.');
  const match = t.match(/(\d+(?:\.\d+)?)\s*(mcg|µg|ug|mg|g|ml|ui)?/);
  if (!match) return Number.MAX_SAFE_INTEGER;
  let n = parseFloat(match[1]);
  const u = match[2];
  if (u === 'g') n *= 1000;
  else if (u === 'mcg' || u === 'µg' || u === 'ug') n /= 1000;
  return n;
};

const inputClass =
  'w-full rounded-lg border border-slate-300 bg-white px-3 py-3 text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-500';

export default function PrelievoPage() {
  const [meds, setMeds] = useState<Medication[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [nome, setNome] = useState(() => {
    try {
      return localStorage.getItem(NAME_KEY) || '';
    } catch {
      return '';
    }
  });
  const [righe, setRighe] = useState<Riga[]>([nuovaRiga(1)]);
  const [nextKey, setNextKey] = useState(2);
  const [saving, setSaving] = useState(false);
  const [messaggio, setMessaggio] = useState<Messaggio | null>(null);
  const [apertaKey, setApertaKey] = useState<number | null>(null);

  const [segnAperta, setSegnAperta] = useState(false);
  const [segnFarmaco, setSegnFarmaco] = useState('');
  const [segnPiano, setSegnPiano] = useState('');
  const [segnScatole, setSegnScatole] = useState('');
  const [segnErrore, setSegnErrore] = useState('');
  const [segnSending, setSegnSending] = useState(false);
  const [segnMsgErr, setSegnMsgErr] = useState<string | null>(null);

  const carica = useCallback(async () => {
    const { data, error } = await supabase
      .from('medications')
      .select('*')
      .order('active_ingredient', { ascending: true });
    if (error) {
      setLoadError('Errore nel caricamento dei farmaci: ' + error.message);
      return;
    }
    setLoadError(null);
    setMeds(((data as Medication[]) ?? []).filter((m) => !m.hidden));
  }, []);

  useEffect(() => {
    (async () => {
      setLoading(true);
      await carica();
      setLoading(false);
    })();
    }, [carica]);

  useEffect(() => {
    if (loading) return;
    const id = nome.trim() ? 'farmaco-1' : 'prelievo-nome';
    setTimeout(() => document.getElementById(id)?.focus(), 100);
    // solo quando finisce il caricamento
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  const medById = useMemo(() => {
    const map = new Map<string, Medication>();
    meds.forEach((m) => map.set(m.id, m));
    return map;
  }, [meds]);

    const suggerimenti = (query: string): Medication[] => {
    const q = normalizza(query).trim();
    if (q.length < 2) return [];
    const parole = q.split(/\s+/).filter(Boolean);
    return meds
      .filter((m) => {
        const testo = normalizza(
          `${m.active_ingredient} ${m.dosage || ''} ${m.commercial_name || ''}`
        );
        return parole.every((p) => testo.includes(p));
      })
            .sort((a, b) => {
        const chiave = (s: string | null | undefined) =>
          normalizza(s || '').replace(/\s+/g, ' ').trim();
        const nome = chiave(a.active_ingredient).localeCompare(chiave(b.active_ingredient), 'it');
        if (nome !== 0) return nome;
        const tipo = chiave(a.item_type).localeCompare(chiave(b.item_type), 'it');
        if (tipo !== 0) return tipo;
        const dose = valoreDosaggio(a.dosage) - valoreDosaggio(b.dosage);
        if (dose !== 0) return dose;
        return chiave(a.commercial_name).localeCompare(chiave(b.commercial_name), 'it');
      })
      .slice(0, 12);
  };

  const aggiorna = (key: number, patch: Partial<Riga>) => {
    setRighe((prev) =>
      prev.map((r) => (r.key === key ? { ...r, ...patch, errore: null } : r))
    );
  };

    const aggiungiRiga = () => {
    const chiaveNuova = nextKey;
    setRighe((prev) => [...prev, nuovaRiga(chiaveNuova)]);
    setNextKey((k) => k + 1);
    setTimeout(() => document.getElementById(`farmaco-${chiaveNuova}`)?.focus(), 50);
  };

  const togliRiga = (key: number) => {
    setRighe((prev) => (prev.length > 1 ? prev.filter((r) => r.key !== key) : prev));
  };

  const apriSegnalazione = () => {
    const prima = righe[0];
    setSegnFarmaco(prima?.query?.trim() || '');
    setSegnPiano(prima?.piano || '');
    setSegnScatole(prima?.scatole || '');
    setSegnErrore('');
    setSegnMsgErr(null);
    setMessaggio(null);
    setSegnAperta(true);
  };

  const inviaSegnalazione = async () => {
    setSegnMsgErr(null);
    const nomePulito = nome.trim();
    if (!nomePulito) {
      setSegnMsgErr('Scrivi il tuo nome.');
      return;
    }
    if (!segnErrore.trim()) {
      setSegnMsgErr('Scrivi cosa è successo.');
      return;
    }

    try {
      localStorage.setItem(NAME_KEY, nomePulito);
    } catch {
      // niente: il nome non verrà ricordato
    }

    setSegnSending(true);
    const { data, error } = await supabase.rpc('invia_segnalazione_prelievo', {
      p_collega: nomePulito,
      p_farmaco: segnFarmaco.trim(),
      p_piano: segnPiano,
      p_scatole: segnScatole.trim(),
      p_errore: segnErrore.trim(),
    });
    setSegnSending(false);

    if (error || !data) {
      setSegnMsgErr('Errore invio segnalazione: ' + (error?.message || 'riprova'));
      return;
    }

    setSegnAperta(false);
    setSegnFarmaco('');
    setSegnPiano('');
    setSegnScatole('');
    setSegnErrore('');
    setMessaggio({
      tipo: 'ok',
      testo: 'Segnalazione inviata. Verrà controllata dall\'infermiere.',
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const salva = async () => {
    setMessaggio(null);
    const nomePulito = nome.trim();
    if (!nomePulito) {
      setMessaggio({ tipo: 'errore', testo: 'Scrivi il tuo nome in alto.' });
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    let tuttoOk = true;
    const controllate = righe.map((r) => {
      let errore: string | null = null;
      if (!r.medId) errore = 'Scegli il farmaco dall\'elenco.';
      else if (!/^\d+$/.test(r.scatole.trim()) || parseInt(r.scatole, 10) < 1)
        errore = 'Scrivi quante scatole (almeno 1).';
      else if (!r.piano) errore = 'Scegli il piano.';
      if (errore) tuttoOk = false;
      return { ...r, errore };
    });

    if (!tuttoOk) {
      setRighe(controllate);
      setMessaggio({ tipo: 'errore', testo: 'Controlla le righe in rosso.' });
      return;
    }

    try {
      localStorage.setItem(NAME_KEY, nomePulito);
    } catch {
      // niente: il nome non verrà ricordato
    }

    setSaving(true);
    const nonSalvate: Riga[] = [];
    const deltaPerChiave = new Map<string, number>();
    let salvate = 0;

    for (const r of righe) {
      const m = r.medId ? medById.get(r.medId) : undefined;
      const scatoleNum = parseInt(r.scatole, 10);
      const { error } = await supabase.rpc('prelievo_scatole', {
        p_collega: nomePulito,
        p_medication_id: r.medId,
        p_farmaco: m ? etichetta(m) : r.query,
        p_piano: r.piano,
        p_scatole: scatoleNum,
      });
      if (error) {
        nonSalvate.push({ ...r, errore: error.message });
      } else {
        salvate++;
        if (!USE_APPWRITE && r.medId) {
          const pianoCanonico = normalizzaPianoCanonico(r.piano);
          const col = QTY_PER_PIANO[r.piano];
          const keyGiacenza = `${r.medId}|${r.piano}`;
          const scalateFinora = deltaPerChiave.get(keyGiacenza) || 0;
          const giacenzaBase = m && col ? Number((m as any)[col]) || 0 : 0;
          const giacenzaPrima = Math.max(0, giacenzaBase - scalateFinora);
          deltaPerChiave.set(keyGiacenza, scalateFinora + scatoleNum);

          if (pianoCanonico && scatoleNum > 0) {
            try {
              await scaricaLottiFEFO({
                medicationId: r.medId,
                piano: pianoCanonico,
                quantitaDaScalare: scatoleNum,
                giacenzaPrima,
              });
            } catch (lottiErr) {
              console.warn('[lotti] Scarico non bloccante prelievo_scatole fallito:', lottiErr);
            }
          }
        }
      }
    }

    await carica();
    setSaving(false);

    if (nonSalvate.length === 0) {
            const chiaveNuova = nextKey;
      setRighe([nuovaRiga(chiaveNuova)]);
      setNextKey((k) => k + 1);
      setTimeout(() => document.getElementById(`farmaco-${chiaveNuova}`)?.focus(), 100);
      setMessaggio({
        tipo: 'ok',
        testo: `Prelievo salvato (${salvate} ${salvate === 1 ? 'riga' : 'righe'}).`,
      });
    } else {
      setRighe(nonSalvate);
      setMessaggio({
        tipo: 'errore',
        testo:
          salvate > 0
            ? `${salvate} righe salvate. Le righe in rosso NON sono state salvate.`
            : 'Nessuna riga salvata. Controlla le righe in rosso.',
      });
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto max-w-lg px-4 py-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Prelievo scatole</h1>
            <p className="mt-1 text-sm text-slate-500">
              Scrivi il farmaco, le scatole e il piano da cui le hai prese.
            </p>
          </div>
          {!segnAperta && (
            <button
              type="button"
              onClick={apriSegnalazione}
              className="shrink-0 rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900 active:bg-amber-100"
            >
              Segnala errore
            </button>
          )}
        </div>

        {segnAperta && (
          <div className="mt-4 space-y-3 rounded-xl border-2 border-amber-300 bg-amber-50/70 p-4 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-amber-950">Segnala un errore</h2>
              <button
                type="button"
                onClick={() => setSegnAperta(false)}
                className="text-xs font-semibold text-slate-600 underline"
              >
                Chiudi
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[
                'Ho scaricato scatole sbagliate',
                'Ho scelto il piano sbagliato',
                'Manca un farmaco in elenco',
              ].map((frase) => (
                <button
                  key={frase}
                  type="button"
                  onClick={() => setSegnErrore(frase)}
                  className="rounded-full border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 active:bg-amber-100"
                >
                  {frase}
                </button>
              ))}
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Il tuo nome *
              </label>
              <input
                type="text"
                value={nome}
                onChange={(e) => setNome(e.target.value)}
                placeholder="Nome e cognome"
                className={inputClass}
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Farmaco (se riguarda un farmaco)
              </label>
              <input
                type="text"
                value={segnFarmaco}
                onChange={(e) => setSegnFarmaco(e.target.value)}
                placeholder="Es. Tachipirina 1000"
                className={inputClass}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Piano
                </label>
                <select
                  value={segnPiano}
                  onChange={(e) => setSegnPiano(e.target.value)}
                  className={inputClass}
                >
                  <option value="">Scegli</option>
                  {PIANI.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Scatole
                </label>
                <input
                  type="text"
                  value={segnScatole}
                  onChange={(e) => setSegnScatole(e.target.value)}
                  placeholder="Es. 2 invece di 1"
                  className={inputClass}
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Cosa è successo? *
              </label>
              <textarea
                rows={2}
                value={segnErrore}
                onChange={(e) => setSegnErrore(e.target.value)}
                placeholder="Spiega breve (non scrivere nomi di ospiti)"
                className={inputClass}
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Non scrivere mai nomi di ospiti.
              </p>
            </div>

            {segnMsgErr && (
              <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {segnMsgErr}
              </p>
            )}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setSegnAperta(false)}
                disabled={segnSending}
                className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-medium text-slate-700"
              >
                Annulla
              </button>
              <button
                type="button"
                onClick={inviaSegnalazione}
                disabled={segnSending}
                className="flex-1 rounded-lg bg-amber-600 px-3 py-2.5 text-sm font-bold text-white active:bg-amber-700 disabled:opacity-50"
              >
                {segnSending ? 'Invio...' : 'Invia segnalazione'}
              </button>
            </div>
          </div>
        )}

        {messaggio && (
          <div
            className={`mt-4 rounded-xl border p-3 text-sm ${
              messaggio.tipo === 'ok'
                ? 'border-green-200 bg-green-50 text-green-800'
                : 'border-red-200 bg-red-50 text-red-700'
            }`}
          >
            {messaggio.testo}
          </div>
        )}

        {loadError && (
          <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {loadError}
          </div>
        )}

        <div className="mt-4">
          <label className="mb-1 block text-sm font-medium text-slate-700">Il tuo nome</label>
          <input
            type="text"
                        id="prelievo-nome"
            value={nome}
            onChange={(e) => setNome(e.target.value)}
            placeholder="Nome e cognome"
            autoComplete="name"
            className={inputClass}
          />
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-16">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-teal-600 border-t-transparent" />
          </div>
        ) : (
          <>
            <div className="mt-5 space-y-4">
              {righe.map((r, i) => {
                const lista = suggerimenti(r.query);
                const med = r.medId ? medById.get(r.medId) : undefined;
                const disponibili =
                  med && r.piano ? ((med as any)[QTY_PER_PIANO[r.piano]] ?? 0) : null;
                const mostraLista = apertaKey === r.key && !r.medId && r.query.trim().length >= 2;

                return (
                  <div
                    key={r.key}
                    className={`rounded-xl border bg-white p-3 shadow-sm ${
                      r.errore ? 'border-red-300' : 'border-slate-200'
                    }`}
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-sm font-semibold text-slate-700">Riga {i + 1}</span>
                      {righe.length > 1 && (
                        <button
                          type="button"
                          onClick={() => togliRiga(r.key)}
                          className="text-sm text-slate-500 underline"
                        >
                          Togli riga
                        </button>
                      )}
                    </div>

                    <div className="relative">
                      <label className="mb-1 block text-sm font-medium text-slate-700">
                        Farmaco
                      </label>
                      <input
                        type="text"
                                                id={`farmaco-${r.key}`}
                        value={r.query}
                                                onChange={(e) => {
                          aggiorna(r.key, { query: e.target.value, medId: null });
                          setApertaKey(r.key);
                        }}
                        onFocus={() => setApertaKey(r.key)}
                        placeholder="Scrivi il nome del farmaco"
                        autoComplete="off"
                        autoCorrect="off"
                        className={inputClass}
                      />
                                            {med && (
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          {med.item_type && (
                            <span className="rounded-md bg-teal-100 px-2 py-0.5 text-xs font-bold text-teal-800">
                              {med.item_type}
                            </span>
                          )}
                          {commerciale(med) && (
                            <span className="text-xs text-slate-500">{commerciale(med)}</span>
                          )}
                        </div>
                      )}

                      {mostraLista && (
                        <div className="absolute left-0 right-0 z-20 mt-1 max-h-64 overflow-auto rounded-lg border border-slate-200 bg-white shadow-lg">
                          {lista.length === 0 ? (
                            <p className="px-3 py-3 text-sm text-slate-500">
                              Nessun farmaco trovato
                            </p>
                          ) : (
                            lista.map((m) => (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => {
                                                                    aggiorna(r.key, {
                                    query: etichetta(m),
                                    medId: m.id,
                                    piano: r.piano === 'MC' && m.category !== 'presidio' ? '' : r.piano,
                                  });
                                  setApertaKey(null);
                                }}
                                className="block w-full border-b border-slate-100 px-3 py-3 text-left last:border-b-0 active:bg-slate-100"
                              >
                                                                <span className="block text-base text-slate-900">
                                  {etichetta(m)}
                                </span>
                                {m.item_type && (
                                  <span className="mt-1 inline-block rounded-md bg-teal-100 px-2 py-0.5 text-xs font-bold text-teal-800">
                                    {m.item_type}
                                  </span>
                                )}
                                {commerciale(m) && (
                                  <span className="block text-xs text-slate-500">
                                    {commerciale(m)}
                                  </span>
                                )}
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-3">
                      <div>
                        <label className="mb-1 block text-sm font-medium text-slate-700">
                          Scatole
                        </label>
                        <input
                          type="text"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          value={r.scatole}
                          onChange={(e) =>
                            aggiorna(r.key, { scatole: e.target.value.replace(/\D/g, '') })
                          }
                          placeholder="0"
                          className={inputClass}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-sm font-medium text-slate-700">
                          Piano
                        </label>
                        <select
                          value={r.piano}
                          onChange={(e) => aggiorna(r.key, { piano: e.target.value })}
                          className={inputClass}
                        >
                          <option value="">Scegli</option>
                                                    {PIANI.filter((p) => p !== 'MC' || (med && med.category === 'presidio')).map((p) => (
                            <option key={p} value={p}>
                              {p}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {disponibili !== null && (
                      <p className="mt-2 text-xs text-slate-500">
                        Scatole presenti in questo piano: {disponibili}
                      </p>
                    )}

                    {r.errore && <p className="mt-2 text-sm text-red-600">{r.errore}</p>}
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              onClick={aggiungiRiga}
              className="mt-4 w-full rounded-xl border-2 border-dashed border-teal-500 px-4 py-3 text-base font-medium text-teal-700 active:bg-teal-50"
            >
              + Aggiungi riga
            </button>

            <button
              type="button"
              onClick={salva}
              disabled={saving}
              className="mt-4 w-full rounded-xl bg-teal-600 px-4 py-4 text-base font-bold text-white shadow-sm active:bg-teal-700 disabled:opacity-60"
            >
              {saving ? 'Salvataggio...' : 'Salva prelievo'}
            </button>

            <p className="mt-4 text-center text-xs text-slate-400">
              Questa pagina può solo togliere scatole. Ogni prelievo viene registrato con il tuo
              nome, la data e l'ora.
            </p>
          </>
        )}
      </div>
    </div>
  );
}