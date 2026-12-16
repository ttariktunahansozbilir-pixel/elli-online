import { collection, deleteDoc, doc, getDoc, getDocs, limit, onSnapshot, orderBy, query, runTransaction, setDoc, where } from 'firebase/firestore';
import { db } from '../firebase';
import { actionDrawCard, actionPlacePendingCard, actionTakeTable, actionTimeout, createDeck, runBotTurn, TURN_DURATION_MS } from '../game/gameEngine';
import { ACHIEVEMENTS, BOARD_THEMES, getLevelInfo, getRankTier } from '../game/progression';
import { GameState, PlacementTarget, PlayerState, UserProfile } from '../game/types';

export interface QueueEntry {
  uid: string; nickname: string; rp: number; level: number;
  joinedAt: number; lastHeartbeat: number; gameId: string | null;
}

const BOT_NAMES = ['Derya (Bot)', 'Mert (Bot)', 'Ece (Bot)', 'Kaan (Bot)', 'Zeynep (Bot)'];
const todayKey = () => new Date().toISOString().slice(0, 10);

export async function loadOrCreateUserProfile(uid: string, nickname: string): Promise<UserProfile> {
  const ref = doc(db, 'players', uid);
  const snap = await getDoc(ref);
  const today = todayKey();
  if (snap.exists()) {
    const data = snap.data() as UserProfile;
    let chestsAvailable = data.chestsAvailable ?? 0;
    let lastDailyChestDate = data.lastDailyChestDate ?? '';
    if (lastDailyChestDate !== today) {
      chestsAvailable += 1;
      lastDailyChestDate = today;
    }
    const updated: UserProfile = {
      ...data,
      nickname: nickname || data.nickname || 'Oyuncu',
      chestsAvailable,
      lastDailyChestDate,
      unlockedThemes: data.unlockedThemes?.length ? data.unlockedThemes : ['default'],
      activeTheme: data.activeTheme || 'default',
      unlockedAchievements: data.unlockedAchievements || [],
      updatedAt: Date.now(),
    };
    await setDoc(ref, updated, { merge: true });
    return updated;
  }
  const fresh: UserProfile = {
    uid,
    nickname: nickname || 'Oyuncu',
    rp: 0,
    xp: 0,
    wins: 0,
    gamesPlayed: 0,
    winStreak: 0,
    maxStreak: 0,
    exact50Count: 0,
    chestsAvailable: 1,
    lastDailyChestDate: today,
    unlockedThemes: ['default'],
    activeTheme: 'default',
    unlockedAchievements: [],
    updatedAt: Date.now(),
  };
  await setDoc(ref, fresh);
  return fresh;
}

export async function updateUserNickname(uid: string, nickname: string): Promise<void> {
  await setDoc(doc(db, 'players', uid), { nickname, updatedAt: Date.now() }, { merge: true });
}

export async function selectActiveTheme(uid: string, themeId: string): Promise<void> {
  await setDoc(doc(db, 'players', uid), { activeTheme: themeId, updatedAt: Date.now() }, { merge: true });
}

export async function openRewardChest(uid: string): Promise<{ profile: UserProfile; rewardLabel: string } | null> {
  const ref = doc(db, 'players', uid);
  let result: { profile: UserProfile; rewardLabel: string } | null = null;
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const p = snap.data() as UserProfile;
    if ((p.chestsAvailable ?? 0) <= 0) return;

    const lockedThemes = BOARD_THEMES.filter((t) => !p.unlockedThemes.includes(t.id));
    let rewardLabel = '';
    const nextThemes = [...p.unlockedThemes];
    let nextXp = p.xp;
    let nextRp = p.rp;

    if (lockedThemes.length > 0 && Math.random() < 0.65) {
      const wonTheme = lockedThemes[Math.floor(Math.random() * lockedThemes.length)];
      nextThemes.push(wonTheme.id);
      rewardLabel = `🎨 Yeni Tema: ${wonTheme.name}!`;
    } else if (Math.random() < 0.5) {
      nextXp += 150;
      rewardLabel = `⚡ +150 XP Tecrübe Puanı!`;
    } else {
      nextRp += 20;
      rewardLabel = `🏆 +20 RP Rank Puanı!`;
    }

    const updated: UserProfile = {
      ...p,
      chestsAvailable: p.chestsAvailable - 1,
      unlockedThemes: nextThemes,
      xp: nextXp,
      rp: nextRp,
      updatedAt: Date.now(),
    };
    tx.set(ref, updated);
    result = { profile: updated, rewardLabel };
  });
  return result;
}

