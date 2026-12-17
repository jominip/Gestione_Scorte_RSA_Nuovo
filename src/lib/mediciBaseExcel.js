// src/lib/mediciBaseExcel.js

/**
 * Escapa i caratteri speciali per garantire un XML di Excel valido al 100%.
 */
function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeXml(val) {
  const cleaned = String(val ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  return escapeXml(cleaned);
}

function calcCrc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createZipBytes(fileList) {
  const encoder = new TextEncoder();
  let localTotal = 0;
  let cdTotal = 0;

  const entries = fileList.map(item => {
    const nameBytes = encoder.encode(item.path);
    const dataBytes = encoder.encode(item.content);
    localTotal += 30 + nameBytes.length + dataBytes.length;
    cdTotal += 46 + nameBytes.length;
    return { nameBytes, dataBytes, crc: calcCrc32(dataBytes), offset: 0 };
  });

  const out = new Uint8Array(localTotal + cdTotal + 22);
  const view = new DataView(out.buffer);
  let pos = 0;

  for (const entry of entries) {
    entry.offset = pos;
    view.setUint32(pos, 0x04034b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 0, true);
    view.setUint16(pos + 8, 0, true);
    view.setUint16(pos + 10, 0, true);
    view.setUint16(pos + 12, 0x0021, true);
    view.setUint32(pos + 14, entry.crc, true);
    view.setUint32(pos + 18, entry.dataBytes.length, true);
    view.setUint32(pos + 22, entry.dataBytes.length, true);
    view.setUint16(pos + 26, entry.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true);
    out.set(entry.nameBytes, pos + 30);
    out.set(entry.dataBytes, pos + 30 + entry.nameBytes.length);
    pos += 30 + entry.nameBytes.length + entry.dataBytes.length;
  }

  const cdStart = pos;
  for (const entry of entries) {
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 20, true);
    view.setUint16(pos + 8, 0, true);
    view.setUint16(pos + 10, 0, true);
    view.setUint16(pos + 12, 0, true);
    view.setUint16(pos + 14, 0x0021, true);
    view.setUint32(pos + 16, entry.crc, true);
    view.setUint32(pos + 20, entry.dataBytes.length, true);
    view.setUint32(pos + 24, entry.dataBytes.length, true);
    view.setUint16(pos + 28, entry.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true);
    view.setUint16(pos + 32, 0, true);
    view.setUint16(pos + 34, 0, true);
    view.setUint16(pos + 36, 0, true);
    view.setUint32(pos + 38, 0, true);
    view.setUint32(pos + 42, entry.offset, true);
    out.set(entry.nameBytes, pos + 46);
    pos += 46 + entry.nameBytes.length;
  }

  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, entries.length, true);
  view.setUint16(pos + 10, entries.length, true);
  view.setUint32(pos + 12, cdTotal, true);
  view.setUint32(pos + 16, cdStart, true);
  view.setUint16(pos + 20, 0, true);

  return out;
}

