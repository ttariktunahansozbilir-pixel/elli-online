import { Haptics, ImpactStyle } from "@capacitor/haptics";
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { auth, ensureAnonymousAuth, loginWithEmail, logoutAccount, registerWithEmail, signInWithGoogleAccount } from './firebase';
import { calculateBlockValue, calculateTableTotal, canPlaceOnBlock, getValidPlacements, MAX_BLOCKS } from './game/gameEngine';
import { LangCode, LANGUAGES, STORE_PRODUCTS, TRANSLATIONS } from './game/i18n';
import { ACHIEVEMENTS, BOARD_THEMES, getLevelInfo, getRankTier } from './game/progression';
import { Card, GameState, PrivateRoom, UserProfile } from './game/types';
import {
  createPrivateRoom, executeGameMove, fetchGlobalLeaderboard, joinMatchmakingQueue, joinPrivateRoom,
  leaveMatchmakingQueue, leavePrivateRoom, loadOrCreateUserProfile, openRewardChest, pingGamePresence,
  purchaseStoreProductV2, recordMatchOutcome, selectActiveTheme, sendTableEmote, sendQueueHeartbeat, startPrivateRoomMatch,
  subscribeGame, subscribePrivateRoom, subscribeQueue, tryStartMatch, updateUserNickname
} from './services/gameService';
import { soundFx } from './services/soundFx';

type Screen = 'home' | 'waiting' | 'room' | 'game';
type LobbyTab = 'play' | 'chests' | 'shop' | 'rank' | 'badges';
const formatCard = (card: Card) => (card.type === 'mult' ? `×${card.value}` : `${card.value}`);

function getCardColorClass(card: Card): string {
  if (card.type === 'mult') return card.value === 4 ? 'c-x4' : 'c-x2';
  if (card.value <= 3) return 'c-low';
  if (card.value <= 6) return 'c-mid';
  return 'c-high';
}