export async function recordMatchOutcome(uid: string, game: GameState): Promise<{ profile: UserProfile; rpDelta: number; xpDelta: number; newBadges: string[] } | null> {
  const ref = doc(db, 'players', uid);
  let summary: { profile: UserProfile; rpDelta: number; xpDelta: number; newBadges: string[] } | null = null;

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const p = snap.data() as UserProfile;
    const me = game.players.find((pl) => pl.uid === uid);
    if (!me) return;

    const isWinner = game.winnerUid === uid;
    const rpDelta = isWinner ? 25 : me.total > 0 ? 5 : -10;
    const xpDelta = isWinner ? 100 : me.total > 0 ? 45 : 25;
    const nextStreak = isWinner ? p.winStreak + 1 : 0;
    const nextWins = isWinner ? p.wins + 1 : p.wins;

    const draft: UserProfile = {
      ...p,
      rp: Math.max(0, p.rp + rpDelta),
      xp: p.xp + xpDelta,
      wins: nextWins,
      gamesPlayed: p.gamesPlayed + 1,
      winStreak: nextStreak,
      maxStreak: Math.max(p.maxStreak, nextStreak),
      exact50Count: isWinner ? p.exact50Count + 1 : p.exact50Count,
      chestsAvailable: isWinner && nextWins % 3 === 0 ? p.chestsAvailable + 1 : p.chestsAvailable,
      updatedAt: Date.now(),
    };

    const newBadges: string[] = [];
    const unlocked = [...draft.unlockedAchievements];
    for (const ach of ACHIEVEMENTS) {
      if (!unlocked.includes(ach.id) && ach.check(draft)) {
        unlocked.push(ach.id);
        newBadges.push(ach.title);
        if (ach.rewardText.includes('Sandık')) draft.chestsAvailable += 1;
        else if (ach.rewardText.includes('150 XP')) draft.xp += 150;
        else if (ach.rewardText.includes('100 XP')) draft.xp += 100;
        else if (ach.rewardText.includes('50 XP')) draft.xp += 50;
      }
    }
    draft.unlockedAchievements = unlocked;
    tx.set(ref, draft);
    summary = { profile: draft, rpDelta, xpDelta, newBadges };
  });

  return summary;
}

export async function fetchGlobalLeaderboard(): Promise<UserProfile[]> {
  const q = query(collection(db, 'players'), orderBy('rp', 'desc'), limit(50));
  const snap = await getDocs(q);
  return snap.docs.map((d) => d.data() as UserProfile);
}

export async function joinMatchmakingQueue(profile: UserProfile): Promise<void> {
  const now = Date.now();
  const { level } = getLevelInfo(profile.xp);
  await setDoc(doc(db, 'matchmaking', profile.uid), {
    uid: profile.uid,
    nickname: profile.nickname,
    rp: profile.rp,
    level,
    joinedAt: now,
    lastHeartbeat: now,
    gameId: null,
  } satisfies QueueEntry);
}

export async function sendQueueHeartbeat(uid: string): Promise<void> {
  await setDoc(doc(db, 'matchmaking', uid), { lastHeartbeat: Date.now() }, { merge: true });
}

export async function leaveMatchmakingQueue(uid: string): Promise<void> {
  await deleteDoc(doc(db, 'matchmaking', uid)).catch(() => {});
}

