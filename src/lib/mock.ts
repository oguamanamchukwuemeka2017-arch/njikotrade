export const AI_NAME = "NjikoAI";

export type TradeStatus = "PENDING" | "WIN" | "LOSS" | "OPEN" | "VOID";
export type Market = "FX" | "CRYPTO" | "STOCKS" | "INDICES";

export const avatarFor = (seed: string) =>
  `https://api.dicebear.com/9.x/thumbs/svg?seed=${encodeURIComponent(seed)}&backgroundColor=00FF88,00d1ff,7c3aed,f43f5e`;

// Legacy mock kept ONLY for the admin/scan mockups. Real data lives in Cloud.
export interface Trader {
  id: string;
  handle: string;
  name: string;
  avatar: string;
  followers: number;
  winRate: number;
  roi: number;
  drawdown: number;
  trades: number;
  following?: boolean;
  verified?: boolean;
}

export interface Trade {
  id: string;
  trader: Trader;
  market: Market;
  pair: string;
  timeframe: string;
  entry: number;
  sl: number;
  tp: number;
  status: TradeStatus;
  confidence: number;
  cost: number;
  likes: number;
  comments: number;
  unlocked?: boolean;
  createdAt: string;
  type: "Single" | "Multi";
}
const avatar = avatarFor;

export const traders: Trader[] = [
  { id: "1", handle: "@fxqueen", name: "Ada N.", avatar: avatar("fxqueen"), followers: 12480, winRate: 74, roi: 38.2, drawdown: 6.4, trades: 142, verified: true },
  { id: "2", handle: "@scalpking", name: "Tunde O.", avatar: avatar("scalpking"), followers: 9821, winRate: 68, roi: 29.5, drawdown: 9.1, trades: 210, following: true },
  { id: "3", handle: "@cryptonaija", name: "Ife A.", avatar: avatar("cryptonaija"), followers: 8210, winRate: 71, roi: 44.0, drawdown: 12.3, trades: 88, verified: true },
  { id: "4", handle: "@swingsage", name: "Kemi B.", avatar: avatar("swingsage"), followers: 6740, winRate: 66, roi: 22.1, drawdown: 7.8, trades: 64 },
  { id: "5", handle: "@indexpro", name: "Chuka E.", avatar: avatar("indexpro"), followers: 5120, winRate: 63, roi: 18.7, drawdown: 5.2, trades: 95 },
  { id: "6", handle: "@pipdrip", name: "Zara M.", avatar: avatar("pipdrip"), followers: 4321, winRate: 61, roi: 15.9, drawdown: 8.4, trades: 118 },
];

export const trades: Trade[] = [
  { id: "t1", trader: traders[0], market: "FX", pair: "EUR/USD", timeframe: "H4", entry: 1.0845, sl: 1.0810, tp: 1.0920, status: "OPEN", confidence: 88, cost: 40, likes: 214, comments: 32, createdAt: "12m", type: "Single" },
  { id: "t2", trader: traders[2], market: "CRYPTO", pair: "BTC/USDT", timeframe: "H1", entry: 62480, sl: 61900, tp: 63800, status: "WIN", confidence: 92, cost: 60, likes: 512, comments: 88, unlocked: true, createdAt: "1h", type: "Multi" },
  { id: "t3", trader: traders[1], market: "FX", pair: "GBP/JPY", timeframe: "M15", entry: 194.22, sl: 193.90, tp: 195.10, status: "PENDING", confidence: 76, cost: 30, likes: 88, comments: 12, createdAt: "22m", type: "Single" },
  { id: "t4", trader: traders[3], market: "STOCKS", pair: "TSLA", timeframe: "D1", entry: 244.5, sl: 236.0, tp: 262.0, status: "LOSS", confidence: 58, cost: 50, likes: 44, comments: 9, createdAt: "3h", type: "Single" },
  { id: "t5", trader: traders[4], market: "INDICES", pair: "US30", timeframe: "H1", entry: 39420, sl: 39300, tp: 39680, status: "OPEN", confidence: 81, cost: 45, likes: 129, comments: 21, createdAt: "45m", type: "Single" },
];

export const creditPacks = [
  { credits: 500, price: "₦2,500", tag: "Starter" },
  { credits: 1500, price: "₦6,500", tag: "Popular" },
  { credits: 5000, price: "₦18,000", tag: "Pro" },
  { credits: 15000, price: "₦48,000", tag: "Elite" },
];

export const transactions = [
  { id: "x1", type: "Creator reward", amount: +120, desc: "Unlock: EUR/USD by @fxqueen", when: "2h ago" },
  { id: "x2", type: "Scan cost", amount: -100, desc: "NjikoAI · Single trade review", when: "5h ago" },
  { id: "x3", type: "Top-up", amount: +1500, desc: "Paystack · Popular pack", when: "Yesterday" },
  { id: "x4", type: "Unlock", amount: -60, desc: "BTC/USDT setup by @cryptonaija", when: "Yesterday" },
  { id: "x5", type: "Creator reward", amount: +40, desc: "Unlock: GBP/JPY by you", when: "2d ago" },
];

export const currentUser = {
  handle: "@you",
  name: "You",
  avatar: avatar("you"),
  credits: 752,
  trades: 24,
  followers: 318,
  following: 42,
  winRate: 62,
  roi: 17.4,
  drawdown: 8.2,
  cash: 12480,
  settledTrades: 18,
  followerGoal: 500,
};

export const disclaimer =
  "NjikoTrade AI is an informational trade-journaling and analytics platform. We do not execute trades, manage funds, or guarantee returns. All analysis is for educational purposes only.";