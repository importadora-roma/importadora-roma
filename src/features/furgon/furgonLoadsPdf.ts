import { createPdfDoc, autoTable, getLogoDataUrl } from '@/lib/pdf'
import { formatDate } from '@/lib/format'
import type { TransferItem } from '@/features/transfers/useTransfers'

export interface FurgonLoadEntry {
  items: TransferItem[]
}

export interface FurgonSaleEntry {
  items: { variant_id: string | null; quantity: number }[]
}

export interface FurgonUnloadEntry {
  items: TransferItem[]
}

// Reconciles everything that moved the van's stock in the period — loaded
// in, sold off, unloaded back — instead of only ever showing gross loads.
// A "cargas" report that counted every load but never subtracted a sale
// made the van look like it was carrying far more than it actually had
// any time fardos were loaded, some sold, then more loaded again in the
// same period: the quantity only ever went up.
export async function generateFurgonLoadsReportPdf(
  data: { loads: FurgonLoadEntry[]; sales: FurgonSaleEntry[]; unloads: FurgonUnloadEntry[] },
  context: { from: string; to: string; variantLabel: (variantId: string) => string }
) {
  const logoDataUrl = await getLogoDataUrl()
  const { doc, contentY } = createPdfDoc(
    'Reporte de movimientos del furgón',
    `${formatDate(`${context.from}T00:00:00`)} – ${formatDate(`${context.to}T00:00:00`)} · ${data.loads.length} carga${data.loads.length === 1 ? '' : 's'}`,
    { logoDataUrl }
  )

  if (data.loads.length === 0 && data.sales.length === 0 && data.unloads.length === 0) {
    doc.setFontSize(10)
    doc.setTextColor(120)
    doc.text('No hubo movimientos del furgón en este período.', 14, contentY)
    doc.save(`movimientos-furgon-${context.from}-a-${context.to}.pdf`)
    return
  }

  interface Row {
    label: string
    loaded: number
    sold: number
    unloaded: number
  }
  const byVariant = new Map<string, Row>()
  function rowFor(variantId: string | null): Row {
    const key = variantId ?? 'sin-variante'
    const entry = byVariant.get(key) ?? { label: variantId ? context.variantLabel(variantId) : 'Producto libre', loaded: 0, sold: 0, unloaded: 0 }
    byVariant.set(key, entry)
    return entry
  }

  for (const load of data.loads) {
    for (const item of load.items) rowFor(item.variant_id).loaded += item.quantity
  }
  for (const sale of data.sales) {
    for (const item of sale.items) rowFor(item.variant_id).sold += item.quantity
  }
  for (const unload of data.unloads) {
    for (const item of unload.items) rowFor(item.variant_id).unloaded += item.quantity
  }

  const rows = Array.from(byVariant.values()).sort((a, b) => b.loaded - a.loaded)
  const totals = rows.reduce(
    (acc, r) => ({ loaded: acc.loaded + r.loaded, sold: acc.sold + r.sold, unloaded: acc.unloaded + r.unloaded }),
    { loaded: 0, sold: 0, unloaded: 0 }
  )

  autoTable(doc, {
    startY: contentY,
    head: [['Producto', 'Cargado', 'Vendido', 'Descargado', 'Neto del período']],
    body: rows.map((r) => [r.label, String(r.loaded), String(r.sold), String(r.unloaded), String(r.loaded - r.sold - r.unloaded)]),
    foot: [['Total', String(totals.loaded), String(totals.sold), String(totals.unloaded), String(totals.loaded - totals.sold - totals.unloaded)]],
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
  })

  const noteY = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8
  doc.setFontSize(8)
  doc.setTextColor(130)
  doc.text(
    '"Neto del período" es el cambio durante este rango de fechas, no el stock actual del furgón — un fardo cargado\nantes del período elegido no aparece como "Cargado" aquí aunque siga en el furgón. Para el stock real en este\nmomento, usa la tabla "Fardos a bordo del furgón" en pantalla o su botón "Imprimir".',
    14,
    noteY
  )
  doc.setTextColor(0)

  doc.save(`movimientos-furgon-${context.from}-a-${context.to}.pdf`)
}