function buildStylesXml() {
  const nsMain = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const thinBorder =
    '<left style="thin"><color rgb="FF000000"/></left>' +
    '<right style="thin"><color rgb="FF000000"/></right>' +
    '<top style="thin"><color rgb="FF000000"/></top>' +
    '<bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/>';

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<styleSheet xmlns="${nsMain}">`,
    '<fonts count="2">',
    '<font><sz val="11"/><name val="Calibri"/></font>',
    '<font><b/><sz val="11"/><name val="Calibri"/></font>',
    '</fonts>',
    '<fills count="3">',
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FFD9D9D9"/><bgColor indexed="64"/></patternFill></fill>',
    '</fills>',
    '<borders count="2">',
    '<border><left/><right/><top/><bottom/><diagonal/></border>',
    `<border>${thinBorder}</border>`,
    '</borders>',
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    '<cellXfs count="6">',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    '</cellXfs>',
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
    '</styleSheet>',
  ].join('');
}

function strCell(ref, styleId, text) {
  return `<c r="${ref}" s="${styleId}" t="inlineStr"><is><t>${safeXml(text)}</t></is></c>`;
}

function numCell(ref, styleId, num) {
  return `<c r="${ref}" s="${styleId}" t="n"><v>${Number(num) || 0}</v></c>`;
}

function buildWorksheetXml(paziente) {
  const nsMain = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const nome = (paziente.nome || '').trim();
  const cf = (paziente.codiceFiscale || '').trim();
  const esenz = (paziente.esenzione || '').trim();

  const farmaci =
    paziente.farmaci && paziente.farmaci.length > 0
      ? paziente.farmaci
      : [{ farmaco: 'Nessun farmaco attivo', scatole: 0 }];

  const rows = [
    `<row r="1" ht="19" customHeight="1">${strCell('A1', 1, 'Cognome e nome')}${strCell('B1', 1, nome)}</row>`,
    `<row r="2" ht="19" customHeight="1">${strCell('A2', 1, 'Codice fiscale')}${strCell('B2', 0, cf)}</row>`,
    `<row r="3" ht="19" customHeight="1">${strCell('A3', 1, 'Codice esenzione')}${strCell('B3', 0, esenz)}</row>`,
    '<row r="4" ht="12" customHeight="1"/>',
    `<row r="5" ht="22" customHeight="1">${strCell('A5', 2, 'Farmaco')}${strCell('B5', 3, 'Scatole')}</row>`,
  ];

  farmaci.forEach((item, idx) => {
    const r = idx + 6;
    rows.push(
      `<row r="${r}" ht="19" customHeight="1">${strCell(`A${r}`, 4, item.farmaco || '')}${numCell(`B${r}`, 5, item.scatole)}</row>`
    );
  });

  const lastRow = 5 + farmaci.length;
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<worksheet xmlns="${nsMain}">`,
    `<dimension ref="A1:B${lastRow}"/>`,
    '<sheetViews><sheetView workbookViewId="0"/></sheetViews>',
    '<sheetFormatPr defaultRowHeight="15"/>',
    '<cols><col min="1" max="1" width="38" customWidth="1"/><col min="2" max="2" width="22" customWidth="1"/></cols>',
    `<sheetData>${rows.join('')}</sheetData>`,
    '</worksheet>',
  ].join('');
}

