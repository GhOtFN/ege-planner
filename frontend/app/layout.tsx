import "./globals.css";
import { AuthProvider } from "./providers/AuthProvider";
import { SiteSettingsProvider } from "./providers/SiteSettingsProvider";
import { ImpersonationBanner } from "./components/ImpersonationBanner";
import type { Metadata, Viewport } from "next";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#2563eb",
};

export const metadata: Metadata = {
  title: "ЕГЭ-Планер",
  manifest: "/manifest.json",
  icons: {
    icon: "/plan.png",
    apple: "/plan.png", // Иконка для iPhone
  },
  appleWebApp: { 
    capable: true, 
    statusBarStyle: "default", 
    title: "Планер" 
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru">
      <body>
        <SiteSettingsProvider>
          <AuthProvider>
            <ImpersonationBanner />
            {children}
          </AuthProvider>
        </SiteSettingsProvider>
        <script dangerouslySetInnerHTML={{ __html: `
          if ('serviceWorker' in navigator) {
            navigator.serviceWorker.register('/sw.js');
          }
        ` }} />
      </body>
    </html>
  );
}
