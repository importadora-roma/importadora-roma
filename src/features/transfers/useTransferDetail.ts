import { useCallback, useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { dateCL } from '@/lib/format'

// Pure calendar-date arithmetic (not anchored to "today"), same approach as
// addDaysCL in lib/format.ts: shifts a Y-M-D string by N days via Date.UTC
// so it's unaffected by DST or the viewing device's own timezone.
function shiftDate(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

export interface TransferDetailRow {
  transferId: string
  transferNumber: string | null
  sentAt: string
  destinationBranchId: string
  variantId: string | null
  quantity: number
  unitPrice: number
}

// Per-item detail behind useTransferValue's lump-sum total — which fardo,
// how many, and to which branch — so a traslados report can show more than
// just a total figure. Kept as a separate hook (rather than changing what
// useTransferValue returns) since several screens only ever needed the
// total and would otherwise pay for item/branch data they don't use.
export function useTransferDetail(originBranchId: string, from: string, to: string) {
  const [rows, setRows] = useState<TransferDetailRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    // Same buffered-fetch-then-filter approach as useTransferValue: sent_at
    // is a UTC instant but from/to are Chile-local calendar dates.
    let query = supabase
      .from('transfers')
      .select('id, transfer_number, sent_at, destination_branch_id')
      .gte('sent_at', `${shiftDate(from, -1)}T00:00:00Z`)
      .lte('sent_at', `${shiftDate(to, 1)}T23:59:59Z`)
      .neq('status', 'cancelado')
    if (originBranchId) query = query.eq('origin_branch_id', originBranchId)
    const { data: rawTransfers, error: transfersError } = await query
    if (transfersError) {
      setError(transfersError.message)
      setLoading(false)
      return
    }
    const transfers = (rawTransfers ?? []).filter((t) => {
      const d = dateCL(t.sent_at as string)
      return d >= from && d <= to
    })
    if (transfers.length === 0) {
      setRows([])
      setError(null)
      setLoading(false)
      return
    }
    const transferById = new Map(transfers.map((t) => [t.id as string, t]))
    const { data: items, error: itemsError } = await supabase
      .from('transfer_items')
      .select('transfer_id, variant_id, quantity, unit_price')
      .in('transfer_id', Array.from(transferById.keys()))
    if (itemsError) {
      setError(itemsError.message)
      setLoading(false)
      return
    }
    setRows(
      (items ?? []).flatMap((i) => {
        const t = transferById.get(i.transfer_id as string)
        if (!t) return []
        return [
          {
            transferId: i.transfer_id as string,
            transferNumber: (t.transfer_number as string | null) ?? null,
            sentAt: t.sent_at as string,
            destinationBranchId: t.destination_branch_id as string,
            variantId: i.variant_id as string | null,
            quantity: Number(i.quantity),
            unitPrice: Number(i.unit_price ?? 0),
          },
        ]
      })
    )
    setError(null)
    setLoading(false)
  }, [originBranchId, from, to])

  useEffect(() => {
    reload()
  }, [reload])

  return { rows, loading, error, reload }
}