export async function tryStartMatch(uid: string, fillWithBots: boolean, strictRankWindow: boolean): Promise<string | null> {
  const now = Date.now();
  const q = query(collection(db, 'matchmaking'), where('lastHeartbeat', '>=', now - 40_000));
  const snap = await getDocs(q);
  const allWaiting = snap.docs.map((d) => d.data() as QueueEntry).filter((e) => !e.gameId).sort((a, b) => a.joinedAt - b.joinedAt);

  const meEntry = allWaiting.find((w) => w.uid === uid);
  if (!meEntry) return null;

  const compatible = strictRankWindow
    ? allWaiting.filter((w) => Math.abs((w.rp ?? 0) - (meEntry.rp ?? 0)) <= 220)
    : allWaiting;

  if (!fillWithBots && compatible.length < 4) return null;
  const selected = compatible.slice(0, 4);
  if (selected[0].uid !== uid) return null;

  const gameId = `game_${now}_${Math.random().toString(36).slice(2, 7)}`;
  await runTransaction(db, async (tx) => {
    const queueDocs = await Promise.all(selected.map((s) => tx.get(doc(db, 'matchmaking', s.uid))));
    const validHumans: QueueEntry[] = [];
    for (const qDoc of queueDocs) {
      if (qDoc.exists()) {
        const data = qDoc.data() as QueueEntry;
        if (!data.gameId && data.lastHeartbeat >= Date.now() - 40_000) validHumans.push(data);
      }
    }
    if (validHumans.length === 0 || (!fillWithBots && validHumans.length < 4)) return;

    const avgRp = Math.round(validHumans.reduce((s, h) => s + (h.rp ?? 0), 0) / validHumans.length);
    const tier = getRankTier(avgRp);

    const players: PlayerState[] = validHumans.map((h) => ({
      uid: h.uid, nickname: h.nickname, isBot: false, hand: [], total: 0, lastSeen: now, rp: h.rp ?? 0, level: h.level ?? 1,
    }));
    let botIdx = 0;
    while (players.length < 4) {
      players.push({
        uid: `bot_${botIdx + 1}_${now}`,
        nickname: `${BOT_NAMES[botIdx % BOT_NAMES.length]}`,
        isBot: true,
        hand: [],
        total: 0,
        lastSeen: now,
        rp: avgRp,
        level: Math.max(1, validHumans[0].level ?? 1),
      });
      botIdx++;
    }

    const newGame: GameState = {
      id: gameId, status: 'playing', playerIds: players.map((p) => p.uid), players, deck: createDeck(), blocks: [],
      turnIndex: 0, turnDeadline: now + TURN_DURATION_MS, pendingCard: null, winnerUid: null,
      lastEvent: { id: `start_${now}`, text: `${tier.icon} ${tier.name} Ligi Masası Başladı!`, timestamp: now },
      updatedAt: now, avgRp,
    };
    tx.set(doc(db, 'games', gameId), newGame);
    for (const h of validHumans) tx.update(doc(db, 'matchmaking', h.uid), { gameId });
  });
  return gameId;
}

export function subscribeQueue(uid: string, onUpdate: (activeCount: number, assignedGameId: string | null) => void) {
  return onSnapshot(query(collection(db, 'matchmaking')), (snap) => {
    const cutoff = Date.now() - 40_000;
    let activeCount = 0;
    let assignedGameId: string | null = null;
    snap.forEach((docSnap) => {
      const data = docSnap.data() as QueueEntry;
      if (data.uid === uid && data.gameId) assignedGameId = data.gameId;
      if (!data.gameId && data.lastHeartbeat >= cutoff) activeCount++;
    });
    onUpdate(Math.min(4, Math.max(1, activeCount)), assignedGameId);
  });
}

export function subscribeGame(gameId: string, onGame: (game: GameState) => void) {
  return onSnapshot(doc(db, 'games', gameId), (snap) => { if (snap.exists()) onGame(snap.data() as GameState); });
}

export async function pingGamePresence(gameId: string, uid: string): Promise<void> {
  const ref = doc(db, 'games', gameId);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const game = snap.data() as GameState;
    tx.update(ref, { players: game.players.map((p) => (p.uid === uid ? { ...p, lastSeen: Date.now() } : p)) });
  }).catch(() => {});
}