function buildUniqueSheetName(rawName, index, usedNames) {
  let clean = (rawName || `Paziente ${index + 1}`)
    .replace(/[\/\\?\*\[\]:]/g, '_')
    .replace(/^'+|'+$/g, '')
    .trim();
  if (!clean) clean = `Paziente_${index + 1}`;
  const base = clean.slice(0, 31);
  let candidate = base;
  let count = 1;
  while (usedNames.has(candidate.toLowerCase())) {
    const suffix = `_${count}`;
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    count++;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Genera e scarica un file .xlsx nativo multi-foglio per un Medico di Base specifico
 * con stili (grassetto, sfondo grigio #D9D9D9 su riga 5, bordi neri sottili e centrature).
 */
export function esportaExcelMedico(medicoObj, onError) {
  if (!medicoObj || !medicoObj.pazienti || medicoObj.pazienti.length === 0) {
    if (typeof onError === 'function') {
      onError('Nessun paziente trovato per questo medico.');
    }
    return;
  }

  try {
    const usedNames = new Set();
    const sheets = medicoObj.pazienti.map((paz, idx) => ({
      id: idx + 1,
      name: buildUniqueSheetName(paz.nome, idx, usedNames),
      xml: buildWorksheetXml(paz),
    }));

    const nsMain = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const nsRel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const nsPkgRel = 'http://schemas.openxmlformats.org/package/2006/relationships';
    const nsCt = 'http://schemas.openxmlformats.org/package/2006/content-types';

    const ctOverrides = [
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
      ...sheets.map(
        s =>
          `<Override PartName="/xl/worksheets/sheet${s.id}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
      ),
    ].join('');

    const contentTypesXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="${nsCt}">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      ctOverrides +
      `</Types>`;

    const rootRelsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="${nsPkgRel}">` +
      `<Relationship Id="rId1" Type="${nsRel}/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`;

    const workbookXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="${nsMain}" xmlns:r="${nsRel}"><sheets>` +
      sheets.map(s => `<sheet name="${safeXml(s.name)}" sheetId="${s.id}" r:id="rId${s.id}"/>`).join('') +
      `</sheets></workbook>`;

    const wbRelsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="${nsPkgRel}">` +
      sheets
        .map(s => `<Relationship Id="rId${s.id}" Type="${nsRel}/worksheet" Target="worksheets/sheet${s.id}.xml"/>`)
        .join('') +
      `<Relationship Id="rId${sheets.length + 1}" Type="${nsRel}/styles" Target="styles.xml"/>` +
      `</Relationships>`;

    const zipFiles = [
      { path: '[Content_Types].xml', content: contentTypesXml },
      { path: '_rels/.rels', content: rootRelsXml },
      { path: 'xl/workbook.xml', content: workbookXml },
      { path: 'xl/_rels/workbook.xml.rels', content: wbRelsXml },
      { path: 'xl/styles.xml', content: buildStylesXml() },
      ...sheets.map(s => ({ path: `xl/worksheets/sheet${s.id}.xml`, content: s.xml })),
    ];

    const zipBytes = createZipBytes(zipFiles);
    const nomeMedicoPulito = (medicoObj.medico || 'Medico').replace(/[\/\\?\*\[\]:]/g, '_');
    const fileName = `Ricette_${nomeMedicoPulito}.xlsx`;

    const blob = new Blob([zipBytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    if (typeof onError === 'function') {
      onError('Errore durante la creazione del file Excel (.xlsx).');
    }
  }
}
  if (!medicoObj || !medicoObj.pazienti || medicoObj.pazienti.length === 0) {
    if (typeof onError === 'function') {
      onError('Nessun paziente trovato per questo medico.');
    }
    return;
  }

  const usedSheetNames = new Set();
  let worksheetsXml = '';

  medicoObj.pazienti.forEach((paziente, index) => {
    // Nome del foglio per paziente (max 31 caratteri, senza caratteri vietati)
    let baseName = (paziente.nome || `Paziente ${index + 1}`)
      .replace(/[\/\\?\*\[\]:]/g, '_')
      .trim()
      .substring(0, 31);

    let sheetName = baseName || `Paziente_${index + 1}`;
    let counter = 1;
    while (usedSheetNames.has(sheetName)) {
      sheetName = `${baseName.substring(0, 27)}_${counter}`;
      counter++;
    }
    usedSheetNames.add(sheetName);

    const nomePaziente = escapeXml((paziente.nome || '').trim());
    const codiceFiscale = escapeXml((paziente.codiceFiscale || '').trim());
    const esenzione = escapeXml((paziente.esenzione || '').trim());

    let farmaciRowsXml = '';
    if (paziente.farmaci && paziente.farmaci.length > 0) {
      paziente.farmaci.forEach(f => {
        const nomeFarmaco = escapeXml(f.farmaco || '');
        const scatole = Number(f.scatole) || 0;
        farmaciRowsXml += `
      <Row ss:Height="19">
        <Cell ss:StyleID="DataLeft"><Data ss:Type="String">${nomeFarmaco}</Data></Cell>
        <Cell ss:StyleID="DataCenter"><Data ss:Type="Number">${scatole}</Data></Cell>
      </Row>`;
      });
    } else {
      farmaciRowsXml += `
      <Row ss:Height="19">
        <Cell ss:StyleID="DataLeft"><Data ss:Type="String">Nessun farmaco attivo</Data></Cell>
        <Cell ss:StyleID="DataCenter"><Data ss:Type="Number">0</Data></Cell>
      </Row>`;
    }

    worksheetsXml += `
  <Worksheet ss:Name="${escapeXml(sheetName)}">
    <Table>
      <Column ss:Width="215"/>
      <Column ss:Width="140"/>
      <Row ss:Height="19">
        <Cell ss:StyleID="BoldLabel"><Data ss:Type="String">Cognome e nome</Data></Cell>
        <Cell ss:StyleID="BoldLabel"><Data ss:Type="String">${nomePaziente}</Data></Cell>
      </Row>
      <Row ss:Height="19">
        <Cell ss:StyleID="BoldLabel"><Data ss:Type="String">Codice fiscale</Data></Cell>
        <Cell ss:StyleID="NormalText"><Data ss:Type="String">${codiceFiscale}</Data></Cell>
      </Row>
      <Row ss:Height="19">
        <Cell ss:StyleID="BoldLabel"><Data ss:Type="String">Codice esenzione</Data></Cell>
        <Cell ss:StyleID="NormalText"><Data ss:Type="String">${esenzione}</Data></Cell>
      </Row>
      <Row ss:Height="12">
        <Cell><Data ss:Type="String"></Data></Cell>
      </Row>
      <Row ss:Height="22">
        <Cell ss:StyleID="HeaderLeft"><Data ss:Type="String">Farmaco</Data></Cell>
        <Cell ss:StyleID="HeaderCenter"><Data ss:Type="String">Scatole</Data></Cell>
      </Row>${farmaciRowsXml}
    </Table>
  </Worksheet>`;
  });

  const fullXml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="Default" ss:Name="Normal">
      <Alignment ss:Vertical="Center"/>
      <Font ss:FontName="Calibri" ss:Size="11"/>
    </Style>
    <Style ss:ID="BoldLabel">
      <Alignment ss:Vertical="Center"/>
      <Font ss:FontName="Calibri" ss:Size="11" ss:Bold="1"/>
    </Style>
    <Style ss:ID="NormalText">
      <Alignment ss:Vertical="Center"/>
      <Font ss:FontName="Calibri" ss:Size="11"/>
    </Style>
    <Style ss:ID="HeaderLeft">
      <Alignment ss:Horizontal="Left" ss:Vertical="Center"/>
      <Borders>
        <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/>
        <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/>
        <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/>
        <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/>
      </Borders>
      <Font ss:FontName="Calibri" ss:Size="11" ss:Bold="1"/>
      <Interior ss:Color="#D9D9D9" ss:Pattern="Solid"/>
    </Style>
    <Style ss:ID="HeaderCenter">
      <Alignment ss:Horizontal="Center" ss:Vertical="Center"/>
      <Borders>
        <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/>
        <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/>
        <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/>
        <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/>
      </Borders>
      <Font ss:FontName="Calibri" ss:Size="11" ss:Bold="1"/>
      <Interior ss:Color="#D9D9D9" ss:Pattern="Solid"/>
    </Style>
    <Style ss:ID="DataLeft">
      <Alignment ss:Horizontal="Left" ss:Vertical="Center"/>
      <Borders>
        <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/>
        <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/>
        <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/>
        <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/>
      </Borders>
      <Font ss:FontName="Calibri" ss:Size="11"/>
    </Style>
    <Style ss:ID="DataCenter">
      <Alignment ss:Horizontal="Center" ss:Vertical="Center"/>
      <Borders>
        <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/>
        <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/>
        <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/>
        <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/>
      </Borders>
      <Font ss:FontName="Calibri" ss:Size="11"/>
    </Style>
  </Styles>${worksheetsXml}
</Workbook>`;

  const nomeMedicoPulito = (medicoObj.medico || 'Medico').replace(/[\/\\?\*\[\]:]/g, '_');
  const fileName = `Ricette_${nomeMedicoPulito}.xls`;

  const blob = new Blob([fullXml], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}