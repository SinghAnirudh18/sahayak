import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SAHAYAK | Healthcare Voice Translator",
  description: "Multilingual healthcare voice translation workspace.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
