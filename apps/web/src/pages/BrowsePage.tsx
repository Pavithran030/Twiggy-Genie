import { useEffect, useState } from "react";
import { Flame, Plus, Search, ShieldAlert, Star } from "lucide-react";
import { CUISINES, type CartView, type RestaurantSummary } from "@twiggy/contracts";
import { api, formatINR, type UserProfile } from "../lib/api";

export function BrowsePage({
  profile,
  onCartUpdated
}: {
  profile: UserProfile;
  onCartUpdated: (cart: CartView) => void;
}) {
  const [query, setQuery] = useState("");
  const [cuisine, setCuisine] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [maxEta, setMaxEta] = useState("");
  const [minSpice, setMinSpice] = useState("");
  const [results, setResults] = useState<RestaurantSummary[]>([]);
  const [selectedRestId, setSelectedRestId] = useState<string | null>(null);
  const [menuData, setMenuData] = useState<Awaited<ReturnType<typeof api.getMenu>> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const runSearch = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.searchRestaurants({
        query: query || undefined,
        cuisine: cuisine || undefined,
        max_total: maxPrice ? Number(maxPrice) : undefined,
        max_eta_minutes: maxEta ? Number(maxEta) : undefined,
        min_spice: minSpice !== "" ? Number(minSpice) : undefined,
        limit: 12
      });
      setResults(res.restaurants);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to search catalog.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void runSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.address.city, profile.version]);

  const openMenu = async (restaurantId: string) => {
    setSelectedRestId(restaurantId);
    setError(null);
    try {
      const data = await api.getMenu(restaurantId);
      setMenuData(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load menu.");
    }
  };

  const handleAdd = async (dishId: string, name: string) => {
    setError(null);
    setNotice(null);
    try {
      const updated = await api.addToCart({ dish_id: dishId, quantity: 1 });
      onCartUpdated(updated);
      setNotice(`Added ${name} (${dishId}) to cart.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add dish.");
    }
  };

  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-[#29231E]">
          Eligible catalog in {profile.address.city}
        </h1>
        <p className="text-xs text-[#6A5D52]">
          Directly queries the same deterministic policy engine as Genie and /mcp ({profile.diet}
          {profile.allergens.length ? `, excluding ${profile.allergens.join(", ")}` : ""}, cap{" "}
          {formatINR(profile.default_budget_paise)}).
        </p>
      </div>

      {/* Filters */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch();
        }}
        className="mt-4 grid gap-2.5 rounded-2xl border border-[#E6D7C6] bg-white p-3.5 sm:grid-cols-2 lg:grid-cols-6"
      >
        <div className="relative lg:col-span-2">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[#6A5D52]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Dish name (e.g. dosa, biryani)"
            className="w-full rounded-xl border border-[#E6D7C6] bg-[#FFFDF9] py-2 pr-3 pl-9 text-xs"
          />
        </div>
        <select
          value={cuisine}
          onChange={(e) => setCuisine(e.target.value)}
          className="rounded-xl border border-[#E6D7C6] bg-[#FFFDF9] px-2.5 py-2 text-xs"
        >
          <option value="">All cuisines</option>
          {CUISINES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <input
          type="number"
          min={1}
          value={maxPrice}
          onChange={(e) => setMaxPrice(e.target.value)}
          placeholder="Max ₹"
          className="rounded-xl border border-[#E6D7C6] bg-[#FFFDF9] px-2.5 py-2 text-xs tabular-nums"
        />
        <input
          type="number"
          min={1}
          value={maxEta}
          onChange={(e) => setMaxEta(e.target.value)}
          placeholder="Max ETA min"
          className="rounded-xl border border-[#E6D7C6] bg-[#FFFDF9] px-2.5 py-2 text-xs tabular-nums"
        />
        <div className="flex gap-1.5">
          <select
            value={minSpice}
            onChange={(e) => setMinSpice(e.target.value)}
            className="min-w-0 flex-1 rounded-xl border border-[#E6D7C6] bg-[#FFFDF9] px-2 py-2 text-xs"
          >
            <option value="">Spice</option>
            {[0, 1, 2, 3, 4, 5].map((s) => (
              <option key={s} value={s}>
                ≥ {s}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={loading}
            className="rounded-xl bg-[#C64B2E] px-3 py-2 text-xs font-semibold text-white hover:bg-[#A63D24]"
          >
            Filter
          </button>
        </div>
      </form>

      {error && (
        <div
          role="alert"
          className="mt-3 rounded-xl border border-[#F1B4AD] bg-[#FDE8E6] p-3 text-xs text-[#B42318]"
        >
          {error}
        </div>
      )}
      {notice && (
        <div className="mt-3 rounded-xl border border-[#B8DEC9] bg-[#E6F4ED] p-3 text-xs text-[#287A56]">
          {notice}
        </div>
      )}

      {selectedRestId && menuData ? (
        <div className="mt-5">
          <button
            type="button"
            onClick={() => {
              setSelectedRestId(null);
              setMenuData(null);
            }}
            className="mb-3 text-xs font-semibold text-[#C64B2E] hover:underline"
          >
            ← Back to restaurants
          </button>
          <div className="rounded-2xl border border-[#E6D7C6] bg-white p-5">
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#E6D7C6] pb-3">
              <div>
                <h2 className="font-display text-xl font-semibold text-[#29231E]">
                  {menuData.restaurant.name} ({menuData.restaurant.restaurant_id})
                </h2>
                <p className="text-xs text-[#6A5D52]">
                  {menuData.restaurant.safe_description} · Hours {menuData.restaurant.open_hours}
                </p>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  menuData.restaurant.is_open
                    ? "bg-[#E6F4ED] text-[#287A56]"
                    : "bg-[#FDE8E6] text-[#B42318]"
                }`}
              >
                {menuData.restaurant.is_open ? "Open" : "Closed"}
              </span>
            </div>

            <div className="mt-4 grid gap-3 md:grid-cols-2">
              {menuData.dishes.map((d) => (
                <div
                  key={d.dish_id}
                  className={`flex flex-col justify-between rounded-xl border p-3.5 ${
                    d.eligible ? "border-[#E6D7C6] bg-[#FFFDF9]" : "border-[#F1B4AD] bg-[#FFF6F5]"
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold text-[#29231E]">{d.name}</div>
                        <div className="text-[11px] text-[#6A5D52]">
                          {d.dish_id} · {d.veg_type}
                          {d.jain_friendly ? " · Jain" : ""} · Spice {d.spice_level}/5 · ETA{" "}
                          {d.eta_minutes}m
                        </div>
                      </div>
                      <span className="text-sm font-bold text-[#29231E] tabular-nums">
                        ₹{d.price}
                      </span>
                    </div>
                    {d.allergens.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {d.allergens.map((a) => (
                          <span
                            key={a}
                            className="rounded bg-[#FAF1E6] px-1.5 py-0.5 text-[10px] font-medium text-[#6A5D52]"
                          >
                            {a}
                          </span>
                        ))}
                      </div>
                    )}
                    {!d.eligible && d.blocked_reasons.length > 0 && (
                      <div className="mt-2 flex items-start gap-1 text-[11px] text-[#B42318]">
                        <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>{d.blocked_reasons[0]}</span>
                      </div>
                    )}
                  </div>
                  <div className="mt-3 flex items-center justify-between">
                    <span className="flex items-center gap-1 text-[11px] text-[#6A5D52] tabular-nums">
                      <Star className="h-3 w-3 fill-[#D97706] text-[#D97706]" />
                      {d.rating.toFixed(1)}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleAdd(d.dish_id, d.name)}
                      className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                        d.eligible
                          ? "bg-[#C64B2E] text-white hover:bg-[#A63D24]"
                          : "border border-[#F1B4AD] bg-white text-[#B42318] hover:bg-[#FDE8E6]"
                      }`}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {d.eligible ? "Add" : "Try add (blocked)"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-5 grid gap-4 md:grid-cols-2">
          {results.map((r) => (
            <div key={r.restaurant_id} className="rounded-2xl border border-[#E6D7C6] bg-white p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#29231E]">
                    {r.name} <span className="font-normal text-[#6A5D52]">({r.restaurant_id})</span>
                  </h2>
                  <p className="text-[11px] text-[#6A5D52]">
                    {r.cuisine} · ETA from {r.eta_minutes} min · {r.distance_km} km
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 rounded-full bg-[#FAF1E6] px-2 py-0.5 text-[11px] font-semibold tabular-nums">
                  <Star className="h-3 w-3 fill-[#D97706] text-[#D97706]" />
                  {r.rating.toFixed(1)}
                </span>
              </div>

              <ul className="mt-3 space-y-2 border-t border-[#E6D7C6]/60 pt-3">
                {r.matched_dishes.map((d) => (
                  <li key={d.dish_id} className="flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[#29231E]">{d.name}</div>
                      <div className="flex items-center gap-2 text-[11px] text-[#6A5D52]">
                        <span>{d.dish_id}</span>
                        <span>₹{d.price}</span>
                        <span className="inline-flex items-center gap-0.5">
                          <Flame className="h-3 w-3 text-[#C64B2E]" />
                          {d.spice_level}/5
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleAdd(d.dish_id, d.name)}
                      className="shrink-0 rounded-lg bg-[#C64B2E] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#A63D24]"
                    >
                      Add
                    </button>
                  </li>
                ))}
              </ul>

              <button
                type="button"
                onClick={() => openMenu(r.restaurant_id)}
                className="mt-3 w-full rounded-xl border border-[#E6D7C6] bg-[#FAF1E6]/60 py-1.5 text-xs font-semibold text-[#29231E] hover:bg-[#FAF1E6]"
              >
                View full menu
              </button>
            </div>
          ))}
          {!loading && results.length === 0 && (
            <div className="col-span-full rounded-2xl border border-dashed border-[#D8C5B0] bg-white p-8 text-center text-xs text-[#6A5D52]">
              No open restaurants had eligible dishes matching those filters under your current
              safety profile.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
