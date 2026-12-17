import { UserProfile } from './types';

export interface RankTier {
  id: string;
  name: string;
  minRp: number;
  color: string;
  icon: string;
  botMistakeRate: number;
}

export const RANK_TIERS: RankTier[] = [
  { id: 'bronze', name: 'Bronz', minRp: 0, color: '#cd7f32', icon: '🥉', botMistakeRate: 0.28 },
  { id: 'silver', name: 'Gümüş', minRp: 200, color: '#cbd5e1', icon: '🥈', botMistakeRate: 0.20 },
  { id: 'gold', name: 'Altın', minRp: 500, color: '#fbbf24', icon: '🥇', botMistakeRate: 0.14 },
  { id: 'diamond', name: 'Elmas', minRp: 900, color: '#38bdf8', icon: '💎', botMistakeRate: 0.08 },
  { id: 'master', name: 'Elli Ustası', minRp: 1400, color: '#f43f5e', icon: '👑', botMistakeRate: 0.03 },
];

export function getRankTier(rp: number): RankTier {
  let current = RANK_TIERS[0];
  for (const tier of RANK_TIERS) {
    if (rp >= tier.minRp) current = tier;
  }
  return current;
}

export function getLevelInfo(xp: number) {
  const level = Math.floor(xp / 250) + 1;
  const currentLevelXp = xp % 250;
  return { level, currentLevelXp, nextLevelXp: 250, progressPct: Math.min(100, (currentLevelXp / 250) * 100) };
}

export interface BoardTheme {
  id: string;
  name: string;
  preview: string;
  rarity: string;
}

export const BOARD_THEMES = [
  { id: "default", name: "Klasik Çuha", rarity: "Standart", preview: "linear-gradient(135deg, #1d735a, #08291f)" },
  { id: "emerald", name: "Zümrüt Masa", rarity: "Nadir", preview: "linear-gradient(135deg, #059669, #022c22)" },
  { id: "royal", name: "Kraliyet Moru", rarity: "Destansı", preview: "linear-gradient(135deg, #7e22ce, #160229)" },
  { id: "inferno", name: "Altın Alev", rarity: "Efsanevi", preview: "linear-gradient(135deg, #b91c1c, #1c0202)" },
  { id: "snow", name: "Kar & Buz", rarity: "Destansı", preview: "linear-gradient(135deg, #e0f2fe, #38bdf8)" },
  { id: "ocean", name: "Okyanus Sedef", rarity: "Nadir", preview: "linear-gradient(135deg, #0ea5e9, #0c4a6e)" },
  { id: "sakura", name: "Kiraz Çiçeği", rarity: "Destansı", preview: "linear-gradient(135deg, #fbcfe8, #9d174d)" },
  { id: "midnight", name: "Gece Altını", rarity: "Efsanevi", preview: "linear-gradient(135deg, #1e293b, #020617)" },
];

export interface AchievementDef {
  id: string;
  title: string;
  desc: string;
  rewardText: string;
  check: (p: UserProfile) => boolean;
}

export const ACHIEVEMENTS: AchievementDef[] = [
  { id: 'first_match', title: 'İlk Adım', desc: 'İlk maçını tamamla', rewardText: '+50 XP', check: (p) => p.gamesPlayed >= 1 },
  { id: 'first_win', title: 'Tam İsabet', desc: 'İlk kez tam 50 yaparak kazan', rewardText: '+1 Sandık', check: (p) => p.wins >= 1 },
  { id: 'streak_3', title: 'Durdurulamaz', desc: 'Üst üste 3 maç kazan', rewardText: '+100 XP', check: (p) => p.maxStreak >= 3 },
  { id: 'silver_rank', title: 'Yükselen Yıldız', desc: 'Gümüş Lige (200 RP) ulaş', rewardText: '+1 Sandık', check: (p) => p.rp >= 200 },
  { id: 'gold_rank', title: 'Altın Hesapçı', desc: 'Altın Lige (500 RP) ulaş', rewardText: '+150 XP', check: (p) => p.rp >= 500 },
  { id: 'veteran_10', title: 'Masa Müdavimi', desc: 'Toplam 10 maç oyna', rewardText: '+1 Sandık', check: (p) => p.gamesPlayed >= 10 },
];
