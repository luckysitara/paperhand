import type { Metadata } from "next";
import "./globals.css";
import Providers from "@/components/Providers";
import Header from "@/components/Header";

export const metadata: Metadata = {
  title: "Conviction · Predict or Perp",
  description: "One view, two ways to trade it. Jupiter prediction markets and Phoenix perps on Solana, with paper mode.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>
          <Header />
          <main className="main">{children}</main>
          <footer className="footer">
            Prediction markets via Jupiter · Perps via Phoenix · Paper mode uses live prices with fake money. Not financial advice.
          </footer>
        </Providers>
      </body>
    </html>
  );
}
