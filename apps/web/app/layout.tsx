import type { Metadata, Viewport } from "next";
import { Fraunces, Geist } from "next/font/google";
import "./theme.css";
import { ServiceWorker } from "./components/pwa";

/** Operational data — names, addresses, money — is set in Geist, for legibility. */
const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  display: "swap",
});

/** Headings only. Fraunces carries the warmth the rest of the palette implies. */
const fraunces = Fraunces({
  variable: "--font-fraunces",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "SeranDesk",
  applicationName: "SeranDesk",
  // Installed on an iPhone: full screen, named SeranDesk under its icon.
  appleWebApp: {
    capable: true,
    title: "SeranDesk",
    statusBarStyle: "default",
  },
  formatDetection: { telephone: false },
  description:
    "SeranDesk is the staff desk for independent villas and restaurants: bookings, breakfast orders and billing in one place.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0c3b37",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${fraunces.variable} h-full`}>
      <body className="flex min-h-full flex-col font-sans">
        {children}
        <ServiceWorker />
      </body>
    </html>
  );
}
