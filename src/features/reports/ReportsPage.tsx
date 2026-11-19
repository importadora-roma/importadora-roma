import { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Download, Package } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Input, Select } from '@/components/ui/Input'
import { formatCLP, formatDate, formatVariantSpec, todayCL } from '@/lib/format'
import { createPdfDoc, autoTable, getLogoDataUrl, addPieChartWithLegend } from '@/lib/pdf'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/authStore'
import { useEffectiveBranch } from '@/hooks/useEffectiveBranch'
import { useCustomers } from '@/features/customers/useCustomers'
import { useProducts } from '@/features/products/useProducts'
import { useReports } from './useReports'
import { DailyReportButtons } from './DailyReportButtons'
import { useProfitReport } from './useProfitReport'
import { useProductProfitReport } from './useProductProfitReport'
import { useCommissionReport } from './useCommissionReport'
import { useExpenses } from '@/features/expenses/useExpenses'
import { useTransferValue } from '@/features/transfers/useTransferValue'
import { useTransferDetail } from '@/features/transfers/useTransferDetail'
import type { PaymentMethod, ExpenseCategory } from '@/types/database'

const categoryLabels: Record<ExpenseCategory, string> = {
  sueldo: 'Sueldo',
  arriendo: 'Arriendo',
  servicios: 'Servicios',
  otro: 'Otro',
}

const PAYMENT_COLORS: Record<PaymentMethod, [number, number, number]> = {
  efectivo: [45, 140, 90],
  tarjeta: [59, 110, 200],
  transferencia: [200, 163, 85],
}

const EXPENSE_COLORS: Record<ExpenseCategory, [number, number, number]> = {
  sueldo: [16, 29, 58],
  arriendo: [200, 163, 85],
  servicios: [45, 140, 130],
  otro: [180, 90, 70],
}

function startOfMonth(): string {
  const [y, m] = todayCL().split('-')
  return `${y}-${m}-01`
}

