import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Leaf, QrCode, ShoppingBag, Sparkles, Truck } from 'lucide-react';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { EstimateBadge, SourceBadge } from '../components/DataBadge';

interface InventoryLot {
  id: string;
  batch_id: string;
  total_kg: number;
  available_kg: number;
  reused_kg: number;
  sold_kg: number;
  quality_grade: string;
  age_days: number;
  peak_temp_c: number;
}

interface Listing {
  id: string;
  batch_id: string;
  society_name: string;
  society_city: string;
  title: string;
  available_kg: number;
  price_per_kg: number;
  indicative_price_per_kg: number;
  status: string;
  auto_drafted?: number;
  buyer_matches_json?: string | null;
  age_days: number;
  peak_temp_c: number;
  data_source: string;
}

interface OrderRow {
  id: string;
  batch_id: string;
  buyer_name: string;
  quantity_kg: number;
  unit_price: number;
  total_price: number;
  status: 'PLACED' | 'CONFIRMED' | 'DISPATCHED' | 'DELIVERED';
  delivery_address: string;
  created_at: string;
}

export function MarketplacePage() {
  const { user } = useAuth();
  const [lots, setLots] = useState<InventoryLot[]>([]);
  const [listings, setListings] = useState<Listing[]>([]);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [reuseLogs, setReuseLogs] = useState<Array<{ id: number; batch_id: string; quantity_kg: number; purpose: string; created_at: string }>>([]);
  const [rec, setRec] = useState<{
    indicativePricePerKg: number;
    priceRationale: string;
    recommendations: Array<{ buyerName: string; location: string; matchScorePct: number; reason: string }>;
  } | null>(null);

  const [selectedLotId, setSelectedLotId] = useState('');
  const [reuseQty, setReuseQty] = useState(1.0);
  const [reusePurpose, setReusePurpose] = useState('Society Courtyard & Terrace Gardens');
  const [listQty, setListQty] = useState(2.0);
  const [listPrice, setListPrice] = useState(28);
  const [listTitle, setListTitle] = useState('Certified Organic Society Humus');
  const [orderQty, setOrderQty] = useState<Record<string, number>>({});
  const [deliveryAddr, setDeliveryAddr] = useState('GreenRoots Plant Nursery, Dadar West, Mumbai');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const isStaff =
    user?.role === 'society_admin' || user?.role === 'operator' || user?.role === 'platform_admin';
  const canBuy =
    user?.role === 'buyer' || user?.role === 'society_admin' || user?.role === 'platform_admin';

  const load = useCallback(async () => {
    try {
      const [lstRes, ordRes] = await Promise.all([
        apiFetch<{ listings: Listing[] }>('/api/marketplace/listings'),
        apiFetch<{ orders: OrderRow[] }>('/api/orders'),
      ]);
      setListings(lstRes.listings);
      setOrders(ordRes.orders);

      if (isStaff) {
        const invRes = await apiFetch<{
          lots: InventoryLot[];
          reuseLogs: Array<{ id: number; batch_id: string; quantity_kg: number; purpose: string; created_at: string }>;
        }>('/api/inventory');
        setLots(invRes.lots);
        setReuseLogs(invRes.reuseLogs);
        if (invRes.lots.length > 0 && !selectedLotId) {
          const firstLot = invRes.lots[0];
          setSelectedLotId(firstLot.id);
          const recRes = await apiFetch<{
            indicativePricePerKg: number;
            priceRationale: string;
            recommendations: Array<{ buyerName: string; location: string; matchScorePct: number; reason: string }>;
          }>(`/api/marketplace/recommendations?lotId=${firstLot.id}`);
          setRec(recRes);
          setListPrice(recRes.indicativePricePerKg);
        }
      }
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to load marketplace' });
    }
  }, [isStaff, selectedLotId]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleReuse(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    try {
      await apiFetch('/api/inventory/reuse', {
        method: 'POST',
        body: JSON.stringify({ inventoryLotId: selectedLotId, quantityKg: Number(reuseQty), purpose: reusePurpose }),
      });
      setMsg({ ok: true, text: `Recorded ${reuseQty} kg internal society reuse.` });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Reuse error' });
    }
  }

  async function handleCreateListing(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    try {
      await apiFetch('/api/marketplace/listings', {
        method: 'POST',
        body: JSON.stringify({
          inventoryLotId: selectedLotId,
          title: listTitle,
          quantityKg: Number(listQty),
          pricePerKg: Number(listPrice),
        }),
      });
      setMsg({ ok: true, text: 'Approved compost lot listed on the circular marketplace.' });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Listing error' });
    }
  }

  async function handlePlaceOrder(listingId: string) {
    setMsg(null);
    const qty = orderQty[listingId] ?? 1;
    try {
      const res = await apiFetch<{ id: string; totalPrice: number }>('/api/orders', {
        method: 'POST',
        body: JSON.stringify({ listingId, quantityKg: Number(qty), deliveryAddress: deliveryAddr }),
      });
      setMsg({ ok: true, text: `Order ${res.id} placed (₹${res.totalPrice}). Inventory updated live.` });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Order failed' });
    }
  }

  async function publishDraft(listing: Listing) {
    setMsg(null);
    try {
      await apiFetch(`/api/marketplace/listings/${listing.id}/publish`, {
        method: 'POST',
        body: JSON.stringify({
          title: listing.title,
          pricePerKg: listing.price_per_kg,
          quantityKg: listing.available_kg,
        }),
      });
      setMsg({ ok: true, text: `Listing ${listing.id} published to Verified Marketplace.` });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Publish failed' });
    }
  }

  async function advanceOrderStatus(orderId: string, nextStatus: OrderRow['status']) {
    try {
      await apiFetch(`/api/orders/${orderId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Update failed' });
    }
  }

  return (
    <div className="space-y-4">
      <div className="surface-card p-4 sm:p-5">
        <h1 className="font-display text-xl font-bold text-[#1F3D2F]">
          Compost Inventory, Internal Reuse &amp; Circular Marketplace
        </h1>
        <p className="text-xs text-[#5A4632]">
          Only inspected, operator-approved, harvested batches can be listed · Every bag links to a verifiable QR passport.
        </p>
      </div>

      {msg && (
        <div
          className={`rounded-xl px-4 py-2.5 text-xs font-semibold ${
            msg.ok ? 'border border-[#1F3D2F] bg-[#A9BBA3]/45 text-[#1F3D2F]' : 'bg-[#A4543A] text-[#EFEBDD]'
          }`}
        >
          {msg.text}
        </div>
      )}

      {/* Society Inventory & Reuse Management (Staff only) */}
      {isStaff && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-7 surface-card p-4 space-y-3">
            <h2 className="font-display text-base font-bold text-[#1F3D2F]">
              Harvested Society Inventory Lots
            </h2>
            <div className="space-y-2">
              {lots.map((lot) => (
                <div
                  key={lot.id}
                  onClick={() => setSelectedLotId(lot.id)}
                  className={`cursor-pointer rounded-xl border p-3 text-xs ${
                    selectedLotId === lot.id
                      ? 'border-2 border-[#1F3D2F] bg-[#A9BBA3]/30'
                      : 'border-[#8FA68C] bg-[#EFEBDD]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-[#1F3D2F]">
                      {lot.id} · Batch {lot.batch_id}
                    </span>
                    <span className="font-semibold text-[#5A4632]">{lot.quality_grade}</span>
                  </div>
                  <div className="mt-1.5 grid grid-cols-4 gap-2 text-[11px]">
                    <div>Total: <strong>{lot.total_kg} kg</strong></div>
                    <div>Available: <strong>{lot.available_kg} kg</strong></div>
                    <div>Reused: <strong>{lot.reused_kg} kg</strong></div>
                    <div>Sold: <strong>{lot.sold_kg} kg</strong></div>
                  </div>
                </div>
              ))}
            </div>

            {reuseLogs.length > 0 && (
              <div className="border-t border-[#8FA68C] pt-2.5">
                <div className="text-xs font-bold text-[#5A4632] mb-1.5">Internal Society Reuse Log</div>
                {reuseLogs.slice(0, 4).map((r) => (
                  <div key={r.id} className="text-xs text-[#1F3D2F] py-0.5">
                    • <strong>{r.quantity_kg} kg</strong> ({r.batch_id}) → {r.purpose}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-5 space-y-4">
            {/* Internal Reuse Form */}
            <form onSubmit={handleReuse} className="surface-card p-4 space-y-2.5">
              <h3 className="font-display text-sm font-bold text-[#1F3D2F] flex items-center gap-1.5">
                <Leaf className="h-4 w-4" />
                Allocate for Internal Society Reuse
              </h3>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <input
                  type="number"
                  step={0.5}
                  min={0.5}
                  value={reuseQty}
                  onChange={(e) => setReuseQty(Number(e.target.value))}
                  aria-label="Reuse quantity kg"
                  className="rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 font-semibold"
                />
                <input
                  type="text"
                  value={reusePurpose}
                  onChange={(e) => setReusePurpose(e.target.value)}
                  aria-label="Reuse purpose"
                  className="col-span-2 rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5"
                />
              </div>
              <button type="submit" disabled={!selectedLotId} className="btn-sage w-full py-2 text-xs">
                Record Internal Garden Reuse
              </button>
            </form>

            {/* Publish Listing + Indicative Price Recommendation */}
            <form onSubmit={handleCreateListing} className="surface-card p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-bold text-[#1F3D2F] flex items-center gap-1.5">
                  <Sparkles className="h-4 w-4 text-[#B07A3E]" />
                  Publish Marketplace Listing
                </h3>
                <EstimateBadge label="Price Estimate" />
              </div>
              {rec && (
                <div className="rounded-lg border border-[#8FA68C] bg-[#A9BBA3]/25 p-2 text-[11px] text-[#5A4632]">
                  {rec.priceRationale}
                  {rec.recommendations[0] && (
                    <div className="mt-1 font-semibold text-[#1F3D2F]">
                      Top Match ({rec.recommendations[0].matchScorePct}% Estimate): {rec.recommendations[0].buyerName}
                    </div>
                  )}
                </div>
              )}
              <input
                type="text"
                value={listTitle}
                onChange={(e) => setListTitle(e.target.value)}
                aria-label="Listing title"
                className="w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-xs"
              />
              <div className="grid grid-cols-2 gap-2 text-xs">
                <label className="text-[#5A4632] font-semibold">
                  Qty (kg)
                  <input
                    type="number"
                    step={0.5}
                    min={0.5}
                    value={listQty}
                    onChange={(e) => setListQty(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                  />
                </label>
                <label className="text-[#5A4632] font-semibold">
                  Price (₹/kg)
                  <input
                    type="number"
                    min={5}
                    value={listPrice}
                    onChange={(e) => setListPrice(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-1.5 text-[#1F3D2F]"
                  />
                </label>
              </div>
              <button type="submit" disabled={!selectedLotId} className="btn-forest w-full py-2 text-xs">
                List Approved Compost
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Buyer Marketplace Listings */}
      <div className="surface-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#8FA68C] pb-2">
          <h2 className="font-display text-base font-bold text-[#1F3D2F] flex items-center gap-2">
            <ShoppingBag className="h-4 w-4" />
            Verified Circular Compost Marketplace
          </h2>
          {canBuy && (
            <input
              type="text"
              value={deliveryAddr}
              onChange={(e) => setDeliveryAddr(e.target.value)}
              aria-label="Delivery address"
              placeholder="Delivery address"
              className="w-full sm:w-80 rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-3 py-1 text-xs"
            />
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {listings.map((lst) => {
            const matches = lst.buyer_matches_json
              ? (JSON.parse(lst.buyer_matches_json) as {
                  priceRationale?: string;
                  topBuyers?: Array<{ buyerName: string; matchScorePct: number }>;
                })
              : null;
            return (
              <div key={lst.id} className="rounded-xl border border-[#8FA68C] bg-[#A9BBA3]/20 p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-display text-sm font-bold text-[#1F3D2F]">{lst.title}</span>
                      {lst.status === 'DRAFT' && (
                        <span className="rounded-full bg-[#B07A3E] px-2 py-0.5 text-[10px] font-bold text-[#EFEBDD]">
                          Auto-Draft · Awaiting Publish
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-[#5A4632]">
                      {lst.society_name}, {lst.society_city} · Batch {lst.batch_id}
                    </div>
                  </div>
                  <SourceBadge source={lst.data_source} compact />
                </div>

                {matches?.topBuyers && matches.topBuyers.length > 0 && lst.status === 'DRAFT' && (
                  <div className="rounded-lg border border-[#8FA68C] bg-[#EFEBDD] p-2 text-[11px] text-[#5A4632]">
                    <strong>Top Buyer Matches (Estimate):</strong>{' '}
                    {matches.topBuyers.map((b) => `${b.buyerName} (${b.matchScorePct}%)`).join(' · ')}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#1F3D2F] px-2.5 py-0.5 font-semibold text-[#EFEBDD]">
                    <CheckCircle2 className="h-3 w-3" /> Inspected &amp; Approved
                  </span>
                  <span className="rounded-full border border-[#8FA68C] bg-[#EFEBDD] px-2.5 py-0.5 font-semibold">
                    Peak {lst.peak_temp_c.toFixed(1)}°C · {lst.age_days}d Cured
                  </span>
                  <Link
                    to={`/public/batch/${lst.batch_id}`}
                    className="inline-flex items-center gap-1 font-bold text-[#1F3D2F] underline"
                  >
                    <QrCode className="h-3.5 w-3.5" /> Verify Batch QR
                  </Link>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#8FA68C]/60 pt-2.5">
                  <div>
                    <div className="font-display text-lg font-bold text-[#1F3D2F]">
                      ₹{lst.price_per_kg}/kg
                    </div>
                    <div className="flex items-center gap-1 text-[11px] text-[#5A4632]">
                      Indicative ₹{lst.indicative_price_per_kg}/kg <EstimateBadge /> · {lst.available_kg} kg left
                    </div>
                  </div>

                  {isStaff && lst.status === 'DRAFT' && (
                    <button
                      type="button"
                      onClick={() => publishDraft(lst)}
                      className="btn-forest px-3 py-1.5 text-xs"
                    >
                      Approve &amp; Publish Listing
                    </button>
                  )}

                  {canBuy && lst.available_kg > 0 && lst.status === 'ACTIVE' && (
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={0.5}
                        max={lst.available_kg}
                        step={0.5}
                        value={orderQty[lst.id] ?? 1}
                        onChange={(e) => setOrderQty({ ...orderQty, [lst.id]: Number(e.target.value) })}
                        aria-label={`Order quantity for ${lst.id}`}
                        className="w-16 rounded-lg border border-[#8FA68C] bg-[#EFEBDD] px-2 py-1.5 text-xs font-bold"
                      />
                      <button
                        type="button"
                        onClick={() => handlePlaceOrder(lst.id)}
                        className="btn-forest px-3 py-1.5 text-xs"
                      >
                        Buy Compost
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Orders & Delivery Tracking */}
      <div className="surface-card p-4 space-y-2.5">
        <h2 className="font-display text-base font-bold text-[#1F3D2F] flex items-center gap-2">
          <Truck className="h-4 w-4" />
          Orders &amp; Delivery Coordination
        </h2>
        {orders.length === 0 ? (
          <p className="text-xs text-[#5A4632]">No orders yet.</p>
        ) : (
          <div className="space-y-2">
            {orders.map((ord) => (
              <div
                key={ord.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#8FA68C] bg-[#EFEBDD] p-3 text-xs"
              >
                <div>
                  <div className="font-bold text-[#1F3D2F]">
                    {ord.id} · {ord.quantity_kg} kg (₹{ord.total_price}) · {ord.buyer_name}
                  </div>
                  <div className="text-[#5A4632]">
                    Batch {ord.batch_id} · Deliver to: {ord.delivery_address}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded-full bg-[#1F3D2F] px-2.5 py-0.5 text-[11px] font-bold text-[#EFEBDD]">
                    {ord.status}
                  </span>
                  {isStaff && ord.status !== 'DELIVERED' && (
                    <button
                      type="button"
                      onClick={() =>
                        advanceOrderStatus(
                          ord.id,
                          ord.status === 'PLACED'
                            ? 'CONFIRMED'
                            : ord.status === 'CONFIRMED'
                            ? 'DISPATCHED'
                            : 'DELIVERED'
                        )
                      }
                      className="btn-sage px-2.5 py-1 text-[11px]"
                    >
                      Advance Status
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
