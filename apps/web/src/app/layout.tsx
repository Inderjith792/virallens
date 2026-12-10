import type {Metadata} from "next";import "./globals.css";
export const metadata:Metadata={title:"ViralLens — Chat with your documents",description:"Private, evidence-backed answers from your documents."};
export default function RootLayout({children}:{children:React.ReactNode}){return <html lang="en"><body>{children}</body></html>;}