export async function executeGameMove(
  gameId: string, uid: string,
  move: { type: 'DRAW' } | { type: 'PLACE'; target: PlacementTarget } | { type: 'TAKE' } | { type: 'TIMEOUT_OR_BOT' }
): Promise<void> {
  const ref = doc(db, 'games', gameId);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const game = snap.data() as GameState;
    if (game.status !== 'playing') return;

    const now = Date.now();
    const current = game.players[game.turnIndex];
    let nextState: GameState | null = null;

    if (move.type === 'DRAW' && current.uid === uid) nextState = actionDrawCard(game, now, false);
    else if (move.type === 'PLACE' && current.uid === uid) nextState = actionPlacePendingCard(game, move.target, now);
    else if (move.type === 'TAKE' && current.uid === uid) nextState = actionTakeTable(game, now);
    else if (move.type === 'TIMEOUT_OR_BOT') {
      const activeHumans = game.players.filter((p) => !p.isBot && now - p.lastSeen < 35_000);
      const hostUid = activeHumans[0]?.uid ?? uid;
      if (hostUid !== uid) return;
      if (current.isBot) nextState = runBotTurn(game, now);
      else if (now >= game.turnDeadline) nextState = actionTimeout(game, now);
    }
    if (nextState && nextState !== game) tx.set(ref, nextState);
  });
}

export async function purchaseStoreProduct(uid: string, sku: string, themeId?: string, chestsGrant?: number): Promise<UserProfile | null> {
  const ref = doc(db, 'players', uid);
  let updatedProfile: UserProfile | null = null;
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const p = snap.data() as UserProfile;
    const nextThemes = [...(p.unlockedThemes || ['default'])];
    if (themeId && !nextThemes.includes(themeId)) nextThemes.push(themeId);
    const updated: UserProfile = {
      ...p,
      unlockedThemes: nextThemes,
      activeTheme: themeId ?? p.activeTheme,
      chestsAvailable: (p.chestsAvailable ?? 0) + (chestsGrant ?? 0),
      updatedAt: Date.now(),
    };
    tx.set(ref, updated);
    updatedProfile = updated;
  });
  return updatedProfile;
}

import { PrivateRoom } from '../game/types';

export async function purchaseStoreProductV2(
  uid: string,
  opts: { themeId?: string; chestsGrant?: number; removesAds?: boolean; grantsVip?: boolean }
): Promise<UserProfile | null> {
  const ref = doc(db, 'players', uid);
  let updatedProfile: UserProfile | null = null;
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const p = snap.data() as UserProfile;
    const nextThemes = [...(p.unlockedThemes || ['default'])];
    if (opts.themeId && !nextThemes.includes(opts.themeId)) nextThemes.push(opts.themeId);
    const updated: UserProfile = {
      ...p,
      unlockedThemes: nextThemes,
      activeTheme: opts.themeId ?? p.activeTheme,
      chestsAvailable: (p.chestsAvailable ?? 0) + (opts.chestsGrant ?? 0),
      adsRemoved: Boolean(p.adsRemoved || opts.removesAds),
      isVip: Boolean(p.isVip || opts.grantsVip),
      updatedAt: Date.now(),
    };
    tx.set(ref, updated);
    updatedProfile = updated;
  });
  return updatedProfile;
}

export async function createPrivateRoom(profile: UserProfile): Promise<string> {
  const code = String(Math.floor(1000 + Math.random() * 9000));
  const { level } = getLevelInfo(profile.xp);
  const room: PrivateRoom = {
    code,
    hostUid: profile.uid,
    status: 'waiting',
    gameId: null,
    members: [{ uid: profile.uid, nickname: profile.nickname, rp: profile.rp, level, isVip: profile.isVip }],
    createdAt: Date.now(),
  };
  await setDoc(doc(db, 'rooms', code), room);
  return code;
}

