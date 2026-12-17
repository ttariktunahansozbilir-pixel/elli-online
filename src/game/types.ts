export type CardType = 'number' | 'mult';
export interface Card { id: string; type: CardType; value: number; }
export interface Block { id: string; cards: Card[]; }
export interface PlayerState {
  uid: string; nickname: string; isBot: boolean; hand: Card[]; total: number; lastSeen: number;
  rp?: number; level?: number; isVip?: boolean;
}
export interface GameEvent { id: string; text: string; timestamp: number; }
export interface TableEmote { id: string; uid: string; nickname: string; emote: string; timestamp: number; }
export type GameStatus = 'playing' | 'finished';
export interface GameState {
  id: string; status: GameStatus; playerIds: string[]; players: PlayerState[];
  deck: Card[]; blocks: Block[]; turnIndex: number; turnDeadline: number;
  pendingCard: Card | null; winnerUid: string | null; lastEvent: GameEvent | null;
  lastEmote?: TableEmote | null; updatedAt: number;
  avgRp?: number; isPrivate?: boolean;
}
export type PlacementTarget = { kind: 'new' } | { kind: 'existing'; blockIndex: number };

export interface UserProfile {
  uid: string;
  nickname: string;
  rp: number;
  xp: number;
  wins: number;
  gamesPlayed: number;
  winStreak: number;
  maxStreak: number;
  exact50Count: number;
  chestsAvailable: number;
  lastDailyChestDate: string;
  unlockedThemes: string[];
  activeTheme: string;
  unlockedAchievements: string[];
  ownedSkus?: string[];
  adsRemoved?: boolean;
  isVip?: boolean;
  updatedAt: number;
}

export interface PrivateRoom {
  code: string;
  hostUid: string;
  status: 'waiting' | 'started';
  gameId: string | null;
  members: { uid: string; nickname: string; rp: number; level: number; isVip?: boolean }[];
  createdAt: number;
}