export function ReportsPage() {
  const profile = useAuthStore((s) => s.profile)
  const { branchId: activeBranchId, branches } = useEffectiveBranch()
  const [branchId, setBranchId] = useState(activeBranchId)
  const [from, setFrom] = useState(startOfMonth())
  const [to, setTo] = useState(todayCL())
  const [reportDay, setReportDay] = useState(todayCL())

  const { sales, payments, loading, error } = useReports(branchId, from, to)
  const { customers } = useCustomers()
  const { products, variants } = useProducts()
  const { cogs, grossMargin, loading: loadingMargin } = useProfitReport(branchId, from, to)
  const { expenses, total: totalExpenses, loading: loadingExpenses } = useExpenses(branchId, from, to)
  const { total: transferValue, transferCount, loading: loadingTransfers } = useTransferValue(branchId, from, to)
  const { rows: transferDetailRows, loading: loadingTransferDetail } = useTransferDetail(branchId, from, to)
  const { rows: productRows, loading: loadingProducts } = useProductProfitReport(branchId, from, to)
  const { rows: commissionRows } = useCommissionReport(branchId, from, to)

  const totalUnitsSold = useMemo(() => productRows.reduce((s, r) => s + r.quantity, 0), [productRows])

  const totalsByMethod = useMemo(() => {
    const totals: Record<PaymentMethod, number> = { efectivo: 0, tarjeta: 0, transferencia: 0 }
    for (const p of payments) totals[p.payment_method] += p.amount
    return totals
  }, [payments])

  const expensesByCategory = useMemo(() => {
    const totals: Record<ExpenseCategory, number> = { sueldo: 0, arriendo: 0, servicios: 0, otro: 0 }
    for (const e of expenses) totals[e.category] += e.amount
    return totals
  }, [expenses])

  const grandTotal = sales.reduce((s, sale) => s + sale.total, 0)
  const netProfit = grossMargin - totalExpenses

  const dailyTotals = useMemo(() => {
    const map = new Map<string, number>()
    for (const sale of sales) {
      const day = sale.sale_date
      map.set(day, (map.get(day) ?? 0) + sale.total)
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, total]) => ({ date: formatDate(`${date}T00:00:00`), total }))
  }, [sales])

  const customerNameById = useMemo(() => new Map(customers.map((c) => [c.id, c.name])), [customers])
  const branchNameById = useMemo(() => new Map(branches.map((b) => [b.id, b.name])), [branches])
  const productNameById = useMemo(() => new Map(products.map((p) => [p.id, p.name])), [products])
  const variantById = useMemo(() => new Map(variants.map((v) => [v.id, v])), [variants])

  function variantLabel(variantId: string | null): string {
    if (!variantId) return '—'
    const variant = variantById.get(variantId)
    if (!variant) return '—'
    return `${productNameById.get(variant.product_id) ?? '—'} — ${formatVariantSpec(variant.calidad, variant.kilo)}`
  }

  const selectedBranch = branchId ? branches.find((b) => b.id === branchId) : null
  const branchName = selectedBranch?.name ?? 'Todas las sucursales'

  async function exportPdf() {
    const logoDataUrl = await getLogoDataUrl()
    const { doc, contentY } = createPdfDoc(
      'Reporte mensual',
      `${formatDate(`${from}T00:00:00`)} - ${formatDate(`${to}T00:00:00`)}`,
      { logoDataUrl, branchName, branchAddress: selectedBranch?.address }
    )
    const finalY = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY

    const marginPct = grandTotal > 0 ? (grossMargin / grandTotal) * 100 : 0

    autoTable(doc, {
      startY: contentY,
      head: [['Resumen general', '']],
      headStyles: { fillColor: [16, 29, 58] },
      body: [
        ['Total ventas', formatCLP(grandTotal)],
        ['Cantidad de ventas', String(sales.length)],
        ['Fardos vendidos (unidades)', String(totalUnitsSold)],
        ['Costo (COGS)', formatCLP(cogs)],
        ['Margen bruto', `${formatCLP(grossMargin)}  (${marginPct.toFixed(1)}%)`],
        ['Gastos', formatCLP(totalExpenses)],
        ['Utilidad neta', formatCLP(netProfit)],
        [
          'Traslados enviados a otras sucursales',
          `${formatCLP(transferValue)} (${transferCount} traslado${transferCount === 1 ? '' : 's'})`,
        ],
      ],
      columnStyles: { 1: { halign: 'right' } },
    })

    // Two donut charts side by side: how the sale was paid, and where the
    // gastos went — the numbers already exist in the table above, but a
    // shape reads faster than a column of pesos when skimming a printout.
    const chartsTop = finalY() + 10
    const paymentY = addPieChartWithLegend(
      doc,
      14,
      chartsTop,
      [
        { label: 'Efectivo', value: totalsByMethod.efectivo, color: PAYMENT_COLORS.efectivo },
        { label: 'Tarjeta', value: totalsByMethod.tarjeta, color: PAYMENT_COLORS.tarjeta },
        { label: 'Transferencia', value: totalsByMethod.transferencia, color: PAYMENT_COLORS.transferencia },
      ],
      formatCLP
    )
    const expenseY = addPieChartWithLegend(
      doc,
      110,
      chartsTop,
      (Object.keys(categoryLabels) as ExpenseCategory[]).map((c) => ({
        label: categoryLabels[c],
        value: expensesByCategory[c],
        color: EXPENSE_COLORS[c],
      })),
      formatCLP
    )
    doc.setFontSize(9)
    doc.setTextColor(120)
    doc.text('Ventas por método de pago', 14, chartsTop - 3)
    doc.text('Gastos por categoría', 110, chartsTop - 3)
    doc.setTextColor(0)

    autoTable(doc, {
      startY: Math.max(paymentY, expenseY, chartsTop + 20),
      head: [['Gastos por categoría', 'Monto']],
      headStyles: { fillColor: [16, 29, 58] },
      body: (Object.keys(categoryLabels) as ExpenseCategory[]).map((c) => [categoryLabels[c], formatCLP(expensesByCategory[c])]),
      columnStyles: { 1: { halign: 'right' } },
    })

    // The "Traslados enviados a otras sucursales" line in the summary above
    // is only a total — this table is the detail behind it: which fardo,
    // how many, to which branch, instead of just a lump sum.
    if (transferDetailRows.length > 0) {
      const transfersTop = finalY() + 12
      doc.setFontSize(10)
      doc.setTextColor(30)
      doc.text('Detalle de traslados', 14, transfersTop - 4)
      doc.setTextColor(0)
      const sortedTransferRows = [...transferDetailRows].sort((a, b) => a.sentAt.localeCompare(b.sentAt))
      autoTable(doc, {
        startY: transfersTop,
        head: [['Fecha', 'Folio', 'Destino', 'Producto', 'Cantidad', 'Precio', 'Total']],
        headStyles: { fillColor: [16, 29, 58] },
        body: sortedTransferRows.map((row) => [
          formatDate(row.sentAt),
          row.transferNumber ?? '—',
          branchNameById.get(row.destinationBranchId) ?? '—',
          variantLabel(row.variantId),
          String(row.quantity),
          formatCLP(row.unitPrice),
          formatCLP(row.quantity * row.unitPrice),
        ]),
        columnStyles: { 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' } },
        styles: { fontSize: 7 },
      })
    }

    const noteStyles = { fontSize: 7, textColor: [130, 130, 130] as [number, number, number], fontStyle: 'italic' as const }

    // One query covers both needs below: each product line's notes (grouped
    // by the same variant/custom-name key useProductProfitReport uses, so a
    // note lands under the row it belongs to) and the per-sale item detail
    // table — every fardo attributed to the actual sale/customer it belongs
    // to, instead of only ever showing up folded into the period's totals.
    const saleById = new Map(sales.map((s) => [s.id, s]))
    const { data: allItemRows } = sales.length
      ? await supabase
          .from('sale_items')
          .select('sale_id, variant_id, custom_name, quantity, sold_price, notes')
          .in('sale_id', sales.map((s) => s.id))
          .eq('status', 'active')
      : { data: [] }

    const notesByProductKey = new Map<string, { folio: string; note: string }[]>()
    for (const row of allItemRows ?? []) {
      if (!row.notes) continue
      const key = (row.variant_id as string | null) ?? `custom:${row.custom_name as string | null}`
      const list = notesByProductKey.get(key) ?? []
      list.push({ folio: saleById.get(row.sale_id as string)?.sale_number ?? '—', note: row.notes as string })
      notesByProductKey.set(key, list)
    }

    if (allItemRows && allItemRows.length > 0) {
      const detailTop = finalY() + 12
      doc.setFontSize(10)
      doc.setTextColor(30)
      doc.text('Detalle de ventas', 14, detailTop - 4)
      doc.setTextColor(0)
      const sortedItemRows = [...allItemRows].sort((a, b) => {
        const saleA = saleById.get(a.sale_id as string)
        const saleB = saleById.get(b.sale_id as string)
        return (saleA?.created_at ?? '').localeCompare(saleB?.created_at ?? '')
      })
      autoTable(doc, {
        startY: detailTop,
        head: [['Folio', 'Fecha', 'Cliente', 'Producto', 'Calidad', 'Fardos', 'Precio']],
        headStyles: { fillColor: [16, 29, 58] },
        body: sortedItemRows.map((row) => {
          const sale = saleById.get(row.sale_id as string)
          const variantId = row.variant_id as string | null
          const variant = variantId ? variantById.get(variantId) : undefined
          return [
            sale?.sale_number ?? '—',
            sale ? formatDate(`${sale.sale_date}T00:00:00`) : '—',
            sale?.customer_id ? customerNameById.get(sale.customer_id) ?? '—' : '—',
            (row.custom_name as string | null) ?? (variant ? productNameById.get(variant.product_id) ?? '—' : '—'),
            variant ? formatVariantSpec(variant.calidad, variant.kilo) : '—',
            String(row.quantity),
            formatCLP(Number(row.sold_price)),
          ]
        }),
        columnStyles: { 5: { halign: 'right' }, 6: { halign: 'right' } },
        styles: { fontSize: 7 },
      })
    }

    const productsTableTop = finalY() + 12
    doc.setFontSize(10)
    doc.setTextColor(30)
    doc.text('Ventas por producto', 14, productsTableTop - 4)
    doc.setTextColor(0)
    autoTable(doc, {
      startY: productsTableTop,
      head: [['Producto', 'Calidad', 'Fardos', 'Ingresos', 'Costo', 'Margen', 'Margen %']],
      headStyles: { fillColor: [16, 29, 58] },
      body: productRows.flatMap((r) => {
        const mainRow = [
          r.productName,
          `${r.calidad}${r.kilo ? ` ${r.kilo}kg` : ''}`,
          String(r.quantity),
          formatCLP(r.revenue),
          formatCLP(r.cost),
          formatCLP(r.margin),
          `${r.marginPct.toFixed(1)}%`,
        ]
        const notes = notesByProductKey.get(r.variantId) ?? []
        if (notes.length === 0) return [mainRow]
        return [
          mainRow,
          ...notes.map((n) => [{ content: `Nota (venta ${n.folio}): ${n.note}`, colSpan: 7, styles: noteStyles }]),
        ]
      }),
      columnStyles: { 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' } },
      styles: { fontSize: 8 },
    })

    if (commissionRows.length > 0) {
      autoTable(doc, {
        startY: finalY() + 10,
        head: [['Vendedor', 'Ventas', 'Ingresos', '% Comisión', 'Comisión']],
        headStyles: { fillColor: [16, 29, 58] },
        body: commissionRows.map((r) => [r.userName, String(r.salesCount), formatCLP(r.revenue), `${r.commissionPct}%`, formatCLP(r.commission)]),
        columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
      })
    }

    autoTable(doc, {
      startY: finalY() + 10,
      head: [['Fecha', 'Total del día']],
      headStyles: { fillColor: [16, 29, 58] },
      body: dailyTotals.map((d) => [d.date, formatCLP(d.total)]),
      columnStyles: { 1: { halign: 'right' } },
    })

    // Product-level notes already printed as sub-rows under "Ventas por
    // producto" above. This section only covers a sale's own general note
    // (not tied to any one product line), so it stays short and separate.
    const salesWithGeneralNote = sales.filter((s) => s.notes?.trim())

    if (salesWithGeneralNote.length > 0) {
      const notesTop = finalY() + 12
      doc.setFontSize(10)
      doc.setTextColor(30)
      doc.text('Ventas con nota general', 14, notesTop - 4)
      doc.setTextColor(0)
      const notesBody = salesWithGeneralNote.flatMap((s) => [
        [
          s.sale_number ?? '—',
          formatDate(`${s.sale_date}T00:00:00`),
          s.customer_id ? customerNameById.get(s.customer_id) ?? '—' : '—',
          formatCLP(s.total),
        ],
        [{ content: `Nota: ${s.notes}`, colSpan: 4, styles: noteStyles }],
      ])
      autoTable(doc, {
        startY: notesTop,
        head: [['Folio', 'Fecha', 'Cliente', 'Total']],
        headStyles: { fillColor: [16, 29, 58] },
        body: notesBody,
        styles: { fontSize: 8 },
        columnStyles: { 3: { halign: 'right' } },
      })
    }

    doc.save(`reporte-mensual-${from}-a-${to}.pdf`)
  }

  return (
    <div>
      <h1 className="text-2xl font-semibold text-slate-900">Reportes</h1>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <Select label="Sucursal" value={branchId} onChange={(e) => setBranchId(e.target.value)} className="max-w-xs">
          {profile?.role === 'admin' && <option value="">Todas las sucursales</option>}
          {branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </Select>
        <Input label="Desde" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <Input label="Hasta" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        <Button variant="secondary" onClick={exportPdf} disabled={loading || sales.length === 0}>
          <Download size={16} />
          Exportar PDF
        </Button>
      </div>

      <div className="mt-4 flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white shadow-sm p-4">
        <Input label="Reporte diario — día" type="date" max={todayCL()} value={reportDay} onChange={(e) => setReportDay(e.target.value)} />
        {reportDay && <DailyReportButtons branchId={branchId} day={reportDay} />}
      </div>

      {error && <p className="mt-4 text-sm text-red-600">{error}</p>}

      <div className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-5">
        <div className="rounded-lg border border-slate-200 bg-white shadow-sm p-4">
          <p className="text-xs uppercase text-slate-500">Total ventas</p>
          <p className="mt-1 text-xl font-semibold text-slate-900">{formatCLP(grandTotal)}</p>
          <p className="text-xs text-slate-400">
            {sales.length} ventas · {loadingProducts ? '—' : totalUnitsSold} fardos
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white shadow-sm p-4">
          <div className="flex items-center gap-1 text-xs uppercase text-slate-500">
            <Package size={12} />
            Fardos vendidos
          </div>
          <p className="mt-1 text-xl font-semibold text-slate-900">{loadingProducts ? '—' : totalUnitsSold}</p>
          <p className="text-xs text-slate-400">{productRows.length} producto{productRows.length === 1 ? '' : 's'} distintos</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white shadow-sm p-4">
          <p className="text-xs uppercase text-slate-500">Efectivo</p>
          <p className="mt-1 text-xl font-semibold text-slate-900">{formatCLP(totalsByMethod.efectivo)}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white shadow-sm p-4">
          <p className="text-xs uppercase text-slate-500">Tarjeta</p>
          <p className="mt-1 text-xl font-semibold text-slate-900">{formatCLP(totalsByMethod.tarjeta)}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white shadow-sm p-4">
          <p className="text-xs uppercase text-slate-500">Transferencia (pago)</p>
          <p className="mt-1 text-xl font-semibold text-slate-900">{formatCLP(totalsByMethod.transferencia)}</p>
        </div>
      </div>

      <div className="mt-8">
        <p className="text-sm font-medium text-slate-700">Resumen del período</p>
        <p className="mt-1 text-xs text-slate-400">Ventas menos costo y gastos — la utilidad real, no solo lo vendido.</p>
        <div className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div className="rounded-lg border border-slate-200 bg-white shadow-sm p-4">
            <p className="text-xs uppercase text-slate-500">Costo (COGS)</p>
            <p className="mt-1 text-xl font-semibold text-slate-900">{loadingMargin ? '—' : formatCLP(cogs)}</p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white shadow-sm p-4">
            <p className="text-xs uppercase text-slate-500">Margen bruto</p>
            <p className="mt-1 text-xl font-semibold text-slate-900">{loadingMargin ? '—' : formatCLP(grossMargin)}</p>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white shadow-sm p-4">
            <p className="text-xs uppercase text-slate-500">Gastos</p>
            <p className="mt-1 text-xl font-semibold text-slate-900">{loadingExpenses ? '—' : formatCLP(totalExpenses)}</p>
          </div>
          <div className={`rounded-lg border p-4 ${netProfit >= 0 ? 'border-green-200 bg-green-50' : 'border-red-200 bg-red-50'}`}>
            <p className={`text-xs uppercase ${netProfit >= 0 ? 'text-green-600' : 'text-red-600'}`}>Utilidad neta</p>
            <p className={`mt-1 text-xl font-semibold ${netProfit >= 0 ? 'text-green-800' : 'text-red-800'}`}>
              {loadingMargin || loadingExpenses ? '—' : formatCLP(netProfit)}
            </p>
          </div>
        </div>
      </div>

      <div className="mt-6 rounded-lg border border-slate-200 bg-white shadow-sm p-4">
        <p className="text-xs uppercase text-slate-500">Traslados a otras sucursales</p>
        <p className="mt-1 text-xl font-semibold text-slate-900">{loadingTransfers ? '—' : formatCLP(transferValue)}</p>
        <p className="text-xs text-slate-400">
          {loadingTransfers
            ? ''
            : `${transferCount} traslado${transferCount === 1 ? '' : 's'} ${transferCount === 1 ? 'enviado' : 'enviados'} — no cuenta como venta`}
        </p>
      </div>

      {transferDetailRows.length > 0 && (
        <div className="mt-6 overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
          <p className="px-4 pt-4 text-sm font-medium text-slate-700">Detalle de traslados</p>
          <table className="mt-2 w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2">Fecha</th>
                <th className="px-4 py-2">Folio</th>
                <th className="px-4 py-2">Destino</th>
                <th className="px-4 py-2">Producto</th>
                <th className="px-4 py-2 text-right">Fardos</th>
                <th className="px-4 py-2 text-right">Precio</th>
                <th className="px-4 py-2 text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loadingTransferDetail ? (
                <tr>
                  <td colSpan={7} className="px-4 py-4 text-center text-slate-400">
                    Cargando...
                  </td>
                </tr>
              ) : (
                [...transferDetailRows]
                  .sort((a, b) => a.sentAt.localeCompare(b.sentAt))
                  .map((row, i) => (
                    <tr key={`${row.transferId}-${i}`}>
                      <td className="px-4 py-2 text-slate-500">{formatDate(row.sentAt)}</td>
                      <td className="px-4 py-2 text-slate-500">{row.transferNumber ?? '—'}</td>
                      <td className="px-4 py-2 text-slate-600">{branchNameById.get(row.destinationBranchId) ?? '—'}</td>
                      <td className="px-4 py-2 text-slate-900">{variantLabel(row.variantId)}</td>
                      <td className="px-4 py-2 text-right">{row.quantity}</td>
                      <td className="px-4 py-2 text-right">{formatCLP(row.unitPrice)}</td>
                      <td className="px-4 py-2 text-right font-medium">{formatCLP(row.quantity * row.unitPrice)}</td>
                    </tr>
                  ))
              )}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-6 overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
        <p className="px-4 pt-4 text-sm font-medium text-slate-700">Gastos por categoría</p>
        <table className="mt-2 w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              <th className="px-4 py-2">Categoría</th>
              <th className="px-4 py-2">Monto</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loadingExpenses ? (
              <tr>
                <td colSpan={2} className="px-4 py-4 text-center text-slate-400">
                  Cargando...
                </td>
              </tr>
            ) : totalExpenses === 0 ? (
              <tr>
                <td colSpan={2} className="px-4 py-4 text-center text-slate-400">
                  Sin gastos registrados en este período.
                </td>
              </tr>
            ) : (
              (Object.keys(categoryLabels) as ExpenseCategory[])
                .filter((c) => expensesByCategory[c] > 0)
                .map((c) => (
                  <tr key={c}>
                    <td className="px-4 py-2 text-slate-600">{categoryLabels[c]}</td>
                    <td className="px-4 py-2 font-medium text-slate-900">{formatCLP(expensesByCategory[c])}</td>
                  </tr>
                ))
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-6 rounded-lg border border-slate-200 bg-white shadow-sm p-4">
        <p className="mb-4 text-sm font-medium text-slate-700">Ventas por día</p>
        {loading ? (
          <p className="py-10 text-center text-sm text-slate-400">Cargando...</p>
        ) : dailyTotals.length === 0 ? (
          <p className="py-10 text-center text-sm text-slate-400">Sin ventas en el rango seleccionado.</p>
        ) : (
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={dailyTotals}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="date" tick={{ fontSize: 12 }} />
              <YAxis tick={{ fontSize: 12 }} tickFormatter={(v) => formatCLP(v)} width={90} />
              <Tooltip formatter={(v) => formatCLP(Number(v))} />
              <Bar dataKey="total" fill="#0f172a" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  )
}