export default function App() {
  const [lang, setLang] = useState<LangCode>(() => (localStorage.getItem('elli_lang') as LangCode) || 'tr');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [uid, setUid] = useState<string | null>(null);
  const [nickname, setNickname] = useState<string>(() => localStorage.getItem('elli_nick') || 'Kaptan50');
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [screen, setScreen] = useState<Screen>('home');
  const [lobbyTab, setLobbyTab] = useState<LobbyTab>('play');
  const [showRules, setShowRules] = useState(false);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authMode, setAuthMode] = useState<"login" | "register">("register");
  const [authEmail, setAuthEmail] = useState("");
  const [authPass, setAuthPass] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);

  const [queueCount, setQueueCount] = useState(1);
  const [waitSeconds, setWaitSeconds] = useState(15);
  const [roomCodeInput, setRoomCodeInput] = useState('');
  const [activeRoomCode, setActiveRoomCode] = useState<string | null>(null);
  const [privateRoom, setPrivateRoom] = useState<PrivateRoom | null>(null);

  const [gameId, setGameId] = useState<string | null>(null);
  const [game, setGame] = useState<GameState | null>(null);
  const [turnSecondsLeft, setTurnSecondsLeft] = useState(15);

  const [toastText, setToastText] = useState<string | null>(null);
  const [floatingPopup, setFloatingPopup] = useState<{ id: number; text: string; bust?: boolean } | null>(null);
  const [lastShownEventId, setLastShownEventId] = useState<string | null>(null);
  const [lastShownEmoteId, setLastShownEmoteId] = useState<string | null>(null);
  const [activeEmoteSender, setActiveEmoteSender] = useState<string | null>(null);
  const [chestReward, setChestReward] = useState<string | null>(null);
  const [activeEmotePopup, setActiveEmotePopup] = useState<string | null>(null);
  const [ownedSkus, setOwnedSkus] = useState<string[]>(() => JSON.parse(localStorage.getItem("elli_owned_skus") || "[]"));
  const [isOpeningChest, setIsOpeningChest] = useState(false);
  const [leaderboard, setLeaderboard] = useState<UserProfile[]>([]);
  const [matchResultSummary, setMatchResultSummary] = useState<{ rpDelta: number; xpDelta: number; newBadges: string[] } | null>(null);

  const [matchesSinceAd, setMatchesSinceAd] = useState<number>(() => Number(localStorage.getItem("elli_matches_ad") || 0));
  const [showAdInterstitial, setShowAdInterstitial] = useState(false);
  const [adSkipCountdown, setAdSkipCountdown] = useState(4);

  const prevTotalRef = useRef<number>(0);
  const prevBlockCountRef = useRef<number>(0);
  const recordedGameIdRef = useRef<string | null>(null);

  const t = TRANSLATIONS[lang] ?? TRANSLATIONS.tr;
  const activeLangObj = LANGUAGES.find((l) => l.code === lang) ?? LANGUAGES[0];

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('dir', activeLangObj.dir);
    localStorage.setItem('elli_lang', lang);
  }, [theme, lang, activeLangObj.dir]);

  useEffect(() => {
    ensureAnonymousAuth().then(async (userId) => {
      setUid(userId);
      setUserEmail(auth.currentUser?.isAnonymous ? null : (auth.currentUser?.email || null));
      const prof = await loadOrCreateUserProfile(userId, localStorage.getItem('elli_nick') || 'Oyuncu');
      setProfile(prof);
      if (prof.nickname) setNickname(prof.nickname);
    });
  }, []);

  useEffect(() => {
    if (screen === 'home' && lobbyTab === 'rank') {
      fetchGlobalLeaderboard().then(setLeaderboard).catch(() => {});
    }
  }, [screen, lobbyTab]);

  useEffect(() => {
    if (!showAdInterstitial) return;
    setAdSkipCountdown(4);
    const timer = setInterval(() => {
      setAdSkipCountdown((c) => (c <= 1 ? 0 : c - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [showAdInterstitial]);

  useEffect(() => {
    if (screen !== 'waiting' || !uid) return;
    setWaitSeconds(15);
    const unsubQueue = subscribeQueue(uid, (count, assignedGameId) => {
      setQueueCount(count);
      if (assignedGameId) {
        soundFx.playCollect();
        leaveMatchmakingQueue(uid);
        setGameId(assignedGameId);
        setScreen('game');
      } else if (count >= 4) {
        tryStartMatch(uid, false, true);
      }
    });
    const hbTimer = setInterval(() => sendQueueHeartbeat(uid), 12_000);
    const countdownTimer = setInterval(() => {
      setWaitSeconds((prev) => {
        const next = prev - 1;
        if (next === 8) tryStartMatch(uid, false, false);
        if (next <= 0) {
          tryStartMatch(uid, true, false);
          return 0;
        }
        return next;
      });
    }, 1000);
    return () => { unsubQueue(); clearInterval(hbTimer); clearInterval(countdownTimer); };
  }, [screen, uid]);

  useEffect(() => {
    if (screen !== 'room' || !activeRoomCode) return;
    return subscribePrivateRoom(activeRoomCode, (room) => {
      setPrivateRoom(room);
      if (room && room.status === 'started' && room.gameId) {
        soundFx.playCollect();
        setGameId(room.gameId);
        setScreen('game');
      }
    });
  }, [screen, activeRoomCode]);

  useEffect(() => {
    if (screen !== 'game' || !gameId) return;
    return subscribeGame(gameId, (g) => {
      setGame(g);

      const totalCardsOnBoard = g.blocks.reduce((acc, b) => acc + b.cards.length, 0);
      if (totalCardsOnBoard > prevBlockCountRef.current) soundFx.playPlace(); Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
      prevBlockCountRef.current = totalCardsOnBoard;

      const myData = g.players.find((p) => p.uid === uid);
      if (myData) {
        const diff = myData.total - prevTotalRef.current;
        if (diff > 0) {
          soundFx.playCollect();
          setFloatingPopup({ id: Date.now(), text: `+${diff}` });
        } else if (prevTotalRef.current > 0 && myData.total === 0) {
          soundFx.playBust(); Haptics.impact({ style: ImpactStyle.Heavy }).catch(() => {});
          setFloatingPopup({ id: Date.now(), text: '> 50! (0)', bust: true });
        }
        prevTotalRef.current = myData.total;
      }

      if (g.status === 'finished' && uid && recordedGameIdRef.current !== g.id) {
        recordedGameIdRef.current = g.id;
        soundFx.playWin();
        recordMatchOutcome(uid, g).then((res) => {
          if (res) {
            setProfile(res.profile);
            setMatchResultSummary({ rpDelta: res.rpDelta, xpDelta: res.xpDelta, newBadges: res.newBadges });
          }
        });
      }

      if (g.lastEmote && g.lastEmote.id !== lastShownEmoteId) {
        setLastShownEmoteId(g.lastEmote.id);
        setActiveEmotePopup(g.lastEmote.emote);
        setActiveEmoteSender(g.lastEmote.nickname);
        setTimeout(() => { setActiveEmotePopup(null); setActiveEmoteSender(null); }, 1300);
      }
      if (g.lastEvent && g.lastEvent.id !== lastShownEventId) {
        setLastShownEventId(g.lastEvent.id);
        setToastText(g.lastEvent.text);
      }
    });
  }, [screen, gameId, uid, lastShownEventId]);

  useEffect(() => {
    if (!toastText) return;
    const timer = setTimeout(() => setToastText(null), 3500);
    return () => clearTimeout(timer);
  }, [toastText]);

  useEffect(() => {
    if (!floatingPopup) return;
    const timer = setTimeout(() => setFloatingPopup(null), 1300);
    return () => clearTimeout(timer);
  }, [floatingPopup]);

  useEffect(() => {
    if (screen !== 'game' || !gameId || !uid || game?.status !== 'playing') return;
    pingGamePresence(gameId, uid);
    const timer = setInterval(() => pingGamePresence(gameId, uid), 12_000);
    return () => clearInterval(timer);
  }, [screen, gameId, uid, game?.status]);

  useEffect(() => {
    if (screen !== 'game' || !game || !gameId || !uid || game.status !== 'playing') return;
    const currentPlayer = game.players[game.turnIndex];
    let botTimer: ReturnType<typeof setTimeout> | undefined;
    if (currentPlayer?.isBot) botTimer = setTimeout(() => executeGameMove(gameId, uid, { type: 'TIMEOUT_OR_BOT' }), 1100);
    const tick = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((game.turnDeadline - Date.now()) / 1000));
      setTurnSecondsLeft(remaining);
      if (remaining === 0) executeGameMove(gameId, uid, { type: 'TIMEOUT_OR_BOT' });
    }, 300);
    return () => { if (botTimer) clearTimeout(botTimer); clearInterval(tick); };
  }, [screen, game, gameId, uid]);

  const syncNicknameProfile = async (): Promise<UserProfile | null> => {
    const clean = nickname.trim();
    if (clean.length < 2 || !uid || !profile) return null;
    localStorage.setItem('elli_nick', clean);
    await updateUserNickname(uid, clean);
    const updatedProf = { ...profile, nickname: clean };
    setProfile(updatedProf);
    prevTotalRef.current = 0;
    prevBlockCountRef.current = 0;
    setMatchResultSummary(null);
    return updatedProf;
  };

  const handleFindGame = async () => {
    const updatedProf = await syncNicknameProfile();
    if (!updatedProf) return;
    soundFx.playFlip();
    await joinMatchmakingQueue(updatedProf);
    setScreen('waiting');
  };

  const handleCreateRoom = async () => {
    const updatedProf = await syncNicknameProfile();
    if (!updatedProf) return;
    soundFx.playFlip();
    const code = await createPrivateRoom(updatedProf);
    setActiveRoomCode(code);
    setScreen('room');
  };

  const handleJoinRoom = async () => {
    const updatedProf = await syncNicknameProfile();
    if (!updatedProf || roomCodeInput.trim().length !== 4) return;
    const ok = await joinPrivateRoom(roomCodeInput.trim(), updatedProf);
    if (!ok) {
      setToastText(`⚠️ ${t.roomNotFound}`);
      return;
    }
    soundFx.playCollect();
    setActiveRoomCode(roomCodeInput.trim());
    setScreen('room');
  };

  const handleReturnLobbyAfterMatch = () => {
    soundFx.playFlip();
    setGame(null);
    setGameId(null);
    setActiveRoomCode(null);
    setPrivateRoom(null);
    setScreen('home');

    const nextCount = matchesSinceAd + 1;
    setMatchesSinceAd(nextCount); localStorage.setItem("elli_matches_ad", String(nextCount));
    if (!profile?.adsRemoved && nextCount % 2 === 0) {
      setShowAdInterstitial(true);
    }
  };

  const handleOpenChest = async () => {
    if (!uid || isOpeningChest) return;
    setChestReward(null);
    setIsOpeningChest(true);
    soundFx.playFlip();
    setTimeout(async () => {
      const res = await openRewardChest(uid);
      setIsOpeningChest(false);
      if (res) {
        soundFx.playWin();
        setProfile(res.profile);
        setChestReward(res.rewardLabel);
      }
    }, 850);
  };

  const me = useMemo(() => game?.players.find((p) => p.uid === uid) ?? null, [game, uid]);
  const isMyTurn = Boolean(game && game.status === 'playing' && uid && game.players[game.turnIndex]?.uid === uid);
  const validTargets = useMemo(() => (!game?.pendingCard || !isMyTurn ? [] : getValidPlacements(game.blocks, game.pendingCard)), [game, isMyTurn]);
  const canOpenNewBlock = validTargets.some((target) => target.kind === 'new');
  const tableTotal = useMemo(() => (game ? calculateTableTotal(game.blocks) : 0), [game]);
  const deckCounts = useMemo(() => {
    const counts: Record<string, number> = {
      "1": 0, "2": 0, "3": 0, "4": 0, "5": 0, "6": 0, "7": 0, "8": 0, "9": 0, "10": 0,
      "x2": 0, "x4": 0,
    };
    if (!game) return counts;
    for (const c of game.deck) {
      const key = c.type === "mult" ? `x${c.value}` : String(c.value);
      counts[key] = (counts[key] || 0) + 1;
    }
    return counts;
  }, [game]);

  const rankTier = useMemo(() => getRankTier(profile?.rp ?? 0), [profile?.rp]);
  const levelInfo = useMemo(() => getLevelInfo(profile?.xp ?? 0), [profile?.xp]);
  const boardThemeClass = [profile?.activeTheme && profile.activeTheme !== 'default' ? `theme-${profile.activeTheme}` : '', ownedSkus.includes('elli_skin_gold') ? 'skin-gold' : ownedSkus.includes('elli_skin_neon') ? 'skin-neon' : ''].filter(Boolean).join(' ');

  return (
    <div className={`mobile-shell ${boardThemeClass}`}>
      {toastText && <div className="toast-banner">{toastText}</div>}
      {activeEmotePopup && (<>{activeEmoteSender && <div className="emote-sender-tag">{activeEmoteSender}</div>}<div className="emote-toast">{activeEmotePopup}</div></>)}
      {floatingPopup && (
        <div key={floatingPopup.id} className={`floating-score ${floatingPopup.bust ? 'bust' : ''}`}>
          {floatingPopup.text}
        </div>
      )}

      
      {showAuthModal && (
        <div className="ad-overlay" style={{ zIndex: 100 }}>
          <div className="ad-card" style={{ textAlign: "left" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <span style={{ fontSize: 15, fontWeight: 900, color: "var(--highlight)" }}>
                {userEmail ? "👤 Hesabım" : authMode === "register" ? "🔑 Hesap Oluştur" : "🔑 Giriş Yap"}
              </span>
              <button className="icon-btn" onClick={() => setShowAuthModal(false)}>✕</button>
            </div>
            {userEmail ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ fontSize: 13, color: "var(--text-muted)" }}>Bağlı hesap: <b>{userEmail}</b></div>
                <div style={{ fontSize: 11, color: "#10b981" }}>✅ RP, temalar ve satın alımların güvende.</div>
                <button
                  className="btn-secondary"
                  onClick={async () => {
                    const nextUid = await logoutAccount();
                    setUid(nextUid);
                    setUserEmail(null);
                    const prof = await loadOrCreateUserProfile(nextUid, "Oyuncu");
                    setProfile(prof);
                    setShowAuthModal(false);
                  }}
                >Çıkış Yap</button>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <button
                  className="btn-accent"
                  onClick={async () => {
                    try {
                      setAuthError(null);
                      const u = await signInWithGoogleAccount();
                      setUid(u.uid);
                      setUserEmail(u.email || "Google Hesabı");
                      const prof = await loadOrCreateUserProfile(u.uid, u.displayName || nickname);
                      setProfile(prof);
                      setShowAuthModal(false);
                    } catch (e: any) {
                      setAuthError(e?.message || "Google girişi başarısız.");
                    }
                  }}
                >🌐 Google ile Devam Et</button>

                <div style={{ textAlign: "center", fontSize: 11, opacity: 0.6, margin: "4px 0" }}>— veya e-posta ile —</div>

                <input
                  className="input-lg"
                  style={{ marginTop: 0, padding: 10, fontSize: 14 }}
                  type="email"
                  placeholder="E-posta adresin"
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                />
                <input
                  className="input-lg"
                  style={{ marginTop: 0, padding: 10, fontSize: 14 }}
                  type="password"
                  placeholder="Şifre (en az 6 karakter)"
                  value={authPass}
                  onChange={(e) => setAuthPass(e.target.value)}
                />
                {authError && <div style={{ fontSize: 11, color: "#ef4444" }}>{authError}</div>}
                <button
                  className="btn-primary"
                  onClick={async () => {
                    try {
                      setAuthError(null);
                      const u = authMode === "register"
                        ? await registerWithEmail(authEmail.trim(), authPass)
                        : await loginWithEmail(authEmail.trim(), authPass);
                      setUid(u.uid);
                      setUserEmail(u.email || authEmail.trim());
                      const prof = await loadOrCreateUserProfile(u.uid, nickname);
                      setProfile(prof);
                      setShowAuthModal(false);
                    } catch (e: any) {
                      setAuthError(e?.message || "İşlem başarısız.");
                    }
                  }}
                >{authMode === "register" ? "Hesabı Kaydet" : "Giriş Yap"}</button>
                <button
                  className="icon-btn"
                  style={{ textAlign: "center", marginTop: 4 }}
                  onClick={() => { setAuthError(null); setAuthMode(authMode === "register" ? "login" : "register"); }}
                >
                  {authMode === "register" ? "Zaten hesabım var, giriş yap" : "Hesabım yok, kayıt ol"}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {showAdInterstitial && (
        <div className="ad-overlay">
          <div className="ad-card">
            <div style={{ fontSize: 12, fontWeight: 900, color: 'var(--highlight)' }}>📺 {t.adBreakTitle}</div>
            <div style={{ fontSize: 38, margin: '14px 0' }}>👑</div>
            <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 14 }}>{t.adBreakSub}</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                className="btn-primary"
                onClick={() => {
                  setShowAdInterstitial(false);
                  setLobbyTab('shop');
                }}
              >
                🚫 {t.tabShop} (VIP)
              </button>
              <button
                className="btn-secondary"
                disabled={adSkipCountdown > 0}
                onClick={() => setShowAdInterstitial(false)}
              >
                {adSkipCountdown > 0 ? `${t.skipAdIn} ${adSkipCountdown}${t.secUnit}` : t.skipAdBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {game?.status === 'finished' && (
        <div className="confetti-layer">
          {Array.from({ length: 28 }, (_, i) => (
            <div
              key={i}
              className="confetti-piece"
              style={{
                left: `${(i * 37) % 100}%`,
                background: ['#fbbf24', '#ec4899', '#3b82f6', '#10b981', '#a855f7'][i % 5],
                animationDelay: `${(i % 7) * 0.25}s`,
              }}
            />
          ))}
        </div>
      )}

      <header className="top-bar">
        <span className="brand">ELLİ 50 {profile?.isVip ? '👑' : '⚡'}</span>
        <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
          <select className="lang-select" value={lang} onChange={(e) => setLang(e.target.value as LangCode)} aria-label="Language">
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>{l.flag} {l.code.toUpperCase()}</option>
            ))}
          </select>
          {screen === 'home' && <button className="icon-btn" onClick={() => { setAuthError(null); setShowAuthModal(true); }}>{userEmail ? "👤" : "🔑"}</button>}
          {screen === 'home' && <button className="icon-btn" onClick={() => setShowRules((v) => !v)}>{showRules ? t.close : `📜 ${t.rules}`}</button>}
          <button className="icon-btn" onClick={() => setTheme((th) => (th === 'dark' ? 'light' : 'dark'))}>{theme === 'dark' ? '☀️' : '🌙'}</button>
        </div>
      </header>

      {screen === 'home' && profile && (
        <div className="profile-banner">
          <div>
            <div style={{ fontSize: 13, fontWeight: 900 }}>
              {t.level} {levelInfo.level} <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>({levelInfo.currentLevelXp}/250 XP)</span>
            </div>
            <div className="progress-track" style={{ width: 120, height: 6, marginTop: 4 }}>
              <div className="progress-fill" style={{ width: `${levelInfo.progressPct}%` }} />
            </div>
          </div>
          <div className="rank-badge" style={{ color: rankTier.color }}>
            <span>{rankTier.icon}</span>
            <span>{rankTier.name} • {profile.rp} RP</span>
          </div>
        </div>
      )}

      {screen === 'home' && (
        <>
          {lobbyTab === 'play' && (
            <main style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: 1, justifyContent: 'center', overflowY: 'auto' }}>
              <div className="panel" style={{ textAlign: 'center', padding: 12 }}>
                <label style={{ fontWeight: 900, fontSize: 12, display: 'block', textAlign: 'start' }}>{t.playerName}</label>
                <input className="input-lg" style={{ padding: 11 }} maxLength={16} placeholder="Kaptan50" value={nickname} onChange={(e) => setNickname(e.target.value)} />
                <button className="btn-primary" style={{ marginTop: 10, minHeight: 50 }} disabled={!uid || nickname.trim().length < 2} onClick={handleFindGame}>
                  ⚔️ {t.findMatch}
                </button>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6, fontWeight: 700 }}>
                  {rankTier.icon} {rankTier.name} ({t.matchHint})
                </div>
              </div>

              <div className="panel" style={{ padding: 12 }}>
                <div style={{ fontSize: 13, fontWeight: 900, marginBottom: 8 }}>🤝 {t.friendsTitle}</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <button className="btn-accent" style={{ minHeight: 46, fontSize: 14 }} disabled={!uid || nickname.trim().length < 2} onClick={handleCreateRoom}>
                    ➕ {t.createRoom}
                  </button>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <input
                      className="input-lg"
                      style={{ marginTop: 0, padding: 8, textAlign: 'center', fontSize: 14 }}
                      maxLength={4}
                      inputMode="numeric"
                      placeholder={t.roomCodePlaceholder}
                      value={roomCodeInput}
                      onChange={(e) => setRoomCodeInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    />
                    <button
                      className="btn-secondary"
                      style={{ minHeight: 46, width: 'auto', padding: '0 10px', fontSize: 13 }}
                      disabled={!uid || roomCodeInput.length !== 4 || nickname.trim().length < 2}
                      onClick={handleJoinRoom}
                    >
                      {t.joinRoom}
                    </button>
                  </div>
                </div>
              </div>

              {showRules && (
                <div className="panel" style={{ fontSize: 12, lineHeight: 1.5 }}>
                  <strong>{t.rules}</strong>
                  <ul style={{ paddingInlineStart: 16, marginTop: 4 }}>
                    <li>{t.rule1}</li>
                    <li>{t.rule2}</li>
                    <li>{t.rule3}</li>
                    <li>{t.rule4}</li>
                  </ul>
                </div>
              )}
            </main>
          )}

          {lobbyTab === 'chests' && profile && (
            <main style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: 1, overflowY: 'auto' }}>
              <div className="panel" style={{ textAlign: 'center' }}>
                <div style={{ fontSize: 13, fontWeight: 900, color: 'var(--highlight)' }}>🎁 {t.chestTitle}</div>
                <div className={`chest-box ${isOpeningChest ? "opening" : ""}`}>🧰</div>
                <div style={{ fontSize: 14, fontWeight: 800 }}>{t.chestsAvail}: <span style={{ color: '#fbbf24' }}>{profile.chestsAvailable}</span></div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', margin: '4px 0 10px' }}>{t.chestDesc}</div>
                <button className="btn-accent" disabled={profile.chestsAvailable <= 0 || isOpeningChest} onClick={handleOpenChest}>
                  {profile.chestsAvailable > 0 ? `✨ ${t.openChest} (${profile.chestsAvailable})` : t.waitChest}
                </button>
                {chestReward && (
                  <div className="reward-burst-card">
                    {chestReward}
                  </div>
                )}
              </div>

              <div className="panel">
                <div style={{ fontSize: 13, fontWeight: 900 }}>🎨 {t.themesTitle}</div>
                <div className="theme-grid">
                  {BOARD_THEMES.map((item) => {
                    const unlocked = Array.isArray(profile.unlockedThemes) ? profile.unlockedThemes.includes(item.id) : item.id === "default";
                    const selected = profile.activeTheme === item.id;
                    return (
                      <button
                        key={item.id}
                        className={`theme-card ${selected ? 'selected' : ''} ${!unlocked ? 'locked' : ''}`}
                        style={{ background: item.preview }}
                        onClick={async () => {
                          if (!unlocked || !uid) return;
                          soundFx.playFlip();
                          await selectActiveTheme(uid, item.id);
                          setProfile({ ...profile, activeTheme: item.id });
                        }}
                      >
                        <div style={{ fontSize: 12, fontWeight: 900 }}>{unlocked ? (selected ? '✅ ' : '') : '🔒 '}{item.name}</div>
                        <div style={{ fontSize: 10, opacity: 0.8, marginTop: 2 }}>{item.rarity}</div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </main>
          )}

          {lobbyTab === 'shop' && profile && (
            <main className="panel" style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 9 }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 900, color: 'var(--highlight)' }}>🛒 {t.shopTitle}</div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{t.shopSub}</div>
              </div>
              {STORE_PRODUCTS.map((prod) => {
                const alreadyOwned =
                  (prod.removesAds && !prod.chestsGrant && Boolean(profile.adsRemoved)) ||
                  (prod.grantsVip && Boolean(profile.isVip)) ||
                  ownedSkus.includes(prod.sku) || Boolean(prod.themeId && !prod.chestsGrant && !prod.removesAds && profile.unlockedThemes.includes(prod.themeId));

                return (
                  <div key={prod.sku} className="shop-item">
                    <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                      <span style={{ fontSize: 28 }}>{prod.icon}</span>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 900 }}>{prod.title[lang]}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{prod.desc[lang]}</div>
                      </div>
                    </div>
                    <button
                      className="btn-buy"
                      disabled={alreadyOwned}
                      onClick={async () => {
                        if (!uid || alreadyOwned) return;
                        soundFx.playWin();
                        const nextProf = await purchaseStoreProductV2(uid, {
                          sku: prod.sku,
                          themeId: prod.themeId,
                          chestsGrant: prod.chestsGrant,
                          removesAds: prod.removesAds,
                          grantsVip: prod.grantsVip,
                        });
                        if (nextProf) {
                          setProfile(nextProf);
                          const nextSkus = Array.from(new Set([...ownedSkus, prod.sku])); setOwnedSkus(nextSkus); localStorage.setItem("elli_owned_skus", JSON.stringify(nextSkus)); setToastText(`✅ ${t.purchaseSuccess}`);
                        }
                      }}
                    >
                      {alreadyOwned ? t.owned : prod.priceDisplay[lang]}
                    </button>
                  </div>
                );
              })}
            </main>
          )}

          {lobbyTab === 'rank' && (
            <main className="panel" style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 14, fontWeight: 900, marginBottom: 4 }}>🌍 {t.globalTop}</div>
              {leaderboard.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{t.loading}</div>
              ) : (
                leaderboard.map((item, i) => {
                  const tier = getRankTier(item.rp ?? 0);
                  const lv = getLevelInfo(item.xp ?? 0).level;
                  return (
                    <div key={item.uid} className={`leader-row ${item.uid === uid ? 'me' : ''}`}>
                      <span>#{i + 1} {item.isVip ? '👑 ' : ''}{item.nickname} <span style={{ fontSize: 10, opacity: 0.75 }}>Lv.{lv}</span></span>
                      <span style={{ color: tier.color }}>{tier.icon} {item.rp} RP</span>
                    </div>
                  );
                })
              )}
            </main>
          )}

          {lobbyTab === 'badges' && profile && (
            <main className="panel" style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 14, fontWeight: 900 }}>🏅 {t.badgesTitle} ({profile.unlockedAchievements.length}/{ACHIEVEMENTS.length})</div>
              {ACHIEVEMENTS.map((ach) => {
                const done = profile.unlockedAchievements.includes(ach.id);
                return (
                  <div key={ach.id} style={{ padding: 10, borderRadius: 12, border: `1.5px solid ${done ? '#10b981' : 'var(--border)'}`, opacity: done ? 1 : 0.6 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, fontWeight: 900 }}>
                      <span>{done ? '✅' : '🔒'} {ach.title}</span>
                      <span style={{ color: '#fbbf24', fontSize: 11 }}>{ach.rewardText}</span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{ach.desc}</div>
                  </div>
                );
              })}
            </main>
          )}

          <nav className="bottom-nav">
            <button className={`nav-tab ${lobbyTab === 'play' ? 'active' : ''}`} onClick={() => setLobbyTab('play')}>
              <span style={{ fontSize: 15 }}>🎮</span><span>{t.tabPlay}</span>
            </button>
            <button className={`nav-tab ${lobbyTab === 'chests' ? 'active' : ''}`} onClick={() => setLobbyTab('chests')}>
              {(profile?.chestsAvailable ?? 0) > 0 && <span className="nav-dot" />}
              <span style={{ fontSize: 15 }}>🎁</span><span>{t.tabChest}</span>
            </button>
            <button className={`nav-tab ${lobbyTab === 'shop' ? 'active' : ''}`} onClick={() => setLobbyTab('shop')}>
              <span style={{ fontSize: 15 }}>🛒</span><span>{t.tabShop}</span>
            </button>
            <button className={`nav-tab ${lobbyTab === 'rank' ? 'active' : ''}`} onClick={() => setLobbyTab('rank')}>
              <span style={{ fontSize: 15 }}>🏆</span><span>{t.tabRank}</span>
            </button>
            <button className={`nav-tab ${lobbyTab === 'badges' ? 'active' : ''}`} onClick={() => setLobbyTab('badges')}>
              <span style={{ fontSize: 15 }}>🏅</span><span>{t.tabBadges}</span>
            </button>
          </nav>
        </>
      )}

      {screen === 'waiting' && (
        <main style={{ display: 'flex', flexDirection: 'column', gap: 16, flex: 1, justifyContent: 'center', textAlign: 'center' }}>
          <div className="panel">
            <div style={{ fontSize: 13, color: 'var(--highlight)', fontWeight: 900 }}>{rankTier.icon} {rankTier.name}</div>
            <div style={{ fontSize: 48, fontWeight: 900, margin: '10px 0' }}>{queueCount}/4</div>
            <div style={{ fontSize: 13, color: 'var(--text-muted)', fontWeight: 700 }}>
              {waitSeconds > 8 ? t.searchingOwn : t.searchingAll}
            </div>
            <div style={{ fontSize: 15, fontWeight: 800, marginTop: 6 }}>{t.botsIn}: <span style={{ color: 'var(--highlight)' }}>{waitSeconds} {t.secUnit}</span></div>
          </div>
          <button className="btn-secondary" onClick={async () => { if (uid) await leaveMatchmakingQueue(uid); setScreen('home'); }}>{t.cancel}</button>
        </main>
      )}

      {screen === 'room' && activeRoomCode && (
        <main style={{ display: 'flex', flexDirection: 'column', gap: 12, flex: 1, justifyContent: 'center', textAlign: 'center' }}>
          <div className="panel">
            <div style={{ fontSize: 13, fontWeight: 900, color: 'var(--highlight)' }}>🤝 {t.roomCodeLabel}</div>
            <div className="room-code-display">{activeRoomCode}</div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 12 }}>{t.shareCodeHint}</div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 14 }}>
              {Array.from({ length: 4 }, (_, idx) => {
                const m = privateRoom?.members[idx];
                return (
                  <div key={idx} className={`leader-row ${m?.uid === uid ? 'me' : ''}`}>
                    <span>{m ? `${m.isVip ? '👑 ' : '👤 '}${m.nickname}` : '🤖 Bot'}</span>
                    <span style={{ fontSize: 11, opacity: 0.8 }}>{m ? `${m.rp} RP` : 'Hazır'}</span>
                  </div>
                );
              })}
            </div>

            {privateRoom?.hostUid === uid ? (
              <button className="btn-primary" onClick={() => startPrivateRoomMatch(activeRoomCode, uid)}>
                🚀 {t.startRoomMatch}
              </button>
            ) : (
              <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--highlight)' }}>{t.waitingHost}</div>
            )}
          </div>

          <button
            className="btn-secondary"
            onClick={async () => {
              if (uid && activeRoomCode) await leavePrivateRoom(activeRoomCode, uid);
              setActiveRoomCode(null);
              setPrivateRoom(null);
              setScreen('home');
            }}
          >
            {t.cancel}
          </button>
        </main>
      )}

      {screen === 'game' && game && (
        <>
          <section className="players-grid">
            {game.players.map((p, idx) => {
              const active = game.status === 'playing' && idx === game.turnIndex;
              const pTier = getRankTier(p.rp ?? 0);
              return (
                <div key={p.uid} className={`player-chip ${active ? 'active' : ''}`}>
                  <div className="player-name">{p.isVip ? '👑' : pTier.icon} {p.nickname}</div>
                  <div className={`player-sub ${active && turnSecondsLeft <= 5 ? 'timer-urgent' : ''}`}>
                    {active ? `🔥 ${turnSecondsLeft}${t.secUnit}` : `${p.hand.length} ${t.cardsUnit}`}
                  </div>
                </div>
              );
            })}
          </section>

          <section className="board-grid">
            {Array.from({ length: MAX_BLOCKS }, (_, slotIdx) => {
              const block = game.blocks[slotIdx];
              const isSelectable = Boolean(block && game.pendingCard && isMyTurn) && canPlaceOnBlock(block, game.pendingCard!);
              return (
                <div
                  key={slotIdx}
                  className={`block-slot ${block ? 'filled' : ''} ${isSelectable ? 'selectable' : ''}`}
                  onClick={() => {
                    if (isSelectable && gameId && uid) {
                      soundFx.playPlace();
                      executeGameMove(gameId, uid, { type: 'PLACE', target: { kind: 'existing', blockIndex: slotIdx } });
                    }
                  }}
                >
                  {block ? (
                    <>
                      <div className="card-stack">
                        {block.cards.map((c) => (
                          <div key={c.id} className={`mini-card ${getCardColorClass(c)}`} data-val={formatCard(c)}>
                            {formatCard(c)}
                          </div>
                        ))}
                      </div>
                      <span className="block-badge">={calculateBlockValue(block)}</span>
                    </>
                  ) : (
                    <span className="block-badge" style={{ margin: 'auto', opacity: 0.55 }}>#{slotIdx + 1}</span>
                  )}
                </div>
              );
            })}
          </section>

          {game.pendingCard && isMyTurn && (
            <div className="panel pending-stage">
              <div style={{ fontSize: 13, fontWeight: 900 }}>✨ {t.drawnCard} ✨</div>
              <div key={game.pendingCard.id} className={`hero-card ${getCardColorClass(game.pendingCard)}`} data-val={formatCard(game.pendingCard)}>
                {formatCard(game.pendingCard)}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 700 }}>{t.placeHint}</div>
              {canOpenNewBlock && (
                <button
                  className="btn-primary"
                  onClick={() => {
                    if (gameId && uid) {
                      soundFx.playPlace();
                      executeGameMove(gameId, uid, { type: 'PLACE', target: { kind: 'new' } });
                    }
                  }}
                >
                  ➕ {t.newBlock}
                </button>
              )}
            </div>
          )}

          {me && (
            <section className="my-hand-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 12, fontWeight: 800, color: 'var(--text-muted)' }}>
                  🃏 {t.deck}: {game.deck.length} {tableTotal > 0 ? `• ${t.table}: +${tableTotal}` : ''}
                </span>
                <span style={{ fontSize: 19, fontWeight: 900 }}>
                  {t.myTotal}: <span style={{ color: me.total >= 40 ? '#fbbf24' : '#10b981' }}>{me.total}</span> / 50
                </span>
              </div>
              <div className="deck-counter-bar">
                {["1","2","3","4","5","6","7","8","9","10"].map((num) => (
                  <span key={num} className={`deck-pill ${(deckCounts[num] || 0) === 0 ? "empty" : ""}`}>
                    {num}:<b>{deckCounts[num] || 0}</b>
                  </span>
                ))}
                <span className={`deck-pill mult ${(deckCounts.x2 || 0) === 0 ? "empty" : ""}`}>
                  ×2:<b>{deckCounts.x2 || 0}</b>
                </span>
                <span className={`deck-pill mult ${(deckCounts.x4 || 0) === 0 ? "empty" : ""}`}>
                  ×4:<b>{deckCounts.x4 || 0}</b>
                </span>
              </div>
              <div className="progress-track">
                <div
                  className={`progress-fill ${me.total >= 40 ? 'danger-zone' : ''}`}
                  style={{ width: `${Math.min(100, (me.total / 50) * 100)}%` }}
                />
              </div>
              <div className="hand-cards-scroll">
                {me.hand.length === 0 ? (
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{t.noCardsYet}</span>
                ) : (
                  me.hand.map((c) => (
                    <span key={c.id} className={`hand-pill ${getCardColorClass(c)}`}>
                      {formatCard(c)}
                    </span>
                  ))
                )}
              </div>
            </section>
          )}

          {game.status === 'playing' && (
            <div className="emote-bar">
              {["😂","🔥","😱","🧮","👑"].map((em) => (
                <button
                  key={em}
                  className="emote-btn"
                  onClick={() => {
                    soundFx.playFlip();
                    if (gameId && uid && me) sendTableEmote(gameId, uid, me.nickname, em);
                    setActiveEmotePopup(em);
                    setActiveEmoteSender(me?.nickname ?? nickname);
                    setTimeout(() => { setActiveEmotePopup(null); setActiveEmoteSender(null); }, 1300);
                  }}
                >{em}</button>
              ))}
            </div>
          )}
          {game.status === 'playing' ? (
            <section className="action-row">
              <button
                className="btn-primary"
                disabled={!isMyTurn || Boolean(game.pendingCard)}
                onClick={() => {
                  if (gameId && uid) {
                    soundFx.playFlip();
                    executeGameMove(gameId, uid, { type: 'DRAW' });
                  }
                }}
              >
                🃏 {t.drawCard}
              </button>
              <button
                className="btn-accent"
                disabled={!isMyTurn || Boolean(game.pendingCard) || game.blocks.length === 0}
                onClick={() => {
                  if (gameId && uid) executeGameMove(gameId, uid, { type: 'TAKE' });
                }}
              >
                💰 {t.takeTable}
              </button>
            </section>
          ) : (
            <section className="panel" style={{ textAlign: 'center', borderColor: 'var(--highlight)' }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--highlight)' }}>🎉 {t.matchDone} 🎉</div>
              <div style={{ fontSize: 20, fontWeight: 900, margin: '6px 0' }}>
                🏆 {t.winner}: {game.players.find((p) => p.uid === game.winnerUid)?.nickname ?? '-'}
              </div>
              {matchResultSummary && (
                <div style={{ fontSize: 13, fontWeight: 900, marginBottom: 10, color: matchResultSummary.rpDelta >= 0 ? '#10b981' : '#ef4444' }}>
                  {matchResultSummary.rpDelta >= 0 ? `+${matchResultSummary.rpDelta}` : matchResultSummary.rpDelta} RP • +{matchResultSummary.xpDelta} XP
                </div>
              )}
              <button className="btn-primary" onClick={handleReturnLobbyAfterMatch}>
                🏠 {t.backLobby}
              </button>
            </section>
          )}
        </>
      )}
    </div>
  );
}
