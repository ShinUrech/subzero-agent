/** Statement files built in the tests: a tiny .xlsx (a zip written here) and ISO 20022 camt.053 XML. All data is invented. */
import { crc32, deflateRawSync } from 'node:zlib';

// ---------------------------------------------------------------- a tiny .xlsx, built here (zip with deflated and stored entries)
export function zip(files: [string, string, boolean?][]): Uint8Array {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text, store] of files) {
    const raw = Buffer.from(text), data = store ? raw : deflateRawSync(raw), nm = Buffer.from(name), crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(store ? 0 : 8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(store ? 0 : 8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, nm, data); centrals.push(ch, nm);
    offset += 30 + nm.length + data.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
/** A workbook whose FIRST tab is sheet2.xml (the tab order, not the file name, decides), with shared strings, inline strings, numbers and date serials. */
export function workbook(opts: { date1904?: boolean } = {}) {
  const months = ['2026-06', '2026-07', '2026-08'];
  const serial = (iso: string) => (Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 864e5 - (opts.date1904 ? 1462 : 0);
  const strings = ['Buchungsdatum', 'Text', 'Belastung', 'Gutschrift', 'NETFLIX.COM', 'SPOTIFY &amp; Co', 'LOHN ACME AG'];
  const rows: string[] = [
    '<row r="1"><c r="A1" t="inlineStr"><is><t>Kontoauszug Juni bis August</t></is></c></row>',
    '<row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="s"><v>1</v></c><c r="C3" t="s"><v>2</v></c><c r="D3" t="s"><v>3</v></c></row>',
  ];
  let r = 4;
  for (const m of months) {
    rows.push(`<row r="${r}"><c r="A${r}" s="1"><v>${serial(m + '-05')}</v></c><c r="B${r}" t="s"><v>4</v></c><c r="C${r}" s="2"><v>15.9</v></c></row>`); r++;
    rows.push(`<row r="${r}"><c r="A${r}" s="1"><v>${serial(m + '-09')}</v></c><c r="B${r}" t="s"><v>5</v></c><c r="C${r}"><v>12.95</v></c></row>`); r++;
    rows.push(`<row r="${r}"><c r="A${r}" s="3"><v>${serial(m + '-25')}</v></c><c r="B${r}" t="s"><v>6</v></c><c r="D${r}"><v>5400</v></c></row>`); r++;
  }
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>', true],
    ['xl/workbook.xml', `<?xml version="1.0"?><workbook ${NS}>${opts.date1904 ? '<workbookPr date1904="1"/>' : ''}<sheets><sheet name="Umsätze" sheetId="2" r:id="rId7"/><sheet name="Info" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId7" Target="/xl/worksheets/sheet2.xml"/></Relationships>'],
    ['xl/sharedStrings.xml', `<?xml version="1.0"?><sst ${NS}>${strings.map((s, i) => (i === 1 ? `<si><r><t>Te</t></r><r><rPr><b/></rPr><t>xt</t></r><rPh><t>x</t></rPh></si>` : `<si><t>${s}</t></si>`)).join('')}</sst>`],
    ['xl/styles.xml', `<?xml version="1.0"?><styleSheet ${NS}><numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy;@"/><numFmt numFmtId="165" formatCode="&quot;CHF&quot;\\ #,##0.00"/></numFmts><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="14"/></cellXfs></styleSheet>`],
    ['xl/worksheets/sheet1.xml', `<?xml version="1.0"?><worksheet ${NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>wrong sheet</t></is></c></row></sheetData></worksheet>`],
    ['xl/worksheets/sheet2.xml', `<?xml version="1.0"?><worksheet ${NS}><dimension ref="A1:D12"/><cols><col min="1" max="1" width="12"/></cols><sheetData>${rows.join('')}</sheetData></worksheet>`],
  ]);
}

// ---------------------------------------------------------------- camt
export const ntry = (o: { amt: string; ind: 'DBIT' | 'CRDT'; date: string; sts?: string; party?: string; ustrd?: string; info?: string; txs?: string }) => `
      <Ntry><Amt Ccy="CHF">${o.amt}</Amt><CdtDbtInd>${o.ind}</CdtDbtInd><Sts>${o.sts ?? '<Cd>BOOK</Cd>'}</Sts>
        <BookgDt><Dt>${o.date}</Dt></BookgDt><ValDt><Dt>${o.date}</Dt></ValDt>
        <NtryDtls>${o.txs ?? `<TxDtls><Amt Ccy="CHF">${o.amt}</Amt><CdtDbtInd>${o.ind}</CdtDbtInd>
          ${o.party ? `<RltdPties><${o.ind === 'DBIT' ? 'Cdtr' : 'Dbtr'}><Pty><Nm>${o.party}</Nm></Pty></${o.ind === 'DBIT' ? 'Cdtr' : 'Dbtr'}></RltdPties>` : ''}
          ${o.ustrd ? `<RmtInf><Ustrd>${o.ustrd}</Ustrd></RmtInf>` : ''}</TxDtls>`}</NtryDtls>
        ${o.info ? `<AddtlNtryInf>${o.info}</AddtlNtryInf>` : ''}
      </Ntry>`;
export const camt053 = (entries: string, prefix = '') => `<?xml version="1.0" encoding="UTF-8"?>
<${prefix}Document xmlns${prefix ? ':' + prefix.slice(0, -1) : ''}="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><${prefix}BkToCstmrStmt>
  <${prefix}GrpHdr><${prefix}MsgId>MSG-1</${prefix}MsgId></${prefix}GrpHdr>
  <${prefix}Stmt><${prefix}Acct><${prefix}Id><${prefix}IBAN>CH9300762011623852957</${prefix}IBAN></${prefix}Id>
    <${prefix}Ownr><${prefix}Nm>Laura Meier</${prefix}Nm><${prefix}PstlAdr><${prefix}StrtNm>Bahnhofstrasse</${prefix}StrtNm><${prefix}TwnNm>Zürich</${prefix}TwnNm></${prefix}PstlAdr></${prefix}Ownr></${prefix}Acct>
    <${prefix}Bal><${prefix}Amt Ccy="CHF">9876.54</${prefix}Amt><${prefix}CdtDbtInd>CRDT</${prefix}CdtDbtInd></${prefix}Bal>
    ${prefix ? entries.replace(/<(\/?)(\w)/g, `<$1${prefix}$2`) : entries}
  </${prefix}Stmt></${prefix}BkToCstmrStmt></${prefix}Document>`;
export const months = ['2026-06', '2026-07', '2026-08'];
export const sixEntries = months.map((m) => [
  ntry({ amt: '15.90', ind: 'DBIT', date: m + '-05', party: 'Netflix International B.V.', ustrd: 'Netflix Abo' }),
  ntry({ amt: '12.95', ind: 'DBIT', date: m + '-09', info: 'Einkauf Debitkarte SPOTIFY P3A91C2 Stockholm' }),
  ntry({ amt: '5400.00', ind: 'CRDT', date: m + '-25', party: 'ACME AG', ustrd: 'Lohn' }),
].join('')).join('');

