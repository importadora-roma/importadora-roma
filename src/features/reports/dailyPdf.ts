import { createPdfDoc, autoTable, getLogoDataUrl, addPieChartWithLegend, BRAND_NAVY } from '@/lib/pdf'
import { formatCLP, formatDate, formatTimeCL, formatVariantSpec, todayCL } from '@/lib/format'
import { supabase } from '@/lib/supabase'
import type { ReportSale } from './useReports'
import type { ProductProfitRow } from './useProductProfitReport'
import type { CommissionRow } from './useCommissionReport'
import type { TransferDetailRow } from '@/features/transfers/useTransferDetail'
import type { Expense } from '@/features/expenses/useExpenses'
import type { ExpenseCategory } from '@/types/database'
import type { ProductVariant } from '@/types/models'

export type DailyPdfMode = 'simple' | 'detailed'

export interface DailyReportData {
  day: string
  branchId: string
  branchName: string
  branchAddress: string | null
  sales: ReportSale[]
  payments: { payment_method: string; amount: number }[]
  productRows: ProductProfitRow[]
  commissionRows: CommissionRow[]
  expenses: Expense[]
  cogs: number
  grossMargin: number
  transferValue: number
  transferCount: number
  transferDetailRows: TransferDetailRow[]
  customerNameById: Map<string, string>
  branchNameById: Map<string, string>
  productNameById: Map<string, string>
  variantById: Map<string, ProductVariant>
}

const expenseLabels: Record<ExpenseCategory, string> = {
  sueldo: 'Sueldo',
  arriendo: 'Arriendo',
  servicios: 'Servicios',
  otro: 'Otro',
}

const PAYMENT_COLORS: Record<string, [number, number, number]> = {
  efectivo: [45, 140, 90],
  tarjeta: [59, 110, 200],
  transferencia: [200, 163, 85],
  credito: [217, 119, 6],
}

const EXPENSE_COLORS: Record<ExpenseCategory, [number, number, number]> = {
  sueldo: [16, 29, 58],
  arriendo: [200, 163, 85],
  servicios: [45, 140, 130],
  otro: [180, 90, 70],
}

const noteStyles = { fontSize: 7, textColor: [130, 130, 130] as [number, number, number], fontStyle: 'italic' as const }

interface DayCash {
  label: string
  amount: number
}

// The till total for one day. Today with an open register: what should be in
// the drawer right now (same formula as useCash.expectedNow). A past day: what
// the register(s) closed that day held. With no register at all it falls back
// to the cash actually collected in sales — labelled as such, so it can never
// be mistaken for the drawer balance.
async function fetchDayCash(branchId: string, day: string, cashSales: number): Promise<DayCash> {
  if (branchId) {
    if (day === todayCL()) {
      const { data: open } = await supabase
        .from('cash_registers')
        .select('id, opening_amount')
        .eq('branch_id', branchId)
        .eq('status', 'open')
        .maybeSingle()
      if (open) {
        const { data: movements } = await supabase.from('cash_movements').select('amount').eq('cash_register_id', open.id as string)
        const moved = (movements ?? []).reduce((s, m) => s + Number(m.amount), 0)
        return { label: 'Efectivo total en caja (caja abierta)', amount: Number(open.opening_amount) + moved }
      }
    }

    const dayStart = new Date(`${day}T00:00:00`)
    const from = new Date(dayStart.getTime() - 86400000).toISOString()
    const to = new Date(dayStart.getTime() + 2 * 86400000).toISOString()
    const { data: closed } = await supabase
      .from('cash_registers')
      .select('closed_at, expected_amount, actual_amount')
      .eq('branch_id', branchId)
      .eq('status', 'closed')
      .gte('closed_at', from)
      .lte('closed_at', to)
      .order('closed_at', { ascending: false })
    const dayFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' })
    // A branch can open/close its register more than once in the same
    // Chile day (opened, closed early by mistake, reopened); summing every
    // register that closed that day is what "the register(s) closed that
    // day held" actually means — picking just the latest one silently
    // dropped the earlier session's cash from the day's total.
    const matches = (closed ?? []).filter((r) => r.closed_at && dayFormatter.format(new Date(r.closed_at as string)) === day)
    if (matches.length > 0) {
      const amount = matches.reduce((sum, r) => sum + Number(r.actual_amount ?? r.expected_amount ?? 0), 0)
      const label = matches.length > 1 ? 'Efectivo en caja al cierre (varias cajas)' : 'Efectivo en caja al cierre'
      return { label, amount }
    }
  }
  return { label: 'Efectivo cobrado en el día (sin caja registrada)', amount: cashSales }
}

