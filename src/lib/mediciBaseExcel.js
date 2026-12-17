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

/**
 * Genera e scarica un file Excel multi-foglio per un Medico di Base specifico
 * con stili nativi (grassetto, sfondo grigio riga 5, bordi neri e centrature).
 */
export function esportaExcelMedico(medicoObj, onError) {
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