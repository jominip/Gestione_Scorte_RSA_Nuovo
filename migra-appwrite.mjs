import fs from 'node:fs';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { Client, TablesDB, Permission, Role, ID, Query } from 'node-appwrite';

const APPWRITE_ENDPOINT = 'https://fra.cloud.appwrite.io/v1';
const APPWRITE_PROJECT_ID = '6b0bedff0014424373f6';
const APPWRITE_DATABASE_ID = '6b0c12b500255e590f6e';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toIso = (v) => (v ? new Date(v).toISOString() : null);

function readSupabaseConfig() {
  const txt = fs.readFileSync('src/lib/supabase.ts', 'utf8');
  const urlMatch = txt.match(/supabaseUrl\s*=\s*['"`]([^'"`]+)['"`]/);
  const keyMatch = txt.match(/supabaseAnonKey\s*=\s*['"`]([^'"`]+)['"`]/);
  if (!urlMatch || !keyMatch) {
    throw new Error('Non trovo supabaseUrl / supabaseAnonKey in src/lib/supabase.ts');
  }
  return { url: urlMatch[1].replace(/\/$/, ''), key: keyMatch[1] };
}

async function fetchAllSupabase(sb, table) {
  const all = [];
  const pageSize = 1000;
  let offset = 0;
  while (true) {
    const res = await fetch(`${sb.url}/rest/v1/${table}?select=*&limit=${pageSize}&offset=${offset}`, {
      headers: {
        apikey: sb.key,
        Authorization: `Bearer ${sb.key}`,
      },
    });
    if (!res.ok) {
      throw new Error(`Errore lettura Supabase (${table}): ${res.status} ${await res.text()}`);
    }
    const rows = await res.json();
    all.push(...rows);
    if (rows.length < pageSize) break;
    offset += pageSize;
  }
  return all;
}

async function ensureTable(tablesDB, def) {
  let exists = false;
  try {
    await tablesDB.getTable({ databaseId: APPWRITE_DATABASE_ID, tableId: def.tableId });
    exists = true;
  } catch {
    exists = false;
  }

  if (!exists) {
    console.log(`Creazione tabella "${def.tableId}"...`);
    await tablesDB.createTable({
      databaseId: APPWRITE_DATABASE_ID,
      tableId: def.tableId,
      name: def.tableId,
      permissions: [
        Permission.read(Role.any()),
        Permission.create(Role.any()),
        Permission.update(Role.any()),
        Permission.delete(Role.any()),
      ],
      rowSecurity: false,
      columns: def.columns,
    });
  } else {
    console.log(`Tabella "${def.tableId}" già presente, controllo colonne...`);
  }

  for (let i = 0; i < 60; i++) {
    const t = await tablesDB.getTable({ databaseId: APPWRITE_DATABASE_ID, tableId: def.tableId });
    const cols = t.columns || [];
    const pending = cols.filter((c) => c.status !== 'available');
    const failed = cols.filter((c) => c.status === 'failed' || c.status === 'stuck');
    if (failed.length > 0) {
      throw new Error(`Colonna in errore su ${def.tableId}: ${failed.map((f) => f.key).join(', ')}`);
    }
    if (cols.length >= def.columns.length && pending.length === 0) {
      return;
    }
    await sleep(1000);
  }
  throw new Error(`Timeout attesa colonne pronte per ${def.tableId}`);
}

const TABLES = [
  {
    tableId: 'medications',
    columns: [
      { key: 'active_ingredient', type: 'varchar', size: 500, required: true },
      { key: 'dosage', type: 'varchar', size: 500, required: false },
      { key: 'item_type', type: 'varchar', size: 120, required: false },
      { key: 'commercial_name', type: 'varchar', size: 500, required: false },
      { key: 'pack_size', type: 'integer', required: false },
      { key: 'qty_pt', type: 'integer', required: false, default: 0 },
      { key: 'qty_1', type: 'integer', required: false, default: 0 },
      { key: 'qty_2', type: 'integer', required: false, default: 0 },
      { key: 'qty_3', type: 'integer', required: false, default: 0 },
      { key: 'qty_pl', type: 'integer', required: false, default: 0 },
      { key: 'qty_mc', type: 'integer', required: false, default: 0 },
      { key: 'category', type: 'varchar', size: 120, required: false },
      { key: 'hidden', type: 'boolean', required: false, default: false },
      { key: 'targ_acc', type: 'integer', required: false, default: 0 },
      { key: 'targ_non_acc', type: 'integer', required: false, default: 0 },
      { key: 'is_ordered', type: 'boolean', required: false, default: false },
      { key: 'ordered_acc', type: 'integer', required: false, default: 0 },
      { key: 'ordered_non_acc', type: 'integer', required: false, default: 0 },
      { key: 'prontuario_key', type: 'varchar', size: 500, required: false },
      { key: 'section', type: 'varchar', size: 500, required: false },
      { key: 'qty_da_ordinare', type: 'integer', required: false, default: 0 },
      { key: 'order_qty', type: 'integer', required: false, default: 0 },
      { key: 'created_at', type: 'datetime', required: false },
      { key: 'updated_at', type: 'datetime', required: false },
    ],
    mapRow: (r) => ({
      $id: r.id,
      ...(r.created_at ? { $createdAt: toIso(r.created_at) } : {}),
      ...(r.updated_at || r.created_at ? { $updatedAt: toIso(r.updated_at || r.created_at) } : {}),
      active_ingredient: String(r.active_ingredient ?? ''),
      dosage: r.dosage ?? null,
      item_type: r.item_type ?? null,
      commercial_name: r.commercial_name ?? null,
      pack_size: r.pack_size ?? null,
      qty_pt: r.qty_pt ?? 0,
      qty_1: r.qty_1 ?? 0,
      qty_2: r.qty_2 ?? 0,
      qty_3: r.qty_3 ?? 0,
      qty_pl: r.qty_pl ?? 0,
      qty_mc: r.qty_mc ?? 0,
      category: r.category ?? null,
      hidden: Boolean(r.hidden),
      targ_acc: r.targ_acc ?? 0,
      targ_non_acc: r.targ_non_acc ?? 0,
      is_ordered: Boolean(r.is_ordered),
      ordered_acc: r.ordered_acc ?? 0,
      ordered_non_acc: r.ordered_non_acc ?? 0,
      prontuario_key: r.prontuario_key ?? null,
      section: r.section ?? null,
      qty_da_ordinare: r.qty_da_ordinare ?? 0,
      order_qty: r.order_qty ?? 0,
      created_at: toIso(r.created_at),
      updated_at: toIso(r.updated_at),
    }),
  },
  {
    tableId: 'farmaci_non_in_uso',
    columns: [
      { key: 'principio_attivo', type: 'varchar', size: 500, required: true },
      { key: 'dosaggio', type: 'varchar', size: 500, required: false },
      { key: 'tipo', type: 'varchar', size: 120, required: false },
      { key: 'nome_commerciale', type: 'varchar', size: 500, required: false },
      { key: 'quantita', type: 'integer', required: false, default: 0 },
      { key: 'updated_at', type: 'datetime', required: false },
      { key: 'scadenze', type: 'text', required: false },
    ],
    mapRow: (r) => ({
      $id: r.id,
      ...(r.updated_at ? { $updatedAt: toIso(r.updated_at) } : {}),
      principio_attivo: String(r.principio_attivo ?? ''),
      dosaggio: r.dosaggio ?? null,
      tipo: r.tipo ?? null,
      nome_commerciale: r.nome_commerciale ?? null,
      quantita: r.quantita ?? 0,
      updated_at: toIso(r.updated_at),
      scadenze: typeof r.scadenze === 'string' ? r.scadenze : JSON.stringify(r.scadenze ?? []),
    }),
  },
  {
    tableId: 'prelievi_log',
    columns: [
      { key: 'id', type: 'integer', required: true },
      { key: 'created_at', type: 'datetime', required: false },
      { key: 'collega', type: 'varchar', size: 255, required: true },
      { key: 'medication_id', type: 'varchar', size: 64, required: true },
      { key: 'farmaco', type: 'varchar', size: 500, required: false },
      { key: 'piano', type: 'varchar', size: 32, required: true },
      { key: 'scatole', type: 'integer', required: true },
      { key: 'visto', type: 'boolean', required: false, default: false },
    ],
    mapRow: (r) => ({
      $id: String(r.id),
      ...(r.created_at ? { $createdAt: toIso(r.created_at) } : {}),
      id: Number(r.id),
      created_at: toIso(r.created_at),
      collega: String(r.collega ?? ''),
      medication_id: String(r.medication_id ?? ''),
      farmaco: r.farmaco ?? null,
      piano: String(r.piano ?? ''),
      scatole: Number(r.scatole ?? 0),
      visto: Boolean(r.visto),
    }),
  },
  {
    tableId: 'prelievi_segnalazioni',
    columns: [
      { key: 'id', type: 'integer', required: true },
      { key: 'created_at', type: 'datetime', required: false },
      { key: 'collega', type: 'varchar', size: 255, required: false },
      { key: 'farmaco', type: 'varchar', size: 500, required: false },
      { key: 'piano', type: 'varchar', size: 32, required: false },
      { key: 'scatole', type: 'varchar', size: 64, required: false },
      { key: 'errore', type: 'text', required: true },
      { key: 'vista', type: 'boolean', required: false, default: false },
    ],
    mapRow: (r) => ({
      $id: String(r.id),
      ...(r.created_at ? { $createdAt: toIso(r.created_at) } : {}),
      id: Number(r.id),
      created_at: toIso(r.created_at),
      collega: r.collega ?? null,
      farmaco: r.farmaco ?? null,
      piano: r.piano ?? null,
      scatole: r.scatole != null ? String(r.scatole) : null,
      errore: String(r.errore ?? ''),
      vista: Boolean(r.vista),
    }),
  },
  {
    tableId: 'prontuario_eliminati',
    columns: [
      { key: 'chiave', type: 'varchar', size: 500, required: true },
    ],
    mapRow: (r) => ({
      $id: ID.unique(),
      chiave: String(r.chiave ?? ''),
    }),
  },
  {
    tableId: 'sezioni_presidi',
    columns: [
      { key: 'chiave', type: 'varchar', size: 255, required: true },
      { key: 'nome', type: 'varchar', size: 255, required: true },
      { key: 'ordine', type: 'integer', required: false },
      { key: 'custom', type: 'boolean', required: false, default: false },
    ],
    mapRow: (r) => ({
      $id: ID.unique(),
      chiave: String(r.chiave ?? ''),
      nome: String(r.nome ?? ''),
      ordine: r.ordine ?? null,
      custom: Boolean(r.custom),
    }),
  },
  {
    tableId: 'medication_log',
    columns: [
      { key: 'medication_id', type: 'varchar', size: 64, required: true },
      { key: 'field', type: 'varchar', size: 64, required: true },
      { key: 'delta', type: 'integer', required: true },
      { key: 'new_value', type: 'integer', required: true },
      { key: 'user_id', type: 'varchar', size: 64, required: false },
      { key: 'created_at', type: 'datetime', required: false },
    ],
    mapRow: (r) => ({
      $id: r.id,
      ...(r.created_at ? { $createdAt: toIso(r.created_at) } : {}),
      medication_id: String(r.medication_id ?? ''),
      field: String(r.field ?? ''),
      delta: Number(r.delta ?? 0),
      new_value: Number(r.new_value ?? 0),
      user_id: r.user_id ?? null,
      created_at: toIso(r.created_at),
    }),
  },
];

async function main() {
  const sb = readSupabaseConfig();
  const rl = readline.createInterface({ input, output });
  const apiKey = (await rl.question('Incolla qui la API Key temporanea di Appwrite e premi Invio: ')).trim();
  rl.close();

  if (!apiKey) {
    throw new Error('API Key vuota.');
  }

  const client = new Client()
    .setEndpoint(APPWRITE_ENDPOINT)
    .setProject(APPWRITE_PROJECT_ID)
    .setKey(apiKey);
  const tablesDB = new TablesDB(client);

  const report = [];

  for (const def of TABLES) {
    await ensureTable(tablesDB, def);

    const existing = await tablesDB.listRows({
      databaseId: APPWRITE_DATABASE_ID,
      tableId: def.tableId,
      queries: [Query.limit(1)],
    });

    const sbRows = await fetchAllSupabase(sb, def.tableId);

    if (existing.total > 0) {
      console.log(`"${def.tableId}" ha già ${existing.total} righe su Appwrite (salto inserimento).`);
      report.push({ table: def.tableId, supabase: sbRows.length, appwrite: existing.total });
      continue;
    }

    const mapped = sbRows.map(def.mapRow);
    for (let i = 0; i < mapped.length; i += 100) {
      const batch = mapped.slice(i, i + 100);
      await tablesDB.createRows({
        databaseId: APPWRITE_DATABASE_ID,
        tableId: def.tableId,
        rows: batch,
      });
    }

    const check = await tablesDB.listRows({
      databaseId: APPWRITE_DATABASE_ID,
      tableId: def.tableId,
      queries: [Query.limit(1)],
    });

    console.log(`Copiata "${def.tableId}": ${check.total}/${sbRows.length}`);
    report.push({ table: def.tableId, supabase: sbRows.length, appwrite: check.total });
  }

  console.log('\n=== VERIFICA FINALE NUMERI REALI ===');
  let allOk = true;
  for (const r of report) {
    const ok = r.supabase === r.appwrite;
    if (!ok) allOk = false;
    console.log(`${r.table}: Supabase=${r.supabase} -> Appwrite=${r.appwrite} [${ok ? 'OK' : 'DIVERSO!'}]`);
  }
  console.log(allOk ? '\nTUTTO PERFETTO AL 100%!' : '\nATTENZIONE: controlla le righe segnate DIVERSO!');
}

main().catch((err) => {
  console.error('\nERRORE:', err.message || err);
  process.exit(1);
});