import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import "@/styles/globals.css";
import { Providers } from "@/components/app/providers";
import { AppShell } from "@/components/app/app-shell";

export const metadata: Metadata = {
  title: {
    default: "Aria Sourcing by Mantu: Autonomous Recruiting Operations",
    template: "%s · Aria by Mantu",
  },
  description:
    "Aria turns job requests into booked interviews. Autonomous sourcing, human approval, machine speed. A Mantu company. Dry-run by default.",
  applicationName: "Aria Sourcing by Mantu",
};

export const viewport: Viewport = {
  themeColor: "#6600AE",
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Every page renders per request: the proxy's CSP nonce (src/lib/csp.ts)
  // must reach Next's scripts, and a prerendered page would carry none.
  await connection();
  return (
    // Browser extensions (e.g. LanguageTool, Grammarly) add attributes to <html>
    // before React hydrates; ignore attribute mismatches on this element only.
    <html lang="en" data-scroll-behavior="smooth" suppressHydrationWarning>
      <body className="antialiased">
        <Providers>
          <AppShell>{children}</AppShell>
        </Providers>
      </body>
    </html>
  );
}
