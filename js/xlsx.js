// ------------------------------------------------------------
// Minimaler Excel-Leser (.xlsx) und CSV-Leser – ohne externe Bibliothek.
// Liefert das erste Tabellenblatt als Array von Zeilen (Arrays von Strings).
// ------------------------------------------------------------
'use strict';

const SheetReader = (() => {

  async function inflateRaw(bytes) {
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // ZIP-Inhaltsverzeichnis lesen
  async function unzip(buf) {
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Keine gültige .xlsx-Datei');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const files = {};
    const td = new TextDecoder();
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true);
      const xlen = dv.getUint16(p + 30, true);
      const clen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = td.decode(u8.subarray(p + 46, p + 46 + nlen));
      files[name] = { method, csize, local };
      p += 46 + nlen + xlen + clen;
    }
    return {
      has: name => name in files,
      async text(name) {
        const f = files[name];
        if (!f) return null;
        const lnlen = dv.getUint16(f.local + 26, true);
        const lxlen = dv.getUint16(f.local + 28, true);
        const start = f.local + 30 + lnlen + lxlen;
        const data = u8.subarray(start, start + f.csize);
        const raw = f.method === 0 ? data : await inflateRaw(data);
        return td.decode(raw);
      },
    };
  }

  const parseXml = s => new DOMParser().parseFromString(s, 'application/xml');
  const byTag = (node, tag) => [...node.getElementsByTagNameNS('*', tag)];

  function colIndex(ref) {
    const m = /^([A-Z]+)/.exec(ref || '');
    if (!m) return -1;
    let n = 0;
    for (const c of m[1]) n = n * 26 + (c.charCodeAt(0) - 64);
    return n - 1;
  }

  async function readXlsx(buf) {
    const zip = await unzip(buf);

    // Erstes Blatt ermitteln
    let sheetPath = 'xl/worksheets/sheet1.xml';
    const wb = await zip.text('xl/workbook.xml');
    const rels = await zip.text('xl/_rels/workbook.xml.rels');
    if (wb && rels) {
      const firstSheet = byTag(parseXml(wb), 'sheet')[0];
      const rid = firstSheet && (firstSheet.getAttribute('r:id') || firstSheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'));
      const rel = byTag(parseXml(rels), 'Relationship').find(r => r.getAttribute('Id') === rid);
      if (rel) {
        let t = rel.getAttribute('Target');
        t = t.startsWith('/') ? t.slice(1) : 'xl/' + t;
        if (zip.has(t)) sheetPath = t;
      }
    }

    // Gemeinsame Texte
    const shared = [];
    const ss = await zip.text('xl/sharedStrings.xml');
    if (ss) {
      for (const si of byTag(parseXml(ss), 'si')) {
        shared.push(byTag(si, 't').map(t => t.textContent).join(''));
      }
    }

    const sheetXml = await zip.text(sheetPath);
    if (!sheetXml) throw new Error('Tabellenblatt nicht gefunden');
    const rows = [];
    for (const row of byTag(parseXml(sheetXml), 'row')) {
      const r = [];
      let next = 0;
      for (const c of byTag(row, 'c')) {
        let idx = colIndex(c.getAttribute('r'));
        if (idx < 0) idx = next;
        next = idx + 1;
        const type = c.getAttribute('t');
        let val = '';
        if (type === 'inlineStr') {
          val = byTag(c, 't').map(t => t.textContent).join('');
        } else {
          const v = byTag(c, 'v')[0];
          val = v ? v.textContent : '';
          if (type === 's') val = shared[parseInt(val, 10)] ?? '';
          else if (type === 'b') val = val === '1' ? 'WAHR' : 'FALSCH';
          else if (type !== 'str' && val !== '' && !isNaN(val)) {
            // Zahl: Excel speichert z. B. 1.1 evtl. als 1.1000000000000001
            val = String(parseFloat(Number(val).toPrecision(12)));
          }
        }
        r[idx] = String(val).trim();
      }
      for (let i = 0; i < r.length; i++) if (r[i] === undefined) r[i] = '';
      rows.push(r);
    }
    return rows;
  }

  function readCsv(text) {
    text = text.replace(/^﻿/, '');
    const firstLine = text.split(/\r?\n/)[0] || '';
    const sep = (firstLine.match(/;/g) || []).length >= (firstLine.match(/,/g) || []).length ? ';' : (firstLine.includes('\t') ? '\t' : ',');
    const rows = [];
    let row = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === sep) { row.push(cur.trim()); cur = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cur.trim()); rows.push(row); row = []; cur = '';
      } else cur += ch;
    }
    if (cur !== '' || row.length) { row.push(cur.trim()); rows.push(row); }
    return rows;
  }

  async function readFile(file) {
    const name = file.name.toLowerCase();
    if (name.endsWith('.csv') || name.endsWith('.txt')) return readCsv(await file.text());
    if (name.endsWith('.xls')) throw new Error('Altes .xls-Format – bitte in Excel als .xlsx speichern.');
    return readXlsx(await file.arrayBuffer());
  }

  return { readFile };
})();