export async function joinPrivateRoom(code: string, profile: UserProfile): Promise<boolean> {
  const cleanCode = code.trim();
  const ref = doc(db, 'rooms', cleanCode);
  const { level } = getLevelInfo(profile.xp);
  let ok = false;
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const room = snap.data() as PrivateRoom;
    if (room.status !== 'waiting') return;
    const alreadyIn = room.members.some((m) => m.uid === profile.uid);
    if (!alreadyIn && room.members.length >= 4) return;
    const nextMembers = alreadyIn
      ? room.members.map((m) => (m.uid === profile.uid ? { ...m, nickname: profile.nickname, rp: profile.rp, level, isVip: profile.isVip } : m))
      : [...room.members, { uid: profile.uid, nickname: profile.nickname, rp: profile.rp, level, isVip: profile.isVip }];
    tx.update(ref, { members: nextMembers });
    ok = true;
  });
  return ok;
}

export function subscribePrivateRoom(code: string, onRoom: (room: PrivateRoom | null) => void) {
  return onSnapshot(doc(db, 'rooms', code), (snap) => {
    onRoom(snap.exists() ? (snap.data() as PrivateRoom) : null);
  });
}

export async function leavePrivateRoom(code: string, uid: string): Promise<void> {
  const ref = doc(db, 'rooms', code);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const room = snap.data() as PrivateRoom;
    const remaining = room.members.filter((m) => m.uid !== uid);
    if (remaining.length === 0) tx.delete(ref);
    else tx.update(ref, { members: remaining, hostUid: room.hostUid === uid ? remaining[0].uid : room.hostUid });
  }).catch(() => {});
}

export async function startPrivateRoomMatch(code: string, hostUid: string): Promise<string | null> {
  const ref = doc(db, 'rooms', code);
  const now = Date.now();
  const gameId = `priv_${code}_${now}`;
  let started = false;

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const room = snap.data() as PrivateRoom;
    if (room.hostUid !== hostUid || room.status !== 'waiting') return;

    const avgRp = Math.round(room.members.reduce((s, m) => s + (m.rp ?? 0), 0) / Math.max(1, room.members.length));
    const players: PlayerState[] = room.members.map((m) => ({
      uid: m.uid, nickname: m.nickname, isBot: false, hand: [], total: 0, lastSeen: now, rp: m.rp, level: m.level, isVip: m.isVip,
    }));

    let botIdx = 0;
    while (players.length < 4) {
      players.push({
        uid: `bot_${botIdx + 1}_${now}`,
        nickname: BOT_NAMES[botIdx % BOT_NAMES.length],
        isBot: true,
        hand: [],
        total: 0,
        lastSeen: now,
        rp: avgRp,
        level: 1,
      });
      botIdx++;
    }

    const newGame: GameState = {
      id: gameId, status: 'playing', playerIds: players.map((p) => p.uid), players, deck: createDeck(), blocks: [],
      turnIndex: 0, turnDeadline: now + TURN_DURATION_MS, pendingCard: null, winnerUid: null,
      lastEvent: { id: `priv_${now}`, text: `🤝 Özel Oda #${code} Başladı!`, timestamp: now },
      updatedAt: now, avgRp, isPrivate: true,
    };

    tx.set(doc(db, 'games', gameId), newGame);
    tx.update(ref, { status: 'started', gameId });
    started = true;
  });

  return started ? gameId : null;
}

import { PrivateRoom } from '../game/types';

export async function purchaseStoreProductV2(
  uid: string,
  opts: { themeId?: string; chestsGrant?: number; removesAds?: boolean; grantsVip?: boolean }
): Promise<UserProfile | null> {
  const ref = doc(db, 'players', uid);
  let updatedProfile: UserProfile | null = null;
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const p = snap.data() as UserProfile;
    const nextThemes = [...(p.unlockedThemes || ['default'])];
    if (opts.themeId && !nextThemes.includes(opts.themeId)) nextThemes.push(opts.themeId);
    const updated: UserProfile = {
      ...p,
      unlockedThemes: nextThemes,
      activeTheme: opts.themeId ?? p.activeTheme,
      chestsAvailable: (p.chestsAvailable ?? 0) + (opts.chestsGrant ?? 0),
      adsRemoved: Boolean(p.adsRemoved || opts.removesAds),
      isVip: Boolean(p.isVip || opts.grantsVip),
      updatedAt: Date.now(),
    };
    tx.set(ref, updated);
    updatedProfile = updated;
  });
  return updatedProfile;
}

