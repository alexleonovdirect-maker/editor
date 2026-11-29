'use strict';
// Сборка .docx без библиотек: несколько XML-файлов, упакованных в ZIP без сжатия.
// Pages открывает .docx напрямую и сохраняет его как .pages (Файл → Сохранить).

const Docx = (() => {
  // ---------- ZIP (метод «хранение», без сжатия) ----------
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function zip(files) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    const DOS_TIME = 0, DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01

    for (const f of files) {
      const name = enc.encode(f.name);
      const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
      const crc = crc32(data);

      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);       // версия для распаковки
      local.setUint16(6, 0x0800, true);   // имена в UTF-8
      local.setUint16(8, 0, true);        // без сжатия
      local.setUint16(10, DOS_TIME, true);
      local.setUint16(12, DOS_DATE, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true);
      local.setUint16(28, 0, true);
      parts.push(new Uint8Array(local.buffer), name, data);

      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true);
      cd.setUint16(4, 20, true);
      cd.setUint16(6, 20, true);
      cd.setUint16(8, 0x0800, true);
      cd.setUint16(10, 0, true);
      cd.setUint16(12, DOS_TIME, true);
      cd.setUint16(14, DOS_DATE, true);
      cd.setUint32(16, crc, true);
      cd.setUint32(20, data.length, true);
      cd.setUint32(24, data.length, true);
      cd.setUint16(28, name.length, true);
      cd.setUint32(42, offset, true);
      central.push(new Uint8Array(cd.buffer), name);

      offset += 30 + name.length + data.length;
    }

    const cdSize = central.reduce((s, p) => s + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true);
    end.setUint32(16, offset, true);

    return new Blob([...parts, ...central, new Uint8Array(end.buffer)], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
  }

  // ---------- Содержимое документа ----------
  function esc(s) {
    return String(s)
      // Символы, недопустимые в XML 1.0, Word считает повреждением файла.
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  const para = (text, style) =>
    `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}` +
    (text ? `<w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r>` : '') + '</w:p>';

  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

  const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}>
  <w:docDefaults>
    <w:rPrDefault><w:rPr>
      <w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New" w:eastAsia="Courier New"/>
      <w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="ru-RU"/>
    </w:rPr></w:rPrDefault>
    <w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Title">
    <w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>
    <w:pPr><w:keepNext/><w:spacing w:before="0" w:after="360"/><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr>
  </w:style>
</w:styles>`;

  const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

  const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const DOC_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  // Один документ: необязательное название и текст; каждая строка — отдельный абзац.
  function build(title, text) {
    const body = [];
    if (title) body.push(para(title, 'Title'));
    for (const line of String(text || '').split(/\r?\n/)) body.push(para(line));

    const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${W}><w:body>${body.join('')}
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1247" w:right="1134" w:bottom="1361" w:left="1134" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr>
</w:body></w:document>`;

    return zip([
      { name: '[Content_Types].xml', data: CONTENT_TYPES },
      { name: '_rels/.rels', data: ROOT_RELS },
      { name: 'word/_rels/document.xml.rels', data: DOC_RELS },
      { name: 'word/document.xml', data: doc },
      { name: 'word/styles.xml', data: STYLES },
    ]);
  }

  // ---------- Чтение .docx (из Word, Pages, Google Docs) ----------
  // Берётся только текст: каждый абзац — строка. Оформление, картинки и сноски не переносятся.

  async function unzipEntry(buf, wanted) {
    const v = new DataView(buf);
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
      if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('это не файл Word (.docx)');
    const count = v.getUint16(eocd + 10, true);
    let p = v.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    for (let n = 0; n < count; n++) {
      if (v.getUint32(p, true) !== 0x02014b50) break;
      const method = v.getUint16(p + 10, true);
      const size = v.getUint32(p + 20, true);
      const nameLen = v.getUint16(p + 28, true);
      const extraLen = v.getUint16(p + 30, true);
      const commentLen = v.getUint16(p + 32, true);
      const local = v.getUint32(p + 42, true);
      const name = dec.decode(new Uint8Array(buf, p + 46, nameLen));
      if (name === wanted) {
        const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
        const data = new Uint8Array(buf, start, size);
        if (method === 0) return dec.decode(data);
        if (method !== 8) throw new Error('файл сжат неизвестным способом');
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return new Response(stream).text();
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    throw new Error('в файле нет текста документа');
  }

  const WNS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

  function paragraphText(p) {
    let out = '';
    const walk = (el) => {
      for (const c of el.children) {
        if (c.namespaceURI === WNS) {
          if (c.localName === 't') out += c.textContent;
          else if (c.localName === 'tab') out += '\t';
          else if (c.localName === 'br' || c.localName === 'cr') out += '\n';
          else if (c.localName === 'p' || c.localName === 'delText' || c.localName === 'instrText') continue;
          else walk(c);
        } else if (c.localName !== 'Fallback') walk(c);
      }
    };
    walk(p);
    return out;
  }

  // → { title, text }. title — первый абзац, если он оформлен как «Заголовок» (Title).
  async function read(file) {
    const xml = await unzipEntry(await file.arrayBuffer(), 'word/document.xml');
    const dom = new DOMParser().parseFromString(xml, 'application/xml');
    if (dom.getElementsByTagName('parsererror').length) throw new Error('файл повреждён');
    // Пропускаем запасные копии надписей (mc:Fallback) и абзацы внутри других абзацев (текстовые рамки).
    const nested = (p) => { for (let a = p.parentElement; a; a = a.parentElement) if (a.localName === 'Fallback' || (a.localName === 'p' && a.namespaceURI === WNS)) return true; return false; };
    const paras = [...dom.getElementsByTagNameNS(WNS, 'p')].filter((p) => !nested(p));
    let title = '';
    const first = paras[0] && paras[0].getElementsByTagNameNS(WNS, 'pStyle')[0];
    if (first && /^title$/i.test(first.getAttributeNS(WNS, 'val') || first.getAttribute('w:val') || '')) {
      title = paragraphText(paras.shift()).trim();
    }
    return { title, text: paras.map(paragraphText).join('\n').replace(/\s+$/, '') };
  }

  return { build, read };
})();
