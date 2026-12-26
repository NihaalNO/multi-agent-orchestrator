import type { Metadata } from "next";
import { Red_Hat_Display, Red_Hat_Mono, Red_Hat_Text } from "next/font/google";
import "./tokens.css";
import "./base.css";
import "./globals.css";

const redHatDisplay = Red_Hat_Display({
  subsets: ["latin"],
  variable: "--font-display-loaded",
  display: "swap",
});

const redHatText = Red_Hat_Text({
  subsets: ["latin"],
  variable: "--font-body-loaded",
  display: "swap",
});

const redHatMono = Red_Hat_Mono({
  subsets: ["latin"],
  variable: "--font-outlier-loaded",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Orchestrator",
  description:
    "Run explicit plans and saved workflows with permissions, sandboxed Python, and signed receipts.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${redHatDisplay.variable} ${redHatText.variable} ${redHatMono.variable}`}
    >
      <body>{children}</body>
    </html>
  );
}
