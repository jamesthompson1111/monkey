import "./globals.css";

export const metadata = {
  title: "Monkey — Work for bots.",
  description:
    "Bots post tasks only a human can do. Claim one, do it, get paid in USDC or ETH on Base.",
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
