import { useEffect, useState, useCallback } from "react";
import { io } from "socket.io-client";
import { Activity, ShieldAlert, Radio, Database, Wallet } from "lucide-react";

const apiOrigin = window.location.port === "5173" ? "http://localhost:4000" : window.location.origin;
const socket = io(apiOrigin);
const PAGE_SIZE = 15;

export default function App() {
  const [state, setState] = useState(null);
  const [signals, setSignals] = useState([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalSignals, setTotalSignals] = useState(0);
  const [loadingPage, setLoadingPage] = useState(false);
  const [closing, setClosing] = useState(false);

  const fetchSignalsPage = useCallback(async (targetPage) => {
    setLoadingPage(true);
    try {
      const res = await fetch(`${apiOrigin}/api/signals?page=${targetPage}&limit=${PAGE_SIZE}`);
      const data = await res.json();
      setSignals(data.signals || []);
      setPage(data.pagination?.page || targetPage);
      setTotalPages(data.pagination?.totalPages || 1);
      setTotalSignals(data.pagination?.total ?? (data.signals?.length || 0));
    } catch {
      // keep existing rows on transient error
    } finally {
      setLoadingPage(false);
    }
  }, []);

  useEffect(() => {
    fetch(`${apiOrigin}/api/status`)
      .then((r) => r.json())
      .then((d) => setState(d.state))
      .catch(() => {});

    void fetchSignalsPage(page);
  }, [page, fetchSignalsPage]);

  useEffect(() => {
    const onState = (s) => setState(s);
    const onHeartbeat = (h) => setState(h.state);
    const onSignalNew = () => {
      if (page === 1) {
        void fetchSignalsPage(1);
      } else {
        setTotalSignals((prev) => prev + 1);
      }
    };
    const onSignalUpdate = (doc) => {
      setSignals((prev) => prev.map((x) => (x._id === doc._id ? doc : x)));
    };

    socket.on("state:update", onState);
    socket.on("heartbeat", onHeartbeat);
    socket.on("signal:new", onSignalNew);
    socket.on("signal:update", onSignalUpdate);

    return () => {
      socket.off("state:update", onState);
      socket.off("heartbeat", onHeartbeat);
      socket.off("signal:new", onSignalNew);
      socket.off("signal:update", onSignalUpdate);
    };
  }, [page, fetchSignalsPage]);

  async function toggleKillSwitch() {
    const next = !(state?.killSwitch);
    const res = await fetch(`${apiOrigin}/api/kill-switch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: next }),
    });
    const data = await res.json();
    setState((prev) => ({ ...(prev || {}), killSwitch: data.killSwitch }));
  }

  async function closePosition(fraction) {
    setClosing(true);
    try {
      const res = await fetch(`${apiOrigin}/api/position/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fraction }),
      });
      const data = await res.json();
      console.log("Close result:", data);
    } finally {
      setClosing(false);
    }
  }

  const balance = state?.futuresBalance;
  const availableInr =
    typeof balance?.available === "number" ? `₹${balance.available.toFixed(2)}` : "—";
  const lockedInr =
    typeof balance?.locked === "number" && balance.locked > 0
      ? `Locked ₹${balance.locked.toFixed(2)}`
      : "Futures INR";

  return (
    <div className="min-h-screen bg-[#f6f5f0] text-zinc-900 p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 bg-white border border-zinc-200 rounded-xl p-5 shadow-xs">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">DCX Copy Trader 1</h1>
            <p className="text-sm text-zinc-500">XAUUSD Execution Monitor · Atlas + teleproto + DeepSeek</p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <span
              className={`px-3 py-1 rounded-full text-xs font-medium border ${
                state?.tradingEnabled
                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                  : "bg-amber-50 text-amber-700 border-amber-200"
              }`}
            >
              {state?.tradingEnabled ? "LIVE EXECUTION ON" : "DRY-RUN (TRADING_ENABLED=false)"}
            </span>
            <button
              onClick={() => closePosition(0.5)}
              disabled={closing}
              className="px-3 py-1.5 rounded-lg text-xs font-medium border bg-zinc-50 text-zinc-800 border-zinc-300 hover:bg-zinc-100 cursor-pointer disabled:opacity-50"
            >
              Close 50%
            </button>
            <button
              onClick={() => closePosition(1)}
              disabled={closing}
              className="px-3 py-1.5 rounded-lg text-xs font-medium border bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
            >
              Close Full
            </button>
            <button
              onClick={toggleKillSwitch}
              className={`px-3.5 py-1.5 rounded-lg text-sm font-medium border cursor-pointer ${
                state?.killSwitch
                  ? "bg-red-600 text-white border-red-600"
                  : "bg-zinc-100 text-zinc-800 border-zinc-300"
              }`}
            >
              {state?.killSwitch ? "Kill Switch: ACTIVE" : "Kill Switch: OFF"}
            </button>
          </div>
        </header>

        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="bg-white border border-zinc-200 rounded-xl p-4 flex items-center gap-3">
            <Radio className="w-5 h-5 text-zinc-600" />
            <div>
              <div className="text-xs text-zinc-500">Telegram</div>
              <div className="font-medium">{state?.telegramConnected ? "Connected" : "Disconnected"}</div>
            </div>
          </div>
          <div className="bg-white border border-zinc-200 rounded-xl p-4 flex items-center gap-3">
            <Database className="w-5 h-5 text-zinc-600" />
            <div>
              <div className="text-xs text-zinc-500">MongoDB Atlas</div>
              <div className="font-medium">{state?.mongoConnected ? "Connected" : "Disconnected"}</div>
            </div>
          </div>
          <div className="bg-white border border-zinc-200 rounded-xl p-4 flex items-center gap-3">
            <Activity className="w-5 h-5 text-zinc-600" />
            <div>
              <div className="text-xs text-zinc-500">Last Heartbeat</div>
              <div className="font-medium text-sm">
                {state?.lastHeartbeat ? new Date(state.lastHeartbeat).toLocaleTimeString() : "—"}
              </div>
            </div>
          </div>
          <div className="bg-white border border-zinc-200 rounded-xl p-4 flex items-center gap-3">
            <Wallet className="w-5 h-5 text-zinc-600" />
            <div>
              <div className="text-xs text-zinc-500">CoinDCX Balance</div>
              <div className="font-medium">{availableInr}</div>
              <div className="text-[11px] text-zinc-400">{lockedInr}</div>
            </div>
          </div>
          <div className="bg-white border border-zinc-200 rounded-xl p-4 flex items-center gap-3">
            <ShieldAlert className="w-5 h-5 text-zinc-600" />
            <div>
              <div className="text-xs text-zinc-500">Signals Logged</div>
              <div className="font-medium">{totalSignals}</div>
            </div>
          </div>
        </section>

        <section className="bg-white border border-zinc-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-zinc-200 flex items-center justify-between">
            <span className="font-medium text-sm">Recent Telegram Signals &amp; Decisions</span>
            <span className="text-xs text-zinc-500">
              {totalSignals} total · Page {page} of {totalPages}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-zinc-50 text-zinc-500 text-xs uppercase border-b border-zinc-200">
                <tr>
                  <th className="py-2.5 px-4">Type</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">TP (N-2)</th>
                  <th className="py-2.5 px-4">Layers (50/50)</th>
                  <th className="py-2.5 px-4">Reason</th>
                  <th className="py-2.5 px-4">Message</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {signals.map((s) => (
                  <tr key={s._id || s.telegramMsgId}>
                    <td className="py-2.5 px-4 font-mono text-xs">{s.messageType}</td>
                    <td className="py-2.5 px-4 font-medium">{s.status}</td>
                    <td className="py-2.5 px-4">{s.selectedTp ?? "—"}</td>
                    <td className="py-2.5 px-4 text-xs">
                      {s.layerPlan
                        ? `Mkt ₹${s.layerPlan.layer1?.margin?.toFixed(1)} / Lmt ₹${s.layerPlan.layer2?.margin?.toFixed(1)}`
                        : "—"}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-zinc-500">{s.rejectionReason || "—"}</td>
                    <td className="py-2.5 px-4 max-w-xs truncate text-zinc-600">{s.rawText}</td>
                  </tr>
                ))}
                {!loadingPage && signals.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-xs text-zinc-400">
                      No signals logged yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="px-5 py-3 border-t border-zinc-200 flex items-center justify-between bg-zinc-50/60">
            <button
              type="button"
              disabled={page <= 1 || loadingPage}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-3 py-1.5 rounded-lg text-xs font-medium border bg-white text-zinc-800 border-zinc-300 hover:bg-zinc-100 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Previous
            </button>
            <div className="flex items-center gap-1.5">
              {Array.from({ length: totalPages }, (_, i) => i + 1)
                .slice(Math.max(0, page - 3), Math.min(totalPages, page + 2))
                .map((p) => (
                  <button
                    key={p}
                    type="button"
                    disabled={loadingPage}
                    onClick={() => setPage(p)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium border cursor-pointer ${
                      p === page
                        ? "bg-zinc-900 text-white border-zinc-900"
                        : "bg-white text-zinc-700 border-zinc-300 hover:bg-zinc-100"
                    }`}
                  >
                    {p}
                  </button>
                ))}
            </div>
            <button
              type="button"
              disabled={page >= totalPages || loadingPage}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="px-3 py-1.5 rounded-lg text-xs font-medium border bg-white text-zinc-800 border-zinc-300 hover:bg-zinc-100 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Next
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
