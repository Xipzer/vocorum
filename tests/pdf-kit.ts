// A generic PDF written by hand: a heading and a line on each page, in Helvetica, which the file names but
// does not carry (pdf.js draws it from the app's bundled standard fonts).
export function pdf(count = 2) {
  const page = (n: number) => `BT /F1 30 Tf 72 700 Td (Page ${n} heading) Tj ET BT /F1 14 Tf 72 660 Td (This is the text of page ${n} of a generic two-page PDF.) Tj ET 0 0 0 RG 4 w 72 640 m 540 640 l S`
  const streams = Array.from({ length: count }, (_, i) => page(i + 1))
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${streams.map((_, i) => `${3 + i} 0 R`).join(' ')}] /Count ${count} >>`,
    ...streams.map((_, i) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${3 + count + i} 0 R /Resources << /Font << /F1 ${3 + 2 * count} 0 R >> >> >>`),
    ...streams.map((s) => `<< /Length ${s.length} >>\nstream\n${s}\nendstream`),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const at: number[] = []
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out)
}
