import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SidClaw Interactive Demo — MedAssist Health",
  description: "Explore simulated policy decisions and approvals with fictional data in your browser.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="font-sans antialiased">{children}</body>
    </html>
  );
}
