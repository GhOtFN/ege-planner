import Link from "next/link";
import { Shield } from "lucide-react";
import { useSiteSettings } from "../providers/SiteSettingsProvider";

export function AdminShield({ role }: { role?: string }) {
  const { isHidden } = useSiteSettings();
  if (!role || role === "user") return null;
  // Кнопку можно скрыть для всех, но суперадмин всегда должен иметь доступ к админке.
  if (isHidden("admin") && role !== "superadmin") return null;
  return (
    <Link href="/admin" className="text-gray-400 hover:text-gray-600 p-2 rounded-lg bg-gray-100" title="Админ-панель">
      <Shield size={20} />
    </Link>
  );
}