export async function createPrivateRoom(profile: UserProfile): Promise<string> {
  const code = String(Math.floor(1000 + Math.random() * 9000));
  const { level } = getLevelInfo(profile.xp);
  const room: PrivateRoom = {
    code,
    hostUid: profile.uid,
    status: 'waiting',
    gameId: null,
    members: [{ uid: profile.uid, nickname: profile.nickname, rp: profile.rp, level, isVip: profile.isVip }],
    createdAt: Date.now(),
  };
  await setDoc(doc(db, 'rooms', code), room);
  return code;
}

export async function joinPrivateRoom(code: string, profile: UserProfile): Promise<boolean> {
  const cleanCode = code.trim();
  const ref = doc(db, 'rooms', cleanCode);
  const { level } = getLevelInfo(profile.xp);
  let ok = false;
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const room = snap.data() as PrivateRoom;
    if (room.status !== 'waiting') return;
    const alreadyIn = room.members.some((m) => m.uid === profile.uid);
    if (!alreadyIn && room.members.length >= 4) return;
    const nextMembers = alreadyIn
      ? room.members.map((m) => (m.uid === profile.uid ? { ...m, nickname: profile.nickname, rp: profile.rp, level, isVip: profile.isVip } : m))
      : [...room.members, { uid: profile.uid, nickname: profile.nickname, rp: profile.rp, level, isVip: profile.isVip }];
    tx.update(ref, { members: nextMembers });
    ok = true;
  });
  return ok;
}

export function subscribePrivateRoom(code: string, onRoom: (room: PrivateRoom | null) => void) {
  return onSnapshot(doc(db, 'rooms', code), (snap) => {
    onRoom(snap.exists() ? (snap.data() as PrivateRoom) : null);
  });
}

export async function leavePrivateRoom(code: string, uid: string): Promise<void> {
  const ref = doc(db, 'rooms', code);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const room = snap.data() as PrivateRoom;
    const remaining = room.members.filter((m) => m.uid !== uid);
    if (remaining.length === 0) tx.delete(ref);
    else tx.update(ref, { members: remaining, hostUid: room.hostUid === uid ? remaining[0].uid : room.hostUid });
  }).catch(() => {});
}

export async function startPrivateRoomMatch(code: string, hostUid: string): Promise<string | null> {
  const ref = doc(db, 'rooms', code);
  const now = Date.now();
  const gameId = `priv_${code}_${now}`;
  let started = false;

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const room = snap.data() as PrivateRoom;
    if (room.hostUid !== hostUid || room.status !== 'waiting') return;

    const avgRp = Math.round(room.members.reduce((s, m) => s + (m.rp ?? 0), 0) / Math.max(1, room.members.length));
    const players: PlayerState[] = room.members.map((m) => ({
      uid: m.uid, nickname: m.nickname, isBot: false, hand: [], total: 0, lastSeen: now, rp: m.rp, level: m.level, isVip: m.isVip,
    }));

    let botIdx = 0;
    while (players.length < 4) {
      players.push({
        uid: `bot_${botIdx + 1}_${now}`,
        nickname: BOT_NAMES[botIdx % BOT_NAMES.length],
        isBot: true,
        hand: [],
        total: 0,
        lastSeen: now,
        rp: avgRp,
        level: 1,
      });
      botIdx++;
    }

    const newGame: GameState = {
      id: gameId, status: 'playing', playerIds: players.map((p) => p.uid), players, deck: createDeck(), blocks: [],
      turnIndex: 0, turnDeadline: now + TURN_DURATION_MS, pendingCard: null, winnerUid: null,
      lastEvent: { id: `priv_${now}`, text: `🤝 Özel Oda #${code} Başladı!`, timestamp: now },
      updatedAt: now, avgRp, isPrivate: true,
    };

    tx.set(doc(db, 'games', gameId), newGame);
    tx.update(ref, { status: 'started', gameId });
    started = true;
  });

  return started ? gameId : null;
}
