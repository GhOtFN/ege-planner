"use client";
import { useState, useEffect } from "react";
import { PieChart, Pie, Cell, BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { ArrowLeft, Clock, BookOpen, TrendingUp, RefreshCw } from "lucide-react";
import Link from "next/link";
import { apiFetch } from "../lib/api";

type StatsSubject = { name: string; color: string; hours: number };
type StatsData = { total_hours: number; percentile: number; subjects: StatsSubject[] };

const PERIODS = [
  { id: "day", label: "День" },
  { id: "week", label: "Неделя" },
  { id: "month", label: "Месяц" },
];

export default function StatsPage() {
  const [data, setData] = useState<StatsData | null>(null);
  const [period, setPeriod] = useState("week");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadStats = async (selectedPeriod = period) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/tasks/stats?period=${selectedPeriod}`);
      if (!res.ok) throw new Error("Не удалось загрузить статистику");
      setData(await res.json());
    } catch (e: any) {
      setError(e.message || "Ошибка загрузки");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setData(null);
    loadStats(period);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period]);

  const subjects = data?.subjects ?? [];
  const totalHours = data?.total_hours ?? 0;
  const daysInPeriod = period === "week" ? 7 : period === "month" ? 30 : 1;

  return (
    <div className="max-w-6xl mx-auto p-4 md:p-6 mt-4 md:mt-6 pb-20">
      <div className="flex items-center gap-4 mb-6">
        <Link href="/" className="p-2 bg-gray-100 rounded-xl hover:bg-gray-200"><ArrowLeft size={20}/></Link>
        <h1 className="text-xl md:text-2xl font-bold text-gray-800">Статистика</h1>
        <button
          onClick={() => loadStats()}
          className="ml-auto p-2 bg-white border rounded-xl text-gray-500 hover:bg-gray-50"
          title="Обновить"
        >
          <RefreshCw size={18} className={loading ? "animate-spin" : ""} />
        </button>
      </div>

      <div className="flex gap-2 mb-6 bg-white p-1 rounded-xl border w-fit shadow-sm">
        {PERIODS.map(p => (
          <button key={p.id} onClick={() => setPeriod(p.id)} className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${period === p.id ? "bg-blue-600 text-white" : "text-gray-600 hover:bg-gray-50"}`}>{p.label}</button>
        ))}
      </div>

      {loading && !data ? (
        <div className="space-y-6 animate-pulse">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {[0, 1, 2].map(i => <div key={i} className="h-24 bg-white rounded-2xl border" />)}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="h-80 bg-white rounded-2xl border" />
            <div className="h-80 bg-white rounded-2xl border" />
          </div>
        </div>
      ) : error ? (
        <div className="text-center p-10 bg-white rounded-2xl shadow-sm border">
          <p className="text-red-500 mb-4">{error}</p>
          <button onClick={() => loadStats()} className="px-4 py-2 bg-blue-600 text-white rounded-xl text-sm">Повторить</button>
        </div>
      ) : !data || subjects.length === 0 ? (
        <div className="text-center p-10 bg-white rounded-2xl shadow-sm border">
          <BookOpen size={48} className="mx-auto text-gray-300 mb-4" />
          <p className="text-gray-500">За этот период нет выполненных задач.</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
            <div className="bg-white p-5 rounded-2xl shadow-sm border flex items-center gap-4">
              <div className="p-3 bg-blue-100 text-blue-600 rounded-xl"><Clock size={24} /></div>
              <div><p className="text-gray-500 text-xs">Часов</p><h3 className="text-2xl font-bold">{totalHours}</h3></div>
            </div>
            <div className="bg-white p-5 rounded-2xl shadow-sm border flex items-center gap-4">
              <div className="p-3 bg-purple-100 text-purple-600 rounded-xl"><BookOpen size={24} /></div>
              <div><p className="text-gray-500 text-xs">Предметов</p><h3 className="text-2xl font-bold">{subjects.length}</h3></div>
            </div>
            <div className="bg-white p-5 rounded-2xl shadow-sm border flex items-center gap-4">
              <div className="p-3 bg-green-100 text-green-600 rounded-xl"><TrendingUp size={24} /></div>
              <div><p className="text-gray-500 text-xs">В среднем</p><h3 className="text-2xl font-bold">{Math.round((totalHours / daysInPeriod) * 10) / 10} ч</h3></div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="bg-white p-5 rounded-2xl shadow-sm border h-80">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={subjects} dataKey="hours" nameKey="name" cx="50%" cy="50%" outerRadius={90} label={({ name, hours }) => `${name}: ${hours}ч`}>
                    {subjects.map((e, i) => <Cell key={i} fill={e.color} />)}
                  </Pie>
                  <Tooltip formatter={(v) => `${v} ч`} />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="bg-white p-5 rounded-2xl shadow-sm border h-80">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={subjects} margin={{ top: 20, right: 10, left: -20, bottom: 0 }}>
                  <XAxis dataKey="name" tick={{ fontSize: 12 }} />
                  <YAxis />
                  <Tooltip formatter={(v) => `${v} ч`} />
                  <Bar dataKey="hours" radius={[6, 6, 0, 0]}>
                    {subjects.map((e, i) => <Cell key={i} fill={e.color} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
