import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ViralLens — Chat with your documents",
  description: "Evidence-backed answers from your private documents."
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
