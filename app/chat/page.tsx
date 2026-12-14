"use client";
import Link from "next/link";
import { ArrowLeft, MessageCircle, Send, Users, Sparkles } from "lucide-react";

export default function ChatPage() {
  return (
    <div className="max-w-3xl mx-auto p-4 md:p-6 mt-4">
      <div className="flex items-center gap-3 mb-6">
        <Link href="/" className="p-2 bg-gray-100 rounded-xl hover:bg-gray-200"><ArrowLeft size={20}/></Link>
        <h1 className="text-xl md:text-2xl font-bold text-gray-800 flex items-center gap-2">
          <MessageCircle size={24} className="text-blue-600" /> Чат
        </h1>
      </div>

      <div className="bg-white rounded-2xl border shadow-sm p-8 text-center">
        <div className="mx-auto w-16 h-16 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center mb-4">
          <MessageCircle size={32} />
        </div>
        <h2 className="text-xl font-bold text-gray-800 mb-2">Чат уже скоро</h2>
        <p className="text-gray-500 text-sm max-w-md mx-auto">
          Здесь появится переписка как в Telegram: личные сообщения, учебные чаты и обмен заданиями.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-6 text-left">
          <div className="bg-gray-50 rounded-xl p-3">
            <Users size={18} className="text-purple-500 mb-2" />
            <p className="text-xs text-gray-600">Личные диалоги и группы</p>
          </div>
          <div className="bg-gray-50 rounded-xl p-3">
            <Send size={18} className="text-blue-500 mb-2" />
            <p className="text-xs text-gray-600">Быстрые сообщения</p>
          </div>
          <div className="bg-gray-50 rounded-xl p-3">
            <Sparkles size={18} className="text-amber-500 mb-2" />
            <p className="text-xs text-gray-600">Обмен решениями</p>
          </div>
        </div>

        <div className="mt-6 flex gap-2">
          <input disabled placeholder="Чат пока в разработке..." className="flex-1 border rounded-xl p-3 bg-gray-50 text-sm text-gray-400" />
          <button disabled className="px-4 rounded-xl bg-gray-200 text-gray-400"><Send size={18} /></button>
        </div>
      </div>
    </div>
  );
}