export async function generateDailyPdf(data: DailyReportData, mode: DailyPdfMode) {
  const detailed = mode === 'detailed'
  const logoDataUrl = await getLogoDataUrl()
  const { doc, contentY } = createPdfDoc(
    detailed ? 'Reporte diario (detallado)' : 'Reporte diario',
    formatDate(`${data.day}T00:00:00`),
    { logoDataUrl, branchName: data.branchName, branchAddress: data.branchAddress }
  )
  const finalY = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY

  const totalSales = data.sales.reduce((s, sale) => s + sale.total, 0)
  const byMethod: Record<string, number> = { efectivo: 0, tarjeta: 0, transferencia: 0, credito: 0 }
  for (const p of data.payments) byMethod[p.payment_method] = (byMethod[p.payment_method] ?? 0) + p.amount
  const totalExpenses = data.expenses.reduce((s, e) => s + e.amount, 0)
  const totalUnits = data.productRows.reduce((s, r) => s + r.quantity, 0)
  const cash = await fetchDayCash(data.branchId, data.day, byMethod.efectivo)

  const summary: [string, string][] = [
    ['Total ventas', formatCLP(totalSales)],
    ['Cantidad de ventas', String(data.sales.length)],
    ['Fardos vendidos (unidades)', String(totalUnits)],
    ['Efectivo', formatCLP(byMethod.efectivo)],
    ['Tarjeta', formatCLP(byMethod.tarjeta)],
    ['Transferencia', formatCLP(byMethod.transferencia)],
  ]
  if (byMethod.credito > 0) summary.push(['Crédito (por cobrar)', formatCLP(byMethod.credito)])
  summary.push(['Gastos', formatCLP(totalExpenses)])
  if (data.transferValue > 0) {
    summary.push(['Traslados a otras sucursales', `${formatCLP(data.transferValue)} (${data.transferCount})`])
  }
  if (detailed) {
    const marginPct = totalSales > 0 ? (data.grossMargin / totalSales) * 100 : 0
    summary.push(
      ['Costo (COGS)', formatCLP(data.cogs)],
      ['Margen bruto', `${formatCLP(data.grossMargin)}  (${marginPct.toFixed(1)}%)`],
      ['Utilidad neta', formatCLP(data.grossMargin - totalExpenses)]
    )
  }

  autoTable(doc, {
    startY: contentY,
    head: [['Resumen del día', '']],
    headStyles: { fillColor: BRAND_NAVY },
    body: summary,
    columnStyles: { 1: { halign: 'right' } },
  })

  // Always printed, whichever variant: the till total is the first thing
  // asked at the end of the day.
  autoTable(doc, {
    startY: finalY() + 6,
    body: [[cash.label, formatCLP(cash.amount)]],
    styles: { fontSize: 11, fontStyle: 'bold', fillColor: [241, 245, 249], textColor: BRAND_NAVY },
    columnStyles: { 1: { halign: 'right' } },
  })

  let belowSummaryY = finalY()
  if (detailed) {
    const chartsTop = finalY() + 12
    doc.setFontSize(9)
    doc.setTextColor(120)
    doc.text('Ventas por método de pago', 14, chartsTop - 3)
    doc.text('Gastos por categoría', 110, chartsTop - 3)
    doc.setTextColor(0)
    const paymentY = addPieChartWithLegend(
      doc,
      14,
      chartsTop,
      [
        { label: 'Efectivo', value: byMethod.efectivo, color: PAYMENT_COLORS.efectivo },
        { label: 'Tarjeta', value: byMethod.tarjeta, color: PAYMENT_COLORS.tarjeta },
        { label: 'Transferencia', value: byMethod.transferencia, color: PAYMENT_COLORS.transferencia },
        { label: 'Crédito', value: byMethod.credito, color: PAYMENT_COLORS.credito },
      ],
      formatCLP
    )
    const expenseY = addPieChartWithLegend(
      doc,
      110,
      chartsTop,
      (Object.keys(expenseLabels) as ExpenseCategory[]).map((c) => ({
        label: expenseLabels[c],
        value: data.expenses.filter((e) => e.category === c).reduce((s, e) => s + e.amount, 0),
        color: EXPENSE_COLORS[c],
      })),
      formatCLP
    )
    belowSummaryY = Math.max(paymentY, expenseY) - 10
  }

  // Every sale of the day, in the order it actually happened, each with its
  // own items (product, quantity, per-item note) and general note right
  // underneath it — one coherent block per customer instead of the old
  // folio-only summary row, with details scattered into separate tables
  // elsewhere in the PDF. Works the same for a sale entered retroactively
  // for a past day: it's keyed off sale_date like any other, so generating
  // this report for that day picks it up exactly the same way.
  if (data.sales.length > 0) {
    const salesByTime = [...data.sales].sort((a, b) => a.created_at.localeCompare(b.created_at))
    const itemsBySale = await fetchSaleItemsDetail(data)
    // A thin rule above each sale's first row (skipped for the very first
    // sale, right under the header already) so one sale's block reads as
    // visually distinct from the next instead of blurring together.
    const saleDividerStyles = { lineWidth: { top: 0.3 }, lineColor: [203, 213, 225] as [number, number, number] }
    autoTable(doc, {
      startY: belowSummaryY + 10,
      head: [['Hora', 'Folio', 'Cliente', 'Total', 'Producto', 'Fardos', 'Nota']],
      headStyles: { fillColor: BRAND_NAVY },
      body: salesByTime.flatMap((s, saleIdx) => {
        const items = itemsBySale.get(s.id) ?? []
        const hora = formatTimeCL(s.created_at)
        const folio = s.sale_number ?? '—'
        const cliente = s.customer_id ? data.customerNameById.get(s.customer_id) ?? '—' : '—'
        const total = formatCLP(s.total)
        const withDivider = (cells: string[]) =>
          saleIdx === 0 ? cells : cells.map((content) => ({ content, styles: saleDividerStyles }))
        const itemRows =
          items.length > 0
            ? items.map((item, idx) =>
                idx === 0
                  ? withDivider([hora, folio, cliente, total, item.label, String(item.quantity), item.note ?? ''])
                  : ['', '', '', '', item.label, String(item.quantity), item.note ?? '']
              )
            : [withDivider([hora, folio, cliente, total, '—', '—', ''])]
        const generalNoteRow = s.notes?.trim()
          ? [[{ content: `Nota general: ${s.notes}`, colSpan: 7, styles: noteStyles }]]
          : []
        return [...itemRows, ...generalNoteRow]
      }),
      columnStyles: { 3: { halign: 'right' }, 5: { halign: 'right' } },
      styles: { fontSize: 8 },
    })
    belowSummaryY = finalY()
  }

  // Product table: the simple report leaves out everything about cost.
  // Item-level notes already printed under their sale above, so this stays
  // a pure aggregate — no per-product note sub-rows duplicating them.
  doc.setFontSize(10)
  doc.setTextColor(30)
  const productsTop = belowSummaryY + 10
  doc.text('Ventas por producto', 14, productsTop - 3)
  doc.setTextColor(0)
  autoTable(doc, {
    startY: productsTop,
    head: [detailed ? ['Producto', 'Calidad', 'Fardos', 'Ingresos', 'Costo', 'Margen', 'Margen %'] : ['Producto', 'Calidad', 'Fardos', 'Ingresos']],
    headStyles: { fillColor: BRAND_NAVY },
    body: data.productRows.map((r) => {
      const label = `${r.calidad}${r.kilo ? ` ${r.kilo}kg` : ''}`
      return detailed
        ? [r.productName, label, String(r.quantity), formatCLP(r.revenue), formatCLP(r.cost), formatCLP(r.margin), `${r.marginPct.toFixed(1)}%`]
        : [r.productName, label, String(r.quantity), formatCLP(r.revenue)]
    }),
    columnStyles: detailed
      ? { 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' } }
      : { 2: { halign: 'right' }, 3: { halign: 'right' } },
    styles: { fontSize: 8 },
  })

  if (data.expenses.length > 0) {
    autoTable(doc, {
      startY: finalY() + 10,
      head: [['Gasto', 'Categoría', 'Monto']],
      headStyles: { fillColor: BRAND_NAVY },
      body: data.expenses.flatMap((e) => {
        const main = [e.description, expenseLabels[e.category], formatCLP(e.amount)]
        return e.notes?.trim() ? [main, [{ content: `Nota: ${e.notes}`, colSpan: 3, styles: noteStyles }]] : [main]
      }),
      columnStyles: { 2: { halign: 'right' } },
      styles: { fontSize: 8 },
    })
  }

  if (detailed && data.commissionRows.length > 0) {
    autoTable(doc, {
      startY: finalY() + 10,
      head: [['Vendedor', 'Ventas', 'Ingresos', '% Comisión', 'Comisión']],
      headStyles: { fillColor: BRAND_NAVY },
      body: data.commissionRows.map((r) => [r.userName, String(r.salesCount), formatCLP(r.revenue), `${r.commissionPct}%`, formatCLP(r.commission)]),
      columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
      styles: { fontSize: 8 },
    })
  }

  // Traslados last: stock sent to other branches isn't a sale of the day,
  // so it reads as a closing note, not competing with the day's sales for
  // the top of the report.
  if (data.transferDetailRows.length > 0) {
    const transfersTop = finalY() + 12
    doc.setFontSize(10)
    doc.setTextColor(30)
    doc.text('Detalle de traslados', 14, transfersTop - 3)
    doc.setTextColor(0)
    const sortedTransferRows = [...data.transferDetailRows].sort((a, b) => a.sentAt.localeCompare(b.sentAt))
    autoTable(doc, {
      startY: transfersTop,
      head: [['Hora', 'Folio', 'Destino', 'Producto', 'Fardos', 'Precio', 'Total']],
      headStyles: { fillColor: BRAND_NAVY },
      body: sortedTransferRows.map((row) => {
        const variant = row.variantId ? data.variantById.get(row.variantId) : undefined
        const productLabel = variant
          ? `${data.productNameById.get(variant.product_id) ?? '—'} — ${formatVariantSpec(variant.calidad, variant.kilo)}`
          : '—'
        return [
          formatTimeCL(row.sentAt),
          row.transferNumber ?? '—',
          data.branchNameById.get(row.destinationBranchId) ?? '—',
          productLabel,
          String(row.quantity),
          formatCLP(row.unitPrice),
          formatCLP(row.quantity * row.unitPrice),
        ]
      }),
      columnStyles: { 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' } },
      styles: { fontSize: 8 },
    })
  }

  doc.save(`reporte-diario${detailed ? '-detallado' : ''}-${data.day}.pdf`)
}

// Every active item line of the day's sales, resolved to a display label and
// grouped by sale — the raw material for the per-sale breakdown above.
async function fetchSaleItemsDetail(
  data: DailyReportData
): Promise<Map<string, { label: string; quantity: number; note: string | null }[]>> {
  const result = new Map<string, { label: string; quantity: number; note: string | null }[]>()
  if (data.sales.length === 0) return result
  const { data: rows } = await supabase
    .from('sale_items')
    .select('sale_id, variant_id, custom_name, quantity, notes')
    .in('sale_id', data.sales.map((s) => s.id))
    .eq('status', 'active')
  for (const row of rows ?? []) {
    const variantId = row.variant_id as string | null
    const variant = variantId ? data.variantById.get(variantId) : undefined
    const label = variant
      ? `${data.productNameById.get(variant.product_id) ?? '—'} — ${formatVariantSpec(variant.calidad, variant.kilo)}`
      : ((row.custom_name as string | null) ?? '—')
    const list = result.get(row.sale_id as string) ?? []
    list.push({ label, quantity: Number(row.quantity), note: (row.notes as string | null) ?? null })
    result.set(row.sale_id as string, list)
  }
  return result
}
