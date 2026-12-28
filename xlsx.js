// كاتب ملفات xlsx صغير بدون مكتبات خارجية
(function (g) {
  const enc = new TextEncoder();
  const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  const crc = b => { let c = ~0; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
  function zip(files) {
    const parts = [], central = []; let off = 0;
    const rec = f => { const b = new Uint8Array(f.reduce((s, [n]) => s + n, 0)), v = new DataView(b.buffer); let p = 0; for (const [n, x] of f) { n === 2 ? v.setUint16(p, x, true) : v.setUint32(p, x, true); p += n; } return b; };
    for (const [name, text] of Object.entries(files)) {
      const n = enc.encode(name), d = enc.encode(text), c = crc(d);
      const common = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 0x21], [4, c], [4, d.length], [4, d.length], [2, n.length], [2, 0]];
      const h = rec([[4, 0x04034b50], ...common]);
      parts.push(h, n, d);
      central.push(rec([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, off]]), n);
      off += h.length + n.length + d.length;
    }
    const size = central.reduce((s, b) => s + b.length, 0), count = Object.keys(files).length;
    return new Blob([...parts, ...central, rec([[4, 0x06054b50], [2, 0], [2, 0], [2, count], [2, count], [4, size], [4, off], [2, 0]])],
      { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
  const esc = s => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

  // rows: [{date, branch, purpose, from, to, official, type, overtime}]
  g.buildStatement = function ({ ym, rows, hours: [ws, we], cutoff, person }) {
    const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
    const st = (font = 0, fill = 0, border = 0, num = 0, h = 'center', wrap = 0) => {
      const x = `<xf numFmtId="${num}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${h}" vertical="center"${wrap ? ' wrapText="1"' : ''} readingOrder="2"/></xf>`;
      const i = xfs.indexOf(x); return i >= 0 ? i : xfs.push(x) - 1;
    };
    const DATE = 164, TIME = 165;
    const cells = {}, heights = {};
    const put = (ref, s, v, f) => {
      const r = +ref.match(/\d+/)[0], fx = f ? `<f>${esc(f)}</f>` : '';
      const c = v === undefined ? `<c r="${ref}" s="${s}"/>`
        : typeof v === 'number' ? `<c r="${ref}" s="${s}">${fx}<v>${v}</v></c>`
        : f ? `<c r="${ref}" s="${s}" t="str">${fx}<v>${esc(v)}</v></c>`
        : `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
      (cells[r] ||= []).push([ref.replace(/\d+/, ''), c]);
    };
    const h = m => Math.round(m / 60 * 1e4) / 1e4, sum = f => h(rows.filter(f).reduce((t, r) => t + r.overtime, 0));
    const first = 7, last = first + rows.length - 1, total = last + 1;
    const R = c => `${c}${first}:${c}${last}`;
    const label = st(1, 0, 0, 0, 'right', 1), out = st(1, 3), grand = st(3, 4);

    put('A1', st(2, 0, 0, 0, 'right'), `سجل المأموريات والأجور الإضافية — ${OT.monthName(ym)}`);
    if (person) put('A2', st(0, 0, 0, 0, 'right'), person);
    put('B3', label, 'تاريخ الحصر'); put('C3', st(0, 2, 0, DATE), OT.excelDate(cutoff));
    put('E3', label, 'مواعيد العمل الرسمية — من / إلى'); put('F3', st(0, 2, 0, TIME), ws / 1440); put('G3', st(0, 2, 0, TIME), we / 1440);
    put('H3', label, 'عدد المأموريات'); put('I3', out, rows.length, `COUNT(${R('B')})`);
    put('J3', label, 'حتى تاريخ الحصر'); put('K3', out, sum(r => r.date <= cutoff), `SUMIFS(${R('K')},${R('B')},"<="&C3)`);
    put('B4', label, 'إضافي أيام العمل'); put('C4', out, sum(r => r.type === OT.WORK), `SUMIFS(${R('K')},${R('I')},"${OT.WORK}")`);
    put('E4', label, 'إضافي العطلات الأسبوعية والرسمية'); put('F4', out, sum(r => r.type !== OT.WORK), `SUM(${R('K')})-C4`);
    put('H4', grand, 'إجمالي الإضافي'); put('I4', grand, sum(() => true), `SUM(${R('K')})`);
    put('J4', label, 'إضافي بعد الحصر'); put('K4', out, sum(r => r.date > cutoff), `SUMIFS(${R('K')},${R('B')},">"&C3)`);
    ['م', 'التاريخ', 'اليوم', 'الفرع', 'الغرض من المأمورية', 'من', 'إلى', 'إجازة رسمية؟', 'نوع اليوم', 'إجمالي المدة (س)', 'الإضافي (س)', 'حالة المأمورية']
      .forEach((t, i) => put('ABCDEFGHIJKL'[i] + '6', st(3, 4, 1, 0, 'center', 1), t));
    Object.assign(heights, { 1: 26, 3: 30, 4: 30, 6: 28 });

    rows.forEach((r, i) => {
      const n = first + i, f = i % 2 ? 5 : 0, s = (num = 0, font = 0) => st(font, f, 1, num), txt = st(0, f, 1, 0, 'right', 1);
      heights[n] = 18 * Math.max(1, Math.ceil(r.purpose.length / 48), Math.ceil(r.branch.length / 20));
      put('A' + n, s(), i + 1);
      put('B' + n, s(DATE), OT.excelDate(r.date));
      put('C' + n, s(), OT.dayName(r.date), `CHOOSE(WEEKDAY(B${n},2),"الاثنين","الثلاثاء","الأربعاء","الخميس","الجمعة","السبت","الأحد")`);
      put('D' + n, txt, r.branch); put('E' + n, txt, r.purpose);
      put('F' + n, s(TIME), r.from / 1440); put('G' + n, s(TIME), r.to / 1440);
      put('H' + n, s(), r.official ? 'نعم' : 'لا');
      put('I' + n, s(), r.type, `IF(H${n}="نعم","${OT.OFFICIAL}",IF(OR(WEEKDAY(B${n},2)=5,WEEKDAY(B${n},2)=6),"${OT.WEEKLY}","${OT.WORK}"))`);
      put('J' + n, s(), h(r.to - r.from), `ROUND((IF(AND(G${n}=0,F${n}>0),1,G${n})-F${n})*24,4)`);
      put('K' + n, s(0, 1), h(r.overtime), `IF(I${n}="${OT.WORK}",ROUND((MAX(0,MIN(F${n}+J${n}/24,$F$3)-F${n})+MAX(0,F${n}+J${n}/24-MAX(F${n},$G$3)))*24,4),J${n})`);
      put('L' + n, s(), r.date <= cutoff ? 'منفذة' : 'متوقعة', `IF(B${n}<=$C$3,"منفذة","متوقعة")`);
    });
    for (const c of 'ABCDEFGHIJKL') {
      if (c === 'E') put(c + total, grand, 'الإجمالي');
      else if (c === 'J') put(c + total, grand, h(rows.reduce((t, r) => t + r.to - r.from, 0)), `SUM(${R('J')})`);
      else if (c === 'K') put(c + total, grand, sum(() => true), `SUM(${R('K')})`);
      else put(c + total, grand);
    }
    heights[total] = 22;

    const data = Object.keys(cells).map(Number).sort((a, b) => a - b).map(r =>
      `<row r="${r}"${heights[r] ? ` ht="${heights[r]}" customHeight="1"` : ''}>${cells[r].sort((a, b) => a[0] < b[0] ? -1 : 1).map(c => c[1]).join('')}</row>`).join('');
    const cols = [6, 16, 14, 24, 52, 10, 10, 15, 15, 16, 13, 15].map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
    const name = `مأموريات ${OT.monthName(ym)}`;
    const font = (b, sz, color) => `<font>${b ? '<b/>' : ''}<sz val="${sz}"/><color rgb="FF${color}"/><name val="Arial"/></font>`;
    const fill = c => `<fill><patternFill patternType="solid"><fgColor rgb="FF${c}"/></patternFill></fill>`;
    const side = t => `<${t} style="thin"><color rgb="FFC9D3DB"/></${t}>`;
    return zip({
      '[Content_Types].xml': HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
      '_rels/.rels': HEAD + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      'xl/workbook.xml': HEAD + `<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'${name}'!$6:$6</definedName></definedNames><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
      'xl/_rels/workbook.xml.rels': HEAD + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
      'xl/styles.xml': HEAD + `<styleSheet xmlns="${NS}"><numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="hh:mm"/></numFmts><fonts count="4">${font(0, 10, '1D2A35')}${font(1, 10, '1D2A35')}${font(1, 14, '233B50')}${font(1, 10, 'FFFFFF')}</fonts><fills count="6"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fill('FFF4DD')}${fill('E8F0F6')}${fill('233B50')}${fill('F3F6F8')}</fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${side('left')}${side('right')}${side('top')}${side('bottom')}<diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
      'xl/worksheets/sheet1.xml': HEAD + `<worksheet xmlns="${NS}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:L${total}"/><sheetViews><sheetView rightToLeft="1" showGridLines="0" workbookViewId="0"><pane ySplit="6" topLeftCell="A7" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols><sheetData>${data}</sheetData><mergeCells count="2"><mergeCell ref="A1:L1"/><mergeCell ref="A2:L2"/></mergeCells><dataValidations count="1"><dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${R('H')}"><formula1>"نعم,لا"</formula1></dataValidation></dataValidations><printOptions horizontalCentered="1"/><pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`,
    });
  };
})(globalThis);
